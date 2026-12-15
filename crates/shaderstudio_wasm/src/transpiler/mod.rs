pub mod godot;
pub mod naga_export;
pub mod reflection;
pub mod shadertoy;
pub mod unity_hlsl;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranspileRequest {
    pub shader_source: String,
    pub shader_name: Option<String>,
    pub target: String, // "unity" | "unity_hlsl" | "godot" | "shadertoy" | "glsl" | "glsl330" | "hlsl"
    #[serde(default = "default_source_lang")]
    pub source_lang: String, // "wgsl" | "glsl"
}

fn default_source_lang() -> String {
    "wgsl".to_string()
}

fn looks_like_wgsl(source: &str) -> bool {
    source.contains("@fragment")
        || source.contains("@vertex")
        || source.contains("@compute")
        || source.contains("var<")
        || source.contains("-> @location")
        || (source.contains("fn ") && !source.contains("void main"))
}

fn adapt_naga_glsl_fragment(glsl: &str) -> String {
    let mut out = String::with_capacity(glsl.len());
    let mut skip_block = false;
    let mut brace_depth = 0i32;

    for line in glsl.lines() {
        let t = line.trim();
        if skip_block {
            brace_depth += t.matches('{').count() as i32;
            brace_depth -= t.matches('}').count() as i32;
            if brace_depth <= 0 {
                skip_block = false;
                brace_depth = 0;
            }
            continue;
        }
        if t.starts_with("#version")
            || t.starts_with("precision ")
            || t.starts_with("layout(")
            || t.starts_with("in ")
            || t.starts_with("out ")
            || t.starts_with("uniform ")
        {
            if t.contains('{') && !t.contains('}') {
                skip_block = true;
                brace_depth = t.matches('{').count() as i32 - t.matches('}').count() as i32;
            }
            continue;
        }
        if t.starts_with("struct ") {
            if t.contains('{') && !t.contains('}') {
                skip_block = true;
                brace_depth = t.matches('{').count() as i32 - t.matches('}').count() as i32;
            }
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }

    // Strip naga's `_group_N_binding_M(.inner)?.` prefixes and rename stage IO vars.
    let mut cleaned = String::with_capacity(out.len());
    let bytes = out.as_bytes();
    let mut i = 0;
    while i < out.len() {
        if out[i..].starts_with("_group_") {
            if let Some(dot_rel) = out[i..].find('.') {
                let prefix = &out[i..i + dot_rel];
                if prefix.contains("_binding_") && prefix.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
                    let after_dot = &out[i + dot_rel + 1..];
                    if after_dot.starts_with("inner.") {
                        i += dot_rel + 1 + "inner.".len();
                        continue;
                    }
                    i += dot_rel + 1;
                    continue;
                }
            }
        }
        let ch = out[i..].chars().next().unwrap();
        cleaned.push(ch);
        i += ch.len_utf8();
        let _ = bytes;
    }

    cleaned = replace_token_boundary(&cleaned, "_fs2p_location0", "fragColor");
    cleaned = replace_token_boundary(&cleaned, "_vs2fs_location0", "uv");
    cleaned = replace_token_boundary(&cleaned, "_vs2fs_location1", "v_normal");
    cleaned = replace_token_boundary(&cleaned, "mat2x2", "mat2");
    cleaned = replace_token_boundary(&cleaned, "mat3x3", "mat3");
    cleaned = replace_token_boundary(&cleaned, "mat4x4", "mat4");
    cleaned
}

/// Extracts `(prelude, body)` from a shader source: strips GLSL/WGSL declarations and unwraps `void main()`.
pub fn extract_glsl_parts(source: &str) -> (String, String) {
    let mut stripped_lines: Vec<String> = Vec::new();
    let mut skip_struct = false;
    let mut brace_depth = 0i32;

    for line in source.lines() {
        let t = line.trim();
        if skip_struct {
            brace_depth += t.matches('{').count() as i32;
            brace_depth -= t.matches('}').count() as i32;
            if brace_depth <= 0 {
                skip_struct = false;
                brace_depth = 0;
            }
            continue;
        }
        if t.starts_with("#version")
            || t.starts_with("precision ")
            || t.starts_with("uniform ")
            || t.starts_with("in ")
            || t.starts_with("out ")
            || t.starts_with("varying ")
            || t.starts_with("attribute ")
            || (t.starts_with("layout(") && (t.contains(" in ") || t.contains(" out ") || t.contains(" uniform ")))
        {
            continue;
        }
        if t.starts_with("struct ") && (t.contains(':') || t.contains("MaterialUniforms")) {
            if t.contains('{') && !t.contains('}') {
                skip_struct = true;
                brace_depth = t.matches('{').count() as i32 - t.matches('}').count() as i32;
            }
            continue;
        }
        stripped_lines.push(line.to_string());
    }

    let cleaned = stripped_lines.join("\n");
    if let Some((start, open_brace, close_brace)) = find_void_main(&cleaned) {
        let prelude_before = cleaned[..start].trim();
        let prelude_after = cleaned[close_brace + 1..].trim();
        let prelude = match (prelude_before.is_empty(), prelude_after.is_empty()) {
            (true, true) => String::new(),
            (false, true) => prelude_before.to_string(),
            (true, false) => prelude_after.to_string(),
            (false, false) => format!("{}\n{}", prelude_before, prelude_after),
        };
        let mut inner = dedent(&cleaned[open_brace + 1..close_brace]);
        // Strip trailing bare `return;` inside main() so target wrapper epilogues run.
        let trimmed_end = inner.trim_end();
        if let Some(without_ret) = trimmed_end.strip_suffix("return;") {
            inner = without_ret.trim_end().to_string();
        }
        (prelude, inner)
    } else {
        (String::new(), cleaned.trim().to_string())
    }
}

fn find_void_main(src: &str) -> Option<(usize, usize, usize)> {
    let bytes = src.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        // Skip comments and strings
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            continue;
        }
        if bytes[i] == b'"' {
            i += 1;
            while i < bytes.len() && bytes[i] != b'"' {
                if bytes[i] == b'\\' {
                    i += 1;
                }
                i += 1;
            }
            i = (i + 1).min(bytes.len());
            continue;
        }

        if src[i..].starts_with("void")
            && (i == 0 || !is_ident_char(bytes[i - 1]))
            && i + 4 < bytes.len()
            && bytes[i + 4].is_ascii_whitespace()
        {
            let mut j = i + 4;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if src[j..].starts_with("main") && (j + 4 >= bytes.len() || !is_ident_char(bytes[j + 4])) {
                let mut k = j + 4;
                while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                    k += 1;
                }
                if k < bytes.len() && bytes[k] == b'(' {
                    k += 1;
                    while k < bytes.len() && bytes[k] != b')' {
                        k += 1;
                    }
                    if k < bytes.len() && bytes[k] == b')' {
                        k += 1;
                        while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                            k += 1;
                        }
                        if k < bytes.len() && bytes[k] == b'{' {
                            let open = k;
                            let mut depth = 0i32;
                            let mut m = open;
                            while m < bytes.len() {
                                if bytes[m] == b'{' {
                                    depth += 1;
                                } else if bytes[m] == b'}' {
                                    depth -= 1;
                                    if depth == 0 {
                                        return Some((i, open, m));
                                    }
                                }
                                m += 1;
                            }
                        }
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn dedent(s: &str) -> String {
    let lines: Vec<&str> = s.lines().collect();
    let min_indent = lines
        .iter()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.len() - l.trim_start_matches([' ', '\t']).len())
        .min()
        .unwrap_or(0);
    lines
        .iter()
        .map(|l| {
            if l.trim().is_empty() {
                ""
            } else {
                &l[min_indent.min(l.len())..]
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

#[inline]
pub fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Replaces whole-token / word-bounded occurrences of `target` in `source` with `replacement`,
/// skipping line/block comments, string literals, and member accesses (preceded by `.`).
pub fn replace_token_boundary(source: &str, target: &str, replacement: &str) -> String {
    if target.is_empty() {
        return source.to_string();
    }

    let mut result = String::with_capacity(source.len() + 32);
    let bytes = source.as_bytes();
    let target_len = target.len();
    let mut i = 0;

    while i < bytes.len() {
        // Preserve line comments
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            let start = i;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            result.push_str(&source[start..i]);
            continue;
        }
        // Preserve block comments
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            let start = i;
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            result.push_str(&source[start..i]);
            continue;
        }
        // Preserve string literals
        if bytes[i] == b'"' {
            let start = i;
            i += 1;
            while i < bytes.len() && bytes[i] != b'"' {
                if bytes[i] == b'\\' {
                    i += 1;
                }
                i += 1;
            }
            i = (i + 1).min(bytes.len());
            result.push_str(&source[start..i]);
            continue;
        }

        if source[i..].starts_with(target) {
            let start = i;
            let end = start + target_len;
            let before_ok = start == 0 || (!is_ident_char(bytes[start - 1]) && bytes[start - 1] != b'.');
            let after_ok = end >= bytes.len() || !is_ident_char(bytes[end]);

            if before_ok && after_ok {
                result.push_str(replacement);
                i = end;
                continue;
            }
        }

        let ch = source[i..].chars().next().unwrap();
        result.push(ch);
        i += ch.len_utf8();
    }

    result
}

pub fn transpile(request: &TranspileRequest) -> Result<String, String> {
    let name = request
        .shader_name
        .clone()
        .unwrap_or_else(|| "ShaderStudio/CustomEffect".to_string());

    let is_wgsl = request.source_lang.eq_ignore_ascii_case("wgsl") && looks_like_wgsl(&request.shader_source);

    // Direct naga_export pass-through for glsl / glsl330 / hlsl targets on WGSL sources
    if is_wgsl && matches!(request.target.as_str(), "glsl" | "glsl330" | "hlsl") {
        return match naga_export::transpile_wgsl(&request.shader_source, &request.target, None) {
            naga_export::WgslTranspileResult::Ok { code } => Ok(code),
            naga_export::WgslTranspileResult::Err { error, line } => Err(match line {
                Some(l) => format!("Naga error (line {l}): {error}"),
                None => error,
            }),
        };
    }

    let uniforms = reflection::reflect_uniforms(&request.shader_source, &request.source_lang);
    let source_for_targets = if is_wgsl {
        match naga_export::transpile_wgsl(&request.shader_source, "glsl", Some("fragment")) {
            naga_export::WgslTranspileResult::Ok { code } => adapt_naga_glsl_fragment(&code),
            naga_export::WgslTranspileResult::Err { error, line } => {
                return Err(match line {
                    Some(l) => format!("Naga WGSL error (line {l}): {error}"),
                    None => error,
                });
            }
        }
    } else {
        request.shader_source.clone()
    };

    match request.target.as_str() {
        "unity" | "unity_hlsl" => {
            Ok(unity_hlsl::transpile_to_unity_hlsl(&name, &source_for_targets, &uniforms))
        }
        "godot" => {
            Ok(godot::transpile_to_godot(&source_for_targets, &uniforms))
        }
        "shadertoy" => {
            Ok(shadertoy::transpile_to_shadertoy(&source_for_targets))
        }
        other => Err(format!("Unsupported transpilation target: {}", other)),
    }
}
