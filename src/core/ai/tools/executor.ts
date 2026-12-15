import type { Node, Edge } from "@xyflow/react"
import type {
  AIToolCall,
  AIToolExecutionResult,
  PendingToolApproval,
} from "../types"
import {
  getToolDefinition,
  validateToolArgs,
  normalizeUniformValue,
  normalizeUniformsMap,
  transpileGlslToWgsl,
} from "./schemas"
import { checkpointManager } from "./checkpointManager"
import { applyMonacoShaderEdit, type ShaderEditStage } from "./monacoEditBridge"
import {
  useProjectStore,
  type BackendType,
  type EnvironmentSettings,
  type UniformValue,
} from "@/stores/projectStore"
import { useRenderSettingsStore } from "@/stores/renderSettingsStore"
import type { RenderAdapter, RenderSettings } from "@/adapters/types"
import {
  getActiveAdapter,
  getLoadedWebgpuAdapter,
  loadAdapter,
} from "@/adapters/activeAdapter"
import { compileGraph, type GraphNodeData } from "@/core/graphCompiler"
import { SHADER_TEMPLATES, applyTemplate } from "@/core/templates"
import { STARTER_NODES, STARTER_VERT_GLSL } from "@/core/defaultStarterScene"
import { renderCoordinator } from "@/core/renderCoordinator"
import { viewportCapture } from "@/utils/frameCapture"
import { parseDiagnosticErrors } from "@/utils/diagnosticParser"
import { compileAndAwait } from "@/bridge/wsBridgeClient"
import {
  transpileToUnityHLSL,
  transpileToGodotShader,
  transpileToShadertoy,
  generateR3FExport,
  generateExport,
} from "@/core/engineTranspiler"

export interface ExecuteToolOptions {
  source?: "copilot" | "mcp"
  requireApproval?: (pending: PendingToolApproval) => Promise<boolean>
  checkpointLabel?: string
  signal?: AbortSignal
}

const VALID_NODE_TYPES = new Set<string>([
  "mesh",
  "compute",
  "audio",
  "material",
  "texture",
  "uniform",
  "time",
  "postprocess",
  "output",
  "sdf_primitive",
  "sdf_operator",
  "raymarch",
  "subgraph",
  "custom",
  "math_expression",
  "comment",
  "frame",
  "shader_math",
  "shader_vector_math",
  "shader_combine_xyz",
  "shader_separate_xyz",
  "shader_combine_color",
  "shader_separate_color",
  "shader_mix",
  "shader_map_range",
  "shader_value",
  "shader_color",
  "shader_tex_coord",
  "shader_color_ramp",
  "shader_noise",
  "shader_principled_bsdf",
])

function isValidNodeType(type: unknown): type is string {
  return typeof type === "string" && (VALID_NODE_TYPES.has(type) || type.startsWith("shader_") || type.startsWith("sdf_"))
}

function getStageSource(stage: ShaderEditStage): string {
  const s = useProjectStore.getState()
  if (stage === "vertex") return s.vertexShaderSource
  if (stage === "compute") return s.computeShaderSource
  return s.shaderSource
}

function writeStageSourceToStore(stage: ShaderEditStage, source: string): void {
  const s = useProjectStore.getState()
  if (stage === "vertex") {
    s.setVertexShaderSource(source)
  } else if (stage === "compute") {
    s.setComputeShaderSource(source)
  } else {
    s.setShaderSource(source)
  }
}

function isStarterGraph(nodes: Node<GraphNodeData>[]): boolean {
  if (nodes.length !== STARTER_NODES.length) return false
  const starterIds = new Set(STARTER_NODES.map((n) => n.id))
  return nodes.every((n) => starterIds.has(n.id))
}

async function waitForAdapterReady(adapter: RenderAdapter, timeoutMs = 3000): Promise<boolean> {
  const isInitialized = () => (adapter as unknown as { initialized?: boolean }).initialized
  if (isInitialized() !== false) return true
  const deadline = Date.now() + timeoutMs
  while (isInitialized() === false && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, 16))
  }
  return isInitialized() !== false
}

async function compileStageAndAwait(
  stage: ShaderEditStage,
  nextSource: string
): Promise<{
  compiled: boolean
  timedOut: boolean
  error: string | null
  errors: ReturnType<typeof parseDiagnosticErrors>
}> {
  const state = useProjectStore.getState()
  if (stage === "compute") {
    const wgAdapter = getLoadedWebgpuAdapter()
    if (
      state.activeBackend === "webgpu" &&
      wgAdapter &&
      (wgAdapter as unknown as { initialized?: boolean }).initialized !== false &&
      typeof wgAdapter.recompileComputeShader === "function"
    ) {
      const hasParticles = Boolean(
        (wgAdapter as unknown as { particleStorageBuffer?: unknown }).particleStorageBuffer
      )
      if (hasParticles) {
        const outcome = await compileAndAwait(() => wgAdapter.recompileComputeShader!(nextSource))
        renderCoordinator.requestRender()
        return {
          compiled: true,
          timedOut: outcome.timedOut,
          error: outcome.error,
          errors: parseDiagnosticErrors(outcome.error),
        }
      }
      wgAdapter.recompileComputeShader(nextSource)
      renderCoordinator.requestRender()
      return { compiled: false, timedOut: false, error: null, errors: [] }
    }
    state.triggerRecompile()
    return { compiled: false, timedOut: false, error: null, errors: [] }
  }

  const adapter = getActiveAdapter()
  if (adapter && (adapter as unknown as { initialized?: boolean }).initialized !== false) {
    const shaderToCompile = stage === "render" ? nextSource : useProjectStore.getState().shaderSource
    const outcome = await compileAndAwait(() => adapter.recompileShader(shaderToCompile))
    return {
      compiled: true,
      timedOut: outcome.timedOut,
      error: outcome.error,
      errors: parseDiagnosticErrors(outcome.error),
    }
  }

  state.triggerRecompile()
  return { compiled: false, timedOut: false, error: null, errors: [] }
}

function findOccurrences(haystack: string, needle: string): number[] {
  const indices: number[] = []
  let pos = 0
  while (pos <= haystack.length) {
    const found = haystack.indexOf(needle, pos)
    if (found === -1) break
    indices.push(found)
    pos = found + Math.max(1, needle.length)
  }
  return indices
}

function lineAtOffset(source: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source[i] === "\n") line++
  }
  return line
}

function formatNumberedSource(source: string, startLine = 1): string {
  return source
    .split("\n")
    .map((line, idx) => `${startLine + idx}: ${line}`)
    .join("\n")
}

function publishCompiledGraph(
  nextNodes: Node<GraphNodeData>[],
  nextEdges: Edge[]
): {
  compileStatus: "success" | "error" | "empty"
  compileError: string | null
  queueLength: number
  hasGeneratedSources: boolean
} {
  const store = useProjectStore.getState()
  store.setGraphNodes(nextNodes)
  store.setGraphEdges(nextEdges)

  if (nextNodes.length === 0) {
    store.setRenderQueue(null)
    if (store.lastCompileError !== null) {
      useProjectStore.setState({ lastCompileError: null })
    }
    return {
      compileStatus: "empty",
      compileError: null,
      queueLength: 0,
      hasGeneratedSources: false,
    }
  }

  const result = compileGraph(nextNodes, nextEdges)
  if (result.error) {
    store.setRenderQueue(null)
    store.setLastCompileError(result.error)
    return {
      compileStatus: "error",
      compileError: result.error,
      queueLength: 0,
      hasGeneratedSources: false,
    }
  }

  if (store.lastCompileError !== null) {
    useProjectStore.setState({ lastCompileError: null })
  }

  let hasGeneratedSources = false
  const raymarch = result.queue.find((s) => s.type === "raymarch")
  if (raymarch && raymarch.type === "raymarch") {
    if (raymarch.sdfUniforms) {
      const sdfVals: Record<string, UniformValue> = {}
      for (const [k, v] of Object.entries(raymarch.sdfUniforms)) {
        sdfVals[k] = { type: "float", value: v }
      }
      if (Object.keys(sdfVals).length > 0) store.mergeUniformValues(sdfVals)
    }
    store.setGeneratedSources({ wgsl: raymarch.wgslSource, glsl: raymarch.glslSource })
    hasGeneratedSources = true
  } else if (result.shaderSources) {
    if (result.shaderUniforms && Object.keys(result.shaderUniforms).length > 0) {
      const existing = useProjectStore.getState().uniformValues
      const toMerge: Record<string, UniformValue> = {}
      for (const [k, u] of Object.entries(result.shaderUniforms)) {
        const cur = existing[k]
        if (!cur || cur.type !== u.type) {
          toMerge[k] = u
        }
      }
      if (Object.keys(toMerge).length > 0) {
        store.mergeUniformValues(toMerge)
      }
    }
    if (!store.vertexShaderSource || !store.vertexShaderSource.includes("v_world_pos")) {
      useProjectStore.setState({ vertexShaderSource: STARTER_VERT_GLSL })
    }
    store.setGeneratedSources({
      wgsl: result.shaderSources.wgsl,
      glsl: result.shaderSources.glsl,
    })
    hasGeneratedSources = true
  }

  store.setRenderQueue(result.queue)
  const adapter = getActiveAdapter()
  if (adapter && (adapter as unknown as { initialized?: boolean }).initialized !== false) {
    adapter.setRenderQueue(result.queue)
  }
  store.triggerRecompile()
  renderCoordinator.requestRender()

  return {
    compileStatus: "success",
    compileError: null,
    queueLength: result.queue.length,
    hasGeneratedSources,
  }
}

function snapshotStageSources() {
  const s = useProjectStore.getState()
  return {
    wgslSource: s.wgslSource,
    glslSource: s.glslSource,
    shaderSource: s.shaderSource,
    vertexShaderSource: s.vertexShaderSource,
    computeShaderSource: s.computeShaderSource,
    lastCompileError: s.lastCompileError,
    hasUnsavedChanges: s.hasUnsavedChanges,
  }
}

function restoreStageSources(snap: ReturnType<typeof snapshotStageSources>, stage: ShaderEditStage): void {
  useProjectStore.setState({
    wgslSource: snap.wgslSource,
    glslSource: snap.glslSource,
    shaderSource: snap.shaderSource,
    vertexShaderSource: snap.vertexShaderSource,
    computeShaderSource: snap.computeShaderSource,
    lastCompileError: snap.lastCompileError,
    hasUnsavedChanges: snap.hasUnsavedChanges,
  })
  const adapter = getActiveAdapter()
  if (
    stage !== "compute" &&
    adapter &&
    (adapter as unknown as { initialized?: boolean }).initialized !== false &&
    snap.shaderSource
  ) {
    adapter.recompileShader(snap.shaderSource)
    useProjectStore.setState({ lastCompileError: snap.lastCompileError })
  }
}

export async function executeUnifiedTool(
  call: AIToolCall,
  options?: ExecuteToolOptions
): Promise<AIToolExecutionResult> {
  const startTime = performance.now()
  const elapsed = () => Math.max(0, Math.round(performance.now() - startTime))

  if (options?.signal?.aborted) {
    return {
      toolCallId: call.id,
      name: call.name,
      status: "error",
      summary: `Aborted before running ${call.name}`,
      error: "Aborted",
      durationMs: elapsed(),
    }
  }

  const def = getToolDefinition(call.name)
  const validation = validateToolArgs(call.name, call.arguments)
  if (!def || !validation.valid || !validation.normalizedArgs) {
    return {
      toolCallId: call.id,
      name: call.name,
      status: "error",
      summary: `Invalid arguments for ${call.name}: ${validation.errors.join("; ")}`,
      error: validation.errors.join("; "),
      durationMs: elapsed(),
    }
  }

  const args = validation.normalizedArgs

  // -------------------------------------------------------------------------
  // Destructive / confirmable approval gate (Copilot UI)
  // -------------------------------------------------------------------------
  if (options?.source !== "mcp" && options?.requireApproval) {
    let approvalNeeded: Omit<PendingToolApproval, "id" | "toolCall"> | null = null

    if (call.name === "write_shader" && !args.dryRun) {
      const stage = args.stage as ShaderEditStage
      const nextSource = args.source as string
      const state = useProjectStore.getState()
      const current = getStageSource(stage)
      if (state.hasUnsavedChanges && current.trim().length > 0 && current !== nextSource) {
        approvalNeeded = {
          reason: `Overwrite unsaved changes in the ${stage} shader.`,
          affectedTargets: [stage],
        }
      }
    } else if (call.name === "load_template") {
      approvalNeeded = {
        reason: `Load template "${String(args.templateId)}" (replaces current shaders, uniforms, and node graph).`,
        affectedTargets: ["shader", "uniforms", "graph"],
      }
    } else if (call.name === "upsert_graph_nodes" && args.replaceGraph === true) {
      const state = useProjectStore.getState()
      if (state._graphNodes.length > 0 && (state.hasUnsavedChanges || !isStarterGraph(state._graphNodes))) {
        approvalNeeded = {
          reason: `Replace existing custom node graph (${state._graphNodes.length} nodes).`,
          affectedTargets: ["graph"],
        }
      }
    }

    if (approvalNeeded) {
      const approved = await options.requireApproval({
        id: "appr_" + crypto.randomUUID(),
        toolCall: call,
        ...approvalNeeded,
      })
      if (options.signal?.aborted) {
        return {
          toolCallId: call.id,
          name: call.name,
          status: "error",
          summary: `Aborted waiting for approval on ${call.name}`,
          error: "Aborted",
          durationMs: elapsed(),
        }
      }
      if (!approved) {
        return {
          toolCallId: call.id,
          name: call.name,
          status: "denied",
          summary: `User denied ${call.name}`,
          durationMs: elapsed(),
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Read & pure tools (no checkpoint, no lock)
  // -------------------------------------------------------------------------
  if (call.name === "get_project_state") {
    const s = useProjectStore.getState()
    const data = {
      projectName: s.currentProjectName,
      activeBackend: s.activeBackend,
      activeEditorTab: s.activeEditorTab,
      activeShaderPath: s.activeShaderPath,
      hasUnsavedChanges: s.hasUnsavedChanges,
      lineCounts: {
        render: s.shaderSource ? s.shaderSource.split("\n").length : 0,
        wgsl: s.wgslSource ? s.wgslSource.split("\n").length : 0,
        glsl: s.glslSource ? s.glslSource.split("\n").length : 0,
        vertex: s.vertexShaderSource ? s.vertexShaderSource.split("\n").length : 0,
        compute: s.computeShaderSource ? s.computeShaderSource.split("\n").length : 0,
      },
      nodeCount: s._graphNodes.length,
      edgeCount: s._graphEdges.length,
      uniformNames: Object.keys(s.uniformValues),
      parsedUniformNames: s.parsedUniforms.map((u) => u.name),
      lastCompileError: s.lastCompileError,
      environmentPreset: s.environmentSettings.preset,
    }
    return {
      toolCallId: call.id,
      name: call.name,
      status: "success",
      summary: `Backend: ${s.activeBackend}, tab: ${s.activeEditorTab}, nodes: ${s._graphNodes.length}, compileError: ${s.lastCompileError ? "yes" : "none"}`,
      data,
      durationMs: elapsed(),
    }
  }

  if (call.name === "read_shader") {
    const stage = args.stage as ShaderEditStage
    const s = useProjectStore.getState()
    const raw = getStageSource(stage)
    const lines = raw.split("\n")
    const totalLines = raw.length === 0 ? 0 : lines.length
    const reqStart = args.startLine as number | undefined
    const reqEnd = args.endLine as number | undefined
    const startLine = reqStart ? Math.min(Math.max(1, reqStart), Math.max(1, lines.length)) : 1
    const endLine = reqEnd ? Math.min(Math.max(startLine, reqEnd), Math.max(1, lines.length)) : Math.max(1, lines.length)
    const sliced = raw.length === 0 ? "" : lines.slice(startLine - 1, endLine).join("\n")
    const language = stage === "compute" || (stage === "render" && s.activeBackend === "webgpu") ? "wgsl" : "glsl"
    return {
      toolCallId: call.id,
      name: call.name,
      status: "success",
      summary: `Read ${stage} shader (${language}, lines ${totalLines === 0 ? 0 : startLine}-${totalLines === 0 ? 0 : endLine} of ${totalLines})`,
      data: {
        stage,
        backend: s.activeBackend,
        language,
        totalLines,
        startLine: totalLines === 0 ? 0 : startLine,
        endLine: totalLines === 0 ? 0 : endLine,
        source: sliced,
        numberedSource: raw.length === 0 ? "" : formatNumberedSource(sliced, startLine),
      },
      durationMs: elapsed(),
    }
  }

  if (call.name === "get_diagnostics") {
    const s = useProjectStore.getState()
    const errors = parseDiagnosticErrors(s.lastCompileError)
    const perf = viewportCapture.getPerfMetrics()
    return {
      toolCallId: call.id,
      name: call.name,
      status: "success",
      summary: errors.length === 0 ? `No diagnostics on ${s.activeBackend}` : `${errors.length} diagnostic(s) on ${s.activeBackend}`,
      data: {
        status: errors.length === 0 ? "clean" : "error",
        backend: s.activeBackend,
        rawError: s.lastCompileError,
        errors,
        perf,
      },
      durationMs: elapsed(),
    }
  }

  if (call.name === "capture_viewport") {
    const width = args.width as number | undefined
    const height = args.height as number | undefined
    const screenshotBase64 = await viewportCapture.captureFrameBase64({ width, height })
    const s = useProjectStore.getState()
    const errors = parseDiagnosticErrors(s.lastCompileError)
    const perf = viewportCapture.getPerfMetrics()
    if (!screenshotBase64) {
      return {
        toolCallId: call.id,
        name: call.name,
        status: "error",
        summary: "No canvas frame available to capture",
        error: "Viewport capture unavailable (no canvas mounted or document hidden).",
        screenshotBase64: null,
        data: { backend: s.activeBackend, perf, errors },
        durationMs: elapsed(),
      }
    }
    return {
      toolCallId: call.id,
      name: call.name,
      status: "success",
      summary: `Captured viewport frame on ${s.activeBackend} (${perf.fps} FPS)`,
      screenshotBase64,
      data: { backend: s.activeBackend, perf, errors },
      durationMs: elapsed(),
    }
  }

  if (call.name === "get_graph") {
    const s = useProjectStore.getState()
    return {
      toolCallId: call.id,
      name: call.name,
      status: "success",
      summary: `Graph has ${s._graphNodes.length} node(s) and ${s._graphEdges.length} edge(s)`,
      data: {
        nodes: s._graphNodes,
        edges: s._graphEdges,
        renderQueue: s.renderQueue,
      },
      durationMs: elapsed(),
    }
  }

  if (call.name === "list_uniforms") {
    const s = useProjectStore.getState()
    return {
      toolCallId: call.id,
      name: call.name,
      status: "success",
      summary: `Listed ${Object.keys(s.uniformValues).length} uniform value(s), ${s.parsedUniforms.length} parsed uniform(s)`,
      data: {
        parsedUniforms: s.parsedUniforms,
        uniformValues: s.uniformValues,
        graphUniforms: s.graphUniforms,
        audioBindings: s.audioBindings,
      },
      durationMs: elapsed(),
    }
  }

  if (call.name === "get_render_settings") {
    const renderSettings = useRenderSettingsStore.getState().settings
    const environmentSettings = useProjectStore.getState().environmentSettings
    return {
      toolCallId: call.id,
      name: call.name,
      status: "success",
      summary: `Render mode: ${renderSettings.renderMode}, AA: ${renderSettings.antiAliasing}, env: ${environmentSettings.preset}`,
      data: { renderSettings, environmentSettings },
      durationMs: elapsed(),
    }
  }

  if (call.name === "list_templates") {
    const templates = SHADER_TEMPLATES.map((t) => ({
      id: t.id,
      name: t.name,
      category: t.category,
      description: t.description,
      backend: t.backend,
      geometry: t.geometry,
      isGraphOnly: Boolean(t.graph),
      uniformNames: Object.keys(t.uniforms),
    }))
    return {
      toolCallId: call.id,
      name: call.name,
      status: "success",
      summary: `Listed ${templates.length} production templates`,
      data: { templates },
      durationMs: elapsed(),
    }
  }

  if (call.name === "transpile_shader") {
    try {
      const source = args.source as string
      const target = args.target as "unity" | "godot" | "shadertoy" | "wgsl" | "r3f"
      const shaderName = (args.shaderName as string | undefined) || "Custom/GeneratedShader"
      const uniformValues = normalizeUniformsMap(args.uniforms as Record<string, unknown> | undefined) as Record<
        string,
        UniformValue
      >
      const isWgsl = /@(fragment|vertex|compute)\s+fn\b/.test(source)

      let code = ""
      if (target === "wgsl") {
        code = transpileGlslToWgsl(source, uniformValues)
      } else if (isWgsl) {
        const res = await generateExport(target, {
          wgslSource: source,
          glslSource: "",
          shaderName,
          uniformValues,
        })
        if ("error" in res) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            summary: `Transpilation to ${target} failed`,
            error: res.error,
            durationMs: elapsed(),
          }
        }
        code = res.code
      } else if (target === "unity") {
        code = transpileToUnityHLSL({ shaderName, shaderSource: source, uniformValues })
      } else if (target === "godot") {
        code = transpileToGodotShader({ shaderSource: source, uniformValues })
      } else if (target === "shadertoy") {
        code = transpileToShadertoy({ shaderSource: source, uniformValues })
      } else {
        code = generateR3FExport(shaderName, { shaderSource: source, uniformValues })
      }

      return {
        toolCallId: call.id,
        name: call.name,
        status: "success",
        summary: `Transpiled shader to ${target.toUpperCase()} (${code.split("\n").length} lines)`,
        data: { target, code },
        durationMs: elapsed(),
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        toolCallId: call.id,
        name: call.name,
        status: "error",
        summary: `Transpilation failed: ${msg}`,
        error: msg,
        durationMs: elapsed(),
      }
    }
  }

  // -------------------------------------------------------------------------
  // Dry-run handling for patch_shader / write_shader (non-persisting)
  // -------------------------------------------------------------------------
  if ((call.name === "patch_shader" || call.name === "write_shader") && args.dryRun === true) {
    return checkpointManager.withAiEditLock(async () => {
      const stage = args.stage as ShaderEditStage
      const current = getStageSource(stage)
      let nextSource = ""

      if (call.name === "write_shader") {
        nextSource = args.source as string
      } else {
        const edits = args.edits as Array<{ search: string; replace: string }>
        nextSource = current
        for (let i = 0; i < edits.length; i++) {
          const { search, replace } = edits[i]
          const hits = findOccurrences(nextSource, search)
          if (hits.length === 0) {
            const preview = nextSource.split("\n").slice(0, 12).join("\n")
            return {
              toolCallId: call.id,
              name: call.name,
              status: "error",
              summary: `Dry-run patch edit #${i} search block not found in ${stage} shader`,
              error: `Edit #${i} search string did not match in ${stage} shader. Preview:\n${preview}`,
              durationMs: elapsed(),
            }
          }
          if (hits.length > 1) {
            const lines = hits.map((h) => lineAtOffset(nextSource, h))
            return {
              toolCallId: call.id,
              name: call.name,
              status: "error",
              summary: `Dry-run patch edit #${i} matched ${hits.length} times (ambiguous)`,
              error: `Edit #${i} matched ${hits.length} times at lines ${lines.join(", ")}. Provide more surrounding context.`,
              durationMs: elapsed(),
            }
          }
          nextSource =
            nextSource.slice(0, hits[0]) +
            replace +
            nextSource.slice(hits[0] + search.length)
        }
      }

      const snap = snapshotStageSources()
      try {
        writeStageSourceToStore(stage, nextSource)
        const compile = await compileStageAndAwait(stage, nextSource)
        if (compile.timedOut) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            summary: `Dry-run compile unverified on ${stage} (adapter timed out)`,
            error: "Compile unverified: adapter timed out",
            data: { dryRun: true, unverified: true, stage },
            durationMs: elapsed(),
          }
        }
        if (compile.errors.length > 0) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            summary: `Dry-run compile failed on ${stage} with ${compile.errors.length} error(s)`,
            error: compile.error || compile.errors.map((e) => e.message).join("\n"),
            data: { dryRun: true, stage, errors: compile.errors },
            durationMs: elapsed(),
          }
        }
        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          summary: `Dry-run compile passed on ${stage}${compile.compiled ? "" : " (no GPU adapter mounted)"}`,
          data: { dryRun: true, stage, compiled: compile.compiled, errors: [] },
          durationMs: elapsed(),
        }
      } finally {
        restoreStageSources(snap, stage)
      }
    })
  }

  // -------------------------------------------------------------------------
  // Mutating tools: capture checkpoint + acquire AI edit lock
  // -------------------------------------------------------------------------
  const checkpoint = checkpointManager.capture(
    options?.checkpointLabel ||
      (typeof args.description === "string" && args.description.trim()
        ? args.description.trim()
        : call.name)
  )

  return checkpointManager.withAiEditLock(async (): Promise<AIToolExecutionResult> => {
    try {
      if (call.name === "patch_shader") {
        const stage = args.stage as ShaderEditStage
        const edits = args.edits as Array<{ search: string; replace: string }>
        let nextSource = getStageSource(stage)

        for (let i = 0; i < edits.length; i++) {
          const { search, replace } = edits[i]
          const hits = findOccurrences(nextSource, search)
          if (hits.length === 0) {
            const snippet = formatNumberedSource(
              nextSource.split("\n").slice(0, 20).join("\n"),
              1
            )
            return {
              toolCallId: call.id,
              name: call.name,
              status: "error",
              checkpointId: checkpoint.id,
              summary: `Patch edit #${i} search block not found in ${stage} shader`,
              error: `Edit #${i} search string was not found in ${stage} shader (${nextSource.split("\n").length} lines). Call read_shader to inspect exact lines.\nCurrent head:\n${snippet}`,
              durationMs: elapsed(),
            }
          }
          if (hits.length > 1) {
            const hitLines = hits.map((offset) => lineAtOffset(nextSource, offset))
            return {
              toolCallId: call.id,
              name: call.name,
              status: "error",
              checkpointId: checkpoint.id,
              summary: `Patch edit #${i} matched ${hits.length} locations (ambiguous)`,
              error: `Edit #${i} search string matched ${hits.length} times at lines ${hitLines.join(", ")}. Include more surrounding context so it matches uniquely.`,
              durationMs: elapsed(),
            }
          }
          const idx = hits[0]
          nextSource =
            nextSource.slice(0, idx) + replace + nextSource.slice(idx + search.length)
        }

        const monacoApplied = applyMonacoShaderEdit(stage, nextSource)
        writeStageSourceToStore(stage, nextSource)
        const compile = await compileStageAndAwait(stage, nextSource)

        if (compile.timedOut) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Patched ${stage} shader, but compile was unverified (adapter timed out)`,
            error: "Compile unverified: GPU adapter did not report a result in time.",
            data: { stage, editsApplied: edits.length, monacoApplied, unverified: true },
            durationMs: elapsed(),
          }
        }

        if (compile.errors.length > 0) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Patched ${stage} shader (${edits.length} edit(s)), but compilation failed with ${compile.errors.length} error(s)`,
            error: compile.error || compile.errors.map((e) => e.message).join("\n"),
            data: {
              stage,
              editsApplied: edits.length,
              monacoApplied,
              errors: compile.errors,
            },
            durationMs: elapsed(),
          }
        }

        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary: `Patched ${stage} shader (${edits.length} edit(s))${compile.compiled ? " and compiled cleanly" : ""}`,
          data: {
            stage,
            editsApplied: edits.length,
            monacoApplied,
            compiled: compile.compiled,
            activeUniforms: useProjectStore.getState().parsedUniforms.map((u) => u.name),
          },
          durationMs: elapsed(),
        }
      }

      if (call.name === "write_shader") {
        const stage = args.stage as ShaderEditStage
        const nextSource = args.source as string
        const monacoApplied = applyMonacoShaderEdit(stage, nextSource)
        writeStageSourceToStore(stage, nextSource)
        const compile = await compileStageAndAwait(stage, nextSource)

        if (compile.timedOut) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Wrote ${stage} shader, but compile was unverified (adapter timed out)`,
            error: "Compile unverified: GPU adapter did not report a result in time.",
            data: { stage, monacoApplied, unverified: true },
            durationMs: elapsed(),
          }
        }

        if (compile.errors.length > 0) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Wrote ${stage} shader, but compilation failed with ${compile.errors.length} error(s)`,
            error: compile.error || compile.errors.map((e) => e.message).join("\n"),
            data: { stage, monacoApplied, errors: compile.errors },
            durationMs: elapsed(),
          }
        }

        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary: `Wrote ${stage} shader (${nextSource.split("\n").length} lines)${compile.compiled ? " and compiled cleanly" : ""}`,
          data: {
            stage,
            lineCount: nextSource.split("\n").length,
            monacoApplied,
            compiled: compile.compiled,
            activeUniforms: useProjectStore.getState().parsedUniforms.map((u) => u.name),
          },
          durationMs: elapsed(),
        }
      }

      if (call.name === "set_uniforms") {
        const rawValues = args.values as Record<string, unknown>
        const normalized: Record<string, UniformValue> = {}
        const invalidKeys: string[] = []

        for (const [k, v] of Object.entries(rawValues)) {
          const parsed = normalizeUniformValue(v)
          if (!parsed) {
            invalidKeys.push(k)
          } else {
            normalized[k] = parsed as UniformValue
          }
        }

        if (invalidKeys.length > 0) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Invalid uniform value(s) for: ${invalidKeys.join(", ")}`,
            error: `Could not normalize uniform values for keys: ${invalidKeys.join(", ")}`,
            durationMs: elapsed(),
          }
        }

        const store = useProjectStore.getState()
        store.mergeUniformValues(normalized)
        const adapter = getActiveAdapter()
        if (adapter && typeof adapter.updateUniform === "function") {
          for (const [name, val] of Object.entries(normalized)) {
            adapter.updateUniform(name, val)
          }
        }
        renderCoordinator.requestRender()

        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary: `Updated ${Object.keys(normalized).length} uniform(s): ${Object.keys(normalized).join(", ")}`,
          data: { updated: Object.keys(normalized), uniformValues: normalized },
          durationMs: elapsed(),
        }
      }

      if (call.name === "upsert_graph_nodes") {
        const incoming = args.nodes as Array<{
          id: string
          type?: string
          position?: { x: number; y: number }
          data: Record<string, unknown> & { type: string }
        }>
        const invalidTypes = incoming
          .map((n) => n.data.type)
          .filter((t) => !isValidNodeType(t))

        if (invalidTypes.length > 0) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Unsupported node type(s): ${invalidTypes.join(", ")}`,
            error: `Unsupported graph node type(s): ${invalidTypes.join(", ")}`,
            durationMs: elapsed(),
          }
        }

        const store = useProjectStore.getState()
        const replaceGraph = Boolean(args.replaceGraph)
        const nodeMap = new Map<string, Node<GraphNodeData>>()

        if (!replaceGraph) {
          for (const existing of store._graphNodes) {
            nodeMap.set(existing.id, existing)
          }
        }

        incoming.forEach((n, index) => {
          const prev = nodeMap.get(n.id)
          const nodeType = n.type || n.data.type
          nodeMap.set(n.id, {
            id: n.id,
            type: nodeType,
            position: n.position ?? prev?.position ?? { x: index * 240, y: 120 },
            data: n.data as unknown as GraphNodeData,
          })
        })

        const nextNodes = Array.from(nodeMap.values())
        const validIds = new Set(nextNodes.map((n) => n.id))
        const nextEdges = store._graphEdges.filter(
          (e) => validIds.has(e.source) && validIds.has(e.target)
        )

        const compiled = publishCompiledGraph(nextNodes, nextEdges)
        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary:
            compiled.compileStatus === "success"
              ? `Upserted ${incoming.length} node(s) (${nextNodes.length} total); graph compiled (${compiled.queueLength} step(s))`
              : `Upserted ${incoming.length} node(s) (${nextNodes.length} total); compiler status: ${compiled.compileStatus}${compiled.compileError ? ` (${compiled.compileError})` : ""}`,
          data: {
            nodeCount: nextNodes.length,
            edgeCount: nextEdges.length,
            ...compiled,
          },
          durationMs: elapsed(),
        }
      }

      if (call.name === "connect_graph_edges") {
        const incoming = args.edges as Array<{
          id?: string
          source: string
          target: string
          sourceHandle?: string
          targetHandle?: string
        }>
        const store = useProjectStore.getState()
        const nodeIds = new Set(store._graphNodes.map((n) => n.id))

        const missing = new Set<string>()
        for (const e of incoming) {
          if (!nodeIds.has(e.source)) missing.add(e.source)
          if (!nodeIds.has(e.target)) missing.add(e.target)
        }
        if (missing.size > 0) {
          const list = Array.from(missing)
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Cannot connect edges: unknown node ID(s) ${list.join(", ")}`,
            error: `Referenced node ID(s) not found in graph: ${list.join(", ")}`,
            durationMs: elapsed(),
          }
        }

        let nextEdges: Edge[] = Boolean(args.replaceEdges) ? [] : [...store._graphEdges]
        incoming.forEach((edge, idx) => {
          const edgeId =
            edge.id ||
            `e_${edge.source}_${edge.sourceHandle || "out"}_${edge.target}_${edge.targetHandle || "in"}_${idx}`
          const normalizedEdge: Edge = {
            id: edgeId,
            source: edge.source,
            target: edge.target,
            sourceHandle: edge.sourceHandle ?? null,
            targetHandle: edge.targetHandle ?? null,
          }
          if (edge.targetHandle) {
            nextEdges = nextEdges.filter(
              (existing) =>
                !(
                  existing.target === normalizedEdge.target &&
                  (existing.targetHandle || null) === normalizedEdge.targetHandle
                )
            )
          } else {
            nextEdges = nextEdges.filter(
              (existing) =>
                !(
                  existing.id === normalizedEdge.id ||
                  (existing.source === normalizedEdge.source &&
                    existing.target === normalizedEdge.target &&
                    (existing.sourceHandle || null) === (normalizedEdge.sourceHandle || null) &&
                    (existing.targetHandle || null) === null)
                )
            )
          }
          nextEdges.push(normalizedEdge)
        })

        const compiled = publishCompiledGraph(store._graphNodes, nextEdges)
        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary:
            compiled.compileStatus === "success"
              ? `Connected ${incoming.length} edge(s) (${nextEdges.length} total); graph compiled (${compiled.queueLength} step(s))`
              : `Connected ${incoming.length} edge(s); compiler status: ${compiled.compileStatus}${compiled.compileError ? ` (${compiled.compileError})` : ""}`,
          data: {
            nodeCount: store._graphNodes.length,
            edgeCount: nextEdges.length,
            ...compiled,
          },
          durationMs: elapsed(),
        }
      }

      if (call.name === "remove_graph_nodes") {
        const removeIds = new Set(args.nodeIds as string[])
        const store = useProjectStore.getState()
        const removedNodes = store._graphNodes.filter((n) => removeIds.has(n.id))
        const nextNodes = store._graphNodes.filter((n) => !removeIds.has(n.id))
        const nextEdges = store._graphEdges.filter(
          (e) => !removeIds.has(e.source) && !removeIds.has(e.target)
        )

        for (const n of removedNodes) {
          if (n.data.type === "uniform") {
            const uid = (n.data as { uniformId?: string }).uniformId || `uniform_${n.id}`
            store.removeGraphUniform(uid)
          }
        }

        const compiled = publishCompiledGraph(nextNodes, nextEdges)
        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary: `Removed ${removedNodes.length} node(s) (${nextNodes.length} remaining); compiler status: ${compiled.compileStatus}`,
          data: {
            removedCount: removedNodes.length,
            nodeCount: nextNodes.length,
            edgeCount: nextEdges.length,
            ...compiled,
          },
          durationMs: elapsed(),
        }
      }

      if (call.name === "set_environment") {
        const store = useProjectStore.getState()
        if (args.preset !== undefined) {
          store.setEnvironmentPreset(args.preset as EnvironmentSettings["preset"])
        }
        if (args.exposure !== undefined) {
          store.setEnvironmentExposure(args.exposure as number)
        }
        if (args.rotation !== undefined) {
          store.setEnvironmentRotation(args.rotation as number)
        }
        if (args.showSkybox !== undefined) {
          store.setEnvironmentSkybox(args.showSkybox as boolean)
        }
        const patch: Partial<EnvironmentSettings> = {}
        if (args.customTextureSrc !== undefined) patch.customTextureSrc = args.customTextureSrc as string
        if (args.timeOfDay !== undefined) patch.timeOfDay = args.timeOfDay as number
        if (Object.keys(patch).length > 0) {
          store.setEnvironmentSettings(patch)
        }

        const updatedEnv = useProjectStore.getState().environmentSettings
        getActiveAdapter()?.updateEnvironment?.(updatedEnv)
        renderCoordinator.requestRender()

        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary: `Updated environment (${updatedEnv.preset}, exposure=${updatedEnv.exposure})`,
          data: { environmentSettings: updatedEnv },
          durationMs: elapsed(),
        }
      }

      if (call.name === "set_render_settings") {
        const rs = useRenderSettingsStore.getState()
        if (args.renderMode !== undefined) {
          rs.setRenderMode(args.renderMode as RenderSettings["renderMode"])
        }
        if (args.antiAliasing !== undefined) {
          rs.setAntiAliasing(args.antiAliasing as RenderSettings["antiAliasing"])
        }
        if (args.gbufferDebugView !== undefined) {
          rs.setGBufferDebugView(args.gbufferDebugView as RenderSettings["gbufferDebugView"])
        }
        for (const section of ["shadows", "ssao", "ssr", "dof", "atmosphere"] as const) {
          if (args[section] !== undefined) {
            rs.updateSection(section, args[section] as Record<string, unknown>)
          }
        }

        const updatedSettings = useRenderSettingsStore.getState().settings
        getActiveAdapter()?.applyRenderSettings?.(updatedSettings)
        renderCoordinator.requestRender()

        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary: `Updated render settings (mode=${updatedSettings.renderMode}, aa=${updatedSettings.antiAliasing})`,
          data: { renderSettings: updatedSettings },
          durationMs: elapsed(),
        }
      }

      if (call.name === "set_backend") {
        const backend = args.backend as BackendType
        useProjectStore.getState().setActiveBackend(backend)
        const adapter = await loadAdapter(backend)
        const ready = await waitForAdapterReady(adapter, 3000)

        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          summary: `Switched backend to ${backend.toUpperCase()} (${ready ? "adapter ready" : "pending mount"})`,
          data: {
            backend,
            adapterReady: ready,
            activeEditorTab: useProjectStore.getState().activeEditorTab,
          },
          durationMs: elapsed(),
        }
      }

      if (call.name === "load_template") {
        const templateId = args.templateId as string
        const tmpl = SHADER_TEMPLATES.find((t) => t.id === templateId)
        if (!tmpl) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Template not found: "${templateId}"`,
            error: `Template not found: '${templateId}'. Call list_templates to see valid IDs.`,
            durationMs: elapsed(),
          }
        }

        const requestedBackend = args.backend as BackendType | undefined
        if (requestedBackend) {
          useProjectStore.getState().setActiveBackend(requestedBackend)
        } else {
          const hasWgsl = tmpl.wgsl.trim().length > 0
          const hasGlsl = tmpl.glsl.trim().length > 0
          const currentBackend = useProjectStore.getState().activeBackend
          if (hasWgsl && !hasGlsl && currentBackend !== "webgpu") {
            useProjectStore.getState().setActiveBackend("webgpu")
          } else if (hasGlsl && !hasWgsl && currentBackend === "webgpu") {
            useProjectStore.getState().setActiveBackend(tmpl.backend === "webgl2" ? "webgl2" : "threejs")
          }
        }

        applyTemplate(tmpl)

        const activeBackend = useProjectStore.getState().activeBackend
        const compile = await compileStageAndAwait("render", useProjectStore.getState().shaderSource)
        if (compile.timedOut) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Loaded template "${tmpl.name}", but compile was unverified (adapter timed out)`,
            error: "Compile unverified: GPU adapter did not report a result in time.",
            data: { templateId: tmpl.id, backend: activeBackend, unverified: true },
            durationMs: elapsed(),
          }
        }
        if (compile.errors.length > 0) {
          return {
            toolCallId: call.id,
            name: call.name,
            status: "error",
            checkpointId: checkpoint.id,
            summary: `Loaded template "${tmpl.name}", but compilation failed with ${compile.errors.length} error(s)`,
            error: compile.error || compile.errors.map((e) => e.message).join("\n"),
            data: { templateId: tmpl.id, backend: activeBackend, errors: compile.errors },
            durationMs: elapsed(),
          }
        }

        let screenshotBase64: string | null = null
        if (viewportCapture.getCanvas()) {
          screenshotBase64 = await viewportCapture.captureFrameBase64()
        }

        const activeUniforms = Object.keys(useProjectStore.getState().uniformValues)
        return {
          toolCallId: call.id,
          name: call.name,
          status: "success",
          checkpointId: checkpoint.id,
          screenshotBase64,
          summary: `Loaded template "${tmpl.name}" (${tmpl.category}) on ${activeBackend.toUpperCase()}`,
          data: {
            templateId: tmpl.id,
            name: tmpl.name,
            category: tmpl.category,
            geometry: tmpl.geometry,
            backend: activeBackend,
            isGraphTemplate: Boolean(tmpl.graph),
            activeUniforms,
            compiled: compile.compiled,
          },
          durationMs: elapsed(),
        }
      }

      return {
        toolCallId: call.id,
        name: call.name,
        status: "error",
        checkpointId: checkpoint.id,
        summary: `Unhandled tool: ${call.name}`,
        error: `Unhandled tool: ${call.name}`,
        durationMs: elapsed(),
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        toolCallId: call.id,
        name: call.name,
        status: "error",
        checkpointId: checkpoint.id,
        summary: `Tool ${call.name} threw an error: ${msg}`,
        error: msg,
        durationMs: elapsed(),
      }
    }
  })
}

export { normalizeUniformValue }
