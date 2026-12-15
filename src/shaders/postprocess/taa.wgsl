struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) texCoord: vec2<f32>,
};

struct TAAParams {
  texelSize: vec2<f32>,
  feedbackMin: f32,
  feedbackMax: f32,
  motionScale: f32,
  historyValid: f32,
  padding0: f32,
  padding1: f32,
};

struct TAAOut {
  @location(0) color: vec4<f32>,
  @location(1) history: vec4<f32>,
};

@group(0) @binding(0) var u_sampler: sampler;
@group(0) @binding(1) var u_texture: texture_2d<f32>;
@group(0) @binding(2) var<uniform> params: TAAParams;
@group(0) @binding(3) var u_historyTexture: texture_2d<f32>;
@group(0) @binding(4) var u_motionTexture: texture_2d<f32>;

@vertex
fn vertex_main(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  var pos = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>(-1.0,  1.0),
    vec2<f32>( 1.0, -1.0),
    vec2<f32>( 1.0,  1.0),
  );
  var out: VertexOutput;
  out.position = vec4<f32>(pos[vertexIndex], 0.0, 1.0);
  out.texCoord = pos[vertexIndex] * 0.5 + 0.5;
  out.texCoord.y = 1.0 - out.texCoord.y;
  return out;
}

fn RGBToYCoCg(rgb: vec3<f32>) -> vec3<f32> {
  let Y  = dot(rgb, vec3<f32>( 0.25, 0.50,  0.25));
  let Co = dot(rgb, vec3<f32>( 0.50, 0.00, -0.50));
  let Cg = dot(rgb, vec3<f32>(-0.25, 0.50, -0.25));
  return vec3<f32>(Y, Co, Cg);
}

fn YCoCgToRGB(ycocg: vec3<f32>) -> vec3<f32> {
  let Y  = ycocg.x;
  let Co = ycocg.y;
  let Cg = ycocg.z;
  let R = Y + Co - Cg;
  let G = Y + Cg;
  let B = Y - Co - Cg;
  return vec3<f32>(R, G, B);
}

@fragment
fn fragment_main(@location(0) texCoord: vec2<f32>) -> TAAOut {
  let texDims = vec2<f32>(textureDimensions(u_texture));
  let texelSize = select(1.0 / max(texDims, vec2<f32>(1.0)), params.texelSize, params.texelSize.x > 0.0 && params.texelSize.y > 0.0);
  let currentColor = textureSampleLevel(u_texture, u_sampler, texCoord, 0.0);
  let motion = textureSampleLevel(u_motionTexture, u_sampler, texCoord, 0.0).xy * params.motionScale;
  let historyUV = texCoord - motion;
  let historyColor = textureSampleLevel(u_historyTexture, u_sampler, clamp(historyUV, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0);

  var minColor = RGBToYCoCg(currentColor.rgb);
  var maxColor = minColor;

  for (var y = -1; y <= 1; y = y + 1) {
    for (var x = -1; x <= 1; x = x + 1) {
      let offset = vec2<f32>(f32(x), f32(y)) * texelSize;
      let neighbor = RGBToYCoCg(textureSampleLevel(u_texture, u_sampler, texCoord + offset, 0.0).rgb);
      minColor = min(minColor, neighbor);
      maxColor = max(maxColor, neighbor);
    }
  }

  let finiteHistory = all(abs(historyColor.rgb) < vec3<f32>(1.0e4));
  let safeHistory = select(currentColor.rgb, historyColor.rgb, finiteHistory);
  let historyYCoCg = clamp(RGBToYCoCg(safeHistory), minColor, maxColor);
  let clampedHistory = YCoCgToRGB(historyYCoCg);

  let velocityWeight = clamp(length(motion) * 10.0, 0.0, 1.0);
  var blendWeight = clamp(mix(params.feedbackMax, params.feedbackMin, velocityWeight), 0.0, 0.98);
  if (params.historyValid < 0.5 || !finiteHistory || !(historyUV.x >= 0.0 && historyUV.x <= 1.0 && historyUV.y >= 0.0 && historyUV.y <= 1.0)) {
    blendWeight = 0.0;
  }

  let finalColor = mix(currentColor.rgb, clampedHistory, blendWeight);
  var out: TAAOut;
  out.color = vec4<f32>(finalColor, currentColor.a);
  out.history = vec4<f32>(finalColor, 1.0);
  return out;
}
