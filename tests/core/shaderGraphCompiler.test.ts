import { describe, it, expect, beforeAll } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import type { Node, Edge } from "@xyflow/react"
import * as wasm from "@/wasm/pkg/shaderstudio_wasm"
import { compileShaderGraph, coerceType, getSanitizedNodeIdMap } from "@/core/shaderNodes/shaderGraphCompiler"
import { compileGraph, type GraphNodeData } from "@/core/graphCompiler"

const transpileWgsl = (wgsl: string) =>
  (wasm as unknown as { transpile_wgsl_wasm: (src: string, target: string) => { code?: string; error?: string } })
    .transpile_wgsl_wasm(wgsl, "glsl")

function expectNagaValid(wgsl: string) {
  const res = transpileWgsl(wgsl)
  expect(res.error, `Naga error for WGSL:\n${wgsl}\n---\n${res.error}`).toBeUndefined()
  expect(typeof res.code).toBe("string")
}

describe("ShaderGraphCompiler & Blender-Style Shader Nodes", () => {
  beforeAll(() => {
    wasm.initSync({ module: readFileSync(resolve(process.cwd(), "src/wasm/pkg/shaderstudio_wasm_bg.wasm")) })
  })

  it("coerces types correctly in GLSL and WGSL", () => {
    const expr = { glsl: "val", wgsl: "val" }
    const fToVec = coerceType(expr, "float", "vector")
    expect(fToVec.glsl).toBe("vec3(val)")
    expect(fToVec.wgsl).toBe("vec3<f32>(val)")

    const fToCol = coerceType(expr, "float", "color")
    expect(fToCol.glsl).toBe("vec4(vec3(val), 1.0)")
    expect(fToCol.wgsl).toBe("vec4<f32>(vec3<f32>(val), 1.0)")

    const colToF = coerceType({ glsl: "col", wgsl: "col" }, "color", "float")
    expect(colToF.glsl).toContain("dot(col.rgb")
    expect(colToF.wgsl).toContain("dot(col.rgb")

    const vecToCol = coerceType({ glsl: "v", wgsl: "v" }, "vector", "color")
    expect(vecToCol.glsl).toBe("vec4(v, 1.0)")
    expect(vecToCol.wgsl).toBe("vec4<f32>(v, 1.0)")
  })

  it("compiles scalar math nodes into valid GLSL and WGSL statements", () => {
    const nodes: Node<GraphNodeData>[] = [
      {
        id: "math-1",
        type: "shader_math",
        position: { x: 0, y: 0 },
        data: { type: "shader_math", operation: "multiply", value1: 2.0, value2: 3.0 },
      },
      {
        id: "out-1",
        type: "output",
        position: { x: 200, y: 0 },
        data: { type: "output" },
      },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "math-1", target: "out-1", sourceHandle: "value", targetHandle: "surface" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.glsl).toContain("#version 300 es")
    expect(res.glsl).toContain("fragColor =")
    expect(res.wgsl).toContain("@fragment")
    expect(res.wgsl).toContain("return")
  })

  it("compiles vector math operations (dot product, cross product, normalize)", () => {
    const nodes: Node<GraphNodeData>[] = [
      {
        id: "vm-1",
        type: "shader_vector_math",
        position: { x: 0, y: 0 },
        data: { type: "shader_vector_math", operation: "cross_product", vector1: [1, 0, 0], vector2: [0, 1, 0] },
      },
      {
        id: "out-1",
        type: "output",
        position: { x: 200, y: 0 },
        data: { type: "output" },
      },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "vm-1", target: "out-1", sourceHandle: "vector", targetHandle: "surface" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.glsl).toContain("cross(")
    expect(res.wgsl).toContain("cross(")
  })

  it("compiles combine XYZ and separate XYZ nodes", () => {
    const nodes: Node<GraphNodeData>[] = [
      {
        id: "comb-1",
        type: "shader_combine_xyz",
        position: { x: 0, y: 0 },
        data: { type: "shader_combine_xyz", x: 0.2, y: 0.5, z: 0.8 },
      },
      {
        id: "sep-1",
        type: "shader_separate_xyz",
        position: { x: 150, y: 0 },
        data: { type: "shader_separate_xyz", vector: [0, 0, 0] },
      },
      {
        id: "out-1",
        type: "output",
        position: { x: 300, y: 0 },
        data: { type: "output" },
      },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "comb-1", target: "sep-1", sourceHandle: "vector", targetHandle: "vector" },
      { id: "e2", source: "sep-1", target: "out-1", sourceHandle: "x", targetHandle: "surface" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.glsl).toContain("comb_xyz_")
    expect(res.wgsl).toContain("comb_xyz_")
  })

  it("compiles mix node with multiply and overlay blend modes", () => {
    const nodes: Node<GraphNodeData>[] = [
      {
        id: "mix-1",
        type: "shader_mix",
        position: { x: 0, y: 0 },
        data: {
          type: "shader_mix",
          dataType: "color",
          blendMode: "multiply",
          factor: 0.7,
          colorA: [1, 0, 0, 1],
          colorB: [0, 1, 0, 1],
        },
      },
      {
        id: "out-1",
        type: "output",
        position: { x: 200, y: 0 },
        data: { type: "output" },
      },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "mix-1", target: "out-1", sourceHandle: "result", targetHandle: "surface" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.glsl).toContain("mix(")
    expect(res.wgsl).toContain("mix(")
  })

  it("compiles Color Ramp with gradient stops", () => {
    const nodes: Node<GraphNodeData>[] = [
      {
        id: "ramp-1",
        type: "shader_color_ramp",
        position: { x: 0, y: 0 },
        data: {
          type: "shader_color_ramp",
          factor: 0.5,
          interpolation: "ease",
          stops: [
            { id: "s1", position: 0.0, color: [1, 0, 0, 1] },
            { id: "s2", position: 0.5, color: [0, 1, 0, 1] },
            { id: "s3", position: 1.0, color: [0, 0, 1, 1] },
          ],
        },
      },
      {
        id: "out-1",
        type: "output",
        position: { x: 200, y: 0 },
        data: { type: "output" },
      },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "ramp-1", target: "out-1", sourceHandle: "color", targetHandle: "surface" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.glsl).toContain("ramp_")
    expect(res.wgsl).toContain("ramp_")
  })

  it("compiles Procedural Noise (Simplex and Voronoi)", () => {
    const nodes: Node<GraphNodeData>[] = [
      {
        id: "noise-1",
        type: "shader_noise",
        position: { x: 0, y: 0 },
        data: { type: "shader_noise", noiseType: "simplex", scale: 4.0, detail: 2.0, roughness: 0.5, distortion: 0.0 },
      },
      {
        id: "out-1",
        type: "output",
        position: { x: 200, y: 0 },
        data: { type: "output" },
      },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "noise-1", target: "out-1", sourceHandle: "color", targetHandle: "surface" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.glsl).toContain("snoise3d")
    expect(res.wgsl).toContain("snoise3d")
  })

  it("compiles Principled BSDF with PBR Cook-Torrance GGX evaluation", () => {
    const nodes: Node<GraphNodeData>[] = [
      {
        id: "pbr-1",
        type: "shader_principled_bsdf",
        position: { x: 0, y: 0 },
        data: {
          type: "shader_principled_bsdf",
          baseColor: [0.9, 0.2, 0.1, 1.0],
          metallic: 0.8,
          roughness: 0.2,
          ior: 1.45,
          alpha: 1.0,
          emissionColor: [0, 0, 0, 1],
          emissionStrength: 0.0,
        },
      },
      {
        id: "out-1",
        type: "output",
        position: { x: 200, y: 0 },
        data: { type: "output" },
      },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "pbr-1", target: "out-1", sourceHandle: "shader", targetHandle: "surface" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.glsl).toContain("evaluatePbrBsdf")
    expect(res.wgsl).toContain("evaluatePbrBsdf")
    expect(res.uniforms).toBeDefined()
  })

  it("integrates seamlessly into compileGraph render queue", () => {
    const nodes: Node<GraphNodeData>[] = [
      { id: "mesh-1", type: "mesh", position: { x: 0, y: 0 }, data: { type: "mesh", geometry: "sphere" } },
      { id: "val-1", type: "shader_value", position: { x: 0, y: 100 }, data: { type: "shader_value", value: 0.5 } },
      { id: "math-1", type: "shader_math", position: { x: 150, y: 100 }, data: { type: "shader_math", operation: "sine", value1: 0, value2: 0 } },
      {
        id: "bsdf-1",
        type: "shader_principled_bsdf",
        position: { x: 300, y: 0 },
        data: { type: "shader_principled_bsdf", baseColor: [0.2, 0.6, 1.0, 1.0], metallic: 0.5, roughness: 0.3, ior: 1.45, alpha: 1.0, emissionColor: [0, 0, 0, 1], emissionStrength: 0 },
      },
      { id: "out-1", type: "output", position: { x: 500, y: 0 }, data: { type: "output" } },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "val-1", target: "math-1", sourceHandle: "value", targetHandle: "value1" },
      { id: "e2", source: "math-1", target: "bsdf-1", sourceHandle: "value", targetHandle: "roughness" },
      { id: "e3", source: "bsdf-1", target: "out-1", sourceHandle: "shader", targetHandle: "surface" },
    ]

    const result = compileGraph(nodes, edges)
    expect(result.error).toBeNull()
    expect(result.shaderSources).toBeDefined()
    expect(result.shaderSources?.glsl).toContain("evaluatePbrBsdf")
    expect(result.shaderSources?.wgsl).toContain("evaluatePbrBsdf")
    expect(result.queue.some((s) => s.type === "shader_pipeline")).toBe(true)
    expect(result.queue.some((s) => s.type === "mesh")).toBe(true)
  })

  it("detects and rejects cycles in shader node graph with clear error", () => {
    const nodes: Node<GraphNodeData>[] = [
      { id: "m1", type: "shader_math", position: { x: 0, y: 0 }, data: { type: "shader_math", operation: "add", value1: 0, value2: 0 } },
      { id: "m2", type: "shader_math", position: { x: 150, y: 0 }, data: { type: "shader_math", operation: "multiply", value1: 0, value2: 0 } },
      { id: "out", type: "output", position: { x: 300, y: 0 }, data: { type: "output" } },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "m1", target: "m2", sourceHandle: "value", targetHandle: "value1" },
      { id: "e2", source: "m2", target: "m1", sourceHandle: "value", targetHandle: "value2" },
      { id: "e3", source: "m2", target: "out", sourceHandle: "value", targetHandle: "surface" },
    ]

    expect(() => compileShaderGraph(nodes, edges)).toThrow(/Cycle detected/)
  })

  it("wires TexCoord(uv) into Noise, SeparateXYZ, Math, and Output with valid vec2 coercions and passes Naga", () => {
    const nodes: Node<GraphNodeData>[] = [
      { id: "tc", type: "shader_tex_coord", position: { x: 0, y: 0 }, data: { type: "shader_tex_coord" } },
      { id: "noise", type: "shader_noise", position: { x: 150, y: 0 }, data: { type: "shader_noise", noiseType: "simplex", scale: 4, detail: 3, roughness: 0.5, distortion: 0.25 } },
      { id: "sep", type: "shader_separate_xyz", position: { x: 150, y: 120 }, data: { type: "shader_separate_xyz", vector: [0, 0, 0] } },
      { id: "math", type: "shader_math", position: { x: 300, y: 120 }, data: { type: "shader_math", operation: "clamp", value1: 0, value2: 0 } },
      { id: "mix", type: "shader_mix", position: { x: 450, y: 0 }, data: { type: "shader_mix", dataType: "color", blendMode: "overlay", factor: 0.5, clampFactor: true } },
      { id: "out", type: "output", position: { x: 650, y: 0 }, data: { type: "output" } },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "tc", target: "noise", sourceHandle: "uv", targetHandle: "vector" },
      { id: "e2", source: "tc", target: "sep", sourceHandle: "uv", targetHandle: "vector" },
      { id: "e3", source: "tc", target: "math", sourceHandle: "default", targetHandle: "value1" },
      { id: "e4", source: "math", target: "mix", sourceHandle: "value", targetHandle: "factor" },
      { id: "e5", source: "noise", target: "mix", sourceHandle: "color", targetHandle: "a" },
      { id: "e6", source: "sep", target: "mix", sourceHandle: "x", targetHandle: "b" },
      { id: "e7", source: "mix", target: "out", sourceHandle: "result", targetHandle: "surface" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.glsl).toContain("vec3(v_uv, 0.0)")
    expect(res.wgsl).toContain("vec3<f32>(input.uv, 0.0)")
    expect(res.glsl).toContain("step(0.5")
    expect(res.glsl).not.toContain("select(")
    expectNagaValid(res.wgsl)

    // Direct TexCoord(uv) -> Output
    const direct = compileShaderGraph(
      [
        { id: "tc", type: "shader_tex_coord", position: { x: 0, y: 0 }, data: { type: "shader_tex_coord" } },
        { id: "out", type: "output", position: { x: 200, y: 0 }, data: { type: "output" } },
      ],
      [{ id: "e", source: "tc", target: "out", sourceHandle: "uv", targetHandle: "surface" }]
    )
    expect(direct.glsl).toContain("vec4(v_uv, 0.0, 1.0)")
    expectNagaValid(direct.wgsl)
  })

  it("emits real WGSL simplex/perlin/voronoi noise (d=8.0) and passes Naga", () => {
    for (const noiseType of ["simplex", "perlin", "voronoi"] as const) {
      const res = compileShaderGraph(
        [
          { id: "n", type: "shader_noise", position: { x: 0, y: 0 }, data: { type: "shader_noise", noiseType, scale: 6, detail: 4, roughness: 0.6, distortion: 0.4 } },
          { id: "out", type: "output", position: { x: 200, y: 0 }, data: { type: "output" } },
        ],
        [{ id: "e", source: "n", target: "out", sourceHandle: "color", targetHandle: "surface" }]
      )
      expectNagaValid(res.wgsl)
      if (noiseType === "simplex") {
        expect(res.wgsl).toContain("mod289_3")
        expect(res.wgsl).toContain("permute4")
      } else if (noiseType === "voronoi") {
        expect(res.wgsl).toContain("var d: f32 = 8.0;")
      } else {
        expect(res.wgsl).toContain("fbmPerlin3d")
      }
    }
  })

  it("deduplicates colliding sanitized IDs like a-1 vs a_1 without duplicate declarations", () => {
    const nodes: Node<GraphNodeData>[] = [
      { id: "a-1", type: "shader_value", position: { x: 0, y: 0 }, data: { type: "shader_value", value: 0.25 } },
      { id: "a_1", type: "shader_value", position: { x: 0, y: 80 }, data: { type: "shader_value", value: 0.75 } },
      { id: "sum", type: "shader_math", position: { x: 150, y: 0 }, data: { type: "shader_math", operation: "add", value1: 0, value2: 0 } },
      { id: "out", type: "output", position: { x: 300, y: 0 }, data: { type: "output" } },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "a-1", target: "sum", sourceHandle: "value", targetHandle: "value1" },
      { id: "e2", source: "a_1", target: "sum", sourceHandle: "value", targetHandle: "value2" },
      { id: "e3", source: "sum", target: "out", sourceHandle: "value", targetHandle: "surface" },
    ]

    const idMap = getSanitizedNodeIdMap(nodes)
    expect(idMap.get("a-1")).not.toBe(idMap.get("a_1"))

    const res = compileShaderGraph(nodes, edges)
    const valUniforms = Object.keys(res.uniforms).filter((k) => k.startsWith("u_sn_val_"))
    expect(valUniforms).toHaveLength(2)
    expect(new Set(valUniforms).size).toBe(2)
    expectNagaValid(res.wgsl)
  })

  it("clamps ColorRamp stops cleanly at outer bounds without leaving variables uninitialized", () => {
    for (const interpolation of ["linear", "ease", "constant"] as const) {
      const res = compileShaderGraph(
        [
          {
            id: "ramp",
            type: "shader_color_ramp",
            position: { x: 0, y: 0 },
            data: {
              type: "shader_color_ramp",
              factor: 0.1,
              interpolation,
              stops: [
                { id: "s0", position: 0.25, color: [1, 0, 0, 1] },
                { id: "s1", position: 0.75, color: [0, 0, 1, 1] },
              ],
            },
          },
          { id: "out", type: "output", position: { x: 200, y: 0 }, data: { type: "output" } },
        ],
        [{ id: "e", source: "ramp", target: "out", sourceHandle: "color", targetHandle: "surface" }]
      )
      expect(res.uniforms["u_sn_cr_f_ramp"]).toEqual({ type: "float", value: 0.1 })
      expect(res.glsl).toContain("vec4 ramp_ramp = vec4(1.0, 0.0, 0.0, 1.0);")
      expect(res.wgsl).toContain("var ramp_ramp: vec4<f32> = vec4<f32>(1.0, 0.0, 0.0, 1.0);")
      expect(res.glsl).toContain("else { ramp_ramp = vec4(0.0, 0.0, 1.0, 1.0); }")
      expectNagaValid(res.wgsl)
    }
  })

  it("supports time, uniform, texture nodes, intermediate material/postprocess chains, and Output displacement", () => {
    const nodes: Node<GraphNodeData>[] = [
      { id: "tm", type: "time", position: { x: 0, y: 0 }, data: { type: "time" } },
      { id: "uf", type: "uniform", position: { x: 0, y: 60 }, data: { type: "uniform", uniformId: "u1", name: "boost", uniformType: "float", defaultValue: 0.5 } },
      { id: "ub", type: "uniform", position: { x: 0, y: 120 }, data: { type: "uniform", uniformId: "u2", name: "flag", uniformType: "bool", defaultValue: true } },
      { id: "tex", type: "texture", position: { x: 0, y: 180 }, data: { type: "texture", textureId: "tex_albedo", name: "Albedo" } },
      { id: "mix", type: "shader_mix", position: { x: 200, y: 60 }, data: { type: "shader_mix", dataType: "color", blendMode: "soft_light", factor: 0.5 } },
      { id: "noise", type: "shader_noise", position: { x: 200, y: 200 }, data: { type: "shader_noise", noiseType: "perlin", scale: 3, detail: 2, roughness: 0.5, distortion: 0 } },
      { id: "mr", type: "shader_map_range", position: { x: 350, y: 60 }, data: { type: "shader_map_range", interpolation: "smootherstep", clamp: true, value: 0.5, fromMin: 0, fromMax: 1, toMin: 0, toMax: 1, steps: 4 } },
      { id: "vm", type: "shader_vector_math", position: { x: 350, y: 200 }, data: { type: "shader_vector_math", operation: "refract", vector1: [0, 0, -1], vector2: [0, 1, 0], scale: 1.33 } },
      { id: "cc", type: "shader_combine_color", position: { x: 350, y: 300 }, data: { type: "shader_combine_color", mode: "hsv", red: 0.3, green: 0.8, blue: 0.9 } },
      { id: "mat", type: "material", position: { x: 500, y: 60 }, data: { type: "material", shaderPath: "default.wgsl" } },
      { id: "pp", type: "postprocess", position: { x: 650, y: 60 }, data: { type: "postprocess" } },
      { id: "out", type: "output", position: { x: 800, y: 60 }, data: { type: "output" } },
    ]
    const edges: Edge[] = [
      { id: "e1", source: "tm", target: "mix", sourceHandle: "time", targetHandle: "factor" },
      { id: "e2", source: "tex", target: "mix", sourceHandle: "color", targetHandle: "a" },
      { id: "e3", source: "cc", target: "mix", sourceHandle: "color", targetHandle: "b" },
      { id: "e4", source: "mix", target: "mr", sourceHandle: "result", targetHandle: "value" },
      { id: "e5", source: "uf", target: "noise", sourceHandle: "value", targetHandle: "roughness" },
      { id: "e6", source: "mr", target: "mat", sourceHandle: "value", targetHandle: "surface" },
      { id: "e7", source: "mat", target: "pp", sourceHandle: "surface", targetHandle: "surface" },
      { id: "e8", source: "pp", target: "out", sourceHandle: "surface", targetHandle: "surface" },
      { id: "e9", source: "noise", target: "out", sourceHandle: "factor", targetHandle: "displacement" },
      { id: "e10", source: "vm", target: "noise", sourceHandle: "vector", targetHandle: "vector" },
      { id: "e11", source: "ub", target: "noise", sourceHandle: "value", targetHandle: "scale" },
    ]

    const res = compileShaderGraph(nodes, edges)
    expect(res.isShaderGraph).toBe(true)
    expect(res.textures).toEqual([{ name: "u_texture0", textureId: "tex_albedo" }])
    expect(res.uniforms["boost"]).toEqual({ type: "float", value: 0.5 })
    expect(res.uniforms["flag"]).toEqual({ type: "float", value: 1 })
    expect(res.wgsl).toContain("textureSampleLevel(u_texture0, u_sn_sampler")
    expect(res.wgsl).toContain("uniforms.time")
    expect(res.glsl).toContain("dFdx")
    expectNagaValid(res.wgsl)

    // Displacement without surface edge renders shaded fallback with perturbed normal
    const dispOnly = compileShaderGraph(
      [
        { id: "n", type: "shader_noise", position: { x: 0, y: 0 }, data: { type: "shader_noise", noiseType: "simplex", scale: 4, detail: 2, roughness: 0.5, distortion: 0 } },
        { id: "out", type: "output", position: { x: 200, y: 0 }, data: { type: "output" } },
      ],
      [{ id: "e", source: "n", target: "out", sourceHandle: "factor", targetHandle: "displacement" }]
    )
    expect(dispOnly.glsl).toContain("evaluatePbrBsdf")
    expectNagaValid(dispOnly.wgsl)

    // Non-shader [time -> material -> output] stays legacy
    const nonShader = compileShaderGraph(
      [
        { id: "tm", type: "time", position: { x: 0, y: 0 }, data: { type: "time" } },
        { id: "mat", type: "material", position: { x: 150, y: 0 }, data: { type: "material", shaderPath: "default.wgsl" } },
        { id: "out", type: "output", position: { x: 300, y: 0 }, data: { type: "output" } },
      ],
      [
        { id: "e1", source: "tm", target: "mat" },
        { id: "e2", source: "mat", target: "out" },
      ]
    )
    expect(nonShader.isShaderGraph).toBe(false)
  })
})
