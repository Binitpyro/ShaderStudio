import { create } from "zustand"
import * as aiRunner from "@/core/ai/aiAgentRunner"
import { useAISettingsStore } from "@/core/ai/aiSettingsStore"
import { checkpointManager } from "@/core/ai/tools"
import { compileQueue, useProjectStore } from "@/stores/projectStore"
import { useRenderSettingsStore } from "@/stores/renderSettingsStore"
import { resetCachedAdapterUniforms } from "@/adapters/activeAdapter"
import { deleteAiThread, getAiThread, listAiThreads, upsertAiThread, type SavedAiThread } from "@/db"
import type {
  ActivityLogEntry,
  AIConversationTurn,
  ChatMessage,
  GenerationSession,
  IterationStep,
  PendingToolApproval,
  WorkspaceCheckpoint,
} from "@/core/ai/types"

let pendingApprovalResolver: ((approved: boolean) => void) | null = null

function newThreadId(): string {
  return "thread_" + crypto.randomUUID()
}

function deriveThreadTitle(turns: AIConversationTurn[], fallbackPrompt?: string): string {
  const firstUser = turns.find((t) => t.role === "user" && t.content.trim())
  const raw = firstUser?.content || fallbackPrompt || "Untitled conversation"
  const singleLine = raw.replace(/\s+/g, " ").trim()
  return singleLine.length > 64 ? singleLine.slice(0, 61) + "..." : singleLine || "Untitled conversation"
}

function upsertById<T extends { id: string }>(items: T[], next: T): T[] {
  const idx = items.findIndex((item) => item.id === next.id)
  if (idx === -1) return [...items, next]
  const copy = [...items]
  copy[idx] = next
  return copy
}

function restoreCheckpointToStores(cp: WorkspaceCheckpoint): void {
  const projectStore = useProjectStore.getState()
  try {
    resetCachedAdapterUniforms?.()
  } catch {
    // Ignore when adapter cache is unmounted in tests
  }
  const backend = cp.activeBackend
  const nextWgsl = cp.wgslSource ?? (backend === "webgpu" ? cp.shaderSource : projectStore.wgslSource)
  const nextGlsl = cp.glslSource ?? (backend !== "webgpu" ? cp.shaderSource : projectStore.glslSource)
  useProjectStore.setState({
    activeBackend: backend,
    activeEditorTab: cp.activeEditorTab,
    wgslSource: nextWgsl,
    glslSource: nextGlsl,
    shaderSource: cp.shaderSource,
    vertexShaderSource: cp.vertexShaderSource,
    computeShaderSource: cp.computeShaderSource,
    uniformValues: { ...cp.uniformValues },
    _graphNodes: [...cp.graphNodes],
    _graphEdges: [...cp.graphEdges],
    renderQueue: compileQueue(cp.graphNodes, cp.graphEdges),
    environmentSettings: { ...cp.environmentSettings },
    lastCompileError: null,
    recompileTrigger: projectStore.recompileTrigger + 1,
  })
  if (cp.renderSettings) {
    useRenderSettingsStore.setState({ settings: cp.renderSettings })
  }
}

async function persistThreadSafely(payload: {
  threadId: string
  turns: AIConversationTurn[]
  conversationHistory: ChatMessage[]
  checkpoints: WorkspaceCheckpoint[]
  session: GenerationSession | null
}): Promise<SavedAiThread[]> {
  if (payload.turns.length === 0) return []
  try {
    const projectStore = useProjectStore.getState()
    const aiSettings = useAISettingsStore.getState()
    const backend = payload.session?.backend ?? projectStore.activeBackend
    const provider = payload.session?.provider ?? aiSettings.activeProvider
    const model = payload.session?.model ?? (aiSettings.models[provider] || "default")

    await upsertAiThread({
      id: payload.threadId,
      projectId: projectStore.currentProjectId ?? null,
      title: deriveThreadTitle(payload.turns, payload.session?.userPrompt),
      backend,
      provider,
      model,
      turns: payload.turns,
      conversationHistory: payload.conversationHistory,
      checkpoints: payload.checkpoints,
    })
    return await listAiThreads(projectStore.currentProjectId)
  } catch {
    // IndexedDB may be unavailable in Node/Vitest environments
    return []
  }
}

// Persistent & multi-turn copilot state shared by AICopilotSidebar across tab switches.
interface CopilotSessionState {
  prompt: string
  isRunning: boolean
  currentSession: GenerationSession | null
  threadId: string
  turns: AIConversationTurn[]
  conversationHistory: ChatMessage[]
  checkpoints: WorkspaceCheckpoint[]
  pendingApproval: PendingToolApproval | null
  abortController: AbortController | null
  streamingContentByTurn: Record<string, string>
  savedThreads: SavedAiThread[]

  setPrompt: (p: string) => void
  run: (customPrompt?: string) => Promise<void>
  abort: () => void
  clearSession: () => void
  revertCheckpoint: (id: string) => Promise<boolean>
  resolveApproval: (approved: boolean) => void
  loadThread: (id: string) => Promise<SavedAiThread | null>
  refreshThreads: () => Promise<SavedAiThread[]>
  deleteThread: (id: string) => Promise<void>
}

export const useCopilotSessionStore = create<CopilotSessionState>()((set, get) => ({
  prompt: "",
  isRunning: false,
  currentSession: null,
  threadId: newThreadId(),
  turns: [],
  conversationHistory: [],
  checkpoints: [],
  pendingApproval: null,
  abortController: null,
  streamingContentByTurn: {},
  savedThreads: [],

  setPrompt: (prompt) => set({ prompt }),

  resolveApproval: (approved) => {
    const resolver = pendingApprovalResolver
    pendingApprovalResolver = null
    set({ pendingApproval: null })
    resolver?.(approved)
  },

  abort: () => {
    const { abortController } = get()
    if (pendingApprovalResolver) {
      const resolver = pendingApprovalResolver
      pendingApprovalResolver = null
      resolver(false)
    }
    abortController?.abort()
    set((s) => ({
      isRunning: false,
      abortController: null,
      pendingApproval: null,
      currentSession:
        s.currentSession && s.currentSession.status === "running"
          ? {
              ...s.currentSession,
              status: "error",
              aborted: true,
              errorMessage: "Generation stopped by user.",
            }
          : s.currentSession,
    }))
  },

  clearSession: () => {
    get().abort()
    try {
      checkpointManager?.clear?.()
    } catch {
      // Ignore if checkpointManager unavailable
    }
    set({
      currentSession: null,
      turns: [],
      conversationHistory: [],
      checkpoints: [],
      pendingApproval: null,
      abortController: null,
      streamingContentByTurn: {},
      threadId: newThreadId(),
      isRunning: false,
    })
  },

  revertCheckpoint: async (id) => {
    let reverted = false
    try {
      const res = await checkpointManager?.revert?.(id)
      reverted = Boolean(res)
    } catch {
      reverted = false
    }

    if (!reverted) {
      const localCp = get().checkpoints.find((c) => c.id === id)
      if (!localCp) return false
      restoreCheckpointToStores(localCp)
      reverted = true
    }

    const cp = get().checkpoints.find((c) => c.id === id)
    const noticeTurn: AIConversationTurn = {
      id: "turn_revert_" + crypto.randomUUID(),
      role: "assistant",
      content: cp ? `Reverted workspace to checkpoint "${cp.label}".` : "Reverted workspace to previous checkpoint.",
      timestamp: Date.now(),
    }

    set((s) => ({
      turns: [...s.turns, noticeTurn],
      currentSession: s.currentSession
        ? {
            ...s.currentSession,
            turns: [...(s.currentSession.turns ?? s.turns), noticeTurn],
            transcript: [
              ...(s.currentSession.transcript ?? []),
              {
                id: "log_" + crypto.randomUUID(),
                timestamp: Date.now(),
                type: "info",
                title: "Checkpoint reverted",
                details: noticeTurn.content,
              },
            ],
          }
        : s.currentSession,
    }))

    const state = get()
    const threads = await persistThreadSafely({
      threadId: state.threadId,
      turns: state.turns,
      conversationHistory: state.conversationHistory,
      checkpoints: state.checkpoints,
      session: state.currentSession,
    })
    if (threads.length > 0) set({ savedThreads: threads })

    return reverted
  },

  refreshThreads: async () => {
    try {
      const threads = await listAiThreads(useProjectStore.getState().currentProjectId)
      set({ savedThreads: threads })
      return threads
    } catch {
      return []
    }
  },

  loadThread: async (id) => {
    get().abort()
    try {
      const thread = await getAiThread(id)
      if (!thread) return null
      const restoredSession: GenerationSession = {
        id: "session_" + thread.id,
        userPrompt: deriveThreadTitle(thread.turns),
        backend: thread.backend,
        provider: thread.provider,
        model: thread.model,
        startedAt: thread.createdAt,
        completedAt: thread.updatedAt,
        steps: [],
        transcript: [],
        turns: thread.turns,
        checkpoints: thread.checkpoints,
        status: "success",
      }
      set({
        threadId: thread.id,
        turns: thread.turns ?? [],
        conversationHistory: thread.conversationHistory ?? [],
        checkpoints: thread.checkpoints ?? [],
        pendingApproval: null,
        abortController: null,
        streamingContentByTurn: {},
        isRunning: false,
        currentSession: restoredSession,
      })
      return thread
    } catch {
      return null
    }
  },

  deleteThread: async (id) => {
    try {
      await deleteAiThread(id)
    } catch {
      // Ignore IDB failure in non-browser tests
    }
    if (get().threadId === id) {
      get().clearSession()
    }
    await get().refreshThreads()
  },

  run: async (customPrompt) => {
    const text = customPrompt ?? get().prompt
    if (!text.trim() || get().isRunning) return // concurrent-run guard

    const aiSettings = useAISettingsStore.getState()
    const backend = useProjectStore.getState().activeBackend
    const abortController = new AbortController()
    const userTurnId = "turn_user_" + crypto.randomUUID()
    const existingTurns = get().turns ?? []
    const existingCheckpoints = get().checkpoints ?? []

    const initialSession: GenerationSession = {
      id: "session_" + crypto.randomUUID(),
      userPrompt: text,
      backend,
      provider: aiSettings.activeProvider,
      model: aiSettings.models[aiSettings.activeProvider] || "default",
      startedAt: performance.now(),
      steps: [],
      transcript: [],
      turns: existingTurns,
      checkpoints: existingCheckpoints,
      streamingContent: "",
      status: "running",
    }

    set({
      isRunning: true,
      abortController,
      pendingApproval: null,
      currentSession: initialSession,
      ...(customPrompt === undefined ? { prompt: "" } : {}),
    })

    let completedViaCallback = false

    const handleStepUpdate = (step: IterationStep) =>
      set((s) => {
        const curr = s.currentSession || initialSession
        const steps = [...(curr.steps ?? [])]
        const i = steps.findIndex((x) => x.stepNumber === step.stepNumber)
        if (i !== -1) steps[i] = step
        else steps.push(step)
        return { currentSession: { ...curr, steps } }
      })

    const handleTranscriptUpdate = (entry: ActivityLogEntry) =>
      set((s) => {
        const curr = s.currentSession || initialSession
        return {
          currentSession: {
            ...curr,
            transcript: [...(curr.transcript ?? []), entry],
          },
        }
      })

    const handleTokenStream = (chunk: string, _stepNumber: number, turnId?: string) =>
      set((s) => {
        const curr = s.currentSession || initialSession
        if (turnId) {
          const nextTurnStream = (s.streamingContentByTurn[turnId] || "") + chunk
          return {
            streamingContentByTurn: {
              ...s.streamingContentByTurn,
              [turnId]: nextTurnStream,
            },
            currentSession: {
              ...curr,
              streamingContent: nextTurnStream,
            },
          }
        }
        return {
          currentSession: {
            ...curr,
            streamingContent: (curr.streamingContent || "") + chunk,
          },
        }
      })

    const handleComplete = (session: GenerationSession) => {
      completedViaCallback = true
      set((s) => {
        const nextTurns = session.turns && session.turns.length > 0 ? mergeTurns(s.turns, session.turns) : s.turns
        const nextCheckpoints =
          session.checkpoints && session.checkpoints.length > 0
            ? mergeById(s.checkpoints, session.checkpoints)
            : s.checkpoints
        return {
          currentSession: { ...session, turns: nextTurns, checkpoints: nextCheckpoints },
          turns: nextTurns,
          checkpoints: nextCheckpoints,
          isRunning: false,
          abortController: null,
          pendingApproval: null,
        }
      })
    }

    try {
      const hasAgentLoop =
        Object.keys(aiRunner).includes("runAIAgentLoop") &&
        typeof aiRunner.runAIAgentLoop === "function"
      if (hasAgentLoop) {
        const resultSession = await aiRunner.runAIAgentLoop({
          userPrompt: text,
          history: get().conversationHistory,
          settings: aiSettings,
          signal: abortController.signal,
          userTurnId,
          requireApproval: (pending) =>
            new Promise<boolean>((resolve) => {
              if (abortController.signal.aborted) {
                resolve(false)
                return
              }
              pendingApprovalResolver = resolve
              set({ pendingApproval: pending })
            }),
          callbacks: {
            onStepUpdate: handleStepUpdate,
            onTranscriptUpdate: handleTranscriptUpdate,
            onTokenStream: handleTokenStream,
            onTurnUpdate: (turn) =>
              set((s) => {
                const nextTurns = upsertById(s.turns, turn)
                const curr = s.currentSession || initialSession
                return {
                  turns: nextTurns,
                  streamingContentByTurn: {
                    ...s.streamingContentByTurn,
                    [turn.id]: turn.content,
                  },
                  currentSession: {
                    ...curr,
                    turns: nextTurns,
                    ...(turn.role === "assistant" ? { streamingContent: turn.content } : {}),
                  },
                }
              }),
            onCheckpoint: (cp) =>
              set((s) => {
                const nextCheckpoints = upsertById(s.checkpoints, cp)
                const curr = s.currentSession || initialSession
                return {
                  checkpoints: nextCheckpoints,
                  currentSession: { ...curr, checkpoints: nextCheckpoints },
                }
              }),
            onHistoryUpdate: (history) => set({ conversationHistory: history }),
            onComplete: handleComplete,
          },
        })

        if (!completedViaCallback && resultSession) {
          handleComplete(resultSession)
        }
      } else {
        // Backward-compatible path when legacy tests mock only runAIShaderGeneration
        const resultSession = await aiRunner.runAIShaderGeneration(text, aiSettings, {
          onStepUpdate: handleStepUpdate,
          onTranscriptUpdate: handleTranscriptUpdate,
          onTokenStream: (chunk) => handleTokenStream(chunk, 1),
          onComplete: handleComplete,
        })
        if (!completedViaCallback && resultSession) {
          handleComplete(resultSession)
        }
      }
    } catch (err) {
      set((s) => ({
        isRunning: false,
        abortController: null,
        pendingApproval: null,
        currentSession: s.currentSession
          ? {
              ...s.currentSession,
              status: "error",
              errorMessage: err instanceof Error ? err.message : s.currentSession.errorMessage,
            }
          : null,
      }))
    } finally {
      if (pendingApprovalResolver) {
        const resolver = pendingApprovalResolver
        pendingApprovalResolver = null
        resolver(false)
      }
      if (get().isRunning || get().abortController) {
        set({ isRunning: false, abortController: null, pendingApproval: null })
      }
      const state = get()
      const threads = await persistThreadSafely({
        threadId: state.threadId,
        turns: state.turns,
        conversationHistory: state.conversationHistory,
        checkpoints: state.checkpoints,
        session: state.currentSession,
      })
      if (threads.length > 0) set({ savedThreads: threads })
    }
  },
}))

function mergeTurns(existing: AIConversationTurn[], incoming: AIConversationTurn[]): AIConversationTurn[] {
  let result = [...existing]
  for (const t of incoming) {
    result = upsertById(result, t)
  }
  return result
}

function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  let result = [...existing]
  for (const item of incoming) {
    result = upsertById(result, item)
  }
  return result
}
