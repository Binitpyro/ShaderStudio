use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReflectedUniform {
    pub name: String,
    pub type_name: String, // "f32" | "vec2f" | "vec3f" | "vec4f" | "mat2x2f" | "mat3x3f" | "mat4x4f" | "texture"
    pub kind: String,      // "scalar" | "vector" | "matrix" | "color" | "texture"
    pub offset: u32,
    pub size: u32,
    pub array_length: Option<u32>,
    pub group: u32,
    pub binding: u32,
}

fn determine_kind(name: &str, type_name: &str) -> String {
    let lower = name.to_lowercase();
    if (lower.contains("color") || lower.contains("tint") || lower.contains("albedo"))
        && matches!(type_name, "vec4f" | "vec3f" | "vec4" | "vec3")
    {
        return "color".to_string();
    }
    if type_name == "texture" || type_name.starts_with("sampler") || type_name.starts_with("texture") {
        "texture".to_string()
    } else if type_name.starts_with("mat") {
        "matrix".to_string()
    } else if type_name.starts_with("vec") {
        "vector".to_string()
    } else {
        "scalar".to_string()
    }
}

fn normalize_type_name(ty_inner: &naga::TypeInner) -> (String, u32) {
    match ty_inner {
        naga::TypeInner::Scalar(scalar) => {
            let name = match scalar.kind {
                naga::ScalarKind::Float => "f32",
                naga::ScalarKind::Uint => "u32",
                naga::ScalarKind::Sint => "i32",
                naga::ScalarKind::Bool => "bool",
                _ => "f32",
            };
            (name.to_string(), 4)
        }
        naga::TypeInner::Vector { size, scalar } => {
            let s = *size as u8;
            let suffix = match scalar.kind {
                naga::ScalarKind::Sint => "i",
                naga::ScalarKind::Uint => "u",
                _ => "f",
            };
            let name = format!("vec{}{}", s, suffix);
            let size_bytes = (s as u32) * 4;
            (name, size_bytes)
        }
        naga::TypeInner::Matrix { columns, rows, scalar: _ } => {
            let c = *columns as u8;
            let r = *rows as u8;
            let name = format!("mat{}x{}f", c, r);
            // In WGSL / std140 uniform buffers, each matrix column is aligned to 16 bytes (vec4)
            let col_size = if r <= 2 { 8 } else { 16 };
            let size_bytes = (c as u32) * col_size;
            (name, size_bytes)
        }
        naga::TypeInner::Image { .. } | naga::TypeInner::Sampler { .. } => {
            ("texture".to_string(), 0)
        }
        naga::TypeInner::Array { base: _, size, stride } => {
            let count = match size {
                naga::ArraySize::Constant(c) => c.get(),
                _ => 1,
            };
            ("array".to_string(), count * stride)
        }
        _ => ("f32".to_string(), 4),
    }
}

fn mark_reachable_structs(
    module: &naga::Module,
    ty_handle: naga::Handle<naga::Type>,
    out: &mut HashSet<naga::Handle<naga::Type>>,
) {
    if !out.insert(ty_handle) {
        return;
    }
    match &module.types[ty_handle].inner {
        naga::TypeInner::Struct { members, .. } => {
            for m in members {
                mark_reachable_structs(module, m.ty, out);
            }
        }
        naga::TypeInner::Array { base, .. } | naga::TypeInner::Pointer { base, .. } => {
            mark_reachable_structs(module, *base, out);
        }
        _ => {}
    }
}

fn collect_struct_members(
    module: &naga::Module,
    ty_handle: naga::Handle<naga::Type>,
    base_offset: u32,
    group: u32,
    binding: u32,
    results: &mut Vec<ReflectedUniform>,
    seen_names: &mut HashSet<String>,
) {
    let ty = &module.types[ty_handle];
    if let naga::TypeInner::Struct { members, .. } = &ty.inner {
        for member in members {
            let member_name = member.name.clone().unwrap_or_else(|| "unnamed".to_string());
            let member_ty = &module.types[member.ty];
            let abs_offset = base_offset + member.offset;

            if matches!(member_ty.inner, naga::TypeInner::Struct { .. }) {
                if seen_names.insert(member_name.clone()) {
                    results.push(ReflectedUniform {
                        name: member_name,
                        type_name: member_ty.name.clone().unwrap_or_else(|| "struct".to_string()),
                        kind: "struct".to_string(),
                        offset: abs_offset,
                        size: member_ty.inner.size(module.to_ctx()),
                        array_length: None,
                        group,
                        binding,
                    });
                }
                collect_struct_members(
                    module,
                    member.ty,
                    abs_offset,
                    group,
                    binding,
                    results,
                    seen_names,
                );
            } else if seen_names.insert(member_name.clone()) {
                let (type_name, size) = normalize_type_name(&member_ty.inner);
                let kind = determine_kind(&member_name, &type_name);
                let array_length = match &member_ty.inner {
                    naga::TypeInner::Array { size: naga::ArraySize::Constant(c), .. } => Some(c.get()),
                    _ => None,
                };
                results.push(ReflectedUniform {
                    name: member_name,
                    type_name,
                    kind,
                    offset: abs_offset,
                    size,
                    array_length,
                    group,
                    binding,
                });
            }
        }
    }
}

/// Reflects uniforms using Naga AST parser, filtering to `@group(0) @binding(0)` uniform structs
/// and uniform/texture globals while excluding IO and storage structs, with an aligned fallback.
pub fn reflect_uniforms(source: &str, lang: &str) -> Vec<ReflectedUniform> {
    let mut results: Vec<ReflectedUniform> = Vec::new();
    let mut seen_names = HashSet::new();

    // 1. Try parsing with Naga
    let parsed_module: Option<naga::Module> = if lang.eq_ignore_ascii_case("wgsl") {
        naga::front::wgsl::parse_str(source).ok()
    } else {
        let mut frontend = naga::front::glsl::Frontend::default();
        let options = naga::front::glsl::Options::from(naga::ShaderStage::Fragment);
        frontend.parse(&options, source).ok()
    };

    if let Some(ref module) = parsed_module {
        let mut excluded_types = HashSet::new();
        // Exclude entry-point IO types and any struct containing @location/@builtin bindings.
        for ep in &module.entry_points {
            for arg in &ep.function.arguments {
                mark_reachable_structs(module, arg.ty, &mut excluded_types);
            }
            if let Some(ref res) = ep.function.result {
                mark_reachable_structs(module, res.ty, &mut excluded_types);
            }
        }
        for (handle, ty) in module.types.iter() {
            if let naga::TypeInner::Struct { members, .. } = &ty.inner {
                if members.iter().any(|m| m.binding.is_some()) {
                    excluded_types.insert(handle);
                }
            }
        }
        // Exclude storage / private / workgroup buffer structs.
        for (_handle, var) in module.global_variables.iter() {
            if matches!(
                var.space,
                naga::AddressSpace::Storage { .. } | naga::AddressSpace::Private | naga::AddressSpace::WorkGroup
            ) {
                mark_reachable_structs(module, var.ty, &mut excluded_types);
            }
        }

        // Prioritize @group(0) @binding(0) Uniform global first.
        let mut has_binding0_uniform_struct = false;
        let mut uniform_vars: Vec<_> = module
            .global_variables
            .iter()
            .filter(|(_, var)| {
                matches!(var.space, naga::AddressSpace::Uniform | naga::AddressSpace::Handle)
            })
            .collect();
        uniform_vars.sort_by_key(|(_, var)| match var.binding {
            Some(ref b) => (b.group, b.binding),
            None => (u32::MAX, u32::MAX),
        });

        for (_handle, var) in uniform_vars {
            let (group, binding) = match var.binding {
                Some(ref b) => (b.group, b.binding),
                None => (0, 0),
            };
            let ty = &module.types[var.ty];

            match var.space {
                naga::AddressSpace::Uniform => {
                    if matches!(ty.inner, naga::TypeInner::Struct { .. }) {
                        if group == 0 && binding == 0 {
                            has_binding0_uniform_struct = true;
                        }
                        if group == 0 && binding == 0 || !has_binding0_uniform_struct {
                            collect_struct_members(
                                module,
                                var.ty,
                                0,
                                group,
                                binding,
                                &mut results,
                                &mut seen_names,
                            );
                        }
                    } else {
                        let name = var.name.clone().unwrap_or_else(|| "unnamed".to_string());
                        if seen_names.insert(name.clone()) {
                            let (type_name, size) = normalize_type_name(&ty.inner);
                            let kind = determine_kind(&name, &type_name);
                            results.push(ReflectedUniform {
                                name,
                                type_name,
                                kind,
                                offset: 0,
                                size,
                                array_length: None,
                                group,
                                binding,
                            });
                        }
                    }
                }
                naga::AddressSpace::Handle => {
                    if matches!(ty.inner, naga::TypeInner::Image { .. }) {
                        let name = var.name.clone().unwrap_or_else(|| "unnamed".to_string());
                        if seen_names.insert(name.clone()) {
                            results.push(ReflectedUniform {
                                name,
                                type_name: "texture".to_string(),
                                kind: "texture".to_string(),
                                offset: 0,
                                size: 0,
                                array_length: None,
                                group,
                                binding,
                            });
                        }
                    }
                }
                _ => {}
            }
        }

        // Only inspect standalone unbound structs when no @group(0) @binding(0) uniform struct exists
        // and exclude IO/storage structs.
        if !has_binding0_uniform_struct {
            for (handle, ty) in module.types.iter() {
                if excluded_types.contains(&handle) {
                    continue;
                }
                if matches!(ty.inner, naga::TypeInner::Struct { .. }) {
                    collect_struct_members(module, handle, 0, 0, 0, &mut results, &mut seen_names);
                }
            }
        }
    }

    // 2. Fallback parser: run ONLY when Naga failed to parse or returned no uniforms
    // (e.g. incomplete WGSL snippets or WebGL2 GLSL without #version 450 bindings).
    if parsed_module.is_none() || results.is_empty() {
        fallback_extract_uniforms(source, &mut results, &mut seen_names);
    }

    results
}

#[inline]
fn align_to(offset: u32, alignment: u32) -> u32 {
    if alignment <= 1 {
        offset
    } else {
        (offset + alignment - 1) & !(alignment - 1)
    }
}

fn strip_comments(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let bytes = source.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                if bytes[i] == b'\n' {
                    out.push('\n');
                }
                i += 1;
            }
            i = (i + 2).min(bytes.len());
        } else {
            let ch = source[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn collect_storage_struct_names(clean: &str) -> HashSet<String> {
    let mut storage_structs = HashSet::new();
    for line in clean.lines() {
        let trimmed = line.trim();
        if trimmed.contains("var<storage") {
            if let Some(colon) = trimmed.find(':') {
                let mut rhs = trimmed[colon + 1..].trim().trim_end_matches(';').trim();
                if let Some(inner) = rhs.strip_prefix("array<") {
                    rhs = inner.split(',').next().unwrap_or("").trim().trim_end_matches('>');
                }
                if is_valid_ident(rhs) {
                    storage_structs.insert(rhs.to_string());
                }
            }
        }
    }
    storage_structs
}

fn fallback_extract_uniforms(
    source: &str,
    results: &mut Vec<ReflectedUniform>,
    seen_names: &mut HashSet<String>,
) {
    let clean = strip_comments(source);
    let storage_structs = collect_storage_struct_names(&clean);
    let mut current_offset = 0u32;

    // Collect candidate struct blocks, skipping IO structs (@location/@builtin) and storage structs.
    let mut skip_struct = false;
    let mut in_struct = false;
    let mut struct_lines: Vec<&str> = Vec::new();
    let mut current_struct_name = String::new();

    for line in clean.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix("struct ") {
            let name = rest
                .split(|c: char| !c.is_alphanumeric() && c != '_')
                .next()
                .unwrap_or("");
            current_struct_name = name.to_string();
            in_struct = true;
            skip_struct = storage_structs.contains(name);
            struct_lines.clear();
            if let Some(brace_idx) = trimmed.find('{') {
                let after = trimmed[brace_idx + 1..].trim();
                if let Some(close_idx) = after.find('}') {
                    let body = &after[..close_idx];
                    if !skip_struct && !body.contains("@location") && !body.contains("@builtin") {
                        for item in body.split([',', ';']) {
                            push_wgsl_field(item.trim(), &mut current_offset, results, seen_names);
                        }
                    }
                    in_struct = false;
                } else if !after.is_empty() {
                    struct_lines.push(after);
                }
            }
            continue;
        }

        if in_struct {
            if trimmed.contains("@location") || trimmed.contains("@builtin") {
                skip_struct = true;
            }
            if let Some(close_idx) = trimmed.find('}') {
                let before = trimmed[..close_idx].trim();
                if !before.is_empty() {
                    struct_lines.push(before);
                }
                if !skip_struct && !storage_structs.contains(&current_struct_name) {
                    for sline in &struct_lines {
                        for item in sline.split([',', ';']) {
                            push_wgsl_field(item.trim(), &mut current_offset, results, seen_names);
                        }
                    }
                }
                in_struct = false;
                struct_lines.clear();
            } else {
                struct_lines.push(trimmed);
            }
            continue;
        }

        // Top-level WGSL var<uniform> or texture_2d
        if trimmed.contains("var<uniform>") || trimmed.contains("texture_2d") {
            if let Some(var_pos) = trimmed.find("var") {
                let after_var = &trimmed[var_pos..];
                if let Some(colon_pos) = after_var.find(':') {
                    let left_part = after_var[..colon_pos].trim();
                    let name = left_part.split_whitespace().last().unwrap_or("");
                    let right = after_var[colon_pos + 1..]
                        .trim()
                        .trim_end_matches([',', ';'])
                        .trim();
                    if is_valid_ident(name) && is_valid_type(right) && seen_names.insert(name.to_string()) {
                        let type_name = canonicalize_type(right);
                        let size = type_size(&type_name);
                        let align = type_alignment(&type_name);
                        let kind = determine_kind(name, &type_name);
                        let offset = if size == 0 {
                            0
                        } else {
                            let aligned = align_to(current_offset, align);
                            current_offset = aligned + size;
                            aligned
                        };
                        results.push(ReflectedUniform {
                            name: name.to_string(),
                            type_name,
                            kind,
                            offset,
                            size,
                            array_length: None,
                            group: 0,
                            binding: 0,
                        });
                    }
                }
            }
            continue;
        }

        // GLSL uniform: `uniform type name;`
        if let Some(rest_raw) = trimmed.strip_prefix("uniform ") {
            let rest = rest_raw.trim_end_matches(';').trim();
            let parts: Vec<&str> = rest.split_whitespace().collect();
            if parts.len() >= 2 {
                let ty = parts[0];
                let name = parts[1].split('[').next().unwrap_or(parts[1]);
                if is_valid_ident(name) && is_valid_type(ty) && seen_names.insert(name.to_string()) {
                    let type_name = canonicalize_type(ty);
                    let size = type_size(&type_name);
                    let align = type_alignment(&type_name);
                    let kind = determine_kind(name, &type_name);
                    let offset = if size == 0 {
                        0
                    } else {
                        let aligned = align_to(current_offset, align);
                        current_offset = aligned + size;
                        aligned
                    };
                    results.push(ReflectedUniform {
                        name: name.to_string(),
                        type_name,
                        kind,
                        offset,
                        size,
                        array_length: None,
                        group: 0,
                        binding: 0,
                    });
                }
            }
        }
    }
}

fn push_wgsl_field(
    item: &str,
    current_offset: &mut u32,
    results: &mut Vec<ReflectedUniform>,
    seen_names: &mut HashSet<String>,
) {
    if item.is_empty() || item.contains("@location") || item.contains("@builtin") {
        return;
    }
    if let Some(colon_pos) = item.find(':') {
        let left = item[..colon_pos].trim();
        let right = item[colon_pos + 1..].trim().trim_end_matches([',', ';']).trim();
        if is_valid_ident(left) && is_valid_type(right) && seen_names.insert(left.to_string()) {
            let type_name = canonicalize_type(right);
            let size = type_size(&type_name);
            let align = type_alignment(&type_name);
            let kind = determine_kind(left, &type_name);
            let offset = if size == 0 {
                0
            } else {
                let aligned = align_to(*current_offset, align);
                *current_offset = aligned + size;
                aligned
            };
            results.push(ReflectedUniform {
                name: left.to_string(),
                type_name,
                kind,
                offset,
                size,
                array_length: None,
                group: 0,
                binding: 0,
            });
        }
    }
}

fn is_valid_ident(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_alphanumeric() || c == '_')
}

fn is_valid_type(s: &str) -> bool {
    let base = s.split('<').next().unwrap_or(s).trim();
    matches!(
        base,
        "f32" | "i32" | "u32" | "bool" | "float" | "int" | "uint" |
        "vec2f" | "vec3f" | "vec4f" | "vec2" | "vec3" | "vec4" |
        "vec2i" | "vec3i" | "vec4i" | "vec2u" | "vec3u" | "vec4u" |
        "mat2x2f" | "mat3x3f" | "mat4x4f" | "mat2x2" | "mat3x3" | "mat4x4" | "mat2" | "mat3" | "mat4" |
        "texture" | "texture_2d" | "sampler" | "sampler2D" | "samplerCube"
    )
}

fn canonicalize_type(s: &str) -> String {
    let compact: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.starts_with("texture_2d") || compact == "sampler2D" || compact == "samplerCube" || compact == "texture" {
        return "texture".to_string();
    }
    match compact.as_str() {
        "float" => "f32".to_string(),
        "int" => "i32".to_string(),
        "uint" => "u32".to_string(),
        "vec2" | "vec2<f32>" => "vec2f".to_string(),
        "vec3" | "vec3<f32>" => "vec3f".to_string(),
        "vec4" | "vec4<f32>" => "vec4f".to_string(),
        "vec2<i32>" => "vec2i".to_string(),
        "vec3<i32>" => "vec3i".to_string(),
        "vec4<i32>" => "vec4i".to_string(),
        "vec2<u32>" => "vec2u".to_string(),
        "vec3<u32>" => "vec3u".to_string(),
        "vec4<u32>" => "vec4u".to_string(),
        "mat2" | "mat2x2" | "mat2x2<f32>" => "mat2x2f".to_string(),
        "mat3" | "mat3x3" | "mat3x3<f32>" => "mat3x3f".to_string(),
        "mat4" | "mat4x4" | "mat4x4<f32>" => "mat4x4f".to_string(),
        _ => compact,
    }
}

fn type_size(ty: &str) -> u32 {
    match ty {
        "f32" | "i32" | "u32" | "bool" => 4,
        "vec2f" | "vec2i" | "vec2u" => 8,
        "vec3f" | "vec3i" | "vec3u" => 12,
        "vec4f" | "vec4i" | "vec4u" => 16,
        "mat2x2f" => 16,
        "mat3x3f" => 48,
        "mat4x4f" => 64,
        "texture" => 0,
        _ => 4,
    }
}

fn type_alignment(ty: &str) -> u32 {
    match ty {
        "f32" | "i32" | "u32" | "bool" => 4,
        "vec2f" | "vec2i" | "vec2u" | "mat2x2f" => 8,
        "vec3f" | "vec3i" | "vec3u" | "vec4f" | "vec4i" | "vec4u" | "mat3x3f" | "mat4x4f" => 16,
        "texture" => 1,
        _ => 4,
    }
}
