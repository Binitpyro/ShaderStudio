struct Uniforms {
  u_time: f32,
  u_audio_level: f32,
  u_resolution: vec2f,
  u_color: vec4f,
  u_audio_bass: f32,
  u_audio_mid: f32,
  u_audio_treble: f32,
  u_audio_beat: f32,
  u_bh_mass: f32,
  u_lensing_power: f32,
  u_orbit_speed: f32,
  u_accretion_glow: f32,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

struct VertexInput {
  @location(0) position: vec3f,
};

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
};

// Fullscreen quad mapper:
// When geometry is "plane" (x in [-1,1], z in [-1,1], y=0), we map (x, z) to clip space (x, y).
// When geometry is "sphere" or "cube", we use (x, y) with z as fallback.
// This guarantees 100% fullscreen coverage edge-to-edge.
@vertex
fn vertex_main(input: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  let is_ground_plane = abs(input.position.y) < 0.001;
  let screen_y = select(input.position.y, input.position.z, is_ground_plane);
  out.position = vec4f(input.position.x, screen_y, 0.0, 1.0);
  out.uv = vec2f(input.position.x, screen_y) * 0.5 + 0.5;
  return out;
}

// -------------------------------------------------------------
// Noise & Procedural Functions
// -------------------------------------------------------------
fn hash2(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453123);
}

fn hash33(p: vec3f) -> vec3f {
  let n = sin(vec3f(dot(p, vec3f(127.1, 311.7, 74.7)),
                    dot(p, vec3f(269.5, 183.3, 246.1)),
                    dot(p, vec3f(113.5, 271.9, 124.6)))) * 43758.5453123;
  return fract(n);
}

fn noise2d(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u_smooth = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u_smooth.x),
             mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u_smooth.x), u_smooth.y);
}

fn fbm2d(p: vec2f) -> f32 {
  var value = 0.0;
  var amp = 0.5;
  var pos = p;
  for (var i = 0; i < 4; i++) {
    value += amp * noise2d(pos);
    pos *= 2.05;
    amp *= 0.5;
  }
  return value;
}

// -------------------------------------------------------------
// Deep Stellar Sky with Thousands of Stars & Nebula Dust
// -------------------------------------------------------------
fn star_field(dir: vec3f, t: f32) -> vec3f {
  let phi = atan2(dir.z, dir.x);
  let theta = asin(clamp(dir.y, -1.0, 1.0));
  let uv = vec2f(phi / 6.2831853 + 0.5, theta / 3.14159265 + 0.5);

  var col = vec3f(0.0);

  // Layer 1: Dense background stars
  let scale1 = 140.0;
  let grid1 = floor(uv * scale1);
  let f1 = fract(uv * scale1) - 0.5;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      let cell = grid1 + vec2f(f32(x), f32(y));
      let h = hash33(vec3f(cell, 1.37));
      let pos = (h.xy - 0.5) * 0.75;
      let d = length(f1 - pos);
      let brightness = pow(h.z, 6.0) * 1.5;
      let star_color = mix(vec3f(0.65, 0.82, 1.0), vec3f(1.0, 0.9, 0.7), h.y);
      let twinkle = 0.75 + 0.25 * sin(t * 3.5 + h.x * 30.0 + u.u_audio_treble * 5.0);
      col += star_color * (brightness * 0.005 / max(d * d, 0.00012)) * twinkle;
    }
  }

  // Layer 2: Medium bright stars
  let scale2 = 60.0;
  let grid2 = floor(uv * scale2);
  let f2 = fract(uv * scale2) - 0.5;
  let h2 = hash33(vec3f(grid2, 4.19));
  if (h2.z > 0.75) {
    let pos2 = (h2.xy - 0.5) * 0.6;
    let d2 = length(f2 - pos2);
    let s_color = mix(vec3f(1.0, 0.8, 0.6), vec3f(0.7, 0.9, 1.0), h2.x);
    col += s_color * (0.008 / max(d2 * d2, 0.0002)) * (0.8 + 0.2 * sin(t * 2.0 + h2.y * 10.0));
  }

  // Interstellar dust / milky way glow
  let neb1 = fbm2d(uv * 4.5 + vec2f(0.1, 0.4));
  let neb_col = mix(vec3f(0.015, 0.02, 0.045), vec3f(0.045, 0.018, 0.055), neb1);
  return col + neb_col;
}

// -------------------------------------------------------------
// 2-3 Prominent Hero Stars with Anamorphic Cross Flares
// -------------------------------------------------------------
fn hero_stars(dir: vec3f, t: f32) -> vec3f {
  var col = vec3f(0.0);

  // Hero Star 1: Blue Supergiant (top right)
  let s1_dir = normalize(vec3f(0.68, 0.42, 0.60));
  let cos1 = max(dot(dir, s1_dir), 0.0);
  let ang1 = acos(clamp(cos1, -1.0, 1.0));
  let core1 = 0.004 / max(ang1 * ang1, 0.000003);
  let spike1 = max(pow(cos1, 2000.0), 0.0) * 3.0;
  col += (core1 + spike1) * vec3f(0.6, 0.82, 1.0) * (0.92 + 0.08 * sin(t * 4.0));

  // Hero Star 2: Red Supergiant (bottom left)
  let s2_dir = normalize(vec3f(-0.72, -0.28, 0.63));
  let cos2 = max(dot(dir, s2_dir), 0.0);
  let ang2 = acos(clamp(cos2, -1.0, 1.0));
  let core2 = 0.0035 / max(ang2 * ang2, 0.000003);
  let spike2 = max(pow(cos2, 1600.0), 0.0) * 2.2;
  col += (core2 + spike2) * vec3f(1.0, 0.45, 0.15) * (0.88 + 0.12 * sin(t * 1.8 + 1.2));

  // Hero Star 3: Warm Yellow Main Sequence (far right edge)
  let s3_dir = normalize(vec3f(0.92, -0.15, 0.36));
  let cos3 = max(dot(dir, s3_dir), 0.0);
  let ang3 = acos(clamp(cos3, -1.0, 1.0));
  let core3 = 0.0025 / max(ang3 * ang3, 0.000004);
  col += core3 * vec3f(1.0, 0.92, 0.65) * (0.9 + 0.1 * sin(t * 2.8 + 2.5));

  return col;
}

// -------------------------------------------------------------
// Hero Companion Star: Eccentric Relativistic Orbit
// -------------------------------------------------------------
fn get_companion_star(t: f32, rs: f32, speed: f32) -> vec4f {
  let angle = t * speed;
  // Pericenter brings the star sweeping down close to the photon sphere (2.2 * rs),
  // apocenter swings out to 5.8 * rs where it's clearly visible in open space!
  let r_orbit = rs * (4.0 + 1.8 * cos(angle));
  let pos = vec3f(
    cos(angle) * r_orbit,
    sin(angle) * (rs * 0.75), // tilted orbital plane
    sin(angle) * r_orbit
  );
  return vec4f(pos, r_orbit);
}

// -------------------------------------------------------------
// Relativistic Accretion Disk (in X-Z plane, y = 0)
// -------------------------------------------------------------
fn sample_disk(pos: vec3f, dir: vec3f, t: f32, rs: f32, glow_mult: f32) -> vec4f {
  let r = length(pos.xz);
  let r_isco = rs * 2.8;
  let r_out = rs * 10.0;
  if (r < r_isco || r > r_out) { return vec4f(0.0); }

  let phi = atan2(pos.z, pos.x);
  let v_orb = sqrt(clamp(0.5 * rs / r, 0.0, 0.42));
  let v_tangent = vec3f(-sin(phi), 0.0, cos(phi));

  // Relativistic Doppler beaming
  let beta = dot(v_tangent, -dir) * v_orb;
  let gamma = 1.0 / sqrt(max(1.0 - v_orb * v_orb, 0.01));
  let doppler = 1.0 / (gamma * (1.0 - beta));
  let doppler_boost = pow(clamp(doppler, 0.25, 3.5), 2.8);

  // Thermal profile: blue-white inner edge -> fiery amber -> deep ruby red outer rim
  let temp = pow(rs / r, 0.75) * pow(clamp(1.0 - sqrt(r_isco / r), 0.0, 1.0), 0.25);
  var base_color = mix(vec3f(1.0, 0.38, 0.08), vec3f(0.82, 0.94, 1.0), clamp(temp * 3.0, 0.0, 1.0));
  if (doppler > 1.15) {
    base_color = mix(base_color, vec3f(0.65, 0.85, 1.25), (doppler - 1.15) * 0.45);
  } else if (doppler < 0.85) {
    base_color = mix(base_color, vec3f(0.75, 0.12, 0.02), (0.85 - doppler) * 0.9);
  }

  let rot_speed = t * (0.8 * sqrt(rs / (r * r * r)));
  let spiral = sin(phi * 4.0 - r * 3.2 + rot_speed * 3.0);
  let turb = fbm2d(pos.xz * 1.5 - vec2f(rot_speed, -rot_speed * 0.5));
  let density = smoothstep(r_isco, r_isco + 0.4, r) * smoothstep(r_out, r_out - 1.5, r);

  let audio_reactive = 1.0 + u.u_audio_bass * 1.6;
  let emission = density * (0.6 + 0.25 * spiral + 0.25 * turb) * base_color * doppler_boost * 1.8 * glow_mult * audio_reactive;
  let alpha = clamp(density * 0.65 * (0.8 + 0.2 * turb), 0.0, 0.96);
  return vec4f(emission, alpha);
}

// -------------------------------------------------------------
// Schwarzschild Geodesic Ray Tracer
// -------------------------------------------------------------
fn trace_ray(ro: vec3f, rd: vec3f, t: f32, rs: f32) -> vec3f {
  var pos = ro;
  var dir = rd;
  var col = vec3f(0.0);
  var transmittance = 1.0;

  let orbit_speed = select(0.45, u.u_orbit_speed, u.u_orbit_speed > 0.01);
  let glow_mult = select(1.0, u.u_accretion_glow, u.u_accretion_glow > 0.01);
  let base_lensing = select(1.5, u.u_lensing_power, u.u_lensing_power > 0.01);

  let star_info = get_companion_star(t, rs, orbit_speed);
  let star_pos = star_info.xyz;
  let r_orbit = star_info.w;
  let r_horizon = rs * 1.02;
  let max_steps = 110;

  for (var i = 0; i < max_steps; i++) {
    let r = length(pos);

    // Event Horizon reached: singularity absorption
    if (r <= r_horizon) {
      transmittance = 0.0;
      break;
    }

    // Escaped to celestial infinity: draw star field + hero stars
    if (r > 8.0 && dot(pos, dir) > 0.0) {
      let sky = star_field(dir, t) + hero_stars(dir, t);
      col += transmittance * sky;
      break;
    }

    let step_size = clamp(r * 0.075, 0.022, 0.24);
    let next_y = pos.y + dir.y * step_size;

    // Accretion disk plane intersection (crossing y = 0)
    if (pos.y * next_y <= 0.0 && abs(dir.y) > 0.0001) {
      let t_hit = -pos.y / dir.y;
      if (t_hit >= 0.0 && t_hit <= step_size) {
        let hit = pos + dir * t_hit;
        let disk_sample = sample_disk(hit, dir, t, rs, glow_mult);
        if (disk_sample.w > 0.001) {
          col += transmittance * disk_sample.rgb;
          transmittance *= (1.0 - disk_sample.w);
          if (transmittance < 0.01) { break; }
        }
      }
    }

    // Companion star interaction: tidal disruption & gravitational redshift
    let d_star = length(pos - star_pos);
    let tidal_stress = clamp((rs * 3.8 - r_orbit) / (rs * 2.0), 0.0, 1.0);
    let redshift = clamp(rs / max(r_orbit - rs * 0.9, 0.05), 0.0, 1.8);
    let star_col = mix(vec3f(1.0, 0.96, 0.88), vec3f(1.0, 0.25, 0.05), clamp(redshift * 0.7, 0.0, 1.0));
    let star_radius = rs * 0.28 * (1.0 + tidal_stress * 1.6);
    if (d_star < star_radius * 3.0) {
      let core_int = exp(-d_star * d_star / (star_radius * star_radius * 0.35)) * 3.5;
      let halo_int = exp(-d_star / (star_radius * 0.9)) * 0.8;
      let star_glow = (core_int + halo_int) * star_col;
      col += transmittance * star_glow * step_size * 2.5;
    }

    // Luminous gaseous accretion streamer pulled from companion star into the black hole
    if (tidal_stress > 0.05) {
      let bridge_r = length(pos.xz);
      if (bridge_r > rs * 1.8 && bridge_r < r_orbit && abs(pos.y) < rs * 0.45) {
        let phi_p = atan2(pos.z, pos.x);
        let phi_s = atan2(star_pos.z, star_pos.x);
        let d_phi = abs(fract((phi_p - phi_s) / 6.2831853 + 0.5) - 0.5) * 6.2831853;
        let streamer = exp(-d_phi * 2.0) * exp(-abs(pos.y) / (rs * 0.15)) * tidal_stress;
        col += transmittance * streamer * vec3f(1.0, 0.48, 0.14) * 0.22;
      }
    }

    // Photon Sphere glow (r ~ 1.5 * rs)
    if (r > rs * 1.05 && r < rs * 1.65) {
      let ring = exp(-abs(r - rs * 1.5) / (rs * 0.055));
      col += transmittance * ring * vec3f(1.0, 0.82, 0.45) * (step_size * 0.35);
    }

    // Relativistic geodesic bending: d(dir)/ds = - (lensing * rs / r^3) * pos_perp
    let r3 = r * r * r;
    let perp = pos - dot(pos, dir) * dir;
    let lensing_strength = base_lensing + u.u_audio_beat * 0.4;
    let deflection = (lensing_strength * rs / r3) * step_size * perp;
    dir = normalize(dir - deflection);
    pos += dir * step_size;
  }
  return col;
}

// -------------------------------------------------------------
// Fragment Entry Point
// -------------------------------------------------------------
@fragment
fn fragment_main(in: VertexOutput) -> @location(0) vec4f {
  let aspect = u.u_resolution.x / max(u.u_resolution.y, 1.0);
  let uv = (in.uv * 2.0 - 1.0) * vec2f(aspect, 1.0);
  let t = u.u_time;

  let rs = select(0.52, u.u_bh_mass, u.u_bh_mass > 0.05);

  // Tilted camera overlooking the disk (Interstellar Gargantua angle)
  let cam_pos = vec3f(0.0, 1.45, -5.2);
  let look_at = vec3f(0.0, 0.0, 0.0);
  let forward = normalize(look_at - cam_pos);
  let right = normalize(cross(forward, vec3f(0.0, 1.0, 0.0)));
  let up = cross(right, forward);
  let rd = normalize(forward + right * uv.x + up * uv.y);

  var col = trace_ray(cam_pos, rd, t, rs);

  // Subtle anamorphic horizontal lens flare
  let disk_flare = exp(-abs(uv.y) * 45.0) * exp(-length(uv) * 1.2) * 0.06;
  col += vec3f(disk_flare) * vec3f(0.85, 0.92, 1.0);

  // Subtle vignette
  let vig = 1.0 - 0.22 * dot(uv, uv);
  col *= vig;

  // ACES Filmic Tone Mapping
  col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
  col = clamp(col, vec3f(0.0), vec3f(1.0));
  col = pow(col, vec3f(1.0 / 2.2));
  col *= u.u_color.rgb;

  return vec4f(col, 1.0);
}
