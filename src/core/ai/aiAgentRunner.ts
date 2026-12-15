import type {
  AISettings,
  ActivityLogEntry,
  AIConversationTurn,
  AIToolCall,
  AIToolExecutionResult,
  ChatMessage,
  GenerationSession,
  IterationStep,
  PendingToolApproval,
  WorkspaceCheckpoint,
} from "./types"
import {
  compactMessagesForBudget,
  dispatchAICall,
  dispatchAICallWithTools,
  extractShaderCode,
  getModelCapabilities,
} from "./providers"
import { ALL_AI_TOOLS, checkpointManager, executeUnifiedTool } from "./tools"
import { getAgentSystemPrompt, getSystemPrompt, type WorkspaceSummary } from "./prompts"
import { buildDiagnosticFixPrompt, extractErrorContext, type DiagnosticError } from "./diagnosticContext"
import { executeShaderLocally } from "@/bridge/wsBridgeClient"
import { useProjectStore } from "@/stores/projectStore"

const DEFAULT_MAX_TURNS = 12

const MUTATING_TOOLS = new Set([
  "patch_shader",
  "write_shader",
  "set_uniforms",
  "upsert_graph_nodes",
  "connect_graph_edges",
  "remove_graph_nodes",
  "set_environment",
  "set_render_settings",
  "set_backend",
  "load_template",
])

const COMPILE_RELEVANT_TOOLS = new Set([
  "patch_shader",
  "write_shader",
  "upsert_graph_nodes",
  "connect_graph_edges",
  "remove_graph_nodes",
  "set_backend",
  "load_template",
  "get_diagnostics",
])

export interface AIAgentLoopCallbacks {
  onStepUpdate?: (step: IterationStep) => void
  onTranscriptUpdate?: (entry: ActivityLogEntry) => void
  onTokenStream?: (chunk: string, stepNumber: number, turnId?: string) => void
  onTurnUpdate?: (turn: AIConversationTurn) => void
  onToolResult?: (result: AIToolExecutionResult) => void
  onCheckpoint?: (checkpoint: WorkspaceCheckpoint) => void
  onHistoryUpdate?: (history: ChatMessage[]) => void
  onComplete?: (session: GenerationSession) => void
}

export interface AIAgentLoopOptions {
  userPrompt: string
  history?: ChatMessage[]
  settings: AISettings
  signal?: AbortSignal
  requireApproval?: (pending: PendingToolApproval) => Promise<boolean>
  callbacks?: AIAgentLoopCallbacks
  maxTurns?: number
  userTurnId?: string
}

function countLines(source: string | undefined): number {
  if (!source) return 0
  return source.split("\n").length
}

function captureWorkspaceSummary(): WorkspaceSummary {
  const store = useProjectStore.getState()
  return {
    activeBackend: store.activeBackend,
    activeEditorTab: store.activeEditorTab,
    shaderLineCounts: {
      render: countLines(store.shaderSource),
      vertex: countLines(store.vertexShaderSource),
      compute: countLines(store.computeShaderSource),
    },
    nodeCount: Array.isArray(store._graphNodes) ? store._graphNodes.length : 0,
    edgeCount: Array.isArray(store._graphEdges) ? store._graphEdges.length : 0,
    activeErrors: store.lastCompileError ? [store.lastCompileError] : [],
    projectName: store.currentProjectName,
    hasUnsavedChanges: store.hasUnsavedChanges,
  }
}

function hasFencedShaderBlock(text: string): boolean {
  return /```(?:wgsl|glsl|frag|vert)?\s*\n[\s\S]*?```/i.test(text)
}

function getStepTypeForTool(toolName: string): IterationStep["type"] {
  if (toolName === "capture_viewport") return "visual_critique"
  if (toolName === "get_diagnostics") return "compile_check"
  if (toolName === "patch_shader" || toolName === "write_shader") return "generate"
  return "compile_check"
}

function extractDiagnosticErrorsFromTool(result: AIToolExecutionResult): {
  errors: DiagnosticError[]
  isCompileFailure: boolean
} {
  const errors: DiagnosticError[] = []
  const data = result.data as Record<string, unknown> | undefined
  if (data && Array.isArray(data.errors)) {
    for (const item of data.errors) {
      if (typeof item === "string" && item.trim()) {
        errors.push({ message: item })
      } else if (item && typeof item === "object" && typeof (item as { message?: unknown }).message === "string") {
        const errObj = item as { line?: number | null; column?: number | null; message: string }
        errors.push({ line: errObj.line ?? null, column: errObj.column ?? null, message: errObj.message })
      }
    }
  }
  if (data && typeof data.compileError === "string" && data.compileError.trim()) {
    errors.push({ message: data.compileError })
  }
  if (data && data.unverified === true && result.error && errors.length === 0) {
    errors.push({ message: result.error })
  }

  const isMutatingCompileTool = MUTATING_TOOLS.has(result.name) && COMPILE_RELEVANT_TOOLS.has(result.name)
  const isCompileFailure =
    isMutatingCompileTool &&
    (errors.length > 0 || data?.compileStatus === "error" || Boolean(data?.unverified))

  if (
    errors.length === 0 &&
    result.status === "error" &&
    COMPILE_RELEVANT_TOOLS.has(result.name) &&
    result.error
  ) {
    errors.push({ message: result.error })
  }

  return { errors, isCompileFailure }
}

function formatToolResultPayload(
  result: AIToolExecutionResult,
  backend: "webgpu" | "webgl2" | "threejs",
  visionSkippedReason?: string
): { text: string; diagnosticErrors: DiagnosticError[]; isCompileFailure: boolean } {
  const { errors: diagnosticErrors, isCompileFailure } = extractDiagnosticErrorsFromTool(result)
  const payload: Record<string, unknown> = {
    tool: result.name,
    status: result.status,
    summary: result.summary,
  }
  if (result.error) payload.error = result.error
  if (result.checkpointId) payload.checkpointId = result.checkpointId
  if (result.data !== undefined) payload.data = result.data
  if (visionSkippedReason) payload.visionNote = visionSkippedReason

  if (diagnosticErrors.length > 0 && COMPILE_RELEVANT_TOOLS.has(result.name)) {
    const currentCode = useProjectStore.getState().shaderSource || ""
    const { lineContext, advice } = extractErrorContext(currentCode, diagnosticErrors, backend)
    if (lineContext) payload.diagnosticContext = lineContext
    if (advice.length > 0) payload.diagnosticAdvice = advice
  }

  return {
    text: JSON.stringify(payload),
    diagnosticErrors,
    isCompileFailure,
  }
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (err instanceof Error) {
    return err.name === "AbortError" || err.message.toLowerCase().includes("aborted")
  }
  return false
}

/**
 * Runs a bounded multi-turn tool-calling Copilot session.
 * Emits structured per-turn streaming, IterationSteps, ActivityLogEntries, Checkpoints,
 * capability-gated visual critique, and diagnostic auto-fix recovery.
 */
export async function runAIAgentLoop(options: AIAgentLoopOptions): Promise<GenerationSession> {
  const { userPrompt, settings, signal, requireApproval, callbacks } = options
  const maxTurns = Math.max(1, Math.min(24, options.maxTurns ?? DEFAULT_MAX_TURNS))
  const workspaceSummary = captureWorkspaceSummary()
  const backend = workspaceSummary.activeBackend
  const modelName = settings.models[settings.activeProvider] || "default"
  const capabilities = getModelCapabilities(settings.activeProvider, modelName)
  const sessionId = "gen_" + crypto.randomUUID()

  const session: GenerationSession = {
    id: sessionId,
    userPrompt,
    backend,
    provider: settings.activeProvider,
    model: modelName,
    startedAt: performance.now(),
    steps: [],
    transcript: [],
    turns: [],
    checkpoints: [],
    toolResults: [],
    streamingContent: "",
    status: "running",
    aborted: false,
  }

  const logTranscript = (entry: Omit<ActivityLogEntry, "id" | "timestamp">): ActivityLogEntry => {
    const fullEntry: ActivityLogEntry = {
      ...entry,
      id: "log_" + crypto.randomUUID(),
      timestamp: Date.now(),
    }
    session.transcript.push(fullEntry)
    callbacks?.onTranscriptUpdate?.(fullEntry)
    return fullEntry
  }

  const upsertStep = (step: IterationStep) => {
    const idx = session.steps.findIndex((s) => s.stepNumber === step.stepNumber)
    if (idx !== -1) session.steps[idx] = step
    else session.steps.push(step)
    callbacks?.onStepUpdate?.({ ...step })
  }

  const upsertTurn = (turn: AIConversationTurn) => {
    const turns = session.turns ?? (session.turns = [])
    const idx = turns.findIndex((t) => t.id === turn.id)
    const copy = { ...turn }
    if (idx !== -1) turns[idx] = copy
    else turns.push(copy)
    callbacks?.onTurnUpdate?.(copy)
  }

  const recordCheckpointIfNew = (checkpointId?: string) => {
    if (!checkpointId) return
    const cps = session.checkpoints ?? (session.checkpoints = [])
    if (cps.some((c) => c.id === checkpointId)) return
    const found = checkpointManager.list().find((c) => c.id === checkpointId)
    if (found) {
      cps.push(found)
      callbacks?.onCheckpoint?.(found)
    }
  }

  const systemPrompt = getAgentSystemPrompt({
    backend,
    provider: settings.activeProvider,
    model: modelName,
    workspaceSummary,
  })

  const conversationHistory: ChatMessage[] = [
    ...(options.history ?? []).filter((m) => m.role !== "system"),
    { role: "user", content: userPrompt },
  ]

  const userTurn: AIConversationTurn = {
    id: options.userTurnId ?? "turn_user_" + crypto.randomUUID(),
    role: "user",
    content: userPrompt,
    timestamp: Date.now(),
    status: "complete",
  }
  upsertTurn(userTurn)
  callbacks?.onHistoryUpdate?.([...conversationHistory])

  logTranscript({
    type: "system",
    title: "Agentic Copilot session initialized",
    details: `Backend: ${backend.toUpperCase()} | Provider: ${settings.activeProvider} (${modelName}) | Tools: ${ALL_AI_TOOLS.length}`,
  })

  logTranscript({
    type: "prompt",
    title: "User prompt sent to agent",
    details: userPrompt,
  })

  const finalizeAborted = (): GenerationSession => {
    session.aborted = true
    session.status = "error"
    session.errorMessage = "Generation stopped by user."
    session.completedAt = performance.now()
    const runningTurn = session.turns?.find((t) => t.status === "streaming" || t.status === "running")
    if (runningTurn) {
      runningTurn.status = "aborted"
      upsertTurn(runningTurn)
    }
    const runningStep = session.steps.find((s) => s.status === "running")
    if (runningStep) {
      runningStep.status = "warning"
      runningStep.description = "Stopped by user."
      upsertStep(runningStep)
    }
    logTranscript({
      type: "info",
      title: "Session stopped",
      details: "Agent execution aborted before completion.",
    })
    callbacks?.onHistoryUpdate?.([...conversationHistory])
    callbacks?.onComplete?.(session)
    return session
  }

  let didMutateWorkspace = false
  let didVisualCritique = false
  let autoFixRetriesUsed = 0
  let latestScreenshot: string | null = null

  try {
    for (let turnIdx = 0; turnIdx < maxTurns; turnIdx++) {
      if (signal?.aborted) {
        return finalizeAborted()
      }

      const turnId = "turn_asst_" + crypto.randomUUID()
      // Per-turn streaming resets cleanly at the start of every model turn
      session.streamingContent = ""
      const assistantTurn: AIConversationTurn = {
        id: turnId,
        role: "assistant",
        content: "",
        timestamp: Date.now(),
        status: "streaming",
      }
      upsertTurn(assistantTurn)

      const stepNumber = session.steps.length + 1
      const llmStep: IterationStep = {
        stepNumber,
        type: turnIdx === 0 ? "generate" : "auto_fix",
        status: "running",
        description:
          turnIdx === 0
            ? `Thinking & inspecting ${backend.toUpperCase()} workspace (${settings.activeProvider})...`
            : `Agent turn ${turnIdx + 1}/${maxTurns}...`,
      }
      upsertStep(llmStep)

      const budgetChars = Math.max(12_000, Math.min(200_000, (capabilities.contextWindowHint || 32_000) * 3))
      const requestMessages = compactMessagesForBudget(
        [{ role: "system", content: systemPrompt }, ...conversationHistory],
        budgetChars
      )

      const llmStart = performance.now()
      let turnStreamBuffer = ""

      const llmResponse = await dispatchAICallWithTools({
        provider: settings.activeProvider,
        messages: requestMessages,
        tools: ALL_AI_TOOLS,
        settings,
        signal,
        onChunk: (chunk) => {
          turnStreamBuffer += chunk
          session.streamingContent = turnStreamBuffer
          assistantTurn.content = turnStreamBuffer
          upsertTurn(assistantTurn)
          callbacks?.onTokenStream?.(chunk, stepNumber, turnId)
        },
      })

      if (signal?.aborted) {
        return finalizeAborted()
      }

      const assistantText = llmResponse.text || turnStreamBuffer
      const toolCalls: AIToolCall[] = llmResponse.toolCalls ?? []
      assistantTurn.content = assistantText
      assistantTurn.status = toolCalls.length > 0 ? "running" : "complete"
      if (toolCalls.length > 0) {
        assistantTurn.toolCalls = toolCalls
      }
      upsertTurn(assistantTurn)

      const assistantMsg: ChatMessage = {
        ...llmResponse.rawMessage,
        role: "assistant",
        content: assistantText,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      }
      conversationHistory.push(assistantMsg)
      callbacks?.onHistoryUpdate?.([...conversationHistory])

      llmStep.status = "success"
      llmStep.durationMs = Math.round(performance.now() - llmStart)
      llmStep.description =
        toolCalls.length > 0
          ? `Requested ${toolCalls.length} tool(s): ${toolCalls.map((c) => c.name).join(", ")}`
          : "Generated final response."
      upsertStep(llmStep)

      if (assistantText.trim()) {
        logTranscript({
          type: "response",
          title: toolCalls.length > 0 ? `Assistant turn ${turnIdx + 1} (with tool calls)` : `Assistant turn ${turnIdx + 1}`,
          details: assistantText.length > 500 ? assistantText.slice(0, 500) + "..." : assistantText,
          durationMs: llmStep.durationMs,
        })
      }

      // -------------------------------------------------------------
      // Branch 1: Execute requested tool calls under AI edit lock
      // -------------------------------------------------------------
      if (toolCalls.length > 0) {
        const turnToolResults: AIToolExecutionResult[] = []
        let turnCheckpointId: string | undefined
        let compileFailureMessage: string | null = null
        const pendingVisionAttachments: Array<{ toolName: string; imageBase64: string }> = []

        await checkpointManager.withAiEditLock(async () => {
          for (const toolCall of toolCalls) {
            if (signal?.aborted) break

            const toolStepNum = session.steps.length + 1
            const toolStep: IterationStep = {
              stepNumber: toolStepNum,
              type: getStepTypeForTool(toolCall.name),
              status: "running",
              description: `Running tool ${toolCall.name}...`,
            }
            upsertStep(toolStep)

            const toolResult = await executeUnifiedTool(toolCall, {
              source: "copilot",
              requireApproval,
              checkpointLabel: `AI: ${toolCall.name}`,
              signal,
            })

            turnToolResults.push(toolResult)
            session.toolResults?.push(toolResult)
            callbacks?.onToolResult?.(toolResult)

            if (toolResult.checkpointId && (toolResult.status === "success" || (toolResult.data as any)?.errors?.length > 0)) {
              turnCheckpointId = turnCheckpointId ?? toolResult.checkpointId
              recordCheckpointIfNew(toolResult.checkpointId)
            }

            if (MUTATING_TOOLS.has(toolCall.name) && toolResult.status === "success") {
              didMutateWorkspace = true
            }
            if (toolCall.name === "capture_viewport" && toolResult.status === "success") {
              didVisualCritique = true
              if (toolResult.screenshotBase64) {
                latestScreenshot = toolResult.screenshotBase64
              }
            }

            assistantTurn.toolResults = [...turnToolResults]
            if (turnCheckpointId) assistantTurn.checkpointId = turnCheckpointId
            upsertTurn(assistantTurn)

            let visionSkippedReason: string | undefined
            if (toolResult.screenshotBase64) {
              if (capabilities.supportsVision) {
                pendingVisionAttachments.push({
                  toolName: toolCall.name,
                  imageBase64: toolResult.screenshotBase64,
                })
              } else {
                visionSkippedReason = `Viewport screenshot captured for UI preview, but omitted from model context because ${settings.activeProvider}/${modelName} is text-only.`
                logTranscript({
                  type: "critique",
                  title: "Screenshot omitted for text-only model",
                  details: visionSkippedReason,
                  screenshotBase64: toolResult.screenshotBase64,
                })
              }
            }

            const { text: toolPayloadText, diagnosticErrors, isCompileFailure } = formatToolResultPayload(
              toolResult,
              backend,
              visionSkippedReason
            )

            if (isCompileFailure && diagnosticErrors.length > 0) {
              compileFailureMessage = diagnosticErrors.map((e) => e.message).join("; ")
            }

            toolStep.status =
              toolResult.status === "success"
                ? "success"
                : toolResult.status === "denied" || toolResult.status === "reverted"
                  ? "warning"
                  : "error"
            toolStep.durationMs = toolResult.durationMs
            toolStep.description = toolResult.summary || `${toolCall.name}: ${toolResult.status}`
            toolStep.screenshotBase64 = toolResult.screenshotBase64
            if (toolResult.error) toolStep.errorMessages = [toolResult.error]
            upsertStep(toolStep)

            logTranscript({
              type:
                toolResult.status === "error" || toolResult.status === "denied"
                  ? "error"
                  : toolCall.name === "capture_viewport"
                    ? "critique"
                    : COMPILE_RELEVANT_TOOLS.has(toolCall.name)
                      ? "compile"
                      : "info",
              title: `Tool ${toolCall.name} (${toolResult.status})`,
              details: toolResult.error ? `${toolResult.summary}\n${toolResult.error}` : toolResult.summary,
              screenshotBase64: toolResult.screenshotBase64,
              errorMessages: toolResult.error ? [toolResult.error] : undefined,
              durationMs: toolResult.durationMs,
            })

            conversationHistory.push({
              role: "tool",
              content: toolPayloadText,
              toolCallId: toolCall.id,
              toolName: toolCall.name,
            })
            callbacks?.onHistoryUpdate?.([...conversationHistory])
          }
        })

        // Provider adapters attach images only on `user` messages (Gemini/Anthropic/OpenAI tool messages carry text/JSON only).
        for (const attachment of pendingVisionAttachments) {
          conversationHistory.push({
            role: "user",
            content: `[Viewport screenshot captured by ${attachment.toolName}]`,
            imageBase64: attachment.imageBase64,
          })
        }
        if (pendingVisionAttachments.length > 0) {
          callbacks?.onHistoryUpdate?.([...conversationHistory])
        }

        assistantTurn.status = compileFailureMessage ? "error" : "complete"
        upsertTurn(assistantTurn)

        if (signal?.aborted) {
          return finalizeAborted()
        }

        if (compileFailureMessage) {
          if (autoFixRetriesUsed < settings.maxAutoFixRetries) {
            autoFixRetriesUsed++
            logTranscript({
              type: "autofix",
              title: `Diagnostic recovery (${autoFixRetriesUsed}/${settings.maxAutoFixRetries})`,
              details: compileFailureMessage,
            })
          } else {
            session.status = "error"
            session.errorMessage = `Shader/graph compilation failed after ${settings.maxAutoFixRetries} auto-fix retries: ${compileFailureMessage}`
            session.completedAt = performance.now()
            logTranscript({
              type: "error",
              title: "Auto-fix retries exhausted",
              details: session.errorMessage,
              errorMessages: [compileFailureMessage],
            })
            callbacks?.onComplete?.(session)
            return session
          }
        }

        continue
      }

      // -------------------------------------------------------------
      // Branch 2: No tool calls returned by model
      // -------------------------------------------------------------
      if (turnIdx === 0 && !didMutateWorkspace && hasFencedShaderBlock(assistantText)) {
        const extracted = extractShaderCode(assistantText, backend)
        if (extracted) {
          let fallbackResult: AIToolExecutionResult | undefined
          await checkpointManager.withAiEditLock(async () => {
            fallbackResult = await executeUnifiedTool(
              {
                id: "fallback_write_" + crypto.randomUUID(),
                name: "write_shader",
                arguments: {
                  stage: "render",
                  source: extracted,
                  description: "Apply shader code block from response",
                },
              },
              {
                source: "copilot",
                requireApproval,
                checkpointLabel: "AI: write_shader",
                signal,
              }
            )
          })
          if (fallbackResult) {
            assistantTurn.toolResults = [fallbackResult]
            if (fallbackResult.checkpointId) {
              assistantTurn.checkpointId = fallbackResult.checkpointId
              recordCheckpointIfNew(fallbackResult.checkpointId)
            }
            upsertTurn(assistantTurn)
            callbacks?.onToolResult?.(fallbackResult)
            session.toolResults?.push(fallbackResult)
            if (fallbackResult.status === "success") {
              didMutateWorkspace = true
            } else if (fallbackResult.status === "error") {
              const { errors: errs } = extractDiagnosticErrorsFromTool(fallbackResult)
              if (errs.length > 0 && autoFixRetriesUsed < settings.maxAutoFixRetries) {
                autoFixRetriesUsed++
                const fixPrompt = buildDiagnosticFixPrompt(extracted, errs, backend, settings.activeProvider)
                conversationHistory.push({ role: "user", content: fixPrompt })
                callbacks?.onHistoryUpdate?.([...conversationHistory])
                continue
              }
              session.status = "error"
              session.errorMessage = fallbackResult.error || fallbackResult.summary
              session.completedAt = performance.now()
              callbacks?.onComplete?.(session)
              return session
            }
          }
        }
      }

      // Check for lingering compile errors after workspace mutations
      const activeCompileError = useProjectStore.getState().lastCompileError
      if (didMutateWorkspace && activeCompileError) {
        if (autoFixRetriesUsed < settings.maxAutoFixRetries) {
          autoFixRetriesUsed++
          const currentCode = useProjectStore.getState().shaderSource || ""
          const { lineContext, advice } = extractErrorContext(
            currentCode,
            [{ message: activeCompileError }],
            backend
          )
          const adviceText = advice.length > 0 ? `\nAdvice:\n${advice.join("\n")}` : ""
          logTranscript({
            type: "autofix",
            title: `Auto-fix retry requested (${autoFixRetriesUsed}/${settings.maxAutoFixRetries})`,
            details: activeCompileError,
          })
          conversationHistory.push({
            role: "user",
            content: `The workspace still has a compile error. Fix it minimally with patch_shader or graph tools:\n${lineContext || activeCompileError}${adviceText}`,
          })
          callbacks?.onHistoryUpdate?.([...conversationHistory])
          continue
        } else {
          session.status = "error"
          session.errorMessage = `Shader failed to compile after ${settings.maxAutoFixRetries} auto-fix retries: ${activeCompileError}`
          session.completedAt = performance.now()
          logTranscript({
            type: "error",
            title: "Auto-fix retries exhausted",
            details: session.errorMessage,
            errorMessages: [activeCompileError],
          })
          callbacks?.onComplete?.(session)
          return session
        }
      }

      // Capability-gated automatic visual critique when enabled after mutating workspace
      if (settings.visualCritique && didMutateWorkspace && !didVisualCritique && !signal?.aborted) {
        didVisualCritique = true
        if (!capabilities.supportsVision) {
          const skipStep: IterationStep = {
            stepNumber: session.steps.length + 1,
            type: "visual_critique",
            status: "warning",
            description: `Visual critique skipped: ${settings.activeProvider}/${modelName} is text-only (no vision support).`,
          }
          upsertStep(skipStep)
          logTranscript({
            type: "critique",
            title: "Visual critique skipped (text-only model)",
            details: skipStep.description,
          })
        } else {
          let captureResult: AIToolExecutionResult | undefined
          await checkpointManager.withAiEditLock(async () => {
            captureResult = await executeUnifiedTool(
              {
                id: "auto_capture_" + crypto.randomUUID(),
                name: "capture_viewport",
                arguments: {},
              },
              { source: "copilot", signal }
            )
          })

          if (captureResult?.status === "success" && captureResult.screenshotBase64) {
            latestScreenshot = captureResult.screenshotBase64
            const critiqueStep: IterationStep = {
              stepNumber: session.steps.length + 1,
              type: "visual_critique",
              status: "success",
              description: "Captured viewport frame for visual critique.",
              screenshotBase64: latestScreenshot,
            }
            upsertStep(critiqueStep)
            logTranscript({
              type: "critique",
              title: "Visual critique initiated",
              details: "Submitting viewport capture to vision-capable model.",
              screenshotBase64: latestScreenshot,
            })
            conversationHistory.push({
              role: "user",
              content: `Here is the rendered viewport screenshot for "${userPrompt}". Inspect it visually: if it looks good, confirm concisely (or include AESTHETIC_APPROVED); if lighting, color, or framing needs refinement, adjust minimally with patch_shader or set_uniforms.`,
              imageBase64: latestScreenshot,
            })
            callbacks?.onHistoryUpdate?.([...conversationHistory])
            continue
          }
        }
      }

      // Clean completion!
      const currentSource = useProjectStore.getState().shaderSource
      session.status = "success"
      session.finalShaderCode = currentSource || undefined
      session.finalScreenshotBase64 = latestScreenshot
      session.completedAt = performance.now()

      logTranscript({
        type: "info",
        title: "Agentic Copilot run complete",
        details: `Completed in ${Math.round(session.completedAt - session.startedAt)}ms across ${turnIdx + 1} turn(s).`,
      })

      callbacks?.onHistoryUpdate?.([...conversationHistory])
      callbacks?.onComplete?.(session)
      return session
    }

    // Reached maxTurns
    const residualError = useProjectStore.getState().lastCompileError
    session.status = residualError ? "error" : "success"
    session.errorMessage = residualError
      ? `Reached max agent turns (${maxTurns}) with unresolved error: ${residualError}`
      : undefined
    session.finalShaderCode = useProjectStore.getState().shaderSource || undefined
    session.finalScreenshotBase64 = latestScreenshot
    session.completedAt = performance.now()

    logTranscript({
      type: residualError ? "error" : "info",
      title: `Reached maximum turn limit (${maxTurns})`,
      details: session.errorMessage || "Stopped after reaching maximum multi-turn budget.",
    })
    callbacks?.onHistoryUpdate?.([...conversationHistory])
    callbacks?.onComplete?.(session)
    return session
  } catch (err) {
    if (isAbortError(err, signal)) {
      return finalizeAborted()
    }
    session.status = "error"
    const message = err instanceof Error ? err.message : String(err)
    session.errorMessage = message
    const lastStep = session.steps[session.steps.length - 1]
    if (lastStep && lastStep.status === "running") {
      lastStep.status = "error"
      lastStep.errorMessages = [message]
      upsertStep(lastStep)
    }
    session.completedAt = performance.now()

    logTranscript({
      type: "error",
      title: "Session error",
      details: message,
      errorMessages: [message],
    })
    callbacks?.onHistoryUpdate?.([...conversationHistory])
    callbacks?.onComplete?.(session)
    return session
  }
}

/**
 * Legacy single-shot shader generation pipeline preserved for backward compatibility
 * with existing callers and tests.
 */
export async function runAIShaderGeneration(
  userPrompt: string,
  settings: AISettings,
  callbacks?: {
    onStepUpdate?: (step: IterationStep) => void
    onTranscriptUpdate?: (entry: ActivityLogEntry) => void
    onTokenStream?: (chunk: string, stepNumber: number) => void
    onComplete?: (session: GenerationSession) => void
  }
): Promise<GenerationSession> {
  const store = useProjectStore.getState()
  const backend = store.activeBackend
  const sessionId = "gen_" + crypto.randomUUID()

  const session: GenerationSession = {
    id: sessionId,
    userPrompt,
    backend,
    provider: settings.activeProvider,
    model: settings.models[settings.activeProvider] || "default",
    startedAt: performance.now(),
    steps: [],
    transcript: [],
    status: "running",
  }

  const logTranscript = (entry: Omit<ActivityLogEntry, "id" | "timestamp">): ActivityLogEntry => {
    const fullEntry: ActivityLogEntry = {
      ...entry,
      id: "log_" + crypto.randomUUID(),
      timestamp: Date.now(),
    }
    session.transcript.push(fullEntry)
    callbacks?.onTranscriptUpdate?.(fullEntry)
    return fullEntry
  }

  logTranscript({
    type: "system",
    title: "Copilot session initialized",
    details: `Backend: ${backend.toUpperCase()} | Provider: ${settings.activeProvider} (${session.model})`,
  })

  logTranscript({
    type: "prompt",
    title: "Shader generation prompt sent to model",
    details: userPrompt,
  })

  const systemPrompt = getSystemPrompt({
    backend,
    provider: settings.activeProvider,
    model: settings.models[settings.activeProvider],
  })

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    { role: "user", content: `Create this shader: ${userPrompt}` },
  ]

  let currentShaderCode = ""
  let currentScreenshot: string | null = null

  try {
    // -------------------------------------------------------------
    // Step 1: Initial Generation
    // -------------------------------------------------------------
    const step1Start = performance.now()
    const step1: IterationStep = {
      stepNumber: 1,
      type: "generate",
      status: "running",
      description: `Generating initial ${backend.toUpperCase()} shader with ${settings.activeProvider}...`,
    }
    session.steps.push(step1)
    callbacks?.onStepUpdate?.(step1)

    const rawResponse = await dispatchAICall(
      settings.activeProvider,
      messages,
      settings,
      (chunk) => {
        callbacks?.onTokenStream?.(chunk, 1)
      }
    )
    currentShaderCode = extractShaderCode(rawResponse, backend)
    messages.push({ role: "assistant", content: rawResponse })

    step1.status = "success"
    step1.durationMs = Math.round(performance.now() - step1Start)
    step1.codeSnippet = currentShaderCode.slice(0, 300) + "..."
    callbacks?.onStepUpdate?.(step1)

    logTranscript({
      type: "response",
      title: "Initial shader generated",
      details: rawResponse.length > 400 ? rawResponse.slice(0, 400) + "..." : rawResponse,
      codeSnippet: currentShaderCode,
      durationMs: step1.durationMs,
    })

    // -------------------------------------------------------------
    // Step 2: GPU Compilation Check & Context-Aware Auto-Fix Loop
    // -------------------------------------------------------------
    let retryCount = 0
    let compileSuccess = false

    while (retryCount <= settings.maxAutoFixRetries && !compileSuccess) {
      const stepStart = performance.now()
      const compileStep: IterationStep = {
        stepNumber: session.steps.length + 1,
        type: retryCount === 0 ? "compile_check" : "auto_fix",
        status: "running",
        description:
          retryCount === 0
            ? "Compiling shader on GPU and validating pipeline..."
            : `Auto-fixing compiler error (attempt ${retryCount}/${settings.maxAutoFixRetries})...`,
      }
      session.steps.push(compileStep)
      callbacks?.onStepUpdate?.(compileStep)

      const feedback = await executeShaderLocally({
        id: `${sessionId}_try_${retryCount}`,
        source: currentShaderCode,
        backend,
        captureSnapshot: true,
      })

      compileStep.durationMs = Math.round(performance.now() - stepStart)

      if (feedback.status === "success" && feedback.errors.length === 0) {
        compileSuccess = true
        currentScreenshot = feedback.screenshotBase64 || null
        compileStep.status = "success"
        compileStep.description = "Pipeline compiled cleanly on GPU."
        compileStep.screenshotBase64 = currentScreenshot
        callbacks?.onStepUpdate?.(compileStep)

        logTranscript({
          type: "compile",
          title: "GPU compilation verified",
          details: `Shader compiled without errors on ${backend.toUpperCase()} adapter.`,
          screenshotBase64: currentScreenshot,
          durationMs: compileStep.durationMs,
        })
        break
      }

      // If compilation failed
      compileStep.status = "error"
      if (feedback.status === "unverified") {
        compileStep.errorMessages = ["Compile unverified: the GPU adapter did not report a result in time."]
        compileStep.description = compileStep.errorMessages[0]
        callbacks?.onStepUpdate?.(compileStep)
        session.status = "error"
        session.errorMessage = "Shader compile could not be verified (adapter timed out); not treated as success."
        session.completedAt = performance.now()

        logTranscript({
          type: "error",
          title: "GPU compilation timed out",
          details: session.errorMessage,
          errorMessages: compileStep.errorMessages,
          durationMs: compileStep.durationMs,
        })

        callbacks?.onComplete?.(session)
        return session
      }

      const errorStrings = feedback.errors.map((e) =>
        e.line ? `Line ${e.line}${e.column ? `:${e.column}` : ""}: ${e.message}` : e.message
      )
      compileStep.errorMessages = errorStrings
      compileStep.description = `Compiler error: ${errorStrings[0] || "Unknown error"}`
      callbacks?.onStepUpdate?.(compileStep)

      logTranscript({
        type: "compile",
        title: `Compiler error detected (${retryCount === 0 ? "initial check" : `attempt ${retryCount}`})`,
        details: errorStrings.join("\n"),
        errorMessages: errorStrings,
        durationMs: compileStep.durationMs,
      })

      retryCount++
      if (retryCount <= settings.maxAutoFixRetries) {
        const fixPrompt = buildDiagnosticFixPrompt(
          currentShaderCode,
          feedback.errors,
          backend,
          settings.activeProvider
        )

        logTranscript({
          type: "autofix",
          title: `Diagnostic auto-fix requested (attempt ${retryCount}/${settings.maxAutoFixRetries})`,
          details: `Provided compiler diagnostic context with ${feedback.errors.length} error line(s) to ${settings.activeProvider}.`,
        })

        messages.push({
          role: "user",
          content: fixPrompt,
        })

        const fixStart = performance.now()
        const fixResponse = await dispatchAICall(
          settings.activeProvider,
          messages,
          settings,
          (chunk) => {
            callbacks?.onTokenStream?.(chunk, compileStep.stepNumber)
          }
        )
        currentShaderCode = extractShaderCode(fixResponse, backend)
        messages.push({ role: "assistant", content: fixResponse })

        logTranscript({
          type: "response",
          title: `Auto-fix correction received (attempt ${retryCount})`,
          codeSnippet: currentShaderCode,
          durationMs: Math.round(performance.now() - fixStart),
        })
      }
    }

    if (!compileSuccess) {
      session.status = "error"
      session.errorMessage = "Shader failed to compile after maximum auto-fix retries."
      session.completedAt = performance.now()

      logTranscript({
        type: "error",
        title: "Auto-fix retries exhausted",
        details: session.errorMessage,
      })

      callbacks?.onComplete?.(session)
      return session
    }

    // -------------------------------------------------------------
    // Step 3: Multimodal Visual Evaluation (if enabled & screenshot available)
    // -------------------------------------------------------------
    if (settings.visualCritique && currentScreenshot) {
      const critiqueStart = performance.now()
      const critiqueStep: IterationStep = {
        stepNumber: session.steps.length + 1,
        type: "visual_critique",
        status: "running",
        description: "Evaluating rendered image quality and spatial aesthetic...",
        screenshotBase64: currentScreenshot,
      }
      session.steps.push(critiqueStep)
      callbacks?.onStepUpdate?.(critiqueStep)

      logTranscript({
        type: "critique",
        title: "Visual critique initiated",
        details: "Submitting rendered canvas viewport capture to multimodal vision model.",
        screenshotBase64: currentScreenshot,
      })

      try {
        const critiqueMessages: ChatMessage[] = [
          ...messages,
          {
            role: "user",
            content: `Here is the rendered screenshot of the shader on the canvas. Evaluate whether it faithfully represents: "${userPrompt}". If it looks good, reply with "AESTHETIC_APPROVED". If it needs visual refinement (e.g. tweak lighting, colors, or speeds), provide the refined full shader code.`,
            imageBase64: currentScreenshot,
          },
        ]

        const critiqueResponse = await dispatchAICall(settings.activeProvider, critiqueMessages, settings)

        if (!critiqueResponse.includes("AESTHETIC_APPROVED")) {
          const refinedCode = extractShaderCode(critiqueResponse, backend)
          if (refinedCode && refinedCode.length > 50 && refinedCode !== currentShaderCode) {
            const refinedFeedback = await executeShaderLocally({
              id: `${sessionId}_refined`,
              source: refinedCode,
              backend,
              captureSnapshot: true,
            })
            if (refinedFeedback.status === "success") {
              currentShaderCode = refinedCode
              currentScreenshot = refinedFeedback.screenshotBase64 || currentScreenshot
              logTranscript({
                type: "critique",
                title: "Visual refinement applied",
                details: "Vision model refined shader lighting and aesthetics.",
                screenshotBase64: currentScreenshot,
              })
            } else {
              // Refinement broke the shader: put the last good version back on screen.
              await executeShaderLocally({ id: `${sessionId}_restore`, source: currentShaderCode, backend, captureSnapshot: false })
              logTranscript({
                type: "critique",
                title: "Visual refinement reverted",
                details: "Refinement resulted in shader syntax error; restored last stable compilation.",
              })
            }
          }
        } else {
          logTranscript({
            type: "critique",
            title: "Aesthetic approved",
            details: 'Model responded with "AESTHETIC_APPROVED". Rendering matches prompt intent.',
            screenshotBase64: currentScreenshot,
          })
        }

        critiqueStep.status = "success"
        critiqueStep.durationMs = Math.round(performance.now() - critiqueStart)
        critiqueStep.description = "Visual quality check complete."
        critiqueStep.screenshotBase64 = currentScreenshot
        callbacks?.onStepUpdate?.(critiqueStep)
      } catch (err) {
        critiqueStep.status = "warning"
        critiqueStep.durationMs = Math.round(performance.now() - critiqueStart)
        critiqueStep.description = `Visual check skipped: ${err instanceof Error ? err.message : String(err)}`
        callbacks?.onStepUpdate?.(critiqueStep)

        logTranscript({
          type: "critique",
          title: "Visual check skipped",
          details: critiqueStep.description,
        })
      }
    }

    // -------------------------------------------------------------
    // Finalize session
    // -------------------------------------------------------------
    session.status = "success"
    session.finalShaderCode = currentShaderCode
    session.finalScreenshotBase64 = currentScreenshot
    session.completedAt = performance.now()

    logTranscript({
      type: "info",
      title: "Shader generation complete",
      details: `Generated ${currentShaderCode.split("\n").length} lines of ${backend.toUpperCase()} code in ${Math.round(session.completedAt - session.startedAt)}ms.`,
    })

    // The last executeShaderLocally already put this source in the store and compiled it once; no second recompile.
    useProjectStore.getState().setShaderSource(currentShaderCode)

    callbacks?.onComplete?.(session)
    return session
  } catch (err) {
    session.status = "error"
    const message = err instanceof Error ? err.message : String(err)
    session.errorMessage = message
    const lastStep = session.steps[session.steps.length - 1]
    if (lastStep && lastStep.status === "running") {
      lastStep.status = "error"
      lastStep.errorMessages = [message]
      callbacks?.onStepUpdate?.(lastStep)
    }
    session.completedAt = performance.now()

    logTranscript({
      type: "error",
      title: "Session error",
      details: message,
      errorMessages: [message],
    })

    callbacks?.onComplete?.(session)
    return session
  }
}
