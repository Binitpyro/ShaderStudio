import type { Node, Edge } from "@xyflow/react"
import type { UniformValue } from "@/stores/projectStore"
import type {
  ShaderNodeData,
  ShaderMathNodeData,
  ShaderVectorMathNodeData,
  ShaderCombineXyzNodeData,
  ShaderSeparateXyzNodeData,
  ShaderCombineColorNodeData,
  ShaderSeparateColorNodeData,
  ShaderMixNodeData,
  ShaderMapRangeNodeData,
  ShaderValueNodeData,
  ShaderColorNodeData,
  ShaderColorRampNodeData,
  ShaderNoiseNodeData,
  ShaderPrincipledBsdfNodeData,
  SocketType,
} from "./shaderNodeTypes"

export interface CompiledShaderResult {
  glsl: string
  wgsl: string
  uniforms: Record<string, UniformValue>
  textures?: Array<{ name: string; textureId: string }>
  isShaderGraph: boolean
}

export interface EmittedSocket {
  refGlsl: string
  refWgsl: string
  type: SocketType
}

/**
 * Computes deterministic, collision-free GLSL/WGSL identifier suffixes per node ID.
 * Exact alphanumeric/underscore IDs preserve their natural form; colliding IDs get numeric suffixes.
 */
export function getSanitizedNodeIdMap(nodes: Iterable<Node<any>>): Map<string, string> {
  const map = new Map<string, string>()
  const used = new Set<string>()
  const list = Array.from(nodes)

  for (const n of list) {
    const base = n.id.replace(/[^a-zA-Z0-9_]/g, "_") || "node"
    if (n.id === base && !used.has(base)) {
      used.add(base)
      map.set(n.id, base)
    }
  }

  for (const n of list) {
    if (map.has(n.id)) continue
    const base = n.id.replace(/[^a-zA-Z0-9_]/g, "_") || "node"
    let candidate = base
    let suffix = 2
    while (used.has(candidate)) {
      candidate = `${base}_${suffix++}`
    }
    used.add(candidate)
    map.set(n.id, candidate)
  }

  return map
}

function fmtFloat(n: number): string {
  const safe = Number.isFinite(n) ? (Object.is(n, -0) ? 0 : n) : 0
  const s = Number(safe).toFixed(6).replace(/\.?0+$/, "")
  return s.includes(".") ? s : `${s}.0`
}

function fmtVec3(v: [number, number, number]): { glsl: string; wgsl: string } {
  const [x, y, z] = v
  return {
    glsl: `vec3(${fmtFloat(x)}, ${fmtFloat(y)}, ${fmtFloat(z)})`,
    wgsl: `vec3<f32>(${fmtFloat(x)}, ${fmtFloat(y)}, ${fmtFloat(z)})`,
  }
}

function fmtVec4(v: [number, number, number, number]): { glsl: string; wgsl: string } {
  const [x, y, z, w] = v
  return {
    glsl: `vec4(${fmtFloat(x)}, ${fmtFloat(y)}, ${fmtFloat(z)}, ${fmtFloat(w)})`,
    wgsl: `vec4<f32>(${fmtFloat(x)}, ${fmtFloat(y)}, ${fmtFloat(z)}, ${fmtFloat(w)})`,
  }
}

/** Coerce value expression from source type to target type. */
export function coerceType(
  expr: { glsl: string; wgsl: string },
  from: SocketType,
  to: SocketType
): { glsl: string; wgsl: string } {
  if (from === to) return expr

  const src = from === "shader" ? "color" : from
  const dst = to === "shader" ? "color" : to
  if (src === dst) return expr

  if (src === "float" && dst === "vec2") {
    return {
      glsl: `vec2(${expr.glsl})`,
      wgsl: `vec2<f32>(${expr.wgsl})`,
    }
  }
  if (src === "float" && dst === "vector") {
    return {
      glsl: `vec3(${expr.glsl})`,
      wgsl: `vec3<f32>(${expr.wgsl})`,
    }
  }
  if (src === "float" && dst === "color") {
    return {
      glsl: `vec4(vec3(${expr.glsl}), 1.0)`,
      wgsl: `vec4<f32>(vec3<f32>(${expr.wgsl}), 1.0)`,
    }
  }
  if (src === "vec2" && dst === "float") {
    return {
      glsl: `((${expr.glsl}.x + ${expr.glsl}.y) * 0.5)`,
      wgsl: `((${expr.wgsl}.x + ${expr.wgsl}.y) * 0.5)`,
    }
  }
  if (src === "vec2" && dst === "vector") {
    return {
      glsl: `vec3(${expr.glsl}, 0.0)`,
      wgsl: `vec3<f32>(${expr.wgsl}, 0.0)`,
    }
  }
  if (src === "vec2" && dst === "color") {
    return {
      glsl: `vec4(${expr.glsl}, 0.0, 1.0)`,
      wgsl: `vec4<f32>(${expr.wgsl}, 0.0, 1.0)`,
    }
  }
  if (src === "vector" && dst === "float") {
    return {
      glsl: `((${expr.glsl}.x + ${expr.glsl}.y + ${expr.glsl}.z) * 0.3333333)`,
      wgsl: `((${expr.wgsl}.x + ${expr.wgsl}.y + ${expr.wgsl}.z) * 0.3333333)`,
    }
  }
  if (src === "vector" && dst === "vec2") {
    return {
      glsl: `${expr.glsl}.xy`,
      wgsl: `${expr.wgsl}.xy`,
    }
  }
  if (src === "vector" && dst === "color") {
    return {
      glsl: `vec4(${expr.glsl}, 1.0)`,
      wgsl: `vec4<f32>(${expr.wgsl}, 1.0)`,
    }
  }
  if (src === "color" && dst === "float") {
    return {
      glsl: `dot(${expr.glsl}.rgb, vec3(0.2126, 0.7152, 0.0722))`,
      wgsl: `dot(${expr.wgsl}.rgb, vec3<f32>(0.2126, 0.7152, 0.0722))`,
    }
  }
  if (src === "color" && dst === "vec2") {
    return {
      glsl: `${expr.glsl}.xy`,
      wgsl: `${expr.wgsl}.xy`,
    }
  }
  if (src === "color" && dst === "vector") {
    return {
      glsl: `${expr.glsl}.rgb`,
      wgsl: `${expr.wgsl}.rgb`,
    }
  }

  return expr
}

const RESERVED_UNIFORM_NAMES = new Set(["mvp", "u_mvp", "time", "u_time", "resolution", "u_resolution"])

export class ShaderGraphCompiler {
  private nodes: Map<string, Node<any>> = new Map()
  private edges: Edge[] = []
  private sanitizedIds: Map<string, string> = new Map()
  private visited: Set<string> = new Set()
  private visiting: Set<string> = new Set()
  private sortedNodeIds: string[] = []
  private nodeOutputs: Map<string, Map<string, EmittedSocket>> = new Map()
  private rootNodeId: string | null = null

  private glslStatements: string[] = []
  private wgslStatements: string[] = []
  private uniforms: Record<string, UniformValue> = {}
  private uniformDefsGlsl: string[] = []
  private uniformStructWgsl: string[] = []
  private textures: Array<{ name: string; textureId: string }> = []
  private textureDefsGlsl: string[] = []
  private textureDefsWgsl: string[] = []

  constructor(nodes: Node<any>[], edges: Edge[]) {
    for (const n of nodes) {
      this.nodes.set(n.id, n)
    }
    this.edges = edges
    this.sanitizedIds = getSanitizedNodeIdMap(nodes)
  }

  private getSanitizedId(nodeId: string): string {
    const existing = this.sanitizedIds.get(nodeId)
    if (existing) return existing
    const base = nodeId.replace(/[^a-zA-Z0-9_]/g, "_") || "node"
    let candidate = base
    let suffix = 2
    const used = new Set(this.sanitizedIds.values())
    while (used.has(candidate)) {
      candidate = `${base}_${suffix++}`
    }
    this.sanitizedIds.set(nodeId, candidate)
    return candidate
  }

  private declareUniformField(
    safeName: string,
    type: "float" | "vec2" | "vec3" | "color" | "vec4",
    defaultValue: number | number[]
  ): string {
    if (!this.uniforms[safeName]) {
      this.uniforms[safeName] = { type, value: defaultValue } as UniformValue
      if (type === "float") {
        this.uniformDefsGlsl.push(`uniform float ${safeName};`)
        this.uniformStructWgsl.push(`  ${safeName}: f32,`)
      } else if (type === "vec2") {
        this.uniformDefsGlsl.push(`uniform vec2 ${safeName};`)
        this.uniformStructWgsl.push(`  ${safeName}: vec2<f32>,`)
      } else if (type === "vec3" || type === "color") {
        this.uniformDefsGlsl.push(`uniform vec3 ${safeName};`)
        this.uniformStructWgsl.push(`  ${safeName}: vec3<f32>,`)
      } else if (type === "vec4") {
        this.uniformDefsGlsl.push(`uniform vec4 ${safeName};`)
        this.uniformStructWgsl.push(`  ${safeName}: vec4<f32>,`)
      }
    }
    return safeName
  }

  private registerUniform(
    name: string,
    type: "float" | "vec2" | "vec3" | "color" | "vec4",
    defaultValue: number | number[]
  ): string {
    return this.declareUniformField(`u_sn_${name}`, type, defaultValue)
  }

  private registerExternalUniform(
    rawName: string,
    type: "float" | "vec2" | "vec3" | "color" | "vec4",
    defaultValue: number | number[],
    fallbackSuffix: string
  ): string {
    const cleaned = rawName.replace(/[^a-zA-Z0-9_]/g, "_") || `param_${fallbackSuffix}`
    let candidate = /^[a-zA-Z_]/.test(cleaned) ? cleaned : `u_${cleaned}`
    if (RESERVED_UNIFORM_NAMES.has(candidate) || candidate.startsWith("u_sn_") || this.uniforms[candidate]) {
      candidate = `u_sn_ext_${fallbackSuffix}`
      let idx = 2
      while (this.uniforms[candidate]) {
        candidate = `u_sn_ext_${fallbackSuffix}_${idx++}`
      }
    }
    return this.declareUniformField(candidate, type, defaultValue)
  }

  private findIncomingEdge(targetNodeId: string, handleId: string | null, allowUntyped = true): Edge | undefined {
    const exact = this.edges.find((e) => e.target === targetNodeId && (handleId === null || e.targetHandle === handleId))
    if (exact || !allowUntyped || handleId === null) return exact
    return this.edges.find((e) => e.target === targetNodeId && !e.targetHandle)
  }

  private getInputSocket(
    targetNodeId: string,
    handleId: string,
    expectedType: SocketType,
    fallback: { glsl: string; wgsl: string; type: SocketType },
    allowUntyped = true
  ): { glsl: string; wgsl: string } {
    const edge = this.findIncomingEdge(targetNodeId, handleId, allowUntyped)
    if (!edge) {
      return coerceType(fallback, fallback.type, expectedType)
    }

    const sourceOutputs = this.nodeOutputs.get(edge.source)
    if (!sourceOutputs) {
      return coerceType(fallback, fallback.type, expectedType)
    }

    const sourceHandle = edge.sourceHandle || "default"
    const out = sourceOutputs.get(sourceHandle) || sourceOutputs.get("default") || Array.from(sourceOutputs.values())[0]

    if (!out) {
      return coerceType(fallback, fallback.type, expectedType)
    }

    return coerceType({ glsl: out.refGlsl, wgsl: out.refWgsl }, out.type, expectedType)
  }

  private hasReachableShaderNode(rootId: string): boolean {
    const seen = new Set<string>()
    const stack = [rootId]
    while (stack.length > 0) {
      const cur = stack.pop()!
      if (seen.has(cur)) continue
      seen.add(cur)
      const n = this.nodes.get(cur)
      if (n?.data?.type?.startsWith("shader_")) return true
      for (const e of this.edges) {
        if (e.target === cur && this.nodes.has(e.source) && !seen.has(e.source)) {
          stack.push(e.source)
        }
      }
    }
    return false
  }

  private visit(nodeId: string): void {
    if (this.visiting.has(nodeId)) {
      throw new Error(`Cycle detected in shader node graph involving node "${nodeId}".`)
    }
    if (this.visited.has(nodeId)) return

    this.visiting.add(nodeId)
    let incoming = this.edges.filter((e) => e.target === nodeId)
    if (nodeId === this.rootNodeId && incoming.length > 1) {
      // Evaluate displacement branch before surface branch so normal perturbation affects downstream BSDFs.
      incoming = [...incoming].sort((a, b) => {
        const aDisp = a.targetHandle === "displacement" ? 0 : 1
        const bDisp = b.targetHandle === "displacement" ? 0 : 1
        return aDisp - bDisp
      })
    }
    for (const edge of incoming) {
      if (this.nodes.has(edge.source)) {
        this.visit(edge.source)
      }
    }
    this.visiting.delete(nodeId)
    this.visited.add(nodeId)
    this.sortedNodeIds.push(nodeId)
  }

  public compile(): CompiledShaderResult {
    // 1. Locate the terminal output node or material node
    let rootNode = Array.from(this.nodes.values()).find((n) => n.data?.type === "output")
    if (!rootNode) {
      rootNode = Array.from(this.nodes.values()).find((n) => n.data?.type === "material")
    }
    if (!rootNode) {
      return { glsl: "", wgsl: "", uniforms: {}, isShaderGraph: false }
    }

    // Check transitively through material / postprocess chains if any shader_* node feeds this root
    if (!this.hasReachableShaderNode(rootNode.id)) {
      return { glsl: "", wgsl: "", uniforms: {}, isShaderGraph: false }
    }

    this.rootNodeId = rootNode.id

    // 2. Perform topological sort
    this.visit(rootNode.id)

    const dispEdge = this.findIncomingEdge(rootNode.id, "displacement", false)
    let displacementApplied = false

    // 3. Process nodes in topological order
    for (const nodeId of this.sortedNodeIds) {
      const node = this.nodes.get(nodeId)!
      const data = node.data as ShaderNodeData | Record<string, any>
      const sId = this.getSanitizedId(nodeId)
      const nodeOut = new Map<string, EmittedSocket>()

      switch (data.type) {
        case "time": {
          nodeOut.set("time", { refGlsl: "u_time", refWgsl: "uniforms.time", type: "float" })
          nodeOut.set("value", { refGlsl: "u_time", refWgsl: "uniforms.time", type: "float" })
          nodeOut.set("default", { refGlsl: "u_time", refWgsl: "uniforms.time", type: "float" })
          break
        }

        case "uniform": {
          const uType = data.uniformType || "float"
          const rawName = typeof data.name === "string" && data.name.trim() ? data.name.trim() : `param_${sId}`
          if (uType === "vec2") {
            const def = Array.isArray(data.defaultValue) ? data.defaultValue : [0, 0]
            const uName = this.registerExternalUniform(rawName, "vec2", [Number(def[0]) || 0, Number(def[1]) || 0], sId)
            const vG = `uval_${sId}`, vW = `uval_${sId}`
            this.glslStatements.push(`  vec2 ${vG} = ${uName};`)
            this.wgslStatements.push(`  let ${vW}: vec2<f32> = uniforms.${uName};`)
            nodeOut.set("value", { refGlsl: vG, refWgsl: vW, type: "vec2" })
            nodeOut.set("default", { refGlsl: vG, refWgsl: vW, type: "vec2" })
          } else if (uType === "vec3") {
            const def = Array.isArray(data.defaultValue) ? data.defaultValue : [0, 0, 0]
            const uName = this.registerExternalUniform(
              rawName,
              "vec3",
              [Number(def[0]) || 0, Number(def[1]) || 0, Number(def[2]) || 0],
              sId
            )
            const vG = `uval_${sId}`, vW = `uval_${sId}`
            this.glslStatements.push(`  vec3 ${vG} = ${uName};`)
            this.wgslStatements.push(`  let ${vW}: vec3<f32> = uniforms.${uName};`)
            nodeOut.set("value", { refGlsl: vG, refWgsl: vW, type: "vector" })
            nodeOut.set("default", { refGlsl: vG, refWgsl: vW, type: "vector" })
          } else if (uType === "color") {
            const def = Array.isArray(data.defaultValue) ? data.defaultValue : [0.5, 0.5, 0.5]
            const uName = this.registerExternalUniform(
              rawName,
              "color",
              [Number(def[0] ?? 0.5) || 0, Number(def[1] ?? 0.5) || 0, Number(def[2] ?? 0.5) || 0],
              sId
            )
            const vG = `uval_${sId}`, vW = `uval_${sId}`
            this.glslStatements.push(`  vec4 ${vG} = vec4(${uName}, 1.0);`)
            this.wgslStatements.push(`  let ${vW}: vec4<f32> = vec4<f32>(uniforms.${uName}, 1.0);`)
            nodeOut.set("value", { refGlsl: vG, refWgsl: vW, type: "color" })
            nodeOut.set("default", { refGlsl: vG, refWgsl: vW, type: "color" })
          } else if (uType === "vec4") {
            const def = Array.isArray(data.defaultValue) ? data.defaultValue : [0.5, 0.5, 0.5, 1]
            const uName = this.registerExternalUniform(
              rawName,
              "vec4",
              [Number(def[0] ?? 0.5) || 0, Number(def[1] ?? 0.5) || 0, Number(def[2] ?? 0.5) || 0, Number(def[3] ?? 1) || 0],
              sId
            )
            const vG = `uval_${sId}`, vW = `uval_${sId}`
            this.glslStatements.push(`  vec4 ${vG} = ${uName};`)
            this.wgslStatements.push(`  let ${vW}: vec4<f32> = uniforms.${uName};`)
            nodeOut.set("value", { refGlsl: vG, refWgsl: vW, type: "color" })
            nodeOut.set("default", { refGlsl: vG, refWgsl: vW, type: "color" })
          } else {
            const val = uType === "bool" ? (data.defaultValue ? 1.0 : 0.0) : (Number(data.defaultValue) || 0.0)
            const uName = this.registerExternalUniform(rawName, "float", val, sId)
            const vG = `uval_${sId}`, vW = `uval_${sId}`
            this.glslStatements.push(`  float ${vG} = ${uName};`)
            this.wgslStatements.push(`  let ${vW}: f32 = uniforms.${uName};`)
            nodeOut.set("value", { refGlsl: vG, refWgsl: vW, type: "float" })
            nodeOut.set("default", { refGlsl: vG, refWgsl: vW, type: "float" })
          }
          break
        }

        case "texture": {
          const texId = data.textureId as string | null | undefined
          const vG = `tex_${sId}`, vW = `tex_${sId}`
          if (texId) {
            const uv = this.getInputSocket(nodeId, "uv", "vec2", {
              glsl: "v_uv",
              wgsl: "input.uv",
              type: "vec2",
            })
            const slot = this.textures.length
            const texVar = `u_texture${slot}`
            this.textures.push({ name: texVar, textureId: texId })
            this.textureDefsGlsl.push(`uniform sampler2D ${texVar};`)
            this.textureDefsWgsl.push(`@group(0) @binding(${2 + slot}) var ${texVar}: texture_2d<f32>;`)
            this.glslStatements.push(`  vec4 ${vG} = texture(${texVar}, ${uv.glsl});`)
            this.wgslStatements.push(`  let ${vW}: vec4<f32> = textureSampleLevel(${texVar}, u_sn_sampler, ${uv.wgsl}, 0.0);`)
          } else {
            this.glslStatements.push(`  vec4 ${vG} = vec4(0.0, 0.0, 0.0, 1.0);`)
            this.wgslStatements.push(`  let ${vW}: vec4<f32> = vec4<f32>(0.0, 0.0, 0.0, 1.0);`)
          }
          nodeOut.set("color", { refGlsl: vG, refWgsl: vW, type: "color" })
          nodeOut.set("texture", { refGlsl: vG, refWgsl: vW, type: "color" })
          nodeOut.set("default", { refGlsl: vG, refWgsl: vW, type: "color" })
          break
        }

        case "shader_value": {
          const valData = data as ShaderValueNodeData
          const uName = this.registerUniform(`val_${sId}`, "float", valData.value ?? 1.0)
          const varG = `val_${sId}`
          const varW = `val_${sId}`
          this.glslStatements.push(`  float ${varG} = ${uName};`)
          this.wgslStatements.push(`  let ${varW}: f32 = uniforms.${uName};`)
          nodeOut.set("value", { refGlsl: varG, refWgsl: varW, type: "float" })
          nodeOut.set("default", { refGlsl: varG, refWgsl: varW, type: "float" })
          break
        }

        case "shader_color": {
          const colData = data as ShaderColorNodeData
          const color = colData.color ?? [1.0, 1.0, 1.0, 1.0]
          const uName = this.registerUniform(`col_${sId}`, "vec4", color)
          const varG = `col_${sId}`
          const varW = `col_${sId}`
          this.glslStatements.push(`  vec4 ${varG} = ${uName};`)
          this.wgslStatements.push(`  let ${varW}: vec4<f32> = uniforms.${uName};`)
          nodeOut.set("color", { refGlsl: varG, refWgsl: varW, type: "color" })
          nodeOut.set("default", { refGlsl: varG, refWgsl: varW, type: "color" })
          break
        }

        case "shader_tex_coord": {
          nodeOut.set("uv", { refGlsl: "v_uv", refWgsl: "input.uv", type: "vec2" })
          nodeOut.set("normal", { refGlsl: "v_normal_evaluated", refWgsl: "v_normal_var", type: "vector" })
          nodeOut.set("world_pos", { refGlsl: "v_world_pos", refWgsl: "input.world_pos", type: "vector" })
          nodeOut.set("default", { refGlsl: "v_uv", refWgsl: "input.uv", type: "vec2" })
          break
        }

        case "shader_math": {
          const mathData = data as ShaderMathNodeData
          const op = mathData.operation || "add"
          const uV1 = this.registerUniform(`m1_${sId}`, "float", mathData.value1 ?? 0.0)
          const uV2 = this.registerUniform(`m2_${sId}`, "float", mathData.value2 ?? 0.0)

          const val1 = this.getInputSocket(nodeId, "value1", "float", {
            glsl: uV1,
            wgsl: `uniforms.${uV1}`,
            type: "float",
          })
          const val2 = this.getInputSocket(nodeId, "value2", "float", {
            glsl: uV2,
            wgsl: `uniforms.${uV2}`,
            type: "float",
          })

          const in1G = `m_in1_${sId}`, in2G = `m_in2_${sId}`
          const in1W = `m_in1_${sId}`, in2W = `m_in2_${sId}`
          this.glslStatements.push(`  float ${in1G} = ${val1.glsl};`)
          this.glslStatements.push(`  float ${in2G} = ${val2.glsl};`)
          this.wgslStatements.push(`  let ${in1W}: f32 = ${val1.wgsl};`)
          this.wgslStatements.push(`  let ${in2W}: f32 = ${val2.wgsl};`)

          const outG = `math_${sId}`
          const outW = `math_${sId}`
          const { exprG, exprW } = this.compileMathOp(
            op,
            { glsl: in1G, wgsl: in1W },
            { glsl: in2G, wgsl: in2W }
          )

          let finalG = exprG
          let finalW = exprW
          if (mathData.clamp) {
            finalG = `clamp(${finalG}, 0.0, 1.0)`
            finalW = `clamp(${finalW}, 0.0, 1.0)`
          }

          this.glslStatements.push(`  float ${outG} = ${finalG};`)
          this.wgslStatements.push(`  let ${outW}: f32 = ${finalW};`)
          nodeOut.set("value", { refGlsl: outG, refWgsl: outW, type: "float" })
          nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "float" })
          break
        }

        case "shader_vector_math": {
          const vData = data as ShaderVectorMathNodeData
          const op = vData.operation || "add"
          const uV1 = this.registerUniform(`vm1_${sId}`, "vec3", vData.vector1 ?? [0, 0, 0])
          const uV2 = this.registerUniform(`vm2_${sId}`, "vec3", vData.vector2 ?? [0, 0, 0])
          const uScale = this.registerUniform(`vms_${sId}`, "float", vData.scale ?? 1.0)

          const v1 = this.getInputSocket(nodeId, "vector1", "vector", {
            glsl: uV1,
            wgsl: `uniforms.${uV1}`,
            type: "vector",
          })
          const v2 = this.getInputSocket(nodeId, "vector2", "vector", {
            glsl: uV2,
            wgsl: `uniforms.${uV2}`,
            type: "vector",
          })
          const scale = this.getInputSocket(nodeId, "scale", "float", {
            glsl: uScale,
            wgsl: `uniforms.${uScale}`,
            type: "float",
          })

          const in1G = `vm_in1_${sId}`, in2G = `vm_in2_${sId}`, inSG = `vm_ins_${sId}`
          const in1W = `vm_in1_${sId}`, in2W = `vm_in2_${sId}`, inSW = `vm_ins_${sId}`
          this.glslStatements.push(`  vec3 ${in1G} = ${v1.glsl};`)
          this.glslStatements.push(`  vec3 ${in2G} = ${v2.glsl};`)
          this.glslStatements.push(`  float ${inSG} = ${scale.glsl};`)
          this.wgslStatements.push(`  let ${in1W}: vec3<f32> = ${v1.wgsl};`)
          this.wgslStatements.push(`  let ${in2W}: vec3<f32> = ${v2.wgsl};`)
          this.wgslStatements.push(`  let ${inSW}: f32 = ${scale.wgsl};`)

          const outVecG = `vmath_${sId}`
          const outVecW = `vmath_${sId}`
          const outValG = `vmath_val_${sId}`
          const outValW = `vmath_val_${sId}`

          const res = this.compileVectorMathOp(
            op,
            { glsl: in1G, wgsl: in1W },
            { glsl: in2G, wgsl: in2W },
            { glsl: inSG, wgsl: inSW }
          )

          if (res.vectorExpr) {
            this.glslStatements.push(`  vec3 ${outVecG} = ${res.vectorExpr.glsl};`)
            this.wgslStatements.push(`  let ${outVecW}: vec3<f32> = ${res.vectorExpr.wgsl};`)
            nodeOut.set("vector", { refGlsl: outVecG, refWgsl: outVecW, type: "vector" })
            nodeOut.set("default", { refGlsl: outVecG, refWgsl: outVecW, type: "vector" })
          }
          if (res.scalarExpr) {
            this.glslStatements.push(`  float ${outValG} = ${res.scalarExpr.glsl};`)
            this.wgslStatements.push(`  let ${outValW}: f32 = ${res.scalarExpr.wgsl};`)
            nodeOut.set("value", { refGlsl: outValG, refWgsl: outValW, type: "float" })
            if (!res.vectorExpr) {
              nodeOut.set("default", { refGlsl: outValG, refWgsl: outValW, type: "float" })
            }
          }
          break
        }

        case "shader_combine_xyz": {
          const cData = data as ShaderCombineXyzNodeData
          const x = this.getInputSocket(nodeId, "x", "float", {
            glsl: fmtFloat(cData.x ?? 0.0),
            wgsl: fmtFloat(cData.x ?? 0.0),
            type: "float",
          })
          const y = this.getInputSocket(nodeId, "y", "float", {
            glsl: fmtFloat(cData.y ?? 0.0),
            wgsl: fmtFloat(cData.y ?? 0.0),
            type: "float",
          })
          const z = this.getInputSocket(nodeId, "z", "float", {
            glsl: fmtFloat(cData.z ?? 0.0),
            wgsl: fmtFloat(cData.z ?? 0.0),
            type: "float",
          })

          const outG = `comb_xyz_${sId}`
          const outW = `comb_xyz_${sId}`
          this.glslStatements.push(`  vec3 ${outG} = vec3(${x.glsl}, ${y.glsl}, ${z.glsl});`)
          this.wgslStatements.push(`  let ${outW}: vec3<f32> = vec3<f32>(${x.wgsl}, ${y.wgsl}, ${z.wgsl});`)
          nodeOut.set("vector", { refGlsl: outG, refWgsl: outW, type: "vector" })
          nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "vector" })
          break
        }

        case "shader_separate_xyz": {
          const sData = data as ShaderSeparateXyzNodeData
          const vec = this.getInputSocket(nodeId, "vector", "vector", {
            glsl: fmtVec3(sData.vector ?? [0, 0, 0]).glsl,
            wgsl: fmtVec3(sData.vector ?? [0, 0, 0]).wgsl,
            type: "vector",
          })

          const sepG = `sep_xyz_${sId}`
          const sepW = `sep_xyz_${sId}`
          this.glslStatements.push(`  vec3 ${sepG} = ${vec.glsl};`)
          this.wgslStatements.push(`  let ${sepW}: vec3<f32> = ${vec.wgsl};`)

          nodeOut.set("x", { refGlsl: `${sepG}.x`, refWgsl: `${sepW}.x`, type: "float" })
          nodeOut.set("y", { refGlsl: `${sepG}.y`, refWgsl: `${sepW}.y`, type: "float" })
          nodeOut.set("z", { refGlsl: `${sepG}.z`, refWgsl: `${sepW}.z`, type: "float" })
          nodeOut.set("default", { refGlsl: `${sepG}.x`, refWgsl: `${sepW}.x`, type: "float" })
          break
        }

        case "shader_combine_color": {
          const ccData = data as ShaderCombineColorNodeData
          const r = this.getInputSocket(nodeId, "red", "float", {
            glsl: fmtFloat(ccData.red ?? 1.0),
            wgsl: fmtFloat(ccData.red ?? 1.0),
            type: "float",
          })
          const g = this.getInputSocket(nodeId, "green", "float", {
            glsl: fmtFloat(ccData.green ?? 1.0),
            wgsl: fmtFloat(ccData.green ?? 1.0),
            type: "float",
          })
          const b = this.getInputSocket(nodeId, "blue", "float", {
            glsl: fmtFloat(ccData.blue ?? 1.0),
            wgsl: fmtFloat(ccData.blue ?? 1.0),
            type: "float",
          })

          const outG = `comb_col_${sId}`
          const outW = `comb_col_${sId}`
          if (ccData.mode === "hsv") {
            this.glslStatements.push(`  vec4 ${outG} = vec4(hsv2rgb(vec3(${r.glsl}, ${g.glsl}, ${b.glsl})), 1.0);`)
            this.wgslStatements.push(`  let ${outW}: vec4<f32> = vec4<f32>(hsv2rgb(vec3<f32>(${r.wgsl}, ${g.wgsl}, ${b.wgsl})), 1.0);`)
          } else {
            this.glslStatements.push(`  vec4 ${outG} = vec4(${r.glsl}, ${g.glsl}, ${b.glsl}, 1.0);`)
            this.wgslStatements.push(`  let ${outW}: vec4<f32> = vec4<f32>(${r.wgsl}, ${g.wgsl}, ${b.wgsl}, 1.0);`)
          }
          nodeOut.set("color", { refGlsl: outG, refWgsl: outW, type: "color" })
          nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "color" })
          break
        }

        case "shader_separate_color": {
          const scData = data as ShaderSeparateColorNodeData
          const col = this.getInputSocket(nodeId, "color", "color", {
            glsl: fmtVec4(scData.color ?? [1, 1, 1, 1]).glsl,
            wgsl: fmtVec4(scData.color ?? [1, 1, 1, 1]).wgsl,
            type: "color",
          })

          if (scData.mode === "hsv") {
            const hsvG = `hsv_${sId}`
            const hsvW = `hsv_${sId}`
            this.glslStatements.push(`  vec3 ${hsvG} = rgb2hsv(${col.glsl}.rgb);`)
            this.wgslStatements.push(`  let ${hsvW}: vec3<f32> = rgb2hsv(${col.wgsl}.rgb);`)
            nodeOut.set("red", { refGlsl: `${hsvG}.x`, refWgsl: `${hsvW}.x`, type: "float" })
            nodeOut.set("green", { refGlsl: `${hsvG}.y`, refWgsl: `${hsvW}.y`, type: "float" })
            nodeOut.set("blue", { refGlsl: `${hsvG}.z`, refWgsl: `${hsvW}.z`, type: "float" })
            nodeOut.set("default", { refGlsl: `${hsvG}.x`, refWgsl: `${hsvW}.x`, type: "float" })
          } else {
            const rgbG = `sep_col_${sId}`
            const rgbW = `sep_col_${sId}`
            this.glslStatements.push(`  vec4 ${rgbG} = ${col.glsl};`)
            this.wgslStatements.push(`  let ${rgbW}: vec4<f32> = ${col.wgsl};`)
            nodeOut.set("red", { refGlsl: `${rgbG}.r`, refWgsl: `${rgbW}.r`, type: "float" })
            nodeOut.set("green", { refGlsl: `${rgbG}.g`, refWgsl: `${rgbW}.g`, type: "float" })
            nodeOut.set("blue", { refGlsl: `${rgbG}.b`, refWgsl: `${rgbW}.b`, type: "float" })
            nodeOut.set("default", { refGlsl: `${rgbG}.r`, refWgsl: `${rgbW}.r`, type: "float" })
          }
          break
        }

        case "shader_mix": {
          const mixData = data as ShaderMixNodeData
          const dType = mixData.dataType || "color"
          const bMode = mixData.blendMode || "mix"

          const uFac = this.registerUniform(`mix_f_${sId}`, "float", mixData.factor ?? 0.5)
          const factorRaw = this.getInputSocket(nodeId, "factor", "float", {
            glsl: uFac,
            wgsl: `uniforms.${uFac}`,
            type: "float",
          })
          const facG = `mix_fac_${sId}`
          const facW = `mix_fac_${sId}`
          this.glslStatements.push(
            `  float ${facG} = ${mixData.clampFactor ? `clamp(${factorRaw.glsl}, 0.0, 1.0)` : factorRaw.glsl};`
          )
          this.wgslStatements.push(
            `  let ${facW}: f32 = ${mixData.clampFactor ? `clamp(${factorRaw.wgsl}, 0.0, 1.0)` : factorRaw.wgsl};`
          )

          const outG = `mix_${sId}`
          const outW = `mix_${sId}`

          if (dType === "float") {
            const uA = this.registerUniform(`mix_fa_${sId}`, "float", mixData.floatA ?? 0.0)
            const uB = this.registerUniform(`mix_fb_${sId}`, "float", mixData.floatB ?? 1.0)
            const a = this.getInputSocket(nodeId, "a", "float", {
              glsl: uA,
              wgsl: `uniforms.${uA}`,
              type: "float",
            })
            const b = this.getInputSocket(nodeId, "b", "float", {
              glsl: uB,
              wgsl: `uniforms.${uB}`,
              type: "float",
            })
            this.glslStatements.push(`  float ${outG} = mix(${a.glsl}, ${b.glsl}, ${facG});`)
            this.wgslStatements.push(`  let ${outW}: f32 = mix(${a.wgsl}, ${b.wgsl}, ${facW});`)
            nodeOut.set("result", { refGlsl: outG, refWgsl: outW, type: "float" })
            nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "float" })
          } else if (dType === "vector") {
            const uA = this.registerUniform(`mix_va_${sId}`, "vec3", mixData.vectorA ?? [0, 0, 0])
            const uB = this.registerUniform(`mix_vb_${sId}`, "vec3", mixData.vectorB ?? [1, 1, 1])
            const a = this.getInputSocket(nodeId, "a", "vector", {
              glsl: uA,
              wgsl: `uniforms.${uA}`,
              type: "vector",
            })
            const b = this.getInputSocket(nodeId, "b", "vector", {
              glsl: uB,
              wgsl: `uniforms.${uB}`,
              type: "vector",
            })
            this.glslStatements.push(`  vec3 ${outG} = mix(${a.glsl}, ${b.glsl}, ${facG});`)
            this.wgslStatements.push(`  let ${outW}: vec3<f32> = mix(${a.wgsl}, ${b.wgsl}, ${facW});`)
            nodeOut.set("result", { refGlsl: outG, refWgsl: outW, type: "vector" })
            nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "vector" })
          } else {
            const uA = this.registerUniform(`mix_ca_${sId}`, "vec4", mixData.colorA ?? [0, 0, 0, 1])
            const uB = this.registerUniform(`mix_cb_${sId}`, "vec4", mixData.colorB ?? [1, 1, 1, 1])
            const a = this.getInputSocket(nodeId, "a", "color", {
              glsl: uA,
              wgsl: `uniforms.${uA}`,
              type: "color",
            })
            const b = this.getInputSocket(nodeId, "b", "color", {
              glsl: uB,
              wgsl: `uniforms.${uB}`,
              type: "color",
            })
            const aG = `mix_a_${sId}`, bG = `mix_b_${sId}`
            const aW = `mix_a_${sId}`, bW = `mix_b_${sId}`
            this.glslStatements.push(`  vec4 ${aG} = ${a.glsl};`)
            this.glslStatements.push(`  vec4 ${bG} = ${b.glsl};`)
            this.wgslStatements.push(`  let ${aW}: vec4<f32> = ${a.wgsl};`)
            this.wgslStatements.push(`  let ${bW}: vec4<f32> = ${b.wgsl};`)

            const blendG = this.compileColorBlend(bMode, aG, bG, facG, "glsl")
            const blendW = this.compileColorBlend(bMode, aW, bW, facW, "wgsl")
            this.glslStatements.push(`  vec4 ${outG} = ${blendG};`)
            this.wgslStatements.push(`  let ${outW}: vec4<f32> = ${blendW};`)
            nodeOut.set("result", { refGlsl: outG, refWgsl: outW, type: "color" })
            nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "color" })
          }
          break
        }

        case "shader_map_range": {
          const mrData = data as ShaderMapRangeNodeData
          const uVal = this.registerUniform(`mr_v_${sId}`, "float", mrData.value ?? 0.5)
          const uFMin = this.registerUniform(`mr_fmin_${sId}`, "float", mrData.fromMin ?? 0.0)
          const uFMax = this.registerUniform(`mr_fmax_${sId}`, "float", mrData.fromMax ?? 1.0)
          const uTMin = this.registerUniform(`mr_tmin_${sId}`, "float", mrData.toMin ?? 0.0)
          const uTMax = this.registerUniform(`mr_tmax_${sId}`, "float", mrData.toMax ?? 1.0)

          const val = this.getInputSocket(nodeId, "value", "float", {
            glsl: uVal,
            wgsl: `uniforms.${uVal}`,
            type: "float",
          })

          const outG = `mrange_${sId}`
          const outW = `mrange_${sId}`
          const tVarG = `mr_t_${sId}`
          const tVarW = `mr_t_${sId}`
          const interp = mrData.interpolation || "linear"

          const rawNormG = `safeDiv((${val.glsl} - ${uFMin}), (${uFMax} - ${uFMin}))`
          const rawNormW = `safeDiv((${val.wgsl} - uniforms.${uFMin}), (uniforms.${uFMax} - uniforms.${uFMin}))`

          this.glslStatements.push(`  float ${tVarG} = ${mrData.clamp ? `clamp(${rawNormG}, 0.0, 1.0)` : rawNormG};`)
          this.wgslStatements.push(`  var ${tVarW}: f32 = ${mrData.clamp ? `clamp(${rawNormW}, 0.0, 1.0)` : rawNormW};`)

          if (interp === "smoothstep") {
            this.glslStatements.push(`  ${tVarG} = smoothstep(0.0, 1.0, ${tVarG});`)
            this.wgslStatements.push(`  ${tVarW} = smoothstep(0.0, 1.0, ${tVarW});`)
          } else if (interp === "smootherstep") {
            this.glslStatements.push(`  float mr_s_${sId} = clamp(${tVarG}, 0.0, 1.0);`)
            this.glslStatements.push(`  ${tVarG} = mr_s_${sId} * mr_s_${sId} * mr_s_${sId} * (mr_s_${sId} * (mr_s_${sId} * 6.0 - 15.0) + 10.0);`)
            this.wgslStatements.push(`  let mr_s_${sId}: f32 = clamp(${tVarW}, 0.0, 1.0);`)
            this.wgslStatements.push(`  ${tVarW} = mr_s_${sId} * mr_s_${sId} * mr_s_${sId} * (mr_s_${sId} * (mr_s_${sId} * 6.0 - 15.0) + 10.0);`)
          } else if (interp === "stepped") {
            const uSteps = this.registerUniform(`mr_steps_${sId}`, "float", mrData.steps ?? 4.0)
            this.glslStatements.push(`  float mr_st_${sId} = max(${uSteps}, 1.0);`)
            this.glslStatements.push(`  ${tVarG} = floor(${tVarG} * mr_st_${sId}) / mr_st_${sId};`)
            this.wgslStatements.push(`  let mr_st_${sId}: f32 = max(uniforms.${uSteps}, 1.0);`)
            this.wgslStatements.push(`  ${tVarW} = floor(${tVarW} * mr_st_${sId}) / mr_st_${sId};`)
          }

          this.glslStatements.push(`  float ${outG} = mix(${uTMin}, ${uTMax}, ${tVarG});`)
          this.wgslStatements.push(`  let ${outW}: f32 = mix(uniforms.${uTMin}, uniforms.${uTMax}, ${tVarW});`)
          nodeOut.set("value", { refGlsl: outG, refWgsl: outW, type: "float" })
          nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "float" })
          break
        }

        case "shader_color_ramp": {
          const rampData = data as ShaderColorRampNodeData
          const uFac = this.registerUniform(`cr_f_${sId}`, "float", rampData.factor ?? 0.5)
          const factor = this.getInputSocket(nodeId, "factor", "float", {
            glsl: uFac,
            wgsl: `uniforms.${uFac}`,
            type: "float",
          })

          const stops = [...(rampData.stops || [])].sort((a, b) => a.position - b.position)
          if (stops.length === 0) {
            stops.push({ id: "s0", position: 0.0, color: [0, 0, 0, 1] }, { id: "s1", position: 1.0, color: [1, 1, 1, 1] })
          }

          const outG = `ramp_${sId}`
          const outW = `ramp_${sId}`
          const { glslCode, wgslCode } = this.compileColorRamp(sId, factor, stops, rampData.interpolation || "linear")
          this.glslStatements.push(glslCode)
          this.wgslStatements.push(wgslCode)

          nodeOut.set("color", { refGlsl: outG, refWgsl: outW, type: "color" })
          nodeOut.set("alpha", { refGlsl: `${outG}.a`, refWgsl: `${outW}.a`, type: "float" })
          nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "color" })
          break
        }

        case "shader_noise": {
          const nData = data as ShaderNoiseNodeData
          const uScale = this.registerUniform(`ns_${sId}`, "float", nData.scale ?? 5.0)
          const uDetail = this.registerUniform(`nd_${sId}`, "float", nData.detail ?? 2.0)
          const uRoughness = this.registerUniform(`nr_${sId}`, "float", nData.roughness ?? 0.5)
          const uDistortion = this.registerUniform(`ndist_${sId}`, "float", nData.distortion ?? 0.0)

          const coord = this.getInputSocket(nodeId, "vector", "vector", {
            glsl: "vec3(v_uv, 0.0)",
            wgsl: "vec3<f32>(input.uv, 0.0)",
            type: "vector",
          })
          const scale = this.getInputSocket(nodeId, "scale", "float", {
            glsl: uScale,
            wgsl: `uniforms.${uScale}`,
            type: "float",
          })
          const detail = this.getInputSocket(nodeId, "detail", "float", {
            glsl: uDetail,
            wgsl: `uniforms.${uDetail}`,
            type: "float",
          })
          const roughness = this.getInputSocket(nodeId, "roughness", "float", {
            glsl: uRoughness,
            wgsl: `uniforms.${uRoughness}`,
            type: "float",
          })
          const distortion = this.getInputSocket(nodeId, "distortion", "float", {
            glsl: uDistortion,
            wgsl: `uniforms.${uDistortion}`,
            type: "float",
          })

          const outFacG = `noise_fac_${sId}`
          const outFacW = `noise_fac_${sId}`
          const outColG = `noise_col_${sId}`
          const outColW = `noise_col_${sId}`

          if (nData.noiseType === "voronoi") {
            this.glslStatements.push(
              `  float ${outFacG} = voronoiDistorted3d(${coord.glsl} * ${scale.glsl}, ${distortion.glsl});`
            )
            this.wgslStatements.push(
              `  let ${outFacW}: f32 = voronoiDistorted3d(${coord.wgsl} * ${scale.wgsl}, ${distortion.wgsl});`
            )
          } else if (nData.noiseType === "perlin") {
            this.glslStatements.push(
              `  float ${outFacG} = fbmPerlin3d(${coord.glsl} * ${scale.glsl}, ${detail.glsl}, ${roughness.glsl}, ${distortion.glsl});`
            )
            this.wgslStatements.push(
              `  let ${outFacW}: f32 = fbmPerlin3d(${coord.wgsl} * ${scale.wgsl}, ${detail.wgsl}, ${roughness.wgsl}, ${distortion.wgsl});`
            )
          } else {
            this.glslStatements.push(
              `  float ${outFacG} = fbmSimplex3d(${coord.glsl} * ${scale.glsl}, ${detail.glsl}, ${roughness.glsl}, ${distortion.glsl});`
            )
            this.wgslStatements.push(
              `  let ${outFacW}: f32 = fbmSimplex3d(${coord.wgsl} * ${scale.wgsl}, ${detail.wgsl}, ${roughness.wgsl}, ${distortion.wgsl});`
            )
          }

          this.glslStatements.push(`  vec4 ${outColG} = vec4(vec3(${outFacG}), 1.0);`)
          this.wgslStatements.push(`  let ${outColW}: vec4<f32> = vec4<f32>(vec3<f32>(${outFacW}), 1.0);`)

          nodeOut.set("factor", { refGlsl: outFacG, refWgsl: outFacW, type: "float" })
          nodeOut.set("color", { refGlsl: outColG, refWgsl: outColW, type: "color" })
          nodeOut.set("default", { refGlsl: outColG, refWgsl: outColW, type: "color" })
          break
        }

        case "shader_principled_bsdf": {
          const bsdfData = data as ShaderPrincipledBsdfNodeData
          const uCol = this.registerUniform(`pbr_c_${sId}`, "color", (bsdfData.baseColor || [0.8, 0.8, 0.8, 1.0]).slice(0, 3))
          const uMet = this.registerUniform(`pbr_m_${sId}`, "float", bsdfData.metallic ?? 0.0)
          const uRou = this.registerUniform(`pbr_r_${sId}`, "float", bsdfData.roughness ?? 0.5)
          const uIor = this.registerUniform(`pbr_ior_${sId}`, "float", bsdfData.ior ?? 1.45)
          const uEmi = this.registerUniform(`pbr_e_${sId}`, "color", (bsdfData.emissionColor || [0, 0, 0, 1]).slice(0, 3))
          const uEStr = this.registerUniform(`pbr_es_${sId}`, "float", bsdfData.emissionStrength ?? 0.0)
          const uAlpha = this.registerUniform(`pbr_a_${sId}`, "float", bsdfData.alpha ?? 1.0)

          const baseColor = this.getInputSocket(nodeId, "base_color", "color", {
            glsl: `vec4(${uCol}, 1.0)`,
            wgsl: `vec4<f32>(uniforms.${uCol}, 1.0)`,
            type: "color",
          })
          const metallic = this.getInputSocket(nodeId, "metallic", "float", {
            glsl: uMet,
            wgsl: `uniforms.${uMet}`,
            type: "float",
          })
          const roughness = this.getInputSocket(nodeId, "roughness", "float", {
            glsl: uRou,
            wgsl: `uniforms.${uRou}`,
            type: "float",
          })
          const ior = this.getInputSocket(nodeId, "ior", "float", {
            glsl: uIor,
            wgsl: `uniforms.${uIor}`,
            type: "float",
          })
          const emission = this.getInputSocket(nodeId, "emission_color", "color", {
            glsl: `vec4(${uEmi}, 1.0)`,
            wgsl: `vec4<f32>(uniforms.${uEmi}, 1.0)`,
            type: "color",
          })
          const emissionStrength = this.getInputSocket(nodeId, "emission_strength", "float", {
            glsl: uEStr,
            wgsl: `uniforms.${uEStr}`,
            type: "float",
          })
          const alpha = this.getInputSocket(nodeId, "alpha", "float", {
            glsl: uAlpha,
            wgsl: `uniforms.${uAlpha}`,
            type: "float",
          })
          const normal = this.getInputSocket(nodeId, "normal", "vector", {
            glsl: "v_normal_evaluated",
            wgsl: "v_normal_evaluated",
            type: "vector",
          })

          const outG = `bsdf_${sId}`
          const outW = `bsdf_${sId}`

          this.glslStatements.push(
            `  vec4 ${outG} = evaluatePbrBsdf(${baseColor.glsl}.rgb, ${metallic.glsl}, ${roughness.glsl}, safeNormalize(${normal.glsl}), viewDir, ${emission.glsl}.rgb * ${emissionStrength.glsl}, ${alpha.glsl}, ${ior.glsl});`
          )
          this.wgslStatements.push(
            `  let ${outW}: vec4<f32> = evaluatePbrBsdf(${baseColor.wgsl}.rgb, ${metallic.wgsl}, ${roughness.wgsl}, safeNormalize(${normal.wgsl}), viewDir, ${emission.wgsl}.rgb * ${emissionStrength.wgsl}, ${alpha.wgsl}, ${ior.wgsl});`
          )

          nodeOut.set("shader", { refGlsl: outG, refWgsl: outW, type: "shader" })
          nodeOut.set("default", { refGlsl: outG, refWgsl: outW, type: "shader" })
          break
        }

        case "postprocess":
        case "material":
        case "output": {
          if (nodeId === rootNode.id) {
            const hasSurfaceEdge = Boolean(this.findIncomingEdge(nodeId, "surface", true))
            const defaultSurfaceG = !hasSurfaceEdge && dispEdge
              ? "evaluatePbrBsdf(vec3(0.8, 0.8, 0.8), 0.0, 0.45, v_normal_evaluated, viewDir, vec3(0.0), 1.0, 1.45)"
              : "vec4(0.8, 0.8, 0.8, 1.0)"
            const defaultSurfaceW = !hasSurfaceEdge && dispEdge
              ? "evaluatePbrBsdf(vec3<f32>(0.8, 0.8, 0.8), 0.0, 0.45, v_normal_evaluated, viewDir, vec3<f32>(0.0), 1.0, 1.45)"
              : "vec4<f32>(0.8, 0.8, 0.8, 1.0)"

            const surfaceIn = this.getInputSocket(nodeId, "surface", "color", {
              glsl: defaultSurfaceG,
              wgsl: defaultSurfaceW,
              type: "color",
            })

            this.glslStatements.push(`  fragColor = ${surfaceIn.glsl};`)
            this.wgslStatements.push(`  return ${surfaceIn.wgsl};`)
          } else {
            // Intermediate material / postprocess node: pass through any connected upstream shader/color socket.
            let passed: EmittedSocket | undefined
            const preferred = this.findIncomingEdge(nodeId, "surface", false) || this.findIncomingEdge(nodeId, "texture", false)
            if (preferred && this.nodeOutputs.get(preferred.source)?.size) {
              const outs = this.nodeOutputs.get(preferred.source)!
              passed = outs.get(preferred.sourceHandle || "default") || outs.get("default") || Array.from(outs.values())[0]
            }
            if (!passed) {
              for (const e of this.edges) {
                if (e.target !== nodeId) continue
                const outs = this.nodeOutputs.get(e.source)
                if (outs && outs.size > 0) {
                  passed = outs.get(e.sourceHandle || "default") || outs.get("default") || Array.from(outs.values())[0]
                  if (passed) break
                }
              }
            }
            if (passed) {
              nodeOut.set("surface", passed)
              nodeOut.set("color", passed)
              nodeOut.set("default", passed)
            }
          }
          break
        }
      }

      this.nodeOutputs.set(nodeId, nodeOut)

      // Apply OutputNode displacement as screen-space normal perturbation once the displacement branch resolves.
      if (!displacementApplied && dispEdge && nodeId === dispEdge.source && nodeOut.size > 0) {
        displacementApplied = true
        const disp = this.getInputSocket(rootNode.id, "displacement", "vector", {
          glsl: "vec3(0.0)",
          wgsl: "vec3<f32>(0.0)",
          type: "vector",
        }, false)
        this.glslStatements.push(
          `  {`,
          `    vec3 disp_v = ${disp.glsl};`,
          `    float disp_h = (disp_v.x + disp_v.y + disp_v.z) * 0.3333333;`,
          `    vec3 disp_dpdx = dFdx(v_world_pos);`,
          `    vec3 disp_dpdy = dFdy(v_world_pos);`,
          `    vec3 disp_r1 = cross(disp_dpdy, v_normal_evaluated);`,
          `    vec3 disp_r2 = cross(v_normal_evaluated, disp_dpdx);`,
          `    float disp_det = dot(disp_dpdx, disp_r1);`,
          `    vec3 disp_grad = (sign(disp_det) * (dFdx(disp_h) * disp_r1 + dFdy(disp_h) * disp_r2)) / max(abs(disp_det), 1e-5);`,
          `    v_normal_evaluated = safeNormalize(v_normal_evaluated - disp_grad * 0.25);`,
          `  }`
        )
        this.wgslStatements.push(
          `  {`,
          `    let disp_v: vec3<f32> = ${disp.wgsl};`,
          `    let disp_h: f32 = (disp_v.x + disp_v.y + disp_v.z) * 0.3333333;`,
          `    let disp_dpdx: vec3<f32> = dpdx(input.world_pos);`,
          `    let disp_dpdy: vec3<f32> = dpdy(input.world_pos);`,
          `    let disp_r1: vec3<f32> = cross(disp_dpdy, v_normal_evaluated);`,
          `    let disp_r2: vec3<f32> = cross(v_normal_evaluated, disp_dpdx);`,
          `    let disp_det: f32 = dot(disp_dpdx, disp_r1);`,
          `    let disp_grad: vec3<f32> = (sign(disp_det) * (dpdx(disp_h) * disp_r1 + dpdy(disp_h) * disp_r2)) / max(abs(disp_det), 1e-5);`,
          `    v_normal_evaluated = safeNormalize(v_normal_evaluated - disp_grad * 0.25);`,
          `    v_normal_var = v_normal_evaluated;`,
          `  }`
        )
      }
    }

    // 4. Construct complete shader source strings
    const glsl = this.assembleGlsl()
    const wgsl = this.assembleWgsl()

    return {
      glsl,
      wgsl,
      uniforms: this.uniforms,
      ...(this.textures.length > 0 ? { textures: this.textures } : {}),
      isShaderGraph: true,
    }
  }

  private compileMathOp(
    op: string,
    v1: { glsl: string; wgsl: string },
    v2: { glsl: string; wgsl: string }
  ): { exprG: string; exprW: string } {
    switch (op) {
      case "add": return { exprG: `(${v1.glsl} + ${v2.glsl})`, exprW: `(${v1.wgsl} + ${v2.wgsl})` }
      case "subtract": return { exprG: `(${v1.glsl} - ${v2.glsl})`, exprW: `(${v1.wgsl} - ${v2.wgsl})` }
      case "multiply": return { exprG: `(${v1.glsl} * ${v2.glsl})`, exprW: `(${v1.wgsl} * ${v2.wgsl})` }
      case "divide": return { exprG: `safeDiv(${v1.glsl}, ${v2.glsl})`, exprW: `safeDiv(${v1.wgsl}, ${v2.wgsl})` }
      case "power": return { exprG: `pow(max(abs(${v1.glsl}), 1e-6), ${v2.glsl})`, exprW: `pow(max(abs(${v1.wgsl}), 1e-6), ${v2.wgsl})` }
      case "logarithm": return { exprG: `log(max(${v1.glsl}, 1e-6))`, exprW: `log(max(${v1.wgsl}, 1e-6))` }
      case "sqrt": return { exprG: `sqrt(max(${v1.glsl}, 0.0))`, exprW: `sqrt(max(${v1.wgsl}, 0.0))` }
      case "inverse_sqrt": return { exprG: `inversesqrt(max(${v1.glsl}, 1e-6))`, exprW: `inverseSqrt(max(${v1.wgsl}, 1e-6))` }
      case "absolute": return { exprG: `abs(${v1.glsl})`, exprW: `abs(${v1.wgsl})` }
      case "exponent": return { exprG: `exp(${v1.glsl})`, exprW: `exp(${v1.wgsl})` }
      case "minimum": return { exprG: `min(${v1.glsl}, ${v2.glsl})`, exprW: `min(${v1.wgsl}, ${v2.wgsl})` }
      case "maximum": return { exprG: `max(${v1.glsl}, ${v2.glsl})`, exprW: `max(${v1.wgsl}, ${v2.wgsl})` }
      case "less_than": return { exprG: `(${v1.glsl} < ${v2.glsl} ? 1.0 : 0.0)`, exprW: `select(0.0, 1.0, ${v1.wgsl} < ${v2.wgsl})` }
      case "greater_than": return { exprG: `(${v1.glsl} > ${v2.glsl} ? 1.0 : 0.0)`, exprW: `select(0.0, 1.0, ${v1.wgsl} > ${v2.wgsl})` }
      case "sign": return { exprG: `sign(${v1.glsl})`, exprW: `sign(${v1.wgsl})` }
      case "floor": return { exprG: `floor(${v1.glsl})`, exprW: `floor(${v1.wgsl})` }
      case "ceil": return { exprG: `ceil(${v1.glsl})`, exprW: `ceil(${v1.wgsl})` }
      case "truncate": return { exprG: `trunc(${v1.glsl})`, exprW: `trunc(${v1.wgsl})` }
      case "fraction": return { exprG: `fract(${v1.glsl})`, exprW: `fract(${v1.wgsl})` }
      case "modulo": return { exprG: `safeMod(${v1.glsl}, ${v2.glsl})`, exprW: `safeMod(${v1.wgsl}, ${v2.wgsl})` }
      case "sine": return { exprG: `sin(${v1.glsl})`, exprW: `sin(${v1.wgsl})` }
      case "cosine": return { exprG: `cos(${v1.glsl})`, exprW: `cos(${v1.wgsl})` }
      case "tangent": return { exprG: `tan(${v1.glsl})`, exprW: `tan(${v1.wgsl})` }
      case "clamp": return { exprG: `clamp(${v1.glsl}, 0.0, 1.0)`, exprW: `clamp(${v1.wgsl}, 0.0, 1.0)` }
      case "smooth_min":
        return {
          exprG: `smoothMin(${v1.glsl}, ${v2.glsl}, 0.1)`,
          exprW: `smoothMin(${v1.wgsl}, ${v2.wgsl}, 0.1)`,
        }
      case "smooth_max":
        return {
          exprG: `-smoothMin(-${v1.glsl}, -${v2.glsl}, 0.1)`,
          exprW: `-smoothMin(-${v1.wgsl}, -${v2.wgsl}, 0.1)`,
        }
      default:
        return { exprG: `(${v1.glsl} + ${v2.glsl})`, exprW: `(${v1.wgsl} + ${v2.wgsl})` }
    }
  }

  private compileVectorMathOp(
    op: string,
    v1: { glsl: string; wgsl: string },
    v2: { glsl: string; wgsl: string },
    scale: { glsl: string; wgsl: string }
  ): { vectorExpr?: { glsl: string; wgsl: string }; scalarExpr?: { glsl: string; wgsl: string } } {
    switch (op) {
      case "add": return { vectorExpr: { glsl: `(${v1.glsl} + ${v2.glsl})`, wgsl: `(${v1.wgsl} + ${v2.wgsl})` } }
      case "subtract": return { vectorExpr: { glsl: `(${v1.glsl} - ${v2.glsl})`, wgsl: `(${v1.wgsl} - ${v2.wgsl})` } }
      case "multiply": return { vectorExpr: { glsl: `(${v1.glsl} * ${v2.glsl})`, wgsl: `(${v1.wgsl} * ${v2.wgsl})` } }
      case "divide": return { vectorExpr: { glsl: `safeDiv3(${v1.glsl}, ${v2.glsl})`, wgsl: `safeDiv3(${v1.wgsl}, ${v2.wgsl})` } }
      case "cross_product": return { vectorExpr: { glsl: `cross(${v1.glsl}, ${v2.glsl})`, wgsl: `cross(${v1.wgsl}, ${v2.wgsl})` } }
      case "dot_product": return { scalarExpr: { glsl: `dot(${v1.glsl}, ${v2.glsl})`, wgsl: `dot(${v1.wgsl}, ${v2.wgsl})` } }
      case "distance": return { scalarExpr: { glsl: `distance(${v1.glsl}, ${v2.glsl})`, wgsl: `distance(${v1.wgsl}, ${v2.wgsl})` } }
      case "length": return { scalarExpr: { glsl: `length(${v1.glsl})`, wgsl: `length(${v1.wgsl})` } }
      case "scale": return { vectorExpr: { glsl: `(${v1.glsl} * ${scale.glsl})`, wgsl: `(${v1.wgsl} * ${scale.wgsl})` } }
      case "normalize": return { vectorExpr: { glsl: `safeNormalize(${v1.glsl})`, wgsl: `safeNormalize(${v1.wgsl})` } }
      case "absolute": return { vectorExpr: { glsl: `abs(${v1.glsl})`, wgsl: `abs(${v1.wgsl})` } }
      case "minimum": return { vectorExpr: { glsl: `min(${v1.glsl}, ${v2.glsl})`, wgsl: `min(${v1.wgsl}, ${v2.wgsl})` } }
      case "maximum": return { vectorExpr: { glsl: `max(${v1.glsl}, ${v2.glsl})`, wgsl: `max(${v1.wgsl}, ${v2.wgsl})` } }
      case "floor": return { vectorExpr: { glsl: `floor(${v1.glsl})`, wgsl: `floor(${v1.wgsl})` } }
      case "ceil": return { vectorExpr: { glsl: `ceil(${v1.glsl})`, wgsl: `ceil(${v1.wgsl})` } }
      case "fraction": return { vectorExpr: { glsl: `fract(${v1.glsl})`, wgsl: `fract(${v1.wgsl})` } }
      case "modulo": return { vectorExpr: { glsl: `safeMod3(${v1.glsl}, ${v2.glsl})`, wgsl: `safeMod3(${v1.wgsl}, ${v2.wgsl})` } }
      case "sine": return { vectorExpr: { glsl: `sin(${v1.glsl})`, wgsl: `sin(${v1.wgsl})` } }
      case "cosine": return { vectorExpr: { glsl: `cos(${v1.glsl})`, wgsl: `cos(${v1.wgsl})` } }
      case "reflect": return { vectorExpr: { glsl: `reflect(${v1.glsl}, safeNormalize(${v2.glsl}))`, wgsl: `reflect(${v1.wgsl}, safeNormalize(${v2.wgsl}))` } }
      case "refract": return { vectorExpr: { glsl: `refract(${v1.glsl}, safeNormalize(${v2.glsl}), ${scale.glsl})`, wgsl: `refract(${v1.wgsl}, safeNormalize(${v2.wgsl}), ${scale.wgsl})` } }
      default: return { vectorExpr: { glsl: `(${v1.glsl} + ${v2.glsl})`, wgsl: `(${v1.wgsl} + ${v2.wgsl})` } }
    }
  }

  private compileColorBlend(
    mode: string,
    a: string,
    b: string,
    fac: string,
    lang: "glsl" | "wgsl"
  ): string {
    const v4 = lang === "glsl" ? "vec4" : "vec4<f32>"
    switch (mode) {
      case "multiply": return `mix(${a}, ${a} * ${b}, ${fac})`
      case "screen": return `mix(${a}, ${v4}(1.0) - (${v4}(1.0) - ${a}) * (${v4}(1.0) - ${b}), ${fac})`
      case "color_dodge":
        return `mix(${a}, min(${v4}(1.0), ${a} / max(${v4}(1.0) - ${b}, ${v4}(1e-5))), ${fac})`
      case "add": return `mix(${a}, min(${a} + ${b}, ${v4}(1.0)), ${fac})`
      case "subtract": return `mix(${a}, max(${a} - ${b}, ${v4}(0.0)), ${fac})`
      case "divide":
        return `mix(${a}, ${a} / max(${b}, ${v4}(1e-5)), ${fac})`
      case "darken": return `mix(${a}, min(${a}, ${b}), ${fac})`
      case "lighten": return `mix(${a}, max(${a}, ${b}), ${fac})`
      case "difference": return `mix(${a}, abs(${a} - ${b}), ${fac})`
      case "soft_light":
        return `mix(${a}, (${v4}(1.0) - 2.0 * ${b}) * ${a} * ${a} + 2.0 * ${b} * ${a}, ${fac})`
      case "linear_light":
        return `mix(${a}, clamp(${a} + 2.0 * ${b} - ${v4}(1.0), ${v4}(0.0), ${v4}(1.0)), ${fac})`
      case "overlay":
        if (lang === "glsl") {
          return `mix(${a}, mix(2.0 * ${a} * ${b}, 1.0 - 2.0 * (1.0 - ${a}) * (1.0 - ${b}), step(0.5, ${a})), ${fac})`
        }
        return `mix(${a}, select(2.0 * ${a} * ${b}, ${v4}(1.0) - 2.0 * (${v4}(1.0) - ${a}) * (${v4}(1.0) - ${b}), ${a} > ${v4}(0.5)), ${fac})`
      case "mix":
      default:
        return `mix(${a}, ${b}, ${fac})`
    }
  }

  private compileColorRamp(
    id: string,
    factor: { glsl: string; wgsl: string },
    stops: { position: number; color: [number, number, number, number] }[],
    interp: string
  ): { glslCode: string; wgslCode: string } {
    const varG = `ramp_${id}`
    const varW = `ramp_${id}`
    const tVar = `t_${id}`

    if (stops.length === 1) {
      const c = fmtVec4(stops[0].color)
      return {
        glslCode: `  vec4 ${varG} = ${c.glsl};`,
        wgslCode: `  let ${varW}: vec4<f32> = ${c.wgsl};`,
      }
    }

    const firstColor = fmtVec4(stops[0].color)
    const firstPos = fmtFloat(stops[0].position)
    const lastColor = fmtVec4(stops[stops.length - 1].color)
    const linesG: string[] = []
    const linesW: string[] = []

    linesG.push(`  vec4 ${varG} = ${firstColor.glsl}; {`)
    linesG.push(`    float ${tVar} = clamp(${factor.glsl}, 0.0, 1.0);`)
    linesG.push(`    if (${tVar} <= ${firstPos}) { ${varG} = ${firstColor.glsl}; }`)

    linesW.push(`  var ${varW}: vec4<f32> = ${firstColor.wgsl}; {`)
    linesW.push(`    let ${tVar}: f32 = clamp(${factor.wgsl}, 0.0, 1.0);`)
    linesW.push(`    if (${tVar} <= ${firstPos}) { ${varW} = ${firstColor.wgsl}; }`)

    for (let i = 0; i < stops.length - 1; i++) {
      const s0 = stops[i]
      const s1 = stops[i + 1]
      const p0 = fmtFloat(s0.position)
      const p1 = fmtFloat(s1.position)
      const c0 = fmtVec4(s0.color)
      const c1 = fmtVec4(s1.color)

      let fG = `clamp((${tVar} - ${p0}) / max(${p1} - ${p0}, 1e-6), 0.0, 1.0)`
      let fW = `clamp((${tVar} - ${p0}) / max(${p1} - ${p0}, 1e-6), 0.0, 1.0)`
      if (interp === "ease") {
        fG = `smoothstep(0.0, 1.0, ${fG})`
        fW = `smoothstep(0.0, 1.0, ${fW})`
      } else if (interp === "constant") {
        fG = `0.0`
        fW = `0.0`
      }

      linesG.push(`    else if (${tVar} < ${p1}) { ${varG} = mix(${c0.glsl}, ${c1.glsl}, ${fG}); }`)
      linesW.push(`    else if (${tVar} < ${p1}) { ${varW} = mix(${c0.wgsl}, ${c1.wgsl}, ${fW}); }`)
    }

    linesG.push(`    else { ${varG} = ${lastColor.glsl}; }`)
    linesG.push(`  }`)
    linesW.push(`    else { ${varW} = ${lastColor.wgsl}; }`)
    linesW.push(`  }`)

    return {
      glslCode: linesG.join("\n"),
      wgslCode: linesW.join("\n"),
    }
  }

  private assembleGlsl(): string {
    return `#version 300 es
precision highp float;

in vec3 v_world_pos;
in vec2 v_uv;
in vec3 v_normal;
out vec4 fragColor;

uniform float u_time;
${this.uniformDefsGlsl.join("\n")}
${this.textureDefsGlsl.join("\n")}

// --- Shader Node Library Functions ---
float safeDiv(float a, float b) {
  float denom = abs(b) < 1e-6 ? (b < 0.0 ? -1e-6 : 1e-6) : b;
  return a / denom;
}

vec3 safeDiv3(vec3 a, vec3 b) {
  return vec3(safeDiv(a.x, b.x), safeDiv(a.y, b.y), safeDiv(a.z, b.z));
}

float safeMod(float a, float b) {
  float d = max(abs(b), 1e-6);
  return mod(a, d);
}

vec3 safeMod3(vec3 a, vec3 b) {
  return vec3(safeMod(a.x, b.x), safeMod(a.y, b.y), safeMod(a.z, b.z));
}

vec3 safeNormalize(vec3 v) {
  float lenSq = dot(v, v);
  return lenSq > 1e-8 ? v * inversesqrt(max(lenSq, 1e-8)) : vec3(0.0);
}

float smoothMin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(k, 1e-6), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

// Procedural 3D Simplex, Perlin & Voronoi Noise
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 1.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }

float snoise3d(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
             i.z + vec4(0.0, i1.z, i2.z, 1.0))
           + i.y + vec4(0.0, i1.y, i2.y, 1.0))
           + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 42.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx) * 2.0 - 1.0;
}

float pnoise3d(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(safeNormalize(hash33(i + vec3(0.0, 0.0, 0.0))), f - vec3(0.0, 0.0, 0.0));
  float n100 = dot(safeNormalize(hash33(i + vec3(1.0, 0.0, 0.0))), f - vec3(1.0, 0.0, 0.0));
  float n010 = dot(safeNormalize(hash33(i + vec3(0.0, 1.0, 0.0))), f - vec3(0.0, 1.0, 0.0));
  float n110 = dot(safeNormalize(hash33(i + vec3(1.0, 1.0, 0.0))), f - vec3(1.0, 1.0, 0.0));
  float n001 = dot(safeNormalize(hash33(i + vec3(0.0, 0.0, 1.0))), f - vec3(0.0, 0.0, 1.0));
  float n101 = dot(safeNormalize(hash33(i + vec3(1.0, 0.0, 1.0))), f - vec3(1.0, 0.0, 1.0));
  float n011 = dot(safeNormalize(hash33(i + vec3(0.0, 1.0, 1.0))), f - vec3(0.0, 1.0, 1.0));
  float n111 = dot(safeNormalize(hash33(i + vec3(1.0, 1.0, 1.0))), f - vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
    u.z
  ) * 1.15;
}

vec3 warpNoiseCoord3d(vec3 p, float distortion) {
  if (abs(distortion) <= 1e-6) return p;
  vec3 warp = vec3(
    snoise3d(p),
    snoise3d(p + vec3(5.2, 1.3, 2.8)),
    snoise3d(p + vec3(1.7, 9.2, 4.1))
  );
  return p + warp * distortion;
}

float fbmSimplex3d(vec3 p_in, float detail, float roughness, float distortion) {
  vec3 p = warpNoiseCoord3d(p_in, distortion);
  float sum = 0.0;
  float normSum = 0.0;
  float amp = 1.0;
  float rough = clamp(roughness, 0.0, 1.0);
  float octaves = clamp(detail, 1.0, 8.0);
  for (int i = 0; i < 8; i++) {
    float w = clamp(octaves - float(i), 0.0, 1.0);
    if (w <= 0.0) break;
    sum += w * amp * snoise3d(p);
    normSum += w * amp;
    p *= 2.0;
    amp *= rough;
  }
  return (sum / max(normSum, 1e-6)) * 0.5 + 0.5;
}

float fbmPerlin3d(vec3 p_in, float detail, float roughness, float distortion) {
  vec3 p = warpNoiseCoord3d(p_in, distortion);
  float sum = 0.0;
  float normSum = 0.0;
  float amp = 1.0;
  float rough = clamp(roughness, 0.0, 1.0);
  float octaves = clamp(detail, 1.0, 8.0);
  for (int i = 0; i < 8; i++) {
    float w = clamp(octaves - float(i), 0.0, 1.0);
    if (w <= 0.0) break;
    sum += w * amp * pnoise3d(p);
    normSum += w * amp;
    p *= 2.0;
    amp *= rough;
  }
  return clamp((sum / max(normSum, 1e-6)) * 0.5 + 0.5, 0.0, 1.0);
}

float voronoi3d(vec3 p) {
  vec3 b = floor(p);
  vec3 f = fract(p);
  float d = 8.0;
  for (int z = -1; z <= 1; z++) {
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec3 g = vec3(float(x), float(y), float(z));
        vec3 o = fract(sin(vec3(dot(b + g, vec3(127.1, 311.7, 74.7)),
                                dot(b + g, vec3(269.5, 183.3, 246.1)),
                                dot(b + g, vec3(113.5, 271.9, 124.6)))) * 43758.5453);
        d = min(d, length(g + o - f));
      }
    }
  }
  return d;
}

float voronoiDistorted3d(vec3 p, float distortion) {
  return voronoi3d(warpNoiseCoord3d(p, distortion));
}

// GGX Microfacet Cook-Torrance PBR BRDF Evaluation
vec4 evaluatePbrBsdf(vec3 baseColor, float metallic, float roughness, vec3 N, vec3 V, vec3 emission, float alpha, float ior) {
  vec3 L = normalize(vec3(1.0, 2.0, 1.5));
  vec3 H = safeNormalize(L + V);
  float NdotL = max(dot(N, L), 0.0);
  float NdotV = max(dot(N, V), 0.0);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);

  float r = max(roughness, 0.04);
  float a2 = r * r * r * r;
  float denom = (NdotH * NdotH * (a2 - 1.0) + 1.0);
  float D = a2 / (3.14159265 * denom * denom);

  float k = (r + 1.0) * (r + 1.0) / 8.0;
  float G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));

  float iorRatio = (ior - 1.0) / max(ior + 1.0, 1e-4);
  float dielectricF0 = clamp(iorRatio * iorRatio, 0.0, 1.0);
  vec3 F0 = mix(vec3(dielectricF0), baseColor, metallic);
  vec3 F = F0 + (1.0 - F0) * pow(clamp(1.0 - VdotH, 0.0, 1.0), 5.0);

  vec3 specular = (D * G * F) / max(4.0 * NdotV * NdotL, 0.001);
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);
  vec3 diffuse = kD * baseColor / 3.14159265;

  vec3 ambient = vec3(0.08) * baseColor;
  vec3 color = (diffuse + specular) * NdotL * 3.14159265 + ambient + emission;
  return vec4(color, alpha);
}

void main() {
  vec3 dX = dFdx(v_world_pos);
  vec3 dY = dFdy(v_world_pos);
  vec3 crossNorm = cross(dX, dY);
  vec3 v_normal_evaluated = length(v_normal) > 0.1
      ? safeNormalize(v_normal)
      : (length(crossNorm) > 1e-5 ? safeNormalize(crossNorm) : vec3(0.0, 1.0, 0.0));

  vec3 viewDir = safeNormalize(vec3(0.0, 2.0, 4.0) - v_world_pos);
  if (dot(v_normal_evaluated, viewDir) < 0.0) {
    v_normal_evaluated = -v_normal_evaluated;
  }

${this.glslStatements.join("\n")}
}
`
  }

  private assembleWgsl(): string {
    const textureBindingsWgsl = this.textureDefsWgsl.length > 0
      ? `@group(0) @binding(1) var u_sn_sampler: sampler;\n${this.textureDefsWgsl.join("\n")}\n\n`
      : ""

    return `struct Uniforms {
  mvp: mat4x4<f32>,
  time: f32,
${this.uniformStructWgsl.join("\n")}
}

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
${textureBindingsWgsl}
struct VertexInput {
  @location(0) position: vec3<f32>,
}

struct VertexOutput {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) world_pos: vec3<f32>,
  @location(1) uv: vec2<f32>,
}

@vertex
fn vertex_main(input: VertexInput) -> VertexOutput {
  var output: VertexOutput;
  output.clip_position = uniforms.mvp * vec4<f32>(input.position, 1.0);
  output.world_pos = input.position;
  output.uv = vec2<f32>(
    atan2(input.position.z, input.position.x) / 6.2831853 + 0.5,
    input.position.y * 0.5 + 0.5
  );
  return output;
}

fn safeDiv(a: f32, b: f32) -> f32 {
  let eps = select(1e-6, -1e-6, b < 0.0);
  let denom = select(b, eps, abs(b) < 1e-6);
  return a / denom;
}

fn safeDiv3(a: vec3<f32>, b: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(safeDiv(a.x, b.x), safeDiv(a.y, b.y), safeDiv(a.z, b.z));
}

fn safeMod(a: f32, b: f32) -> f32 {
  let d = max(abs(b), 1e-6);
  return a - d * floor(a / d);
}

fn safeMod3(a: vec3<f32>, b: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(safeMod(a.x, b.x), safeMod(a.y, b.y), safeMod(a.z, b.z));
}

fn safeNormalize(v: vec3<f32>) -> vec3<f32> {
  let lenSq = dot(v, v);
  return select(vec3<f32>(0.0), v * inverseSqrt(max(lenSq, 1e-8)), lenSq > 1e-8);
}

fn smoothMin(a: f32, b: f32, k: f32) -> f32 {
  let h = clamp(0.5 + 0.5 * (b - a) / max(k, 1e-6), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

fn rgb2hsv(c: vec3<f32>) -> vec3<f32> {
  let K = vec4<f32>(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  let p = select(vec4<f32>(c.g, c.b, K.x, K.y), vec4<f32>(c.b, c.g, K.w, K.z), c.b < c.g);
  let q = select(vec4<f32>(c.r, p.y, p.z, p.x), vec4<f32>(p.x, p.y, p.w, c.r), p.x < c.r);
  let d = q.x - min(q.w, q.y);
  let e = 1.0e-10;
  return vec3<f32>(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

fn hsv2rgb(c: vec3<f32>) -> vec3<f32> {
  let K = vec4<f32>(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3<f32>(0.0), vec3<f32>(1.0)), c.y);
}

fn mod289_3(x: vec3<f32>) -> vec3<f32> {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

fn mod289_4(x: vec4<f32>) -> vec4<f32> {
  return x - floor(x * (1.0 / 289.0)) * 289.0;
}

fn permute4(x: vec4<f32>) -> vec4<f32> {
  return mod289_4(((x * 34.0) + vec4<f32>(1.0)) * x);
}

fn taylorInvSqrt4(r: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(1.79284291400159) - 0.85373472095314 * r;
}

fn snoise3d(v: vec3<f32>) -> f32 {
  let C = vec2<f32>(1.0 / 6.0, 1.0 / 3.0);
  let D = vec4<f32>(0.0, 0.5, 1.0, 2.0);
  var i = floor(v + vec3<f32>(dot(v, C.yyy)));
  let x0 = v - i + vec3<f32>(dot(i, C.xxx));
  let g = step(x0.yzx, x0.xyz);
  let l = vec3<f32>(1.0) - g;
  let i1 = min(g.xyz, l.zxy);
  let i2 = max(g.xyz, l.zxy);
  let x1 = x0 - i1 + C.xxx;
  let x2 = x0 - i2 + C.yyy;
  let x3 = x0 - D.yyy;
  i = mod289_3(i);
  let p = permute4(permute4(permute4(
             vec4<f32>(i.z) + vec4<f32>(0.0, i1.z, i2.z, 1.0))
           + vec4<f32>(i.y) + vec4<f32>(0.0, i1.y, i2.y, 1.0))
           + vec4<f32>(i.x) + vec4<f32>(0.0, i1.x, i2.x, 1.0));
  let n_: f32 = 0.142857142857;
  let ns = n_ * D.wyz - D.xzx;
  let j = p - 49.0 * floor(p * ns.z * ns.z);
  let x_ = floor(j * ns.z);
  let y_ = floor(j - 7.0 * x_);
  let x = x_ * ns.x + ns.yyyy;
  let y = y_ * ns.x + ns.yyyy;
  let h = vec4<f32>(1.0) - abs(x) - abs(y);
  let b0 = vec4<f32>(x.xy, y.xy);
  let b1 = vec4<f32>(x.zw, y.zw);
  let s0 = floor(b0) * 2.0 + vec4<f32>(1.0);
  let s1 = floor(b1) * 2.0 + vec4<f32>(1.0);
  let sh = -step(h, vec4<f32>(0.0));
  let a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  let a1 = b1.xzyw + s1.xzyw * sh.zzww;
  var p0 = vec3<f32>(a0.xy, h.x);
  var p1 = vec3<f32>(a0.zw, h.y);
  var p2 = vec3<f32>(a1.xy, h.z);
  var p3 = vec3<f32>(a1.zw, h.w);
  let norm = taylorInvSqrt4(vec4<f32>(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x;
  p1 *= norm.y;
  p2 *= norm.z;
  p3 *= norm.w;
  var m = max(vec4<f32>(0.6) - vec4<f32>(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), vec4<f32>(0.0));
  m = m * m;
  return 42.0 * dot(m * m, vec4<f32>(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}

fn hash33(p3_in: vec3<f32>) -> vec3<f32> {
  var p3 = fract(p3_in * vec3<f32>(0.1031, 0.1030, 0.0973));
  p3 += vec3<f32>(dot(p3, p3.yxz + vec3<f32>(33.33)));
  return fract((p3.xxy + p3.yxx) * p3.zyx) * 2.0 - vec3<f32>(1.0);
}

fn pnoise3d(p: vec3<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - vec3<f32>(15.0)) + vec3<f32>(10.0));
  let n000 = dot(safeNormalize(hash33(i + vec3<f32>(0.0, 0.0, 0.0))), f - vec3<f32>(0.0, 0.0, 0.0));
  let n100 = dot(safeNormalize(hash33(i + vec3<f32>(1.0, 0.0, 0.0))), f - vec3<f32>(1.0, 0.0, 0.0));
  let n010 = dot(safeNormalize(hash33(i + vec3<f32>(0.0, 1.0, 0.0))), f - vec3<f32>(0.0, 1.0, 0.0));
  let n110 = dot(safeNormalize(hash33(i + vec3<f32>(1.0, 1.0, 0.0))), f - vec3<f32>(1.0, 1.0, 0.0));
  let n001 = dot(safeNormalize(hash33(i + vec3<f32>(0.0, 0.0, 1.0))), f - vec3<f32>(0.0, 0.0, 1.0));
  let n101 = dot(safeNormalize(hash33(i + vec3<f32>(1.0, 0.0, 1.0))), f - vec3<f32>(1.0, 0.0, 1.0));
  let n011 = dot(safeNormalize(hash33(i + vec3<f32>(0.0, 1.0, 1.0))), f - vec3<f32>(0.0, 1.0, 1.0));
  let n111 = dot(safeNormalize(hash33(i + vec3<f32>(1.0, 1.0, 1.0))), f - vec3<f32>(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
    u.z
  ) * 1.15;
}

fn warpNoiseCoord3d(p: vec3<f32>, distortion: f32) -> vec3<f32> {
  if (abs(distortion) <= 1e-6) {
    return p;
  }
  let warp = vec3<f32>(
    snoise3d(p),
    snoise3d(p + vec3<f32>(5.2, 1.3, 2.8)),
    snoise3d(p + vec3<f32>(1.7, 9.2, 4.1))
  );
  return p + warp * distortion;
}

fn fbmSimplex3d(p_in: vec3<f32>, detail: f32, roughness: f32, distortion: f32) -> f32 {
  var p = warpNoiseCoord3d(p_in, distortion);
  var sum: f32 = 0.0;
  var normSum: f32 = 0.0;
  var amp: f32 = 1.0;
  let rough = clamp(roughness, 0.0, 1.0);
  let octaves = clamp(detail, 1.0, 8.0);
  for (var i: i32 = 0; i < 8; i++) {
    let w = clamp(octaves - f32(i), 0.0, 1.0);
    if (w <= 0.0) { break; }
    sum += w * amp * snoise3d(p);
    normSum += w * amp;
    p *= 2.0;
    amp *= rough;
  }
  return (sum / max(normSum, 1e-6)) * 0.5 + 0.5;
}

fn fbmPerlin3d(p_in: vec3<f32>, detail: f32, roughness: f32, distortion: f32) -> f32 {
  var p = warpNoiseCoord3d(p_in, distortion);
  var sum: f32 = 0.0;
  var normSum: f32 = 0.0;
  var amp: f32 = 1.0;
  let rough = clamp(roughness, 0.0, 1.0);
  let octaves = clamp(detail, 1.0, 8.0);
  for (var i: i32 = 0; i < 8; i++) {
    let w = clamp(octaves - f32(i), 0.0, 1.0);
    if (w <= 0.0) { break; }
    sum += w * amp * pnoise3d(p);
    normSum += w * amp;
    p *= 2.0;
    amp *= rough;
  }
  return clamp((sum / max(normSum, 1e-6)) * 0.5 + 0.5, 0.0, 1.0);
}

fn voronoi3d(p: vec3<f32>) -> f32 {
  let b = floor(p);
  let f = fract(p);
  var d: f32 = 8.0;
  for (var z: i32 = -1; z <= 1; z++) {
    for (var y: i32 = -1; y <= 1; y++) {
      for (var x: i32 = -1; x <= 1; x++) {
        let g = vec3<f32>(f32(x), f32(y), f32(z));
        let o = fract(sin(vec3<f32>(dot(b + g, vec3<f32>(127.1, 311.7, 74.7)),
                                    dot(b + g, vec3<f32>(269.5, 183.3, 246.1)),
                                    dot(b + g, vec3<f32>(113.5, 271.9, 124.6)))) * 43758.5453);
        d = min(d, length(g + o - f));
      }
    }
  }
  return d;
}

fn voronoiDistorted3d(p: vec3<f32>, distortion: f32) -> f32 {
  return voronoi3d(warpNoiseCoord3d(p, distortion));
}

fn evaluatePbrBsdf(baseColor: vec3<f32>, metallic: f32, roughness: f32, N: vec3<f32>, V: vec3<f32>, emission: vec3<f32>, alpha: f32, ior: f32) -> vec4<f32> {
  let L = normalize(vec3<f32>(1.0, 2.0, 1.5));
  let H = safeNormalize(L + V);
  let NdotL = max(dot(N, L), 0.0);
  let NdotV = max(dot(N, V), 0.0);
  let NdotH = max(dot(N, H), 0.0);
  let VdotH = max(dot(V, H), 0.0);

  let r = max(roughness, 0.04);
  let a2 = r * r * r * r;
  let denom = (NdotH * NdotH * (a2 - 1.0) + 1.0);
  let D = a2 / (3.14159265 * denom * denom);

  let k = (r + 1.0) * (r + 1.0) / 8.0;
  let G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));

  let iorRatio = (ior - 1.0) / max(ior + 1.0, 1e-4);
  let dielectricF0 = clamp(iorRatio * iorRatio, 0.0, 1.0);
  let F0 = mix(vec3<f32>(dielectricF0), baseColor, metallic);
  let F = F0 + (vec3<f32>(1.0) - F0) * pow(clamp(1.0 - VdotH, 0.0, 1.0), 5.0);

  let specular = (D * G * F) / max(4.0 * NdotV * NdotL, 0.001);
  let kD = (vec3<f32>(1.0) - F) * (1.0 - metallic);
  let diffuse = kD * baseColor / 3.14159265;

  let ambient = vec3<f32>(0.08) * baseColor;
  let color = (diffuse + specular) * NdotL * 3.14159265 + ambient + emission;
  return vec4<f32>(color, alpha);
}

@fragment
fn fragment_main(input: VertexOutput) -> @location(0) vec4<f32> {
  let dX = dpdx(input.world_pos);
  let dY = dpdy(input.world_pos);
  let crossNorm = cross(dX, dY);
  var v_normal_evaluated = select(vec3<f32>(0.0, 1.0, 0.0), safeNormalize(crossNorm), length(crossNorm) > 1e-5);
  let viewDir = safeNormalize(vec3<f32>(0.0, 2.0, 4.0) - input.world_pos);
  if (dot(v_normal_evaluated, viewDir) < 0.0) {
    v_normal_evaluated = -v_normal_evaluated;
  }
  var v_normal_var = v_normal_evaluated;

${this.wgslStatements.join("\n")}
}
`
  }
}

export function compileShaderGraph(nodes: Node<any>[], edges: Edge[]): CompiledShaderResult {
  const compiler = new ShaderGraphCompiler(nodes, edges)
  return compiler.compile()
}
