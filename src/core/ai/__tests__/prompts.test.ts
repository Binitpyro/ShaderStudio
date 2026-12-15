import { describe, it, expect } from "vitest"
import { isLocalProvider, getSystemPrompt, getAgentSystemPrompt } from "../prompts"

describe("AI Prompts Generator", () => {
  it("accurately identifies local vs cloud providers", () => {
    expect(isLocalProvider("ollama")).toBe(true)
    expect(isLocalProvider("lmstudio")).toBe(true)
    expect(isLocalProvider("custom")).toBe(true)
    expect(isLocalProvider("gemini")).toBe(false)
    expect(isLocalProvider("anthropic")).toBe(false)
    expect(isLocalProvider("openai")).toBe(false)
  })

  it("generates strict skeletal boilerplate for local WebGPU (WGSL)", () => {
    const prompt = getSystemPrompt({ backend: "webgpu", provider: "ollama" })
    expect(prompt).toContain("@vertex fn vertex_main")
    expect(prompt).toContain("@fragment fn fragment_main")
    expect(prompt).toContain("struct Uniforms")
    expect(prompt).toContain("16-byte alignment")
    expect(prompt).toContain("u_resolution: vec2f")
    expect(prompt).toContain("u_mvp: mat4x4f")
    expect(prompt).toContain("u.u_mvp")
    expect(prompt).toContain("STRICT SYNTAX RULES")
  })

  it("generates rich procedural architecture prompt for cloud WebGPU (WGSL)", () => {
    const prompt = getSystemPrompt({ backend: "webgpu", provider: "gemini" })
    expect(prompt).toContain("Raymarching & Sphere Tracing")
    expect(prompt).toContain("Signed Distance Fields")
    expect(prompt).toContain("@group(0) @binding(0) var<uniform> u: Uniforms")
    expect(prompt).toContain("Blinn-Phong")
  })

  it("generates correct GLSL ES 3.00 rules for local WebGL2", () => {
    const prompt = getSystemPrompt({ backend: "webgl2", provider: "lmstudio" })
    expect(prompt).toContain("#version 300 es")
    expect(prompt).toContain("precision highp float;")
    expect(prompt).toContain("out vec4 fragColor;")
    expect(prompt).toContain("STRICT SYNTAX RULES")
  })

  it("generates correct Three.js ShaderMaterial prompt for local and cloud", () => {
    const localPrompt = getSystemPrompt({ backend: "threejs", provider: "ollama" })
    expect(localPrompt).toContain("Three.js")
    expect(localPrompt).toContain("in vec3 v_world_pos;")
    expect(localPrompt).toContain("in vec2 v_uv;")
    expect(localPrompt).toContain("in vec3 v_normal;")
    expect(localPrompt).not.toContain("in vec3 vNormal;")
    expect(localPrompt).toContain("uniform vec3 u_color;")
    expect(localPrompt).toContain("out vec4 fragColor;")

    const cloudPrompt = getSystemPrompt({ backend: "threejs", provider: "anthropic" })
    expect(cloudPrompt).toContain("Three.js")
    expect(cloudPrompt).toContain("Mesh Surface Shading")
    expect(cloudPrompt).toContain("Fresnel & Rim Lighting")
  })

  it("builds multi-turn agent system prompt teaching tool inspection, patch_shader, shaderNodes, and selective capture_viewport", () => {
    const prompt = getAgentSystemPrompt({
      backend: "webgpu",
      provider: "gemini",
      model: "gemini-2.5-flash",
      workspaceSummary: {
        activeBackend: "webgpu",
        activeEditorTab: "render",
        shaderLineCounts: { render: 48, vertex: 12, compute: 0 },
        nodeCount: 4,
        edgeCount: 3,
        activeErrors: ["Line 19: type mismatch f32 vs i32"],
        projectName: "Nebula Test",
        hasUnsavedChanges: true,
      },
    })

    expect(prompt).toContain("read_shader")
    expect(prompt).toContain("get_diagnostics")
    expect(prompt).toContain("get_graph")
    expect(prompt).toContain("list_uniforms")
    expect(prompt).toContain("patch_shader")
    expect(prompt).toContain("write_shader")
    expect(prompt).toContain("shader_principled_bsdf")
    expect(prompt).toContain("shader_noise")
    expect(prompt).toContain("capture_viewport")
    expect(prompt).toContain("Nebula Test")
    expect(prompt).toContain("render: 48")
    expect(prompt).toContain("Graph nodes: 4")
    expect(prompt).toContain("type mismatch f32 vs i32")
  })
})
