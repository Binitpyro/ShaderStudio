import { describe, it, expect, vi, beforeEach } from "vitest"

const mocks = vi.hoisted(() => ({
  runAIAgentLoop: vi.fn(),
  runAIShaderGeneration: vi.fn(),
  revertCheckpoint: vi.fn(),
  clearCheckpoints: vi.fn(),
  aiThreads: new Map<string, any>(),
}))

vi.mock("@/core/ai/aiAgentRunner", () => ({
  runAIAgentLoop: (...args: any[]) => mocks.runAIAgentLoop(...args),
  runAIShaderGeneration: (...args: any[]) => mocks.runAIShaderGeneration(...args),
}))

vi.mock("@/core/ai/tools", () => ({
  checkpointManager: {
    revert: (id: string) => mocks.revertCheckpoint(id),
    clear: () => mocks.clearCheckpoints(),
  },
}))

vi.mock("@/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db")>()
  return {
    ...actual,
    upsertAiThread: vi.fn(async (thread: any) => {
      const now = Date.now()
      const existing = mocks.aiThreads.get(thread.id)
      const saved = {
        ...thread,
        createdAt: existing?.createdAt ?? thread.createdAt ?? now,
        updatedAt: now,
      }
      mocks.aiThreads.set(thread.id, saved)
      return saved
    }),
    getAiThread: vi.fn(async (id: string) => mocks.aiThreads.get(id) ?? null),
    listAiThreads: vi.fn(async (projectId?: string | null) => {
      const all = Array.from(mocks.aiThreads.values())
      return (projectId ? all.filter((t) => t.projectId === projectId) : all).sort(
        (a, b) => b.updatedAt - a.updatedAt
      )
    }),
    deleteAiThread: vi.fn(async (id: string) => {
      mocks.aiThreads.delete(id)
    }),
  }
})

import { useCopilotSessionStore } from "../copilotSessionStore"
import { useProjectStore } from "@/stores/projectStore"
import type { AiThreadTable, SavedAiThread } from "@/db"

describe("copilotSessionStore", () => {
  beforeEach(() => {
    mocks.runAIAgentLoop.mockReset()
    mocks.runAIShaderGeneration.mockReset()
    mocks.revertCheckpoint.mockReset()
    mocks.clearCheckpoints.mockReset()
    mocks.aiThreads.clear()
    useProjectStore.getState().resetProject()
    useCopilotSessionStore.setState({
      prompt: "",
      isRunning: false,
      currentSession: null,
      threadId: "thread_test",
      turns: [],
      conversationHistory: [],
      checkpoints: [],
      pendingApproval: null,
      abortController: null,
      streamingContentByTurn: {},
      savedThreads: [],
    })
  })

  it("initializes session immediately, tracks per-turn streaming, checkpoints, history, and persists thread", async () => {
    let finishRun!: () => void
    mocks.runAIAgentLoop.mockImplementation(async (opts) => {
      opts.callbacks?.onTurnUpdate?.({
        id: opts.userTurnId,
        role: "user",
        content: opts.userPrompt,
        timestamp: 1000,
        status: "complete",
      })
      opts.callbacks?.onTurnUpdate?.({
        id: "asst_1",
        role: "assistant",
        content: "",
        timestamp: 1001,
        status: "streaming",
      })
      opts.callbacks?.onTokenStream?.("Hello ", 1, "asst_1")
      opts.callbacks?.onTokenStream?.("shader", 1, "asst_1")
      opts.callbacks?.onStepUpdate?.({
        stepNumber: 1,
        type: "generate",
        status: "running",
        description: "Running...",
      })
      opts.callbacks?.onCheckpoint?.({
        id: "cp_1",
        createdAt: 1002,
        label: "AI: patch_shader",
        activeBackend: "webgpu",
        activeEditorTab: "render",
        shaderSource: "new code",
        vertexShaderSource: "",
        computeShaderSource: "",
        uniformValues: {},
        graphNodes: [],
        graphEdges: [],
        environmentSettings: useProjectStore.getState().environmentSettings,
        renderSettings: {} as any,
      })
      opts.callbacks?.onHistoryUpdate?.([
        { role: "user", content: opts.userPrompt },
        { role: "assistant", content: "Hello shader" },
      ])

      await new Promise<void>((resolve) => {
        finishRun = () => {
          const doneSession = {
            id: "gen_done",
            userPrompt: opts.userPrompt,
            backend: "webgpu" as const,
            provider: "gemini" as const,
            model: "gemini-2.5-flash",
            startedAt: 100,
            steps: [{ stepNumber: 1, type: "generate" as const, status: "success" as const, description: "Done" }],
            transcript: [],
            turns: [
              { id: opts.userTurnId, role: "user" as const, content: opts.userPrompt, timestamp: 1000 },
              { id: "asst_1", role: "assistant" as const, content: "Hello shader", timestamp: 1001, checkpointId: "cp_1" },
            ],
            status: "success" as const,
          }
          opts.callbacks?.onComplete?.(doneSession)
          resolve()
        }
      })
    })

    const store = useCopilotSessionStore.getState()
    const runPromise = store.run("create a glowing sphere")

    expect(useCopilotSessionStore.getState().isRunning).toBe(true)
    expect(useCopilotSessionStore.getState().currentSession).not.toBeNull()
    expect(useCopilotSessionStore.getState().streamingContentByTurn["asst_1"]).toBe("Hello shader")
    expect(useCopilotSessionStore.getState().checkpoints).toHaveLength(1)

    finishRun()
    await runPromise

    const finalState = useCopilotSessionStore.getState()
    expect(finalState.isRunning).toBe(false)
    expect(finalState.currentSession?.status).toBe("success")
    expect(finalState.turns).toHaveLength(2)
    expect(finalState.conversationHistory).toHaveLength(2)
    expect(mocks.aiThreads.has("thread_test")).toBe(true)
  })

  it("handles pendingApproval resolution and abort()", async () => {
    let approvalOutcome: boolean | undefined
    mocks.runAIAgentLoop.mockImplementation(async (opts) => {
      approvalOutcome = await opts.requireApproval?.({
        id: "app_1",
        toolCall: { id: "tc_1", name: "write_shader", arguments: { stage: "render", source: "x" } },
        reason: "Overwrite unsaved changes",
        affectedTargets: ["render shader"],
      })
      return {
        id: "gen_app",
        userPrompt: opts.userPrompt,
        backend: "webgpu" as const,
        provider: "gemini" as const,
        model: "gemini-2.5-flash",
        startedAt: 1,
        steps: [],
        transcript: [],
        status: approvalOutcome ? ("success" as const) : ("error" as const),
      }
    })

    const runPromise = useCopilotSessionStore.getState().run("rewrite shader")
    await vi.waitFor(() => expect(useCopilotSessionStore.getState().pendingApproval).not.toBeNull())

    useCopilotSessionStore.getState().resolveApproval(true)
    await runPromise
    expect(approvalOutcome).toBe(true)
    expect(useCopilotSessionStore.getState().pendingApproval).toBeNull()

    // Now test abort() while approval is pending
    const abortRunPromise = useCopilotSessionStore.getState().run("abort test")
    await vi.waitFor(() => expect(useCopilotSessionStore.getState().pendingApproval).not.toBeNull())
    useCopilotSessionStore.getState().abort()
    await abortRunPromise
    expect(approvalOutcome).toBe(false)
    expect(useCopilotSessionStore.getState().isRunning).toBe(false)
    expect(useCopilotSessionStore.getState().pendingApproval).toBeNull()
  })

  it("reverts checkpoints via checkpointManager and store fallback, and loads persisted threads", async () => {
    const cp = {
      id: "cp_saved",
      createdAt: 500,
      label: "Before edit",
      activeBackend: "webgl2" as const,
      activeEditorTab: "fragment" as const,
      shaderSource: "#version 300 es\nvoid main() {}",
      glslSource: "#version 300 es\nvoid main() {}",
      vertexShaderSource: "",
      computeShaderSource: "",
      uniformValues: {},
      graphNodes: [],
      graphEdges: [],
      environmentSettings: useProjectStore.getState().environmentSettings,
      renderSettings: {} as any,
    }
    mocks.aiThreads.set("thread_saved", {
      id: "thread_saved",
      projectId: null,
      title: "Saved shader chat",
      backend: "webgl2",
      provider: "gemini",
      model: "gemini-2.5-flash",
      turns: [{ id: "t1", role: "user", content: "Saved shader chat", timestamp: 499 }],
      conversationHistory: [{ role: "user", content: "Saved shader chat" }],
      checkpoints: [cp],
      createdAt: 499,
      updatedAt: 500,
    })

    const loaded = await useCopilotSessionStore.getState().loadThread("thread_saved")
    expect(loaded?.id).toBe("thread_saved")
    expect(useCopilotSessionStore.getState().turns).toHaveLength(1)

    // checkpointManager.revert returns null -> falls back to restoring snapshot from checkpoints
    mocks.revertCheckpoint.mockReturnValue(null)
    const ok = await useCopilotSessionStore.getState().revertCheckpoint("cp_saved")
    expect(ok).toBe(true)
    expect(useProjectStore.getState().activeBackend).toBe("webgl2")
    expect(useProjectStore.getState().glslSource).toContain("#version 300 es")

    useCopilotSessionStore.getState().clearSession()
    expect(useCopilotSessionStore.getState().currentSession).toBeNull()
    expect(useCopilotSessionStore.getState().turns).toEqual([])
  })
})

describe("db aiThreads helpers against in-memory table", () => {
  it("upserts, lists newest-first, gets, and deletes threads while preserving createdAt", async () => {
    const actualDb = await vi.importActual<typeof import("@/db")>("@/db")
    const rows = new Map<string, SavedAiThread>()
    const table: AiThreadTable = {
      get: async (id) => rows.get(id),
      put: async (row) => {
        rows.set(row.id, row)
      },
      delete: async (id) => {
        rows.delete(id)
      },
      toArray: async () => Array.from(rows.values()),
      where: (index) => ({
        equals: (val) => ({
          toArray: async () => Array.from(rows.values()).filter((r) => (r as any)[index] === val),
        }),
      }),
    }

    let now = 1000
    vi.spyOn(Date, "now").mockImplementation(() => (now += 100))

    const first = await actualDb.upsertAiThread(
      {
        id: "t1",
        projectId: "proj_a",
        title: "First thread",
        backend: "webgpu",
        provider: "gemini",
        model: "gemini-2.5-flash",
        turns: [],
        conversationHistory: [],
        checkpoints: [],
      },
      table
    )
    expect(first.createdAt).toBe(1100)

    await actualDb.upsertAiThread(
      {
        id: "t2",
        projectId: "proj_b",
        title: "Second thread",
        backend: "webgl2",
        provider: "ollama",
        model: "qwen2.5-coder:7b",
        turns: [],
        conversationHistory: [],
        checkpoints: [],
      },
      table
    )

    const updatedFirst = await actualDb.upsertAiThread(
      {
        id: "t1",
        projectId: "proj_a",
        title: "First thread updated",
        backend: "webgpu",
        provider: "gemini",
        model: "gemini-2.5-flash",
        turns: [],
        conversationHistory: [],
        checkpoints: [],
      },
      table
    )
    expect(updatedFirst.createdAt).toBe(1100)
    expect(updatedFirst.updatedAt).toBe(1300)

    const all = await actualDb.listAiThreads(undefined, table)
    expect(all.map((t) => t.id)).toEqual(["t1", "t2"])

    const filtered = await actualDb.listAiThreads("proj_b", table)
    expect(filtered.map((t) => t.id)).toEqual(["t2"])

    expect((await actualDb.getAiThread("t1", table))?.title).toBe("First thread updated")
    await actualDb.deleteAiThread("t1", table)
    expect(await actualDb.getAiThread("t1", table)).toBeNull()
    vi.restoreAllMocks()
  })
})
