import { describe, it, expect, beforeAll } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { initSync, transpile_wgsl_wasm } from "@/wasm/pkg/shaderstudio_wasm"
import {
  evaluateSdfPrimitive,
  DEFAULT_PRIMITIVE_PARAMS,
  GLSL_SDF_PRIMITIVES_LIB,
  WGSL_SDF_PRIMITIVES_LIB,
  type SdfPrimitiveParams,
} from "../sdfPrimitives"
import {
  smin,
  smax,
  evaluateBooleanOperator,
  evaluateDomainOperator,
  GLSL_SDF_OPERATORS_LIB,
  WGSL_SDF_OPERATORS_LIB,
} from "../sdfOperators"
import {
  compileSdfToGlsl,
  compileSdfToWgsl,
  collectSdfUniforms,
  sdfUniformName,
  type SdfTreeNode,
} from "../sdfCompiler"

beforeAll(() => {
  initSync({ module: readFileSync(resolve(process.cwd(), "src/wasm/pkg/shaderstudio_wasm_bg.wasm")) })
})

describe("Visual Raymarching & SDF Core Math", () => {
  describe("SDF Primitives", () => {
    it("evaluates sphere signed distance correctly", () => {
      expect(DEFAULT_PRIMITIVE_PARAMS.sphere.radius).toBe(1.0)
      const params: SdfPrimitiveParams = {
        type: "sphere",
        offset: [0, 0, 0],
        radius: 1.0,
      }

      // Center: -1.0
      expect(evaluateSdfPrimitive([0, 0, 0], params)).toBeCloseTo(-1.0, 4)
      // Surface: 0.0
      expect(evaluateSdfPrimitive([1, 0, 0], params)).toBeCloseTo(0.0, 4)
      expect(evaluateSdfPrimitive([0, 1, 0], params)).toBeCloseTo(0.0, 4)
      // Outside: 1.0
      expect(evaluateSdfPrimitive([2, 0, 0], params)).toBeCloseTo(1.0, 4)
    })

    it("evaluates box signed distance correctly", () => {
      const params: SdfPrimitiveParams = {
        type: "box",
        offset: [0, 0, 0],
        size: [1, 1, 1],
      }

      // Center is inside
      expect(evaluateSdfPrimitive([0, 0, 0], params)).toBeLessThan(0)
      // On face
      expect(evaluateSdfPrimitive([1, 0, 0], params)).toBeCloseTo(0.0, 4)
      // Outside
      expect(evaluateSdfPrimitive([2, 0, 0], params)).toBeCloseTo(1.0, 4)
    })

    it("evaluates torus, cylinder, capsule, and plane distances", () => {
      const torusParams: SdfPrimitiveParams = {
        type: "torus",
        offset: [0, 0, 0],
        majorRadius: 1.0,
        minorRadius: 0.25,
      }
      expect(evaluateSdfPrimitive([1.0, 0.25, 0.0], torusParams)).toBeCloseTo(0.0, 4)

      const cylParams: SdfPrimitiveParams = {
        type: "cylinder",
        offset: [0, 0, 0],
        radius: 0.5,
        height: 1.0,
      }
      expect(evaluateSdfPrimitive([0.5, 0.0, 0.0], cylParams)).toBeCloseTo(0.0, 4)

      const capParams: SdfPrimitiveParams = {
        type: "capsule",
        offset: [0, 0, 0],
        capsuleA: [0, -1, 0],
        capsuleB: [0, 1, 0],
        radius: 0.3,
      }
      expect(evaluateSdfPrimitive([0.3, 0.0, 0.0], capParams)).toBeCloseTo(0.0, 4)

      const planeParams: SdfPrimitiveParams = {
        type: "plane",
        offset: [0, 0, 0],
        planeNormal: [0, 1, 0],
        planeDistance: 0.0,
      }
      expect(evaluateSdfPrimitive([0, 2.5, 0], planeParams)).toBeCloseTo(2.5, 4)
    })
  })

  describe("SDF Operators", () => {
    it("evaluates boolean union, subtraction, and intersection", () => {
      expect(evaluateBooleanOperator("union", 1.5, 2.5)).toBeCloseTo(1.5, 4)
      expect(evaluateBooleanOperator("subtraction", 1.0, 3.0)).toBeCloseTo(3.0, 4)
      expect(evaluateBooleanOperator("intersection", 1.5, 2.5)).toBeCloseTo(2.5, 4)
    })

    it("evaluates polynomial smin smoothly blend two distances", () => {
      const d1 = 1.0
      const d2 = 1.0
      const smooth = smin(d1, d2, 0.2)
      // smin of two identical values is strictly less than either value by k/4 = 0.2/4 = 0.05
      expect(smooth).toBeLessThan(1.0)
      expect(smooth).toBeCloseTo(0.95, 3)

      const smoothMax = smax(d1, d2, 0.2)
      expect(smoothMax).toBeGreaterThan(1.0)
      expect(smoothMax).toBeCloseTo(1.05, 3)
    })

    it("evaluates repetition domain deformation operator", () => {
      const p: [number, number, number] = [3.5, 0.0, 0.0]
      const modP = evaluateDomainOperator("repetition", p, {
        type: "repetition",
        repetitionSpacing: [3.0, 3.0, 3.0],
      })
      expect(modP[0]).toBeCloseTo(0.5, 3)
    })

    it("evaluates twist domain deformation operator", () => {
      const p: [number, number, number] = [1.0, 0.0, 0.0]
      const twisted = evaluateDomainOperator("twist", p, {
        type: "twist",
        twistRate: 1.0,
      })
      expect(twisted[0]).toBeCloseTo(1.0, 3)
      expect(twisted[1]).toBeCloseTo(0.0, 3)
    })
  })

  describe("SDF Compiler", () => {
    const sceneTree: SdfTreeNode = {
      kind: "operator",
      id: "smooth_union_1",
      type: "smooth_union",
      params: { type: "smooth_union", smoothness: 0.25 },
      children: [
        {
          kind: "primitive",
          id: "sphere_a",
          type: "sphere",
          params: { type: "sphere", offset: [-0.6, 0, 0], radius: 0.8 },
        },
        {
          kind: "primitive",
          id: "sphere_b",
          type: "sphere",
          params: { type: "sphere", offset: [0.6, 0, 0], radius: 0.8 },
        },
      ],
    }

    it("compiles SDF scene tree into complete GLSL 300 es raymarching shader", () => {
      const glsl = compileSdfToGlsl(sceneTree)
      expect(glsl).toContain("#version 300 es")
      expect(glsl).toContain("float map(vec3 p)")
      expect(glsl).toContain("opSmoothUnion")
      expect(glsl).toContain("sdSphere")
      expect(glsl).toContain("calcNormal")
      expect(glsl).toContain("calcSoftShadow")
      expect(glsl).toContain("calcAO")
      expect(glsl).toContain("fragColor =")
    })

    it("unifies [-1, 1] min-dimension aspect UV scaling across both GLSL and WGSL", () => {
      const wgsl = compileSdfToWgsl(sceneTree)
      expect(wgsl).toContain("let minDim = max(min(res.x, res.y), 1.0);")
      expect(wgsl).toContain("let uv = ((input.uv - 0.5) * 2.0 * res) / minDim;")
      const glsl = compileSdfToGlsl(sceneTree)
      expect(glsl).toContain("vec2 uv = ((gl_FragCoord.xy - 0.5 * u_resolution.xy) * 2.0) / max(min(u_resolution.x, u_resolution.y), 1.0);")
    })

    it("honors enableSoftShadows and enableAmbientOcclusion flags in GLSL and WGSL", () => {
      const glslNoFx = compileSdfToGlsl(sceneTree, { enableSoftShadows: false, enableAmbientOcclusion: false })
      expect(glslNoFx).toContain("float shadow = 1.0;")
      expect(glslNoFx).toContain("float ao = 1.0;")
      expect(glslNoFx).not.toContain("float shadow = calcSoftShadow(")
      expect(glslNoFx).not.toContain("float ao = calcAO(")

      const wgslNoFx = compileSdfToWgsl(sceneTree, { enableSoftShadows: false, enableAmbientOcclusion: false })
      expect(wgslNoFx).toContain("let shadow = 1.0;")
      expect(wgslNoFx).toContain("let ao = 1.0;")
      expect(wgslNoFx).not.toContain("let shadow = calcSoftShadow(")
      expect(wgslNoFx).not.toContain("let ao = calcAO(")
    })

    it("deduplicates sanitized SDF uniform prefixes when distinct node IDs collide", () => {
      const collidingTree: SdfTreeNode = {
        kind: "operator",
        id: "op_1",
        type: "union",
        params: { type: "union" },
        children: [
          { kind: "primitive", id: "node-1", type: "sphere", params: { type: "sphere", offset: [0, 0, 0], radius: 0.5 } },
          { kind: "primitive", id: "node_1", type: "sphere", params: { type: "sphere", offset: [1, 0, 0], radius: 1.5 } },
        ],
      }
      const uniforms = collectSdfUniforms(collidingTree)
      expect(uniforms["u_sdf_node_1_radius"]).toBe(0.5)
      expect(uniforms["u_sdf_node_1_2_radius"]).toBe(1.5)
      const wgsl = compileSdfToWgsl(collidingTree)
      expect(wgsl).toContain("u_sdf_node_1_radius: f32,")
      expect(wgsl).toContain("u_sdf_node_1_2_radius: f32,")
    })

    it("guards zero smoothness, repetition spacing, capsule length, and plane normal against NaN/Inf", () => {
      const repZero = evaluateDomainOperator("repetition", [1, 2, 3], {
        type: "repetition",
        repetitionSpacing: [0, 0, 0],
      })
      expect(repZero.every(Number.isFinite)).toBe(true)
      expect(GLSL_SDF_OPERATORS_LIB).toContain("float sk = max(k, 1e-5);")
      expect(WGSL_SDF_OPERATORS_LIB).toContain("let sk = max(k, 1e-5);")
      expect(GLSL_SDF_OPERATORS_LIB).toContain("vec3 sc = max(c, vec3(1e-5));")
      expect(WGSL_SDF_OPERATORS_LIB).toContain("let sc = max(c, vec3f(1e-5));")
      expect(GLSL_SDF_PRIMITIVES_LIB).toContain("max(dot(ba, ba), 1e-8)")
      expect(WGSL_SDF_PRIMITIVES_LIB).toContain("max(dot(ba, ba), 1e-8)")
      expect(GLSL_SDF_PRIMITIVES_LIB).toContain("nLen > 1e-6")
      expect(WGSL_SDF_PRIMITIVES_LIB).toContain("nLen > 1e-6")
    })

    it("compiles complete SDF WGSL scene (all primitives + operators) cleanly through Naga", () => {
      const fullTree: SdfTreeNode = {
        kind: "operator",
        id: "twist_root",
        type: "twist",
        params: { type: "twist", twistRate: 0.4 },
        children: [
          {
            kind: "operator",
            id: "rep_branch",
            type: "repetition",
            params: { type: "repetition", repetitionSpacing: [4, 4, 4] },
            children: [
              {
                kind: "operator",
                id: "sub_branch",
                type: "smooth_subtraction",
                params: { type: "smooth_subtraction", smoothness: 0.15 },
                children: [
                  { kind: "primitive", id: "cap_1", type: "capsule", params: DEFAULT_PRIMITIVE_PARAMS.capsule },
                  {
                    kind: "operator",
                    id: "int_branch",
                    type: "smooth_intersection",
                    params: { type: "smooth_intersection", smoothness: 0.1 },
                    children: [
                      { kind: "primitive", id: "box_1", type: "box", params: DEFAULT_PRIMITIVE_PARAMS.box },
                      { kind: "primitive", id: "cyl_1", type: "cylinder", params: DEFAULT_PRIMITIVE_PARAMS.cylinder },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      }
      const wgsl = compileSdfToWgsl(fullTree)
      const naga = transpile_wgsl_wasm(wgsl, "glsl", "fragment") as { code?: string; error?: string } | Map<string, string>
      const err = naga instanceof Map ? naga.get("error") : naga?.error
      const glslOut = naga instanceof Map ? naga.get("code") : naga?.code
      expect(err).toBeUndefined()
      expect(glslOut).toBeDefined()
      expect(glslOut).toContain("void main()")
      expect(glslOut).toContain("sdCapsule")
      expect(glslOut).toContain("opTwist")
      expect(glslOut).toContain("opRepetition")
    })

    it("compiles SDF scene tree into complete WGSL raymarching shader", () => {
      const wgsl = compileSdfToWgsl(sceneTree)
      expect(wgsl).toContain("fn vertex_main")
      expect(wgsl).toContain("fn fragment_main")
      expect(wgsl).toContain("fn map(p: vec3f) -> f32")
      expect(wgsl).toContain("opSmoothUnion")
      expect(wgsl).toContain("sdSphere")
      expect(wgsl).toContain("calcNormal")
      expect(wgsl).toContain("calcSoftShadow")
      expect(wgsl).toContain("calcAO")
      expect(wgsl).toContain("@location(0) vec4f")
      // Fullscreen triangle from the vertex index: independent of the bound mesh and of the MVP.
      const vs = wgsl.slice(wgsl.indexOf("fn vertex_main"), wgsl.indexOf("fn map("))
      expect(wgsl).toContain("@builtin(vertex_index)")
      expect(vs).toContain("input.vertexIndex")
      expect(vs).not.toMatch(/mvp|input\.position/)
      expect(wgsl).not.toMatch(/(let|var)\s+ref/)
    })

    it("emits SDF params as uniforms: changing a param changes values, never the generated source", () => {
      const withRadius = (r: number, k: number): SdfTreeNode => ({
        ...sceneTree,
        params: { type: "smooth_union", smoothness: k },
        children: [
          { kind: "primitive", id: "sphere_a", type: "sphere", params: { type: "sphere", offset: [-0.6, 0, 0], radius: r } },
          { kind: "primitive", id: "sphere_b", type: "sphere", params: { type: "sphere", offset: [0.6, 0, 0], radius: 0.8 } },
        ],
      } as SdfTreeNode)
      const a = withRadius(0.8, 0.25)
      const b = withRadius(1.7, 0.9)
      expect(compileSdfToGlsl(a)).toBe(compileSdfToGlsl(b))
      expect(compileSdfToWgsl(a)).toBe(compileSdfToWgsl(b))
      const ua = collectSdfUniforms(a)
      const ub = collectSdfUniforms(b)
      const rName = sdfUniformName("sphere_a", "radius")
      expect(ua[rName]).toBe(0.8)
      expect(ub[rName]).toBe(1.7)
      expect(ub[sdfUniformName("smooth_union_1", "smoothness")]).toBe(0.9)
      expect(compileSdfToGlsl(a)).toContain(`uniform float ${rName};`)
      expect(compileSdfToWgsl(a)).toContain(`${rName}: f32,`)
      expect(compileSdfToWgsl(a)).toContain(`uniforms.${rName}`)
    })

    it("keeps offset uniform references even when the offset is zero (structure is value-independent)", () => {
      const zero: SdfTreeNode = { kind: "primitive", id: "p0", type: "sphere", params: { type: "sphere", offset: [0, 0, 0], radius: 1 } }
      const moved: SdfTreeNode = { kind: "primitive", id: "p0", type: "sphere", params: { type: "sphere", offset: [1, 2, 3], radius: 1 } }
      expect(compileSdfToGlsl(zero)).toBe(compileSdfToGlsl(moved))
    })
  })
})
