use super::normal_synth::synthesize_smooth_normals;
use super::normalizer::normalize_positions;
use super::MeshOutput;

#[inline]
fn resolve_obj_index(idx: i32, len: usize) -> Option<usize> {
    if idx > 0 {
        let i = (idx as usize).checked_sub(1)?;
        (i < len).then_some(i)
    } else if idx < 0 {
        let back = idx.checked_abs()? as usize;
        len.checked_sub(back)
    } else {
        None
    }
}

/// Fast, low-allocation Wavefront OBJ parser and normalizer.
pub fn parse_and_normalize_obj(obj_text: &str, name: &str) -> Result<MeshOutput, String> {
    let mut raw_positions: Vec<[f32; 3]> = Vec::new();
    let mut raw_normals: Vec<[f32; 3]> = Vec::new();
    let mut raw_uvs: Vec<[f32; 2]> = Vec::new();

    let mut out_positions: Vec<f32> = Vec::new();
    let mut explicit_normals: Vec<Option<[f32; 3]>> = Vec::new();
    let mut out_uvs: Vec<f32> = Vec::new();

    let mut has_any_explicit_normals = false;
    let mut has_any_missing_normals = false;

    for line in obj_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        let mut parts = trimmed.split_whitespace();
        let cmd = match parts.next() {
            Some(c) => c,
            None => continue,
        };

        match cmd {
            "v" => {
                let x = parts.next().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                let y = parts.next().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                let z = parts.next().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                raw_positions.push([x, y, z]);
            }
            "vn" => {
                let x = parts.next().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                let y = parts.next().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                let z = parts.next().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                raw_normals.push([x, y, z]);
            }
            "vt" => {
                let u = parts.next().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                let v = parts.next().and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
                raw_uvs.push([u, v]);
            }
            "f" => {
                let mut face_indices: Vec<(i32, Option<i32>, Option<i32>)> = Vec::with_capacity(4);
                for token in parts {
                    let mut subtokens = token.split('/');
                    let v_str = subtokens.next().unwrap_or("");
                    let v_idx = v_str
                        .parse::<i32>()
                        .map_err(|_| format!("Invalid vertex index '{}' in OBJ face", token))?;
                    let vt_idx = match subtokens.next() {
                        Some(s) if !s.is_empty() => Some(
                            s.parse::<i32>()
                                .map_err(|_| format!("Invalid UV index '{}' in OBJ face", token))?,
                        ),
                        _ => None,
                    };
                    let vn_idx = match subtokens.next() {
                        Some(s) if !s.is_empty() => Some(
                            s.parse::<i32>()
                                .map_err(|_| format!("Invalid normal index '{}' in OBJ face", token))?,
                        ),
                        _ => None,
                    };
                    face_indices.push((v_idx, vt_idx, vn_idx));
                }

                if face_indices.len() < 3 {
                    continue;
                }

                // Fan triangulation
                for i in 1..(face_indices.len() - 1) {
                    let tri = [face_indices[0], face_indices[i], face_indices[i + 1]];
                    for &(v_idx, vt_idx, vn_idx) in &tri {
                        let p_idx = resolve_obj_index(v_idx, raw_positions.len()).ok_or_else(|| {
                            format!("Out-of-range vertex index {} in OBJ face", v_idx)
                        })?;
                        out_positions.extend_from_slice(&raw_positions[p_idx]);

                        if let Some(vn) = vn_idx {
                            let n_idx = resolve_obj_index(vn, raw_normals.len()).ok_or_else(|| {
                                format!("Out-of-range normal index {} in OBJ face", vn)
                            })?;
                            let n = raw_normals[n_idx];
                            let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
                            if len > 1e-6 {
                                explicit_normals.push(Some([n[0] / len, n[1] / len, n[2] / len]));
                                has_any_explicit_normals = true;
                            } else {
                                explicit_normals.push(None);
                                has_any_missing_normals = true;
                            }
                        } else {
                            explicit_normals.push(None);
                            has_any_missing_normals = true;
                        }

                        if let Some(vt) = vt_idx {
                            let uv_idx = resolve_obj_index(vt, raw_uvs.len()).ok_or_else(|| {
                                format!("Out-of-range UV index {} in OBJ face", vt)
                            })?;
                            out_uvs.extend_from_slice(&raw_uvs[uv_idx]);
                        } else {
                            out_uvs.extend_from_slice(&[0.0, 0.0]);
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if out_positions.is_empty() {
        return Err("No vertices found in OBJ file".to_string());
    }

    let out_normals = if !has_any_explicit_normals {
        synthesize_smooth_normals(&out_positions)
    } else if !has_any_missing_normals {
        let mut flat = Vec::with_capacity(out_positions.len());
        for n in explicit_normals {
            flat.extend_from_slice(&n.unwrap_or([0.0, 1.0, 0.0]));
        }
        flat
    } else {
        // Mixed OBJ: synthesize normals for faces omitting `vn`, preserving every explicit `vn`.
        let mut synthesized = synthesize_smooth_normals(&out_positions);
        for (v_i, explicit) in explicit_normals.into_iter().enumerate() {
            if let Some(n) = explicit {
                let offset = v_i * 3;
                synthesized[offset] = n[0];
                synthesized[offset + 1] = n[1];
                synthesized[offset + 2] = n[2];
            }
        }
        synthesized
    };

    // Center and scale to target radius ~1.2
    normalize_positions(&mut out_positions);

    let vertex_count = (out_positions.len() / 3) as u32;
    let triangle_count = vertex_count / 3;

    Ok(MeshOutput {
        name: name.to_string(),
        positions: out_positions,
        normals: out_normals,
        uvs: out_uvs,
        vertex_count,
        triangle_count,
    })
}
