import type { AIToolDefinition, AIToolPropertySchema } from "../types"

export const ALL_AI_TOOLS: AIToolDefinition[] = [
  // =========================================================================
  // Read tools (non-mutating inspection)
  // =========================================================================
  {
    name: "get_project_state",
    description:
      "Get a summary of the current Shader Studio workspace: active backend, active editor tab, shader line counts, node/edge counts, unsaved state, active uniforms, environment preset, and latest compile error.",
    category: "read",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "read_shader",
    description:
      "Read shader source code for a stage ('render', 'vertex', or 'compute'), optionally sliced to a 1-based inclusive line range, with numbered lines.",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        stage: {
          type: "string",
          enum: ["render", "vertex", "compute"],
          description: "Shader stage to read.",
        },
        startLine: {
          type: "integer",
          description: "Optional 1-based inclusive start line number.",
        },
        endLine: {
          type: "integer",
          description: "Optional 1-based inclusive end line number.",
        },
      },
      required: ["stage"],
      additionalProperties: false,
    },
  },
  {
    name: "get_diagnostics",
    description:
      "Get current compiler error/warning diagnostics parsed with line and column numbers, plus active backend and performance metrics.",
    category: "read",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "capture_viewport",
    description:
      "Capture the current rendered viewport canvas frame as a base64 PNG image along with FPS/frame-time telemetry and diagnostics.",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        width: {
          type: "number",
          description: "Optional output image width in pixels.",
        },
        height: {
          type: "number",
          description: "Optional output image height in pixels.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_graph",
    description:
      "Inspect the current node graph (nodes, edges, and compiled render queue summary).",
    category: "read",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "list_uniforms",
    description:
      "List all parsed shader uniforms, current uniform values in the store, graph uniforms, and audio modulation bindings.",
    category: "read",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "get_render_settings",
    description:
      "Get current fidelity render settings (renderMode, shadows, antiAliasing, ssao, ssr, dof, atmosphere, gbufferDebugView) and environment lighting settings.",
    category: "read",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "list_templates",
    description:
      "List all curated built-in production shader templates (id, name, category, geometry, and whether graph-based).",
    category: "read",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },

  // =========================================================================
  // Reversible write tools
  // =========================================================================
  {
    name: "patch_shader",
    description:
      "Apply targeted search-and-replace edits to a shader stage ('render', 'vertex', or 'compute'), preserving Monaco undo history and compiling on the live GPU adapter. Each search string must match exactly once.",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        stage: {
          type: "string",
          enum: ["render", "vertex", "compute"],
          description: "Shader stage to patch.",
        },
        edits: {
          type: "array",
          description: "Ordered list of exact search/replace blocks.",
          items: {
            type: "object",
            properties: {
              search: {
                type: "string",
                description: "Exact existing code snippet that matches uniquely in the shader.",
              },
              replace: {
                type: "string",
                description: "Replacement code snippet.",
              },
            },
            required: ["search", "replace"],
            additionalProperties: false,
          },
        },
        description: {
          type: "string",
          description: "Short description of the edit for checkpoint history.",
        },
        dryRun: {
          type: "boolean",
          description: "If true, compile-check the patched shader and restore prior state without persisting edits.",
        },
      },
      required: ["stage", "edits"],
      additionalProperties: false,
    },
  },
  {
    name: "set_uniforms",
    description:
      "Update one or more uniform values in the project store and push them to the active GPU adapter. Accepts { type, value } objects or raw primitives (number, boolean, number[]).",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        values: {
          type: "object",
          description: "Map of uniform name to value (e.g. { u_speed: 1.5, u_color: [1, 0.2, 0.5] }).",
        },
      },
      required: ["values"],
      additionalProperties: false,
    },
  },
  {
    name: "upsert_graph_nodes",
    description:
      "Insert or update nodes in the node graph, compile the graph, publish renderQueue/generated sources, and trigger recompile. Setting replaceGraph=true over a non-empty custom graph requires user confirmation.",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        nodes: {
          type: "array",
          description: "Array of graph nodes to insert or update by id.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Unique node identifier." },
              type: { type: "string", description: "React Flow node type (defaults to data.type)." },
              position: {
                type: "object",
                properties: {
                  x: { type: "number" },
                  y: { type: "number" },
                },
                required: ["x", "y"],
              },
              data: {
                type: "object",
                description: "Node payload containing a valid `type` field.",
                properties: {
                  type: { type: "string" },
                },
                required: ["type"],
              },
            },
            required: ["id", "data"],
          },
        },
        replaceGraph: {
          type: "boolean",
          description: "If true, replace all existing graph nodes instead of merging by id.",
        },
      },
      required: ["nodes"],
      additionalProperties: false,
    },
  },
  {
    name: "connect_graph_edges",
    description:
      "Connect edges between existing nodes in the node graph, compile the graph, and publish updated sources/renderQueue.",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        edges: {
          type: "array",
          description: "Edges to connect between node IDs.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              source: { type: "string" },
              target: { type: "string" },
              sourceHandle: { type: "string" },
              targetHandle: { type: "string" },
            },
            required: ["source", "target"],
          },
        },
        replaceEdges: {
          type: "boolean",
          description: "If true, replace all existing graph edges with the provided list.",
        },
      },
      required: ["edges"],
      additionalProperties: false,
    },
  },
  {
    name: "remove_graph_nodes",
    description:
      "Remove nodes (and any edges attached to them) from the node graph, then recompile and publish.",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        nodeIds: {
          type: "array",
          description: "IDs of nodes to remove.",
          items: { type: "string" },
        },
      },
      required: ["nodeIds"],
      additionalProperties: false,
    },
  },
  {
    name: "set_environment",
    description:
      "Update IBL environment lighting settings (preset, customTextureSrc, exposure, rotation, showSkybox, timeOfDay) and push to the live adapter.",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        preset: {
          type: "string",
          enum: [
            "studio_warm",
            "cyberpunk_neon",
            "sunset",
            "nebula",
            "clean_neutral",
            "daylight",
            "atmosphere",
            "custom",
          ],
          description: "Environment lighting preset.",
        },
        customTextureSrc: {
          type: "string",
          description: "Custom HDR/image URL or data URI when preset is 'custom'.",
        },
        exposure: {
          type: "number",
          description: "Environment exposure multiplier (clamped to [0.1, 4.0]).",
        },
        rotation: {
          type: "number",
          description: "Environment rotation in degrees.",
        },
        showSkybox: {
          type: "boolean",
          description: "Whether the skybox is visible in the background.",
        },
        timeOfDay: {
          type: "number",
          description: "Atmosphere solar time of day (0..24 hours).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "set_render_settings",
    description:
      "Update fidelity render settings (renderMode, antiAliasing, gbufferDebugView, shadows, ssao, ssr, dof, atmosphere) and apply to the active adapter.",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        renderMode: {
          type: "string",
          enum: ["forward", "deferred"],
        },
        antiAliasing: {
          type: "string",
          enum: ["none", "fxaa", "taa"],
        },
        gbufferDebugView: {
          type: "string",
          enum: ["none", "albedo", "normal", "roughness", "metallic", "depth", "motion"],
        },
        shadows: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            resolution: { type: "integer" },
            filterMode: { type: "string", enum: ["pcf", "vsm"] },
            bias: { type: "number" },
            normalBias: { type: "number" },
            pointShadows: { type: "boolean" },
          },
        },
        ssao: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            radius: { type: "number" },
            intensity: { type: "number" },
            sampleCount: { type: "integer" },
            bias: { type: "number" },
          },
        },
        ssr: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            maxSteps: { type: "integer" },
            thickness: { type: "number" },
            falloff: { type: "number" },
            maxRoughness: { type: "number" },
            iblBlend: { type: "number" },
          },
        },
        dof: {
          type: "object",
          properties: {
            enabled: { type: "boolean" },
            focalDistance: { type: "number" },
            aperture: { type: "number" },
            bokehShape: {
              type: "string",
              enum: ["circle", "circular", "hexagon", "hexagonal", "octagon", "octagonal"],
            },
            maxBlur: { type: "number" },
          },
        },
        atmosphere: {
          type: "object",
          properties: {
            timeOfDay: { type: "number" },
            sunIntensity: { type: "number" },
            turbidity: { type: "number" },
            solarElevationDeg: { type: "number" },
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "set_backend",
    description:
      "Switch the active graphics backend ('webgpu', 'webgl2', or 'threejs') and await adapter initialization.",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        backend: {
          type: "string",
          enum: ["webgpu", "webgl2", "threejs"],
          description: "Graphics backend to activate.",
        },
      },
      required: ["backend"],
      additionalProperties: false,
    },
  },
  {
    name: "transpile_shader",
    description:
      "Transpile shader source code into Unity URP HLSL, Godot 4 Spatial, Shadertoy GLSL, WebGPU WGSL, or React Three Fiber (R3F).",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description: "Shader source code to transpile.",
        },
        target: {
          type: "string",
          enum: ["unity", "godot", "shadertoy", "wgsl", "r3f"],
          description: "Target engine or shader format.",
        },
        shaderName: {
          type: "string",
          description: "Optional shader/material name.",
        },
        uniforms: {
          type: "object",
          description: "Optional uniform values ({ type, value } objects or raw primitives).",
        },
      },
      required: ["source", "target"],
      additionalProperties: false,
    },
  },

  // =========================================================================
  // Destructive / confirmable tools
  // =========================================================================
  {
    name: "write_shader",
    description:
      "Replace the complete source code of a shader stage ('render', 'vertex', or 'compute'), preserving Monaco undo history and compiling on the GPU. Requires user confirmation when overwriting non-empty unsaved edits.",
    category: "destructive",
    parameters: {
      type: "object",
      properties: {
        stage: {
          type: "string",
          enum: ["render", "vertex", "compute"],
          description: "Shader stage to overwrite.",
        },
        source: {
          type: "string",
          description: "Full shader source code.",
        },
        description: {
          type: "string",
          description: "Short summary of the change.",
        },
        dryRun: {
          type: "boolean",
          description: "If true, compile-check without persisting changes.",
        },
      },
      required: ["stage", "source"],
      additionalProperties: false,
    },
  },
  {
    name: "load_template",
    description:
      "Load a curated built-in production shader template by ID into the workspace, updating sources, uniforms, and node graph.",
    category: "destructive",
    parameters: {
      type: "object",
      properties: {
        templateId: {
          type: "string",
          description: "Template ID from list_templates.",
        },
        backend: {
          type: "string",
          enum: ["webgpu", "webgl2", "threejs"],
          description: "Optional backend to activate for the template.",
        },
      },
      required: ["templateId"],
      additionalProperties: false,
    },
  },
]

const TOOL_MAP = new Map<string, AIToolDefinition>(ALL_AI_TOOLS.map((t) => [t.name, t]))

export function getToolDefinition(name: string): AIToolDefinition | undefined {
  return TOOL_MAP.get(name)
}

export interface ToolValidationResult {
  valid: boolean
  errors: string[]
  normalizedArgs?: Record<string, unknown>
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function validateValueAgainstSchema(
  value: unknown,
  schema: AIToolPropertySchema,
  path: string,
  errors: string[]
): void {
  switch (schema.type) {
    case "string": {
      if (typeof value !== "string") {
        errors.push(`${path} must be a string`)
        return
      }
      if (schema.enum && !schema.enum.includes(value)) {
        errors.push(`${path} must be one of: ${schema.enum.join(", ")}`)
      }
      break
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push(`${path} must be a finite number`)
      }
      break
    }
    case "integer": {
      if (typeof value !== "number" || !Number.isInteger(value)) {
        errors.push(`${path} must be an integer`)
      }
      break
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        errors.push(`${path} must be a boolean`)
      }
      break
    }
    case "array": {
      if (!Array.isArray(value)) {
        errors.push(`${path} must be an array`)
        return
      }
      if (schema.items) {
        for (let i = 0; i < value.length; i++) {
          validateValueAgainstSchema(value[i], schema.items, `${path}[${i}]`, errors)
        }
      }
      break
    }
    case "object": {
      if (!isPlainObject(value)) {
        errors.push(`${path} must be an object`)
        return
      }
      if (schema.required) {
        for (const reqKey of schema.required) {
          if (value[reqKey] === undefined) {
            errors.push(`${path}.${reqKey} is required`)
          }
        }
      }
      if (schema.properties) {
        for (const [k, v] of Object.entries(value)) {
          if (v === undefined) continue
          const propSchema = schema.properties[k]
          if (!propSchema) {
            if (schema.additionalProperties === false) {
              errors.push(`${path}.${k} is not an allowed property`)
            }
            continue
          }
          validateValueAgainstSchema(v, propSchema, `${path}.${k}`, errors)
        }
      }
      break
    }
  }
}

export function validateToolArgs(name: string, rawArgs: unknown): ToolValidationResult {
  const def = getToolDefinition(name)
  if (!def) {
    return { valid: false, errors: [`Unknown tool: "${name}"`] }
  }

  const args = rawArgs === undefined ? {} : rawArgs
  if (!isPlainObject(args)) {
    return { valid: false, errors: [`Arguments for ${name} must be a JSON object`] }
  }

  const errors: string[] = []
  validateValueAgainstSchema(args, def.parameters, "arguments", errors)

  if (errors.length === 0) {
    if (name === "read_shader") {
      const startLine = args.startLine as number | undefined
      const endLine = args.endLine as number | undefined
      if (startLine !== undefined && startLine < 1) {
        errors.push("arguments.startLine must be >= 1")
      }
      if (endLine !== undefined && endLine < 1) {
        errors.push("arguments.endLine must be >= 1")
      }
      if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
        errors.push("arguments.endLine must be >= arguments.startLine")
      }
    } else if (name === "capture_viewport") {
      const width = args.width as number | undefined
      const height = args.height as number | undefined
      if (width !== undefined && width <= 0) errors.push("arguments.width must be > 0")
      if (height !== undefined && height <= 0) errors.push("arguments.height must be > 0")
    } else if (name === "patch_shader") {
      const edits = args.edits as Array<{ search: string; replace: string }>
      if (edits.length === 0) {
        errors.push("arguments.edits must contain at least one edit")
      } else {
        edits.forEach((edit, idx) => {
          if (edit.search.length === 0) {
            errors.push(`arguments.edits[${idx}].search must be non-empty`)
          }
        })
      }
    } else if (name === "set_uniforms") {
      const values = args.values as Record<string, unknown>
      if (Object.keys(values).length === 0) {
        errors.push("arguments.values must contain at least one uniform entry")
      }
    } else if (name === "upsert_graph_nodes") {
      const nodes = args.nodes as Array<{ id: string; data: { type: string } }>
      if (nodes.length === 0) {
        errors.push("arguments.nodes must contain at least one node")
      } else {
        nodes.forEach((n, idx) => {
          if (!n.id.trim()) errors.push(`arguments.nodes[${idx}].id must be non-empty`)
          if (!n.data.type.trim()) errors.push(`arguments.nodes[${idx}].data.type must be non-empty`)
        })
      }
    } else if (name === "connect_graph_edges") {
      const edges = args.edges as Array<{ source: string; target: string }>
      edges.forEach((e, idx) => {
        if (!e.source.trim()) errors.push(`arguments.edges[${idx}].source must be non-empty`)
        if (!e.target.trim()) errors.push(`arguments.edges[${idx}].target must be non-empty`)
      })
    } else if (name === "remove_graph_nodes") {
      const nodeIds = args.nodeIds as string[]
      if (nodeIds.length === 0) {
        errors.push("arguments.nodeIds must contain at least one node ID")
      } else if (nodeIds.some((id) => !id.trim())) {
        errors.push("arguments.nodeIds must only contain non-empty strings")
      }
    } else if (name === "set_environment") {
      const timeOfDay = args.timeOfDay as number | undefined
      if (timeOfDay !== undefined && (timeOfDay < 0 || timeOfDay > 24)) {
        errors.push("arguments.timeOfDay must be between 0 and 24")
      }
    } else if (name === "transpile_shader") {
      if (!(args.source as string).trim()) {
        errors.push("arguments.source must be non-empty")
      }
    } else if (name === "load_template") {
      if (!(args.templateId as string).trim()) {
        errors.push("arguments.templateId must be non-empty")
      }
    }
  }

  return errors.length > 0 ? { valid: false, errors } : { valid: true, errors: [], normalizedArgs: args }
}

export interface NormalizedUniformValue {
  type:
    | "float"
    | "int"
    | "uint"
    | "vec2"
    | "vec3"
    | "vec4"
    | "mat2"
    | "mat3"
    | "mat4"
    | "color"
    | "bool"
    | "texture"
    | "struct"
  value: number | number[] | boolean | string | Record<string, unknown>
}

/** Normalizes either `{ type, value }` objects or raw primitives into `UniformValue`. */
export function normalizeUniformValue(val: unknown): NormalizedUniformValue | null {
  if (
    typeof val === "object" &&
    val !== null &&
    !Array.isArray(val) &&
    "type" in val &&
    "value" in val &&
    typeof (val as { type?: unknown }).type === "string"
  ) {
    return val as NormalizedUniformValue
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    return { type: "float", value: val }
  }
  if (Array.isArray(val) && val.every((v) => typeof v === "number" && Number.isFinite(v))) {
    const type =
      val.length === 2
        ? "vec2"
        : val.length === 3
          ? "vec3"
          : val.length === 9
            ? "mat3"
            : val.length === 16
              ? "mat4"
              : "vec4"
    return { type, value: val }
  }
  if (typeof val === "boolean") {
    return { type: "bool", value: val }
  }
  return null
}

/** Normalizes a dictionary of raw or `{ type, value }` uniforms safely (skips null/invalid values). */
export function normalizeUniformsMap(
  raw: Record<string, unknown> | undefined
): Record<string, NormalizedUniformValue> {
  const out: Record<string, NormalizedUniformValue> = {}
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    const norm = normalizeUniformValue(v)
    if (norm) out[k] = norm
  }
  return out
}

function wgslTypeForUniform(type: string): string {
  switch (type) {
    case "vec2":
    case "vec2f":
      return "vec2<f32>"
    case "vec3":
    case "vec3f":
    case "color":
      return "vec3<f32>"
    case "vec4":
    case "vec4f":
      return "vec4<f32>"
    case "mat2":
    case "mat2x2f":
      return "mat2x2<f32>"
    case "mat3":
    case "mat3x3f":
      return "mat3x3<f32>"
    case "mat4":
    case "mat4x4f":
      return "mat4x4<f32>"
    case "int":
    case "i32":
      return "i32"
    case "uint":
    case "u32":
      return "u32"
    default:
      return "f32"
  }
}

function glslTypeToWgslType(glslType: string): string {
  switch (glslType) {
    case "float":
      return "f32"
    case "int":
      return "i32"
    case "uint":
      return "u32"
    case "bool":
      return "bool"
    case "vec2":
      return "vec2<f32>"
    case "vec3":
      return "vec3<f32>"
    case "vec4":
      return "vec4<f32>"
    case "ivec2":
      return "vec2<i32>"
    case "ivec3":
      return "vec3<i32>"
    case "ivec4":
      return "vec4<i32>"
    case "uvec2":
      return "vec2<u32>"
    case "uvec3":
      return "vec3<u32>"
    case "uvec4":
      return "vec4<u32>"
    case "mat2":
      return "mat2x2<f32>"
    case "mat3":
      return "mat3x3<f32>"
    case "mat4":
      return "mat4x4<f32>"
    default:
      return glslType
  }
}

function findMatchingParen(src: string, openIdx: number): number {
  let depth = 0
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === "(") depth++
    else if (src[i] === ")") {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function rewriteTwoArgFn(src: string, fnName: string, onPair: (a: string, b: string) => string): string {
  let result = src
  let idx = 0
  const re = new RegExp(`\\b${fnName}\\s*\\(`)
  while (idx < result.length) {
    const slice = result.slice(idx)
    const match = re.exec(slice)
    if (!match) break
    const start = idx + match.index
    const open = start + match[0].length - 1
    const close = findMatchingParen(result, open)
    if (close === -1) break
    let depth = 0
    let comma = -1
    for (let i = open + 1; i < close; i++) {
      const ch = result[i]
      if (ch === "(") depth++
      else if (ch === ")") depth--
      else if (ch === "," && depth === 0) {
        comma = i
        break
      }
    }
    if (comma !== -1) {
      const a = result.slice(open + 1, comma).trim()
      const b = result.slice(comma + 1, close).trim()
      const replacement = onPair(a, b)
      result = result.slice(0, start) + replacement + result.slice(close + 1)
      idx = start + replacement.length
    } else {
      idx = open + 1
    }
  }
  return result
}

/**
 * Pure-TS GLSL fragment -> Shader Studio WGSL transpiler (runs identically in browser and Node MCP).
 */
export function transpileGlslToWgsl(
  source: string,
  uniformValues?: Record<string, unknown>
): string {
  if (/@(fragment|vertex|compute)\s+fn\b/.test(source)) {
    return source
  }

  const normalizedUniforms = normalizeUniformsMap(uniformValues)
  const declaredUniforms = new Map<string, string>()

  // Collect GLSL uniform declarations
  const uniformDeclRe = /^\s*uniform\s+(\w+)\s+(\w+)\s*(?:\[[^\]]*\])?\s*;/gm
  let m: RegExpExecArray | null
  while ((m = uniformDeclRe.exec(source)) !== null) {
    const [, typeName, varName] = m
    if (!typeName.startsWith("sampler")) {
      declaredUniforms.set(varName, glslTypeToWgslType(typeName))
    }
  }
  for (const [name, u] of Object.entries(normalizedUniforms)) {
    if (!declaredUniforms.has(name) && u.type !== "texture" && u.type !== "struct") {
      declaredUniforms.set(name, wgslTypeForUniform(u.type))
    }
  }

  const builtinSkip = new Set(["mvp", "u_mvp", "time", "u_time", "resolution", "u_resolution"])
  const userUniformFields: string[] = []
  const uniformNamesToRewrite = new Set<string>(["u_time", "time", "u_resolution", "resolution"])
  for (const [name, wgslType] of declaredUniforms.entries()) {
    if (builtinSkip.has(name)) continue
    userUniformFields.push(`  ${name}: ${wgslType},`)
    uniformNamesToRewrite.add(name)
  }

  // Strip preprocessor/qualifier directives
  let body = source
    .replace(/^\s*#version[^\n]*\n?/gm, "")
    .replace(/^\s*precision\s+\w+\s+\w+\s*;\s*\n?/gm, "")
    .replace(/^\s*uniform\s+\w+\s+\w+(?:\[[^\]]*\])?\s*;\s*\n?/gm, "")
    .replace(/^\s*(?:in|out|varying|attribute)\s+(?:\w+\s+)*\w+\s+\w+\s*;\s*\n?/gm, "")

  // Extract main() body
  const mainMatch = /\bvoid\s+main\s*\([^)]*\)\s*\{/.exec(body)
  let prelude = ""
  let mainBody = body
  if (mainMatch) {
    prelude = body.slice(0, mainMatch.index).trim()
    let depth = 1
    let i = mainMatch.index + mainMatch[0].length
    const start = i
    while (i < body.length && depth > 0) {
      if (body[i] === "{") depth++
      else if (body[i] === "}") depth--
      i++
    }
    mainBody = body.slice(start, Math.max(start, i - 1)).trim()
  }

  const translateSnippet = (snippet: string): string => {
    let out = snippet
    out = out.replace(/\bgl_FragColor\b/g, "fragColor")
    out = out.replace(/\bgl_FragCoord\b/g, "input.clip_position")
    out = out.replace(/\bv_world_pos\b/g, "input.v_world_pos")
    out = out.replace(/\b(?:v_normal|vNormal)\b/g, "input.v_normal")
    out = out.replace(/\b(?:v_uv|vUv)\b/g, "input.v_uv")
    out = out.replace(/\binversesqrt\b/g, "inverseSqrt")
    out = out.replace(/\bdFdx\b/g, "dpdx")
    out = out.replace(/\bdFdy\b/g, "dpdy")
    out = rewriteTwoArgFn(out, "mod", (a, b) => `((${a}) % (${b}))`)
    out = rewriteTwoArgFn(out, "atan", (a, b) => `atan2(${a}, ${b})`)

    // Local GLSL variable declarations: `vec3 col = ...;` -> `var col: vec3<f32> = ...;`
    out = out.replace(
      /\b(float|int|uint|bool|[iu]?vec[234]|mat[234])\s+([A-Za-z_]\w*)\s*(=|;)/g,
      (_all, glslT: string, ident: string, tail: string) =>
        `var ${ident}: ${glslTypeToWgslType(glslT)}${tail === "=" ? " =" : ";"}`
    )

    // Constructor calls / standalone GLSL types
    out = out.replace(
      /\b(vec[234]|ivec[234]|uvec[234]|mat[234])\b(?!\s*<)/g,
      (t) => glslTypeToWgslType(t)
    )

    // Uniform field accesses (avoid touching `.field`)
    for (const uName of uniformNamesToRewrite) {
      const targetField =
        uName === "time"
          ? "u_time"
          : uName === "resolution"
            ? "u_resolution"
            : uName
      const uRe = new RegExp(`(?<!\\.)\\b${uName}\\b`, "g")
      out = out.replace(uRe, `uniforms.${targetField}`)
    }
    return out
  }

  const wgslPrelude = prelude ? translateSnippet(prelude) + "\n\n" : ""
  const wgslMainBody = translateSnippet(mainBody)
  const indentedBody = wgslMainBody
    .split("\n")
    .map((line) => (line.trim() ? `  ${line}` : ""))
    .join("\n")

  return `// Transpiled to WGSL via Shader Studio
struct Uniforms {
  u_mvp: mat4x4<f32>,
  u_time: f32,
  u_resolution: vec2<f32>,
${userUniformFields.join("\n")}
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;

struct VertexInput {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) uv: vec2<f32>,
};

struct VertexOutput {
  @builtin(position) clip_position: vec4<f32>,
  @location(0) v_world_pos: vec3<f32>,
  @location(1) v_normal: vec3<f32>,
  @location(2) v_uv: vec2<f32>,
};

@vertex
fn vertex_main(input: VertexInput) -> VertexOutput {
  var out: VertexOutput;
  out.clip_position = uniforms.u_mvp * vec4<f32>(input.position, 1.0);
  out.v_world_pos = input.position;
  out.v_normal = input.normal;
  out.v_uv = input.uv;
  return out;
}

${wgslPrelude}@fragment
fn fragment_main(input: VertexOutput) -> @location(0) vec4<f32> {
  var fragColor: vec4<f32> = vec4<f32>(0.0, 0.0, 0.0, 1.0);
${indentedBody}
  return fragColor;
}
`
}
