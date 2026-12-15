import { describe, it, expect } from "vitest"
import { extractErrorContext, getDiagnosticAdvice, buildDiagnosticFixPrompt } from "../diagnosticContext"

describe("Diagnostic Error Context & Heuristics", () => {
  const dummyWgslSource = `struct Uniforms {
  u_mvp: mat4x4f,
  u_time: f32,
  u_color: vec4f,
};
@group(0) @binding(0) var<uniform> u: Uniforms;

@vertex
fn vertex_main(@location(0) position: vec3f) -> VertexOutput {
  var out: VertexOutput;
  out.position = u.u_mvp * vec4f(position, 1.0);
  // pad line 12
  // pad line 13
  // pad line 14
  // pad line 15
  // pad line 16
  // pad line 17
  return out;
}

@fragment
fn fragment_main(in: VertexOutput) -> @location(0) vec4f {
  let a = 0.1;
  let b = 0.2;
  let c = 0.3;
  let val = 1.0;
  let wrong = val + 2;
  let d = 0.4;
  let e = 0.5;
  let f = 0.6;
  return vec4f(wrong, 0.0, 0.0, 1.0);
}`

  it("extracts offending code lines with +/- 6 context lines and Uniforms header snippet", () => {
    const errors = [
      {
        line: 27,
        column: 15,
        message: "binary operation '+' cannot be applied to types f32 and i32",
      },
    ]

    const result = extractErrorContext(dummyWgslSource, errors, "webgpu")
    expect(result.lineContext).toContain("Shader Header (Uniforms / Varyings)")
    expect(result.lineContext).toContain("struct Uniforms {")
    expect(result.lineContext).toContain("Context for error at line 27")
    expect(result.lineContext).toContain(">  27 |   let wrong = val + 2;  <-- COMPILER ERROR:")
    // +/- 6 lines around line 27 => lines 21..32
    expect(result.lineContext).toContain("21 | @fragment")
    expect(result.lineContext).toContain("26 |   let val = 1.0;")
    expect(result.lineContext).toContain("30 |   let f = 0.6;")
    expect(result.lineContext).toContain("32 | }")
  })

  it("inspects up to 5 errors and ignores errors beyond the 5th", () => {
    const errors = Array.from({ length: 7 }, (_, idx) => ({
      line: 22 + idx,
      message: `error number ${idx + 1}`,
    }))
    const result = extractErrorContext(dummyWgslSource, errors, "webgpu")
    for (let i = 1; i <= 5; i++) {
      expect(result.lineContext).toContain(`error number ${i}`)
    }
    expect(result.lineContext).not.toContain("error number 6")
    expect(result.lineContext).not.toContain("error number 7")
  })

  it("includes GLSL varying and uniform header snippet when error is deeper in shader", () => {
    const glslSource = [
      "#version 300 es",
      "precision highp float;",
      "in vec3 v_world_pos;",
      "in vec2 v_uv;",
      "in vec3 v_normal;",
      "uniform vec3 u_color;",
      "out vec4 fragColor;",
      ...Array.from({ length: 12 }, (_, i) => `float helper_${i}() { return ${i}.0; }`),
      "void main() {",
      "  fragColor = vec4(vNormal, 1.0);",
      "}",
    ].join("\n")

    const result = extractErrorContext(
      glslSource,
      [{ line: 21, message: "undeclared identifier 'vNormal'" }],
      "threejs"
    )
    expect(result.lineContext).toContain("in vec3 v_normal;")
    expect(result.lineContext).toContain("uniform vec3 u_color;")
    expect(result.advice.some((a) => a.includes("Varying Naming Rule"))).toBe(true)
  })

  it("attaches Naga alignment heuristics when struct alignment fails", () => {
    const advice = getDiagnosticAdvice("struct member offset must be a multiple of 16 for vec4", "webgpu")
    expect(advice).toContain("Naga Alignment Rule")
    expect(advice).toContain("16-byte alignment")
  })

  it("attaches WGSL strict typing heuristics when type mismatch occurs", () => {
    const advice = getDiagnosticAdvice("type mismatch: expected f32, found i32", "webgpu")
    expect(advice).toContain("WGSL Strict Typing Rule")
    expect(advice).toContain("explicitly wrap values")
  })

  it("attaches targeted heuristics for v_normal/vNormal/v_uv, u_color vec3/vec4, missing u_mvp, and dead-code-stripped binding-0", () => {
    const vNormalAdvice = getDiagnosticAdvice("error: 'vNormal' : undeclared identifier", "threejs")
    expect(vNormalAdvice).toContain("v_normal")
    expect(vNormalAdvice).toContain("v_uv")

    const uColorAdvice = getDiagnosticAdvice("cannot convert from 'uniform 3-component vector' to '4-component vector' for u_color", "threejs")
    expect(uColorAdvice).toContain("u_color")
    expect(uColorAdvice).toContain("vec3")
    expect(uColorAdvice).toContain("vec4")

    const uMvpAdvice = getDiagnosticAdvice("no field named 'u_mvp' in struct 'Uniforms'", "webgpu")
    expect(uMvpAdvice).toContain("u_mvp")
    expect(uMvpAdvice).toContain("mat4x4f")

    const deadCodeAdvice = getDiagnosticAdvice(
      "Failed to execute 'getBindGroupLayout(0)' on 'GPUPipelineBase': bind group index 0 does not exist",
      "webgpu"
    )
    expect(deadCodeAdvice).toContain("getBindGroupLayout(0)")
    expect(deadCodeAdvice).toContain("@group(0) @binding(0)")
  })

  it("attaches GLSL precision and version heuristics for WebGL2", () => {
    const versionAdvice = getDiagnosticAdvice("version directive must be first", "webgl2")
    expect(versionAdvice).toContain("GLSL Version Rule")
    expect(versionAdvice).toContain("#version 300 es")

    const precisionAdvice = getDiagnosticAdvice("precision highp float required", "webgl2")
    expect(precisionAdvice).toContain("GLSL Precision Rule")
  })

  it("generates structured diagnostic repair prompt for local vs cloud models", () => {
    const errors = [{ line: 27, message: "cannot apply '+' to f32 and i32" }]

    const localPrompt = buildDiagnosticFixPrompt(dummyWgslSource, errors, "webgpu", "ollama")
    expect(localPrompt).toContain("DIAGNOSTIC TRACE:")
    expect(localPrompt).toContain("No chit-chat or explanation.")
    expect(localPrompt).toContain("```wgsl")

    const cloudPrompt = buildDiagnosticFixPrompt(dummyWgslSource, errors, "webgpu", "gemini")
    expect(cloudPrompt).toContain("Surgically resolve the compiler error")
    expect(cloudPrompt).toContain("Preserve all existing procedural math")
  })
})
