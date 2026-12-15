import type { AIProvider } from "./types"
import { isLocalProvider } from "./prompts"

export interface DiagnosticError {
  line?: number | null
  column?: number | null
  message: string
}

export interface FormattedErrorContext {
  lineContext: string
  advice: string[]
}

const MAX_CONTEXT_ERRORS = 5
const CONTEXT_LINE_RADIUS = 6
const MAX_HEADER_LINES = 30

/**
 * Collects all matching graphics heuristic rules for a compiler error message.
 */
export function collectDiagnosticAdvice(
  errorMessage: string,
  backend: "webgpu" | "webgl2" | "threejs"
): string[] {
  const lower = errorMessage.toLowerCase()
  const results: string[] = []
  const add = (msg: string) => {
    if (!results.includes(msg)) results.push(msg)
  }

  // Targeted cross-stage / ShaderStudio contract heuristics (matched before generic rules)
  if (
    /\b(v_normal|vnormal|v_uv|vuv|v_world_pos|vworldpos)\b/.test(lower) ||
    (lower.includes("varying") &&
      (lower.includes("mismatch") ||
        lower.includes("undeclared") ||
        lower.includes("not found") ||
        lower.includes("no matching") ||
        lower.includes("not declared")))
  ) {
    add(
      "Varying Naming Rule: Canonical Three.js / WebGL2 vertex stage outputs are `v_world_pos` (vec3), `v_uv` (vec2), and `v_normal` (vec3) (Three.js defaultVertexShader also aliases `vNormal` and `vUv`). Ensure fragment `in` varying names and types exactly match the active vertex shader `out` declarations."
    )
  }

  if (
    lower.includes("u_color") &&
    (lower.includes("vec3") ||
      lower.includes("vec4") ||
      lower.includes("type") ||
      lower.includes("mismatch") ||
      lower.includes("convert") ||
      lower.includes("constructor") ||
      lower.includes("incompatible") ||
      lower.includes("redefinition") ||
      lower.includes("swizzle") ||
      lower.includes("field"))
  ) {
    add(
      "u_color Type Rule: Three.js binds `uniform vec3 u_color;` whereas WebGPU WGSL declares `u_color: vec4f` in `struct Uniforms` and WebGL2 binds `vec4` (or `vec3` matching the shader declaration). Use `u_color.rgb` when a `vec3` is needed with a `vec4`/`vec4f` declaration."
    )
  }

  if (
    lower.includes("u_mvp") ||
    (/\bmvp\b/.test(lower) &&
      (lower.includes("missing") ||
        lower.includes("undeclared") ||
        lower.includes("undefined") ||
        lower.includes("not found") ||
        lower.includes("unknown") ||
        lower.includes("unresolved") ||
        lower.includes("no field") ||
        lower.includes("no member")))
  ) {
    add(
      "MVP Transform Rule: Declare `u_mvp: mat4x4f` (or `mvp: mat4x4f`) in WGSL `struct Uniforms` and transform vertices via `u.u_mvp * vec4f(position, 1.0)` for 3D camera orbit/pan/zoom (Three.js provides built-in `projectionMatrix * modelViewMatrix`)."
    )
  }

  if (backend === "webgpu") {
    if (
      lower.includes("getbindgrouplayout") ||
      (lower.includes("bind group") &&
        (lower.includes("0") ||
          lower.includes("stripped") ||
          lower.includes("empty") ||
          lower.includes("out of bounds") ||
          lower.includes("invalid"))) ||
      (lower.includes("binding") &&
        (lower.includes("dead") || lower.includes("stripped") || lower.includes("unused") || lower.includes("not statically")))
    ) {
      add(
        "WGSL Dead-Code Binding-0 Rule: WebGPU strips unused bindings from auto-derived pipeline layouts, causing `getBindGroupLayout(0)` errors when `@group(0) @binding(0) var<uniform> u: Uniforms;` is declared but never referenced in active entry points. Statically reference at least one field (e.g. `u.u_mvp` in `vertex_main` or `u.u_time` / `u.u_resolution` / `u.u_color` in `fragment_main`)."
      )
    }

    if (lower.includes("alignment") || lower.includes("offset") || lower.includes("multiple of 16") || lower.includes("stride")) {
      add(
        "Naga Alignment Rule: In WGSL uniform buffers, vec2f requires 8-byte alignment, and vec3f/vec4f require 16-byte alignment. Struct total size must be a multiple of 16 bytes. Group 4-byte f32s together or insert padding floats (e.g. _pad: f32) before vec2f/vec4f fields."
      )
    }
    if (lower.includes("type") && (lower.includes("mismatch") || lower.includes("cannot") || lower.includes("expected") || lower.includes("binary operation"))) {
      add(
        "WGSL Strict Typing Rule: WGSL never allows implicit conversion between float and integer or different vector types. Always explicitly wrap values: f32(x), vec3f(x), or cast with i32(x)."
      )
    }
    if (lower.includes("entry point") || lower.includes("vertex_main") || lower.includes("fragment_main") || lower.includes("stage")) {
      add(
        "WGSL Entrypoint Rule: Requires BOTH @vertex fn vertex_main(@location(0) position: vec3f) -> VertexOutput and @fragment fn fragment_main(in: VertexOutput) -> @location(0) vec4f."
      )
    }
    if ((lower.includes("binding") || lower.includes("group")) && results.length === 0) {
      add("WGSL Binding Rule: The uniform buffer must be bound at @group(0) @binding(0) var<uniform> u: Uniforms;.")
    }
    if (lower.includes("swizzle") || lower.includes("field") || lower.includes("unknown component")) {
      add("WGSL Swizzle Rule: Check vector components. Only .xyzw or .rgba swizzles of length up to 4 are valid (e.g. vec.xyz, vec.xyx).")
    }
  } else {
    // GLSL (WebGL2 or Three.js)
    if (lower.includes("version")) {
      add("GLSL Version Rule: '#version 300 es' MUST be on line 1 with no whitespace, comments, or blank lines preceding it.")
    }
    if (lower.includes("precision")) {
      add("GLSL Precision Rule: 'precision highp float;' must be declared at the top of the fragment shader.")
    }
    if (lower.includes("gl_fragcolor")) {
      add("GLSL ES 3.00 Output Rule: 'gl_FragColor' is removed in ES 3.00. Declare 'out vec4 fragColor;' and assign fragColor = vec4(...);")
    }
    if (lower.includes("texture2d") || lower.includes("texturecube")) {
      add("GLSL Texture Sampling Rule: Use the unified 'texture(sampler, uv)' function instead of deprecated texture2D.")
    }
    if ((lower.includes("undeclared") || lower.includes("undefined")) && results.length === 0) {
      add("Declaration Rule: Ensure any uniform, variable, or helper function is declared before it is referenced.")
    }
  }

  return results
}

/**
 * Inspects a compiler error message and provides targeted graphics heuristic advice.
 */
export function getDiagnosticAdvice(errorMessage: string, backend: "webgpu" | "webgl2" | "threejs"): string | null {
  return collectDiagnosticAdvice(errorMessage, backend)[0] ?? null
}

/**
 * Extracts `struct Uniforms` / varying / uniform header declarations so the model always sees
 * the pipeline contract even when an error occurs deeper in the shader.
 */
export function extractShaderHeaderSnippet(
  sourceCode: string,
  backend: "webgpu" | "webgl2" | "threejs"
): string {
  const lines = sourceCode.split("\n")
  const selectedIndices: number[] = []
  const pushIdx = (idx: number) => {
    if (selectedIndices.length < MAX_HEADER_LINES && !selectedIndices.includes(idx)) {
      selectedIndices.push(idx)
    }
  }

  if (backend === "webgpu") {
    let inStruct = false
    let braceDepth = 0
    for (let i = 0; i < lines.length && selectedIndices.length < MAX_HEADER_LINES; i++) {
      const line = lines[i]
      const trimmed = line.trim()
      if (!inStruct && /^struct\s+(Uniforms|VertexOutput)\b/.test(trimmed)) {
        inStruct = true
        braceDepth = 0
      }
      if (inStruct) {
        pushIdx(i)
        for (const ch of line) {
          if (ch === "{") braceDepth++
          else if (ch === "}") braceDepth--
        }
        if (braceDepth <= 0 && line.includes("}")) {
          inStruct = false
        }
        continue
      }
      if (/@group\(\d+\)\s*@binding\(\d+\)/.test(trimmed)) {
        pushIdx(i)
      }
    }
  } else {
    for (let i = 0; i < lines.length && selectedIndices.length < MAX_HEADER_LINES; i++) {
      const trimmed = lines[i].trim()
      if (
        /^#version\b/.test(trimmed) ||
        /^precision\b/.test(trimmed) ||
        /^(?:layout\s*\([^)]*\)\s*)?(?:in|out|uniform|varying|attribute)\b/.test(trimmed)
      ) {
        pushIdx(i)
      }
    }
  }

  if (selectedIndices.length === 0) return ""
  return selectedIndices
    .sort((a, b) => a - b)
    .map((idx) => ` ${String(idx + 1).padStart(4, " ")} | ${lines[idx]}`)
    .join("\n")
}

/**
 * Extracts line numbers and code lines surrounding each compiler error (+/- 6 lines),
 * plus a compact shader header snippet (`struct Uniforms` / varying declarations).
 */
export function extractErrorContext(
  sourceCode: string,
  errors: DiagnosticError[],
  backend: "webgpu" | "webgl2" | "threejs"
): FormattedErrorContext {
  const lines = sourceCode.split("\n")
  const contextParts: string[] = []
  const adviceSet = new Set<string>()

  const headerSnippet = extractShaderHeaderSnippet(sourceCode, backend)
  if (headerSnippet && errors.length > 0) {
    contextParts.push(`--- Shader Header (Uniforms / Varyings) ---\n${headerSnippet}`)
  }

  // Inspect up to 5 errors to provide thorough coverage without overwhelming the prompt
  const targetErrors = errors.slice(0, MAX_CONTEXT_ERRORS)

  for (const err of targetErrors) {
    for (const adv of collectDiagnosticAdvice(err.message, backend)) {
      adviceSet.add(adv)
    }

    if (err.line && err.line > 0 && err.line <= lines.length) {
      const errLineIdx = err.line - 1
      const startIdx = Math.max(0, errLineIdx - CONTEXT_LINE_RADIUS)
      const endIdx = Math.min(lines.length - 1, errLineIdx + CONTEXT_LINE_RADIUS)

      const snippet: string[] = []
      snippet.push(`--- Context for error at line ${err.line} (${err.message}) ---`)

      for (let i = startIdx; i <= endIdx; i++) {
        const lineNum = String(i + 1).padStart(4, " ")
        if (i === errLineIdx) {
          snippet.push(`>${lineNum} | ${lines[i]}  <-- COMPILER ERROR: ${err.message}`)
        } else {
          snippet.push(` ${lineNum} | ${lines[i]}`)
        }
      }
      contextParts.push(snippet.join("\n"))
    } else {
      contextParts.push(`General error: ${err.message}`)
    }
  }

  return {
    lineContext: contextParts.join("\n\n"),
    advice: Array.from(adviceSet),
  }
}

/**
 * Formulates a context-rich auto-fix prompt customized for local vs cloud models.
 */
export function buildDiagnosticFixPrompt(
  sourceCode: string,
  errors: DiagnosticError[],
  backend: "webgpu" | "webgl2" | "threejs",
  provider: AIProvider
): string {
  const { lineContext, advice } = extractErrorContext(sourceCode, errors, backend)
  const isLocal = isLocalProvider(provider)
  const langTag = backend === "webgpu" ? "wgsl" : "glsl"

  const adviceSection =
    advice.length > 0
      ? `\n\nCOMPILER TROUBLESHOOTING ADVICE:\n${advice.map((a, i) => `${i + 1}. ${a}`).join("\n")}`
      : ""

  if (isLocal) {
    return `The shader failed to compile on the GPU.

DIAGNOSTIC TRACE:
${lineContext}${adviceSection}

TASK:
Fix the syntax or alignment error marked above.
Keep the rest of the existing procedural code and animation intact.
Output the ENTIRE corrected shader inside a single \`\`\`${langTag} ... \`\`\` block. No chit-chat or explanation.`
  }

  return `The shader failed to compile on the GPU adapter with the following diagnostics:

${lineContext}${adviceSection}

INSTRUCTIONS:
1. Surgically resolve the compiler error highlighted in the context lines above.
2. Preserve all existing procedural math, lighting, and animation logic.
3. Verify that all uniform declarations, struct alignments, entry point signatures, and vector operations strictly follow ${
    backend === "webgpu" ? "WGSL WebGPU" : "GLSL ES 3.00"
  } standards.
4. Output the complete corrected shader code inside a \`\`\`${langTag} ... \`\`\` code block.`
}
