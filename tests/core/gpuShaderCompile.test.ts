import { describe, it, expect, beforeAll } from "vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import type { Node, Edge } from "@xyflow/react"
import * as wasm from "@/wasm/pkg/shaderstudio_wasm"
import { SHADER_TEMPLATES } from "@/core/templates"
import templatesJson from "@/core/templatesData.json"
import { compileGraph, type GraphNodeData } from "@/core/graphCompiler"
import { compileShaderGraph } from "@/core/shaderNodes/shaderGraphCompiler"
import type {
  MathOperation,
  VectorMathOperation,
  MixBlendMode,
  MixDataType,
  MapRangeInterpolation,
  ColorRampInterpolation,
  NoiseType,
} from "@/core/shaderNodes/shaderNodeTypes"
import { compileSdfToGlsl, compileSdfToWgsl, SDF_VERT_GLSL, type SdfTreeNode } from "@/core/sdf/sdfCompiler"
import { DEFAULT_PRIMITIVE_PARAMS, type SdfPrimitiveType } from "@/core/sdf/sdfPrimitives"
import { DEFAULT_OPERATOR_PARAMS, type SdfOperatorType } from "@/core/sdf/sdfOperators"
import {
  validateMathExpression,
  compileMathExpressionToGlsl,
  compileMathExpressionToWgsl,
} from "@/core/mathExpressionValidator"
import { compileNodePreview } from "@/core/nodePreviewCompiler"

type NagaTarget = "glsl" | "hlsl"
type NagaStage = "vertex" | "fragment" | "compute"
type NagaRawResult = { code?: string; error?: string; line?: number } | Map<string, unknown>

const transpileWgslWasm = (
  wasm as unknown as {
    transpile_wgsl_wasm: (source: string, target: string, stage?: string | null) => NagaRawResult
  }
).transpile_wgsl_wasm

function normalizeNagaResult(res: NagaRawResult): { code?: string; error?: string; line?: number } {
  if (res instanceof Map) {
    return {
      code: res.get("code") as string | undefined,
      error: res.get("error") as string | undefined,
      line: res.get("line") as number | undefined,
    }
  }
  return res ?? {}
}

function assertNagaValid(
  wgsl: string,
  target: NagaTarget,
  stage: NagaStage | null = null,
  label = "WGSL shader"
): string {
  const raw = transpileWgslWasm(wgsl, target, stage)
  const res = normalizeNagaResult(raw)
  const lineSuffix = res.line !== undefined ? ` (line ${res.line})` : ""
  expect(res.error, `${label} failed Naga (${target}${stage ? `:${stage}` : ""})${lineSuffix}: ${res.error}\n--- WGSL ---\n${wgsl}`).toBeUndefined()
  expect(typeof res.code, `${label} did not return transpiled code`).toBe("string")
  expect((res.code ?? "").trim().length, `${label} returned empty transpiled code`).toBeGreaterThan(0)
  return res.code!
}

function stripGlslComments(glsl: string): string {
  return glsl.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")
}

function assertGlslEs300Valid(
  glsl: string,
  label: string,
  options: { isFragment?: boolean; requireFragColorDecl?: boolean; requireFragColorWrite?: boolean } = {}
): void {
  const isFragment = options.isFragment ?? true
  const requireFragColorDecl = options.requireFragColorDecl ?? isFragment
  const requireFragColorWrite = options.requireFragColorWrite ?? requireFragColorDecl

  expect(glsl.startsWith("#version 300 es"), `${label}: must start with #version 300 es`).toBe(true)
  expect(glsl, `${label}: must contain void main`).toMatch(/\bvoid\s+main\s*\(\s*\)/)
  expect(glsl, `${label}: must not use deprecated gl_FragColor`).not.toMatch(/\bgl_FragColor\b/)
  expect(glsl, `${label}: must not use deprecated texture2D`).not.toMatch(/\btexture2D\b/)
  expect(glsl, `${label}: must not use GLSL 1.00 varying/attribute`).not.toMatch(/^\s*(?:varying|attribute)\b/m)

  // No leaked WGSL syntax
  expect(glsl, `${label}: leaked WGSL generic vector type`).not.toMatch(/\bvec[234]<f32>/)
  expect(glsl, `${label}: leaked WGSL matrix type`).not.toMatch(/\bmat4x4<f32>/)
  expect(glsl, `${label}: leaked WGSL dpdx/dpdy`).not.toMatch(/\b(?:dpdx|dpdy|inverseSqrt|atan2|select)\s*\(/)

  if (isFragment) {
    expect(glsl, `${label}: fragment shader must declare precision highp float`).toMatch(/^\s*precision\s+highp\s+float\s*;/m)
    if (requireFragColorDecl) {
      expect(glsl, `${label}: fragment shader must declare a vec4 output`).toMatch(/\bout\s+vec4\s+\w+\s*;/)
    }
    if (requireFragColorWrite) {
      expect(glsl, `${label}: fragment shader must write fragColor`).toMatch(/\bfragColor\s*=/)
    }
  }

  const stripped = stripGlslComments(glsl)
  const openBraces = (stripped.match(/\{/g) ?? []).length
  const closeBraces = (stripped.match(/\}/g) ?? []).length
  const openParens = (stripped.match(/\(/g) ?? []).length
  const closeParens = (stripped.match(/\)/g) ?? []).length
  expect(openBraces, `${label}: unbalanced curly braces`).toBe(closeBraces)
  expect(openParens, `${label}: unbalanced parentheses`).toBe(closeParens)
}

function walkFilesByExtension(dir: string, exts: string[]): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFilesByExtension(full, exts))
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full)
    }
  }
  return out.sort()
}

beforeAll(() => {
  wasm.initSync({
    module: readFileSync(resolve(process.cwd(), "src/wasm/pkg/shaderstudio_wasm_bg.wasm")),
  })
})

describe("GPU Shader Compile Validation Suite", () => {
  describe("1. SHADER_TEMPLATES & templatesData.json", () => {
    it("validates every template with WGSL compiles cleanly via Naga to GLSL (vertex & fragment) and HLSL", () => {
      expect(SHADER_TEMPLATES.length).toBeGreaterThanOrEqual(10)

      for (const tmpl of SHADER_TEMPLATES) {
        if (!tmpl.wgsl.trim()) continue
        const glslFrag = assertNagaValid(tmpl.wgsl, "glsl", "fragment", `template:${tmpl.id}`)
        expect(glslFrag.startsWith("#version 300 es")).toBe(true)
        assertNagaValid(tmpl.wgsl, "glsl", "vertex", `template:${tmpl.id}`)
        assertNagaValid(tmpl.wgsl, "hlsl", null, `template:${tmpl.id}`)
      }
    })

    it("validates raw templatesData.json WGSL sources and all GLSL ES 3.00 template invariants", () => {
      const rawTemplates = templatesJson as Array<{
        id: string
        wgsl?: string | string[]
        glsl?: string | string[]
        shaderSource?: string | string[]
      }>
      expect(rawTemplates.length).toBe(SHADER_TEMPLATES.length)

      for (const raw of rawTemplates) {
        const rawWgsl = Array.isArray(raw.wgsl) ? raw.wgsl.join("\n") : (raw.wgsl ?? "")
        if (rawWgsl.trim()) {
          assertNagaValid(rawWgsl, "glsl", "fragment", `rawTemplate:${raw.id}`)
          assertNagaValid(rawWgsl, "glsl", "vertex", `rawTemplate:${raw.id}`)
          assertNagaValid(rawWgsl, "hlsl", null, `rawTemplate:${raw.id}`)
        }
      }

      for (const tmpl of SHADER_TEMPLATES) {
        assertGlslEs300Valid(tmpl.glsl, `template:${tmpl.id}`)
      }
    })
  })

  describe("2. compileShaderGraph (Blender-style Shader Nodes)", () => {
    const outNode = (id = "out"): Node<GraphNodeData> => ({
      id,
      type: "output",
      position: { x: 400, y: 0 },
      data: { type: "output" },
    })

    const assertShaderGraphValid = (nodes: Node<GraphNodeData>[], edges: Edge[], label: string) => {
      const res = compileShaderGraph(nodes, edges)
      expect(res.isShaderGraph, `${label}: expected isShaderGraph=true`).toBe(true)
      assertGlslEs300Valid(res.glsl, `${label} [GLSL]`)
      assertNagaValid(res.wgsl, "glsl", "fragment", `${label} [WGSL->GLSL frag]`)
      assertNagaValid(res.wgsl, "glsl", "vertex", `${label} [WGSL->GLSL vert]`)
      assertNagaValid(res.wgsl, "hlsl", null, `${label} [WGSL->HLSL]`)
      return res
    }

    it("compiles all 26 shader_math operations (clamped and unclamped) to valid WGSL and GLSL ES 3.00", () => {
      const ops: MathOperation[] = [
        "add", "subtract", "multiply", "divide", "power", "logarithm",
        "sqrt", "inverse_sqrt", "absolute", "exponent", "minimum", "maximum",
        "less_than", "greater_than", "sign", "floor", "ceil", "truncate",
        "fraction", "modulo", "sine", "cosine", "tangent", "clamp",
        "smooth_min", "smooth_max",
      ]

      for (const operation of ops) {
        for (const clamp of [false, true]) {
          assertShaderGraphValid(
            [
              {
                id: "m",
                type: "shader_math",
                position: { x: 0, y: 0 },
                data: { type: "shader_math", operation, value1: 0.75, value2: 0.35, clamp },
              },
              outNode(),
            ],
            [{ id: "e1", source: "m", target: "out", sourceHandle: "value", targetHandle: "surface" }],
            `shader_math:${operation}:clamp=${clamp}`
          )
        }
      }
    })

    it("compiles all 21 shader_vector_math operations to valid WGSL and GLSL ES 3.00", () => {
      const vectorOps: VectorMathOperation[] = [
        "add", "subtract", "multiply", "divide", "cross_product",
        "scale", "normalize", "absolute", "minimum", "maximum",
        "floor", "ceil", "fraction", "modulo", "sine", "cosine",
        "reflect", "refract",
      ]
      const scalarOps: VectorMathOperation[] = ["dot_product", "distance", "length"]

      for (const operation of vectorOps) {
        assertShaderGraphValid(
          [
            {
              id: "vm",
              type: "shader_vector_math",
              position: { x: 0, y: 0 },
              data: {
                type: "shader_vector_math",
                operation,
                vector1: [0.4, 0.7, -0.2],
                vector2: [0.1, 1.0, 0.3],
                scale: 1.33,
              },
            },
            outNode(),
          ],
          [{ id: "e1", source: "vm", target: "out", sourceHandle: "vector", targetHandle: "surface" }],
          `shader_vector_math:${operation}`
        )
      }

      for (const operation of scalarOps) {
        assertShaderGraphValid(
          [
            {
              id: "vm",
              type: "shader_vector_math",
              position: { x: 0, y: 0 },
              data: {
                type: "shader_vector_math",
                operation,
                vector1: [0.4, 0.7, -0.2],
                vector2: [0.1, 1.0, 0.3],
                scale: 1.0,
              },
            },
            outNode(),
          ],
          [{ id: "e1", source: "vm", target: "out", sourceHandle: "value", targetHandle: "surface" }],
          `shader_vector_math:${operation}`
        )
      }
    })

    it("compiles shader_mix across all dataTypes and all 13 blend modes including overlay", () => {
      const dataTypes: MixDataType[] = ["float", "vector", "color"]
      for (const dataType of dataTypes) {
        assertShaderGraphValid(
          [
            {
              id: "mix",
              type: "shader_mix",
              position: { x: 0, y: 0 },
              data: {
                type: "shader_mix",
                dataType,
                blendMode: "mix",
                factor: 0.5,
                clampFactor: true,
                floatA: 0.2,
                floatB: 0.8,
                vectorA: [0.1, 0.2, 0.3],
                vectorB: [0.9, 0.7, 0.4],
                colorA: [0.2, 0.4, 0.8, 1.0],
                colorB: [0.9, 0.3, 0.1, 1.0],
              },
            },
            outNode(),
          ],
          [{ id: "e1", source: "mix", target: "out", sourceHandle: "result", targetHandle: "surface" }],
          `shader_mix:dataType=${dataType}`
        )
      }

      const blendModes: MixBlendMode[] = [
        "mix", "darken", "multiply", "lighten", "screen", "color_dodge",
        "add", "overlay", "soft_light", "linear_light", "difference", "subtract", "divide",
      ]
      for (const blendMode of blendModes) {
        for (const clampFactor of [false, true]) {
          assertShaderGraphValid(
            [
              {
                id: "mix",
                type: "shader_mix",
                position: { x: 0, y: 0 },
                data: {
                  type: "shader_mix",
                  dataType: "color",
                  blendMode,
                  factor: 0.65,
                  clampFactor,
                  colorA: [0.25, 0.55, 0.75, 1.0],
                  colorB: [0.85, 0.4, 0.2, 1.0],
                },
              },
              outNode(),
            ],
            [{ id: "e1", source: "mix", target: "out", sourceHandle: "result", targetHandle: "surface" }],
            `shader_mix:blend=${blendMode}:clamp=${clampFactor}`
          )
        }
      }
    })

    it("compiles shader_map_range, shader_color_ramp, shader_noise, combine/separate XYZ & Color, and tex_coord", () => {
      const mapInterps: MapRangeInterpolation[] = ["linear", "stepped", "smoothstep", "smootherstep"]
      for (const interpolation of mapInterps) {
        for (const clamp of [false, true]) {
          assertShaderGraphValid(
            [
              {
                id: "mr",
                type: "shader_map_range",
                position: { x: 0, y: 0 },
                data: {
                  type: "shader_map_range",
                  interpolation,
                  clamp,
                  value: 0.4,
                  fromMin: 0.0,
                  fromMax: 1.0,
                  toMin: 0.1,
                  toMax: 0.9,
                  steps: 5,
                },
              },
              outNode(),
            ],
            [{ id: "e1", source: "mr", target: "out", sourceHandle: "value", targetHandle: "surface" }],
            `shader_map_range:${interpolation}:clamp=${clamp}`
          )
        }
      }

      const rampInterps: ColorRampInterpolation[] = ["linear", "ease", "constant"]
      for (const interpolation of rampInterps) {
        for (const handle of ["color", "alpha"] as const) {
          assertShaderGraphValid(
            [
              {
                id: "cr",
                type: "shader_color_ramp",
                position: { x: 0, y: 0 },
                data: {
                  type: "shader_color_ramp",
                  factor: 0.5,
                  interpolation,
                  stops: [
                    { id: "s0", position: 0.1, color: [1, 0, 0, 0.5] },
                    { id: "s1", position: 0.5, color: [0, 1, 0, 0.8] },
                    { id: "s2", position: 0.9, color: [0, 0, 1, 1.0] },
                  ],
                },
              },
              outNode(),
            ],
            [{ id: "e1", source: "cr", target: "out", sourceHandle: handle, targetHandle: "surface" }],
            `shader_color_ramp:${interpolation}:${handle}`
          )
        }
      }

      // Single-stop ColorRamp edge case
      assertShaderGraphValid(
        [
          {
            id: "cr1",
            type: "shader_color_ramp",
            position: { x: 0, y: 0 },
            data: {
              type: "shader_color_ramp",
              factor: 0.5,
              interpolation: "linear",
              stops: [{ id: "only", position: 0.5, color: [0.3, 0.6, 0.9, 1.0] }],
            },
          },
          outNode(),
        ],
        [{ id: "e1", source: "cr1", target: "out", sourceHandle: "color", targetHandle: "surface" }],
        "shader_color_ramp:single_stop"
      )

      const noiseTypes: NoiseType[] = ["perlin", "simplex", "voronoi"]
      for (const noiseType of noiseTypes) {
        for (const handle of ["color", "factor"] as const) {
          assertShaderGraphValid(
            [
              { id: "tc", type: "shader_tex_coord", position: { x: 0, y: 0 }, data: { type: "shader_tex_coord" } },
              {
                id: "nz",
                type: "shader_noise",
                position: { x: 180, y: 0 },
                data: { type: "shader_noise", noiseType, scale: 5.0, detail: 3.0, roughness: 0.5, distortion: 0.3 },
              },
              outNode(),
            ],
            [
              { id: "e1", source: "tc", target: "nz", sourceHandle: "world_pos", targetHandle: "vector" },
              { id: "e2", source: "nz", target: "out", sourceHandle: handle, targetHandle: "surface" },
            ],
            `shader_noise:${noiseType}:${handle}`
          )
        }
      }

      for (const mode of ["rgb", "hsv"] as const) {
        assertShaderGraphValid(
          [
            { id: "sc", type: "shader_separate_color", position: { x: 0, y: 0 }, data: { type: "shader_separate_color", mode, color: [0.2, 0.6, 0.9, 1.0] } },
            { id: "cc", type: "shader_combine_color", position: { x: 180, y: 0 }, data: { type: "shader_combine_color", mode, red: 0, green: 0, blue: 0 } },
            outNode(),
          ],
          [
            { id: "e1", source: "sc", target: "cc", sourceHandle: "red", targetHandle: "red" },
            { id: "e2", source: "sc", target: "cc", sourceHandle: "green", targetHandle: "green" },
            { id: "e3", source: "sc", target: "cc", sourceHandle: "blue", targetHandle: "blue" },
            { id: "e4", source: "cc", target: "out", sourceHandle: "color", targetHandle: "surface" },
          ],
          `shader_color_split_combine:${mode}`
        )
      }

      for (const tcHandle of ["uv", "normal", "world_pos"] as const) {
        assertShaderGraphValid(
          [
            { id: "tc", type: "shader_tex_coord", position: { x: 0, y: 0 }, data: { type: "shader_tex_coord" } },
            { id: "sep", type: "shader_separate_xyz", position: { x: 150, y: 0 }, data: { type: "shader_separate_xyz", vector: [0, 0, 0] } },
            { id: "comb", type: "shader_combine_xyz", position: { x: 300, y: 0 }, data: { type: "shader_combine_xyz", x: 0, y: 0, z: 0 } },
            outNode(),
          ],
          [
            { id: "e1", source: "tc", target: "sep", sourceHandle: tcHandle, targetHandle: "vector" },
            { id: "e2", source: "sep", target: "comb", sourceHandle: "x", targetHandle: "x" },
            { id: "e3", source: "sep", target: "comb", sourceHandle: "y", targetHandle: "y" },
            { id: "e4", source: "sep", target: "comb", sourceHandle: "z", targetHandle: "z" },
            { id: "e5", source: "comb", target: "out", sourceHandle: "vector", targetHandle: "surface" },
          ],
          `shader_tex_coord:${tcHandle}->sep->comb`
        )
      }
    })

    it("compiles complete shader_* + time + uniform + texture + Principled BSDF + material/postprocess chains", () => {
      const nodes: Node<GraphNodeData>[] = [
        { id: "mesh", type: "mesh", position: { x: 0, y: 0 }, data: { type: "mesh", geometry: "torus_knot" } },
        { id: "tm", type: "time", position: { x: 0, y: 60 }, data: { type: "time" } },
        { id: "uf", type: "uniform", position: { x: 0, y: 120 }, data: { type: "uniform", uniformId: "u1", name: "rough_val", uniformType: "float", defaultValue: 0.35 } },
        { id: "ub", type: "uniform", position: { x: 0, y: 180 }, data: { type: "uniform", uniformId: "u2", name: "enable_fx", uniformType: "bool", defaultValue: true } },
        { id: "uv2", type: "uniform", position: { x: 0, y: 240 }, data: { type: "uniform", uniformId: "u3", name: "uv_shift", uniformType: "vec2", defaultValue: [0.1, 0.2] } },
        { id: "uv3", type: "uniform", position: { x: 0, y: 300 }, data: { type: "uniform", uniformId: "u4", name: "dir_vec", uniformType: "vec3", defaultValue: [0, 1, 0] } },
        { id: "ucol", type: "uniform", position: { x: 0, y: 360 }, data: { type: "uniform", uniformId: "u5", name: "tint_rgb", uniformType: "color", defaultValue: [0.9, 0.3, 0.2] } },
        { id: "uv4", type: "uniform", position: { x: 0, y: 420 }, data: { type: "uniform", uniformId: "u6", name: "tint_rgba", uniformType: "vec4", defaultValue: [0.1, 0.5, 0.9, 1.0] } },
        { id: "tex_set", type: "texture", position: { x: 180, y: 0 }, data: { type: "texture", textureId: "albedo_map", name: "Albedo" } },
        { id: "tex_empty", type: "texture", position: { x: 180, y: 80 }, data: { type: "texture", textureId: null, name: "EmptyTex" } },
        { id: "tc", type: "shader_tex_coord", position: { x: 180, y: 160 }, data: { type: "shader_tex_coord" } },
        { id: "val", type: "shader_value", position: { x: 180, y: 240 }, data: { type: "shader_value", value: 0.7 } },
        { id: "col", type: "shader_color", position: { x: 180, y: 320 }, data: { type: "shader_color", color: [0.2, 0.8, 0.6, 1.0] } },
        { id: "nz", type: "shader_noise", position: { x: 360, y: 160 }, data: { type: "shader_noise", noiseType: "simplex", scale: 4, detail: 3, roughness: 0.5, distortion: 0.2 } },
        {
          id: "cr",
          type: "shader_color_ramp",
          position: { x: 540, y: 160 },
          data: {
            type: "shader_color_ramp",
            factor: 0.5,
            interpolation: "ease",
            stops: [
              { id: "s0", position: 0.0, color: [0.1, 0.1, 0.3, 1.0] },
              { id: "s1", position: 1.0, color: [1.0, 0.7, 0.3, 1.0] },
            ],
          },
        },
        {
          id: "mix",
          type: "shader_mix",
          position: { x: 720, y: 160 },
          data: { type: "shader_mix", dataType: "color", blendMode: "overlay", factor: 0.5, clampFactor: true },
        },
        {
          id: "bsdf",
          type: "shader_principled_bsdf",
          position: { x: 920, y: 160 },
          data: {
            type: "shader_principled_bsdf",
            baseColor: [0.8, 0.8, 0.8, 1.0],
            metallic: 0.6,
            roughness: 0.3,
            ior: 1.5,
            alpha: 1.0,
            emissionColor: [0.1, 0.2, 0.4, 1.0],
            emissionStrength: 0.2,
          },
        },
        { id: "mat", type: "material", position: { x: 1120, y: 160 }, data: { type: "material", shaderPath: "default.wgsl" } },
        { id: "pp", type: "postprocess", position: { x: 1300, y: 160 }, data: { type: "postprocess", passType: "bloom" } },
        outNode("out"),
      ]

      const edges: Edge[] = [
        { id: "e_uv", source: "uv2", target: "tex_set", sourceHandle: "value", targetHandle: "uv" },
        { id: "e_tc_nz", source: "tc", target: "nz", sourceHandle: "uv", targetHandle: "vector" },
        { id: "e_tm_nz", source: "tm", target: "nz", sourceHandle: "time", targetHandle: "distortion" },
        { id: "e_ub_nz", source: "ub", target: "nz", sourceHandle: "value", targetHandle: "scale" },
        { id: "e_nz_cr", source: "nz", target: "cr", sourceHandle: "factor", targetHandle: "factor" },
        { id: "e_tex_mix", source: "tex_set", target: "mix", sourceHandle: "color", targetHandle: "a" },
        { id: "e_cr_mix", source: "cr", target: "mix", sourceHandle: "color", targetHandle: "b" },
        { id: "e_val_mix", source: "val", target: "mix", sourceHandle: "value", targetHandle: "factor" },
        { id: "e_mix_bsdf", source: "mix", target: "bsdf", sourceHandle: "result", targetHandle: "base_color" },
        { id: "e_uf_bsdf", source: "uf", target: "bsdf", sourceHandle: "value", targetHandle: "roughness" },
        { id: "e_col_bsdf", source: "col", target: "bsdf", sourceHandle: "color", targetHandle: "emission_color" },
        { id: "e_uv4_bsdf", source: "uv4", target: "bsdf", sourceHandle: "value", targetHandle: "metallic" },
        { id: "e_ucol_bsdf", source: "ucol", target: "bsdf", sourceHandle: "value", targetHandle: "alpha" },
        { id: "e_uv3_bsdf", source: "uv3", target: "bsdf", sourceHandle: "value", targetHandle: "normal" },
        { id: "e_tex0_bsdf", source: "tex_empty", target: "bsdf", sourceHandle: "color", targetHandle: "emission_strength" },
        { id: "e_bsdf_mat", source: "bsdf", target: "mat", sourceHandle: "shader", targetHandle: "surface" },
        { id: "e_mat_pp", source: "mat", target: "pp", sourceHandle: "surface", targetHandle: "surface" },
        { id: "e_pp_out", source: "pp", target: "out", sourceHandle: "surface", targetHandle: "surface" },
        { id: "e_disp_out", source: "nz", target: "out", sourceHandle: "factor", targetHandle: "displacement" },
      ]

      const res = assertShaderGraphValid(nodes, edges, "full_shader_graph_chain")
      expect(res.textures).toEqual([{ name: "u_texture0", textureId: "albedo_map" }])

      // Also validate full compileGraph() pipeline wrapper
      const compiled = compileGraph(nodes, edges)
      expect(compiled.error).toBeNull()
      expect(compiled.shaderSources).toBeTruthy()
      assertGlslEs300Valid(compiled.shaderSources!.glsl, "compileGraph:full_chain [GLSL]")
      assertNagaValid(compiled.shaderSources!.wgsl, "glsl", "fragment", "compileGraph:full_chain [WGSL->GLSL]")
      assertNagaValid(compiled.shaderSources!.wgsl, "hlsl", null, "compileGraph:full_chain [WGSL->HLSL]")

      // Standalone Principled BSDF with all unconnected defaults
      assertShaderGraphValid(
        [
          {
            id: "bsdf_only",
            type: "shader_principled_bsdf",
            position: { x: 0, y: 0 },
            data: {
              type: "shader_principled_bsdf",
              baseColor: [0.85, 0.35, 0.25, 1.0],
              metallic: 0.2,
              roughness: 0.45,
              ior: 1.45,
              alpha: 1.0,
              emissionColor: [0, 0, 0, 1],
              emissionStrength: 0.0,
            },
          },
          outNode(),
        ],
        [{ id: "e_bsdf", source: "bsdf_only", target: "out", sourceHandle: "shader", targetHandle: "surface" }],
        "shader_principled_bsdf:standalone"
      )

      // Displacement-only Output fallback (perturbed normal PBR shading)
      assertShaderGraphValid(
        [
          {
            id: "disp_noise",
            type: "shader_noise",
            position: { x: 0, y: 0 },
            data: { type: "shader_noise", noiseType: "voronoi", scale: 6, detail: 2, roughness: 0.5, distortion: 0.2 },
          },
          outNode(),
        ],
        [{ id: "e_disp", source: "disp_noise", target: "out", sourceHandle: "factor", targetHandle: "displacement" }],
        "output_displacement_only"
      )

      // Material root without explicit Output node
      assertShaderGraphValid(
        [
          { id: "v", type: "shader_color", position: { x: 0, y: 0 }, data: { type: "shader_color", color: [0.5, 0.2, 0.8, 1.0] } },
          { id: "mat_root", type: "material", position: { x: 200, y: 0 }, data: { type: "material", shaderPath: "default.wgsl" } },
        ],
        [{ id: "e_mat", source: "v", target: "mat_root", sourceHandle: "color", targetHandle: "surface" }],
        "material_as_root"
      )
    })
  })

  describe("3. SDF Compiler (compileSdfToWgsl & compileSdfToGlsl)", () => {
    const assertSdfValid = (tree: SdfTreeNode, label: string, options?: Parameters<typeof compileSdfToWgsl>[1]) => {
      const wgsl = compileSdfToWgsl(tree, options)
      const glsl = compileSdfToGlsl(tree, options)
      assertGlslEs300Valid(glsl, `${label} [GLSL]`)
      assertNagaValid(wgsl, "glsl", "fragment", `${label} [WGSL->GLSL frag]`)
      assertNagaValid(wgsl, "glsl", "vertex", `${label} [WGSL->GLSL vert]`)
      assertNagaValid(wgsl, "hlsl", null, `${label} [WGSL->HLSL]`)
    }

    it("compiles SDF_VERT_GLSL as valid GLSL ES 3.00 vertex shader", () => {
      assertGlslEs300Valid(SDF_VERT_GLSL, "SDF_VERT_GLSL", { isFragment: false })
    })

    it("validates all 6 SDF primitives pass Naga and GLSL ES 3.00 checks", () => {
      const primitives: SdfPrimitiveType[] = ["sphere", "box", "torus", "cylinder", "capsule", "plane"]
      for (const prim of primitives) {
        const tree: SdfTreeNode = {
          kind: "primitive",
          id: `prim_${prim}`,
          type: prim,
          params: DEFAULT_PRIMITIVE_PARAMS[prim],
        }
        assertSdfValid(tree, `sdf_primitive:${prim}`)
      }
    })

    it("validates all 8 SDF operators pass Naga and GLSL ES 3.00 checks", () => {
      const operators: SdfOperatorType[] = [
        "union",
        "smooth_union",
        "subtraction",
        "intersection",
        "smooth_subtraction",
        "smooth_intersection",
        "repetition",
        "twist",
      ]

      for (const op of operators) {
        const children: SdfTreeNode[] =
          op === "repetition" || op === "twist"
            ? [{ kind: "primitive", id: "c1", type: "box", params: DEFAULT_PRIMITIVE_PARAMS.box }]
            : [
                { kind: "primitive", id: "c1", type: "sphere", params: DEFAULT_PRIMITIVE_PARAMS.sphere },
                { kind: "primitive", id: "c2", type: "torus", params: DEFAULT_PRIMITIVE_PARAMS.torus },
              ]
        const tree: SdfTreeNode = {
          kind: "operator",
          id: `op_${op}`,
          type: op,
          params: DEFAULT_OPERATOR_PARAMS[op],
          children,
        }
        assertSdfValid(tree, `sdf_operator:${op}`)
      }
    })

    it("validates a nested tree combining all primitives, operators, and option toggles", () => {
      const fullTree: SdfTreeNode = {
        kind: "operator",
        id: "twist_root",
        type: "twist",
        params: DEFAULT_OPERATOR_PARAMS.twist,
        children: [
          {
            kind: "operator",
            id: "rep_node",
            type: "repetition",
            params: DEFAULT_OPERATOR_PARAMS.repetition,
            children: [
              {
                kind: "operator",
                id: "union_root",
                type: "union",
                params: DEFAULT_OPERATOR_PARAMS.union,
                children: [
                  {
                    kind: "operator",
                    id: "smooth_union_n",
                    type: "smooth_union",
                    params: DEFAULT_OPERATOR_PARAMS.smooth_union,
                    children: [
                      { kind: "primitive", id: "p_sphere", type: "sphere", params: DEFAULT_PRIMITIVE_PARAMS.sphere },
                      { kind: "primitive", id: "p_torus", type: "torus", params: DEFAULT_PRIMITIVE_PARAMS.torus },
                    ],
                  },
                  {
                    kind: "operator",
                    id: "sub_n",
                    type: "subtraction",
                    params: DEFAULT_OPERATOR_PARAMS.subtraction,
                    children: [
                      {
                        kind: "operator",
                        id: "ssub_n",
                        type: "smooth_subtraction",
                        params: DEFAULT_OPERATOR_PARAMS.smooth_subtraction,
                        children: [
                          { kind: "primitive", id: "p_cap", type: "capsule", params: DEFAULT_PRIMITIVE_PARAMS.capsule },
                          {
                            kind: "operator",
                            id: "int_n",
                            type: "intersection",
                            params: DEFAULT_OPERATOR_PARAMS.intersection,
                            children: [
                              { kind: "primitive", id: "p_box", type: "box", params: DEFAULT_PRIMITIVE_PARAMS.box },
                              {
                                kind: "operator",
                                id: "sint_n",
                                type: "smooth_intersection",
                                params: DEFAULT_OPERATOR_PARAMS.smooth_intersection,
                                children: [
                                  { kind: "primitive", id: "p_cyl", type: "cylinder", params: DEFAULT_PRIMITIVE_PARAMS.cylinder },
                                  { kind: "primitive", id: "p_plane", type: "plane", params: DEFAULT_PRIMITIVE_PARAMS.plane },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      { kind: "primitive", id: "p_box2", type: "box", params: DEFAULT_PRIMITIVE_PARAMS.box },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }

      assertSdfValid(fullTree, "sdf_all_primitives_and_operators:default")
      assertSdfValid(fullTree, "sdf_all_primitives_and_operators:minimal", {
        maxSteps: 48,
        enableSoftShadows: false,
        enableAmbientOcclusion: false,
        enableEnvReflection: false,
      })

      // Colliding sanitized IDs + empty-children fallback
      assertSdfValid(
        {
          kind: "operator",
          id: "root_op",
          type: "union",
          params: DEFAULT_OPERATOR_PARAMS.union,
          children: [
            { kind: "primitive", id: "node-1", type: "sphere", params: DEFAULT_PRIMITIVE_PARAMS.sphere },
            { kind: "primitive", id: "node_1", type: "box", params: DEFAULT_PRIMITIVE_PARAMS.box },
          ],
        },
        "sdf_colliding_ids"
      )
      assertSdfValid(
        {
          kind: "operator",
          id: "empty_rep",
          type: "repetition",
          params: DEFAULT_OPERATOR_PARAMS.repetition,
          children: [],
        },
        "sdf_empty_children_fallback"
      )
    })
  })

  describe("4. Math Expression Compiler (compileMathExpressionToWgsl & compileMathExpressionToGlsl)", () => {
    const wrapMathWgsl = (stmt: string, outType: "float" | "vec2" | "vec3" | "vec4"): string => {
      const returnExpr =
        outType === "float"
          ? "vec4<f32>(vec3<f32>(expr_out), 1.0)"
          : outType === "vec2"
          ? "vec4<f32>(expr_out, 0.0, 1.0)"
          : outType === "vec3"
          ? "vec4<f32>(expr_out, 1.0)"
          : "expr_out"

      return `struct Uniforms {
  mvp: mat4x4<f32>,
  time: f32,
  resolution: vec2<f32>,
  padding: f32,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vertex_main(@location(0) position: vec3<f32>) -> VertexOutput {
  var out: VertexOutput;
  out.position = vec4<f32>(position.xy, 0.0, 1.0);
  out.uv = position.xy * 0.5 + 0.5;
  return out;
}

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;
const E: f32 = 2.71828182846;

@fragment
fn fragment_main(input: VertexOutput) -> @location(0) vec4<f32> {
  let uv: vec2<f32> = input.uv;
  let time: f32 = uniforms.time;
  let u_time: f32 = uniforms.time;
  let resolution: vec2<f32> = uniforms.resolution;
  let u_resolution: vec2<f32> = uniforms.resolution;
  let a: f32 = 0.25;
  let b: f32 = 0.5;
  let c: f32 = 0.75;
  let d: f32 = 1.0;
  let x: f32 = uv.x;
  let y: f32 = uv.y;
  let z: f32 = 0.5;
  let w: f32 = 1.0;
  ${stmt}
  return ${returnExpr};
}
`
    }

    const wrapMathGlsl = (stmt: string, outType: "float" | "vec2" | "vec3" | "vec4"): string => {
      const returnExpr =
        outType === "float"
          ? "vec4(vec3(expr_out), 1.0)"
          : outType === "vec2"
          ? "vec4(expr_out, 0.0, 1.0)"
          : outType === "vec3"
          ? "vec4(expr_out, 1.0)"
          : "expr_out"

      return `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform float u_time;
uniform vec2 u_resolution;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;
const float E = 2.71828182846;

void main() {
  vec2 uv = v_uv;
  float time = u_time;
  vec2 resolution = u_resolution;
  float a = 0.25;
  float b = 0.5;
  float c = 0.75;
  float d = 1.0;
  float x = uv.x;
  float y = uv.y;
  float z = 0.5;
  float w = 1.0;
  ${stmt}
  fragColor = ${returnExpr};
}
`
    }

    const defaultExpressions: Array<{
      name: string
      expr: string
      outType: "float" | "vec2" | "vec3" | "vec4"
      inputs?: string[]
    }> = [
      { name: "palette default wave", expr: "sin(uv.x * 10.0) * 0.5 + 0.5", outType: "float", inputs: ["uv"] },
      { name: "time & PI harmonic", expr: "sin(uv.x * PI) * cos(time) + sqrt(abs(uv.y))", outType: "float" },
      { name: "u_time & u_resolution", expr: "uv.x * sin(u_time) + (u_resolution.x * 0.0)", outType: "float", inputs: ["uv"] },
      { name: "vec2 constructor", expr: "vec2(uv.x, uv.y * 2.0)", outType: "vec2" },
      { name: "vec3 color blend", expr: "mix(vec3(0.1, 0.2, 0.3), vec3(0.9, 0.5, 0.2), smoothstep(0.0, 1.0, uv.x))", outType: "vec3" },
      { name: "vec3 cross product", expr: "cross(vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0))", outType: "vec3" },
      { name: "vec4 RGBA output", expr: "vec4(uv.x, uv.y, fract(time), 1.0)", outType: "vec4" },
      { name: "mod & atan2 rewrite", expr: "mod(uv.x * 10.0, 2.0) + atan(uv.y, uv.x) + atan(uv.x)", outType: "float" },
      { name: "nested mod & pow", expr: "mod(pow(uv.x + 0.1, 2.0), 1.0)", outType: "float" },
      { name: "dFdx & inversesqrt & float cast", expr: "dFdx(uv.x) + inversesqrt(max(uv.y, 0.001)) + float(1)", outType: "float" },
      { name: "globals a/b/c/d/TAU/E", expr: "clamp(a * b + c * d * (TAU / E), 0.0, 1.0)", outType: "float" },
    ]

    it("validates default and built-in math expressions compile to Naga-valid WGSL and ES 3.00 GLSL", () => {
      for (const item of defaultExpressions) {
        const validation = validateMathExpression(item.expr, item.inputs ?? [])
        expect(validation.isValid, `${item.name}: ${validation.error}`).toBe(true)

        const wgslStmt = compileMathExpressionToWgsl(item.expr, "expr_out", item.outType)
        const glslStmt = compileMathExpressionToGlsl(item.expr, "expr_out", item.outType)

        const wrappedWgsl = wrapMathWgsl(wgslStmt, item.outType)
        assertNagaValid(wrappedWgsl, "glsl", "fragment", `mathExpr:${item.name} [WGSL->GLSL]`)
        assertNagaValid(wrappedWgsl, "hlsl", null, `mathExpr:${item.name} [WGSL->HLSL]`)

        const wrappedGlsl = wrapMathGlsl(glslStmt, item.outType)
        assertGlslEs300Valid(wrappedGlsl, `mathExpr:${item.name} [GLSL]`)
      }
    })

    it("validates default math_expression node preview and compileGraph steps via Naga and GLSL ES 3.00", () => {
      const defaultExprNode: Node<GraphNodeData> = {
        id: "math_default",
        type: "math_expression",
        position: { x: 0, y: 0 },
        data: {
          type: "math_expression",
          expression: "sin(uv.x * 10.0) * 0.5 + 0.5",
          inputNames: ["uv"],
          outputType: "float",
        },
      }
      const previewRes = compileNodePreview("math_default", [defaultExprNode], [])
      expect(previewRes.status).toBe("ok")
      if (previewRes.status !== "ok") return
      assertGlslEs300Valid(previewRes.source.glsl, "nodePreview:math_default [GLSL]")
      assertNagaValid(previewRes.source.wgsl, "glsl", "fragment", "nodePreview:math_default [WGSL->GLSL]")
      assertNagaValid(previewRes.source.wgsl, "hlsl", null, "nodePreview:math_default [WGSL->HLSL]")

      const graphRes = compileGraph(
        [defaultExprNode, { id: "out", type: "output", position: { x: 200, y: 0 }, data: { type: "output" } }],
        [{ id: "e1", source: "math_default", target: "out" }]
      )
      expect(graphRes.error).toBeNull()
      const step = graphRes.queue.find((s) => s.type === "math_expression")
      expect(step).toBeDefined()
      if (step?.type === "math_expression") {
        assertNagaValid(wrapMathWgsl(step.wgsl, step.outputType), "glsl", "fragment", "compileGraph:math_expression [WGSL->GLSL]")
        assertNagaValid(wrapMathWgsl(step.wgsl, step.outputType), "hlsl", null, "compileGraph:math_expression [WGSL->HLSL]")
        assertGlslEs300Valid(wrapMathGlsl(step.glsl, step.outputType), "compileGraph:math_expression [GLSL]")
      }
    })
  })

  describe("5. Standalone .wgsl & GLSL ES 3.00 files under src/shaders/", () => {
    const shadersDir = resolve(process.cwd(), "src/shaders")
    const wgslFiles = walkFilesByExtension(shadersDir, [".wgsl"])
    const glslFiles = walkFilesByExtension(shadersDir, [".frag", ".vert"])
    const fidelityCommon = readFileSync(join(shadersDir, "fidelity/common.wgsl"), "utf8")
    // Matches src/adapters/webgpu.ts: sky.wgsl, gbuffer.wgsl, and shadow_depth.wgsl compile standalone;
    // all other fidelity/*.wgsl fullscreen/lighting passes prepend fidelity/common.wgsl.
    const standaloneFidelityFiles = new Set([
      "fidelity/common.wgsl",
      "fidelity/gbuffer.wgsl",
      "fidelity/shadow_depth.wgsl",
      "fidelity/sky.wgsl",
    ])
    // Compute/particle shaders using var<storage> and fidelity shaders calling textureLoad(texture_depth_2d)
    // require features unsupported by Naga's GLSL ES 3.00 backend (BUFFER_STORAGE / COMPUTE_SHADER / depth textureLoad).
    const hlslOnlyShaders = new Set([
      "compute/audio_vortex.wgsl",
      "compute/boids.wgsl",
      "compute/curl_noise.wgsl",
      "compute/default.compute.wgsl",
      "compute/galaxy.wgsl",
      "compute/gravity_attractor.wgsl",
      "fidelity/debug.wgsl",
      "fidelity/deferred_lighting.wgsl",
      "fidelity/depth_copy.wgsl",
      "fidelity/dof.wgsl",
      "fidelity/shadow_resolve.wgsl",
      "fidelity/ssao.wgsl",
      "fidelity/ssr.wgsl",
    ])
    // particle_render.wgsl fragment stage compiles to GLSL ES 3.00, while its vertex stage reads var<storage, read> particles.
    const glslVertexUnsupported = new Set(["compute/particle_render.wgsl"])

    it("discovers all expected WGSL shader directories under src/shaders/", () => {
      const relPaths = wgslFiles.map((f) => relative(shadersDir, f).replace(/\\/g, "/"))
      expect(relPaths).toContain("default.wgsl")
      expect(relPaths).toContain("starter.wgsl")
      expect(relPaths).toContain("skybox.wgsl")
      expect(relPaths.some((p) => p.startsWith("audio/"))).toBe(true)
      expect(relPaths.some((p) => p.startsWith("compute/"))).toBe(true)
      expect(relPaths.some((p) => p.startsWith("postprocess/"))).toBe(true)
      expect(relPaths.some((p) => p.startsWith("fidelity/"))).toBe(true)
      expect(relPaths.length).toBeGreaterThanOrEqual(30)
    })

    it("validates every .wgsl file under src/shaders/ through Naga (and GLSL where supported)", () => {
      for (const file of wgslFiles) {
        const rel = relative(shadersDir, file).replace(/\\/g, "/")
        const raw = readFileSync(file, "utf8")
        const source =
          rel.startsWith("fidelity/") && !standaloneFidelityFiles.has(rel)
            ? `${fidelityCommon}\n${raw}`
            : raw

        // HLSL validates WGSL parsing + full Naga IR Validator + HLSL codegen for every shader stage (vertex/fragment/compute).
        assertNagaValid(source, "hlsl", null, `src/shaders/${rel} [HLSL]`)

        if (/@vertex\b/.test(source) && !glslVertexUnsupported.has(rel)) {
          assertNagaValid(source, "glsl", "vertex", `src/shaders/${rel} [GLSL vertex]`)
        }

        if (!hlslOnlyShaders.has(rel)) {
          assertNagaValid(source, "glsl", null, `src/shaders/${rel} [GLSL]`)
        }
      }
    })

    it("validates every .frag and .vert file under src/shaders/ meets GLSL ES 3.00 invariants", () => {
      expect(glslFiles.length).toBeGreaterThanOrEqual(30)
      for (const file of glslFiles) {
        const rel = relative(shadersDir, file).replace(/\\/g, "/")
        const source = readFileSync(file, "utf8")
        const isFragment = rel.endsWith(".frag")
        // fidelity/depth.frag is a depth-only pass with an empty main() and no color output.
        const isDepthOnly = rel === "fidelity/depth.frag"
        assertGlslEs300Valid(source, `src/shaders/${rel}`, {
          isFragment,
          requireFragColorDecl: isFragment && !isDepthOnly,
          requireFragColorWrite: false,
        })
      }
    })
  })
})
