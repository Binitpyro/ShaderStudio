import { describe, it, expect, vi, beforeEach } from "vitest"

const mocks = vi.hoisted(() => ({
  withAiEditLockDepth: 0,
  checkpoints: [] as any[],
  executeUnifiedTool: vi.fn(),
  dispatchAICallWithTools: vi.fn(),
  dispatchAICall: vi.fn(),
  executeShaderLocally: vi.fn(),
}))

vi.mock("@/bridge/wsBridgeClient", () => ({
  executeShaderLocally: (...args: any[]) => mocks.executeShaderLocally(...args),
}))

vi.mock("../providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../providers")>()
  return {
    ...actual,
    dispatchAICall: (...args: any[]) => mocks.dispatchAICall(...args),
    dispatchAICallWithTools: (...args: any[]) => mocks.dispatchAICallWithTools(...args),
    extractShaderCode: () => "@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }",
  }
})

vi.mock("../tools", () => ({
  ALL_AI_TOOLS: [
    {
      name: "read_shader",
      description: "Read shader source",
      category: "read",
      parameters: { type: "object", properties: { stage: { type: "string" } }, required: ["stage"] },
    },
    {
      name: "patch_shader",
      description: "Patch shader source",
      category: "reversible_write",
      parameters: { type: "object", properties: { stage: { type: "string" }, edits: { type: "array" } }, required: ["stage", "edits"] },
    },
    {
      name: "capture_viewport",
      description: "Capture viewport",
      category: "read",
      parameters: { type: "object", properties: {} },
    },
  ],
  checkpointManager: {
    withAiEditLock: async (fn: () => Promise<any>) => {
      mocks.withAiEditLockDepth++
      try {
        return await fn()
      } finally {
        mocks.withAiEditLockDepth--
      }
    },
    list: () => mocks.checkpoints,
    capture: vi.fn(),
    revert: vi.fn(),
    clear: vi.fn(),
    isAiEditLocked: () => mocks.withAiEditLockDepth > 0,
  },
  executeUnifiedTool: (...args: any[]) => mocks.executeUnifiedTool(...args),
}))

import { runAIAgentLoop, runAIShaderGeneration } from "../aiAgentRunner"
import { useProjectStore } from "@/stores/projectStore"
import type { AISettings, ActivityLogEntry, AIConversationTurn, ChatMessage, IterationStep } from "../types"

const baseSettings = {
  activeProvider: "gemini",
  apiKeys: { gemini: "test-key", anthropic: "", openai: "", custom: "" },
  endpoints: { ollama: "http://localhost:11434", lmstudio: "http://localhost:1234", custom: "http://localhost:8080/v1" },
  models: {
    gemini: "gemini-2.5-flash",
    anthropic: "claude-3-7-sonnet-20250219",
    openai: "gpt-4o",
    ollama: "qwen2.5-coder:7b",
    lmstudio: "local-model",
    custom: "default",
  },
  maxAutoFixRetries: 2,
  visualCritique: false,
  rememberKeys: false,
} as AISettings

describe("AI agent runner: real-time progress and transcript logging", () => {
  beforeEach(() => {
    mocks.withAiEditLockDepth = 0
    mocks.checkpoints = []
    mocks.executeUnifiedTool.mockReset()
    mocks.dispatchAICallWithTools.mockReset()
    mocks.dispatchAICall.mockReset()
    mocks.executeShaderLocally.mockReset()
    useProjectStore.getState().resetProject()
    useProjectStore.getState().setShaderSource("@fragment fn fragment_main() -> @location(0) vec4f { return vec4f(0.0); }")
    useProjectStore.setState({ lastCompileError: null })
  })

  it("records chronological transcript entries and invokes progress callbacks (legacy single-shot)", async () => {
    mocks.executeShaderLocally.mockResolvedValue({
      type: "agent:feedback",
      id: "test",
      status: "success",
      backend: "webgpu",
      errors: [],
      screenshotBase64: "data:image/png;base64,mock",
    })
    mocks.dispatchAICall.mockImplementation(async (_provider, _messages, _settings, onChunk) => {
      if (onChunk) {
        onChunk("fn ")
        onChunk("main() {}")
      }
      return "```wgsl\n@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }\n```"
    })

    const receivedSteps: IterationStep[] = []
    const receivedLogs: ActivityLogEntry[] = []
    const streamChunks: string[] = []

    const session = await runAIShaderGeneration("rainbow gradient pass", baseSettings, {
      onStepUpdate: (step) => receivedSteps.push({ ...step }),
      onTranscriptUpdate: (entry) => receivedLogs.push(entry),
      onTokenStream: (chunk) => streamChunks.push(chunk),
    })

    expect(session.status).toBe("success")
    expect(session.steps.length).toBeGreaterThanOrEqual(2)
    expect(session.transcript.length).toBeGreaterThanOrEqual(4)
    expect(streamChunks).toEqual(["fn ", "main() {}"])
    expect(receivedSteps.some((s) => s.type === "generate")).toBe(true)
    expect(receivedSteps.some((s) => s.type === "compile_check")).toBe(true)
    const logTypes = session.transcript.map((l) => l.type)
    expect(logTypes).toContain("system")
    expect(logTypes).toContain("prompt")
    expect(logTypes).toContain("response")
    expect(logTypes).toContain("compile")
    expect(logTypes).toContain("info")
    expect(receivedLogs.length).toBe(session.transcript.length)
  })

  it("runs multi-turn tool loop inside edit lock, keeps per-turn streaming isolated, and records checkpoints", async () => {
    const cp = {
      id: "cp_1",
      createdAt: Date.now(),
      label: "AI: patch_shader",
      activeBackend: "webgpu",
      activeEditorTab: "render",
      shaderSource: "",
      vertexShaderSource: "",
      computeShaderSource: "",
      uniformValues: {},
      graphNodes: [],
      graphEdges: [],
      environmentSettings: useProjectStore.getState().environmentSettings,
      renderSettings: {} as any,
    }
    mocks.checkpoints.push(cp)

    let turnCall = 0
    mocks.dispatchAICallWithTools.mockImplementation(async (opts) => {
      turnCall++
      if (turnCall === 1) {
        opts.onChunk?.("Checking shader...")
        return {
          text: "Checking shader...",
          toolCalls: [{ id: "tc_1", name: "patch_shader", arguments: { stage: "render", edits: [{ search: "0.0", replace: "1.0" }] } }],
          rawMessage: { role: "assistant", content: "Checking shader..." },
          usedNativeTools: true,
        }
      }
      opts.onChunk?.("Patched cleanly.")
      return {
        text: "Patched cleanly.",
        toolCalls: [],
        rawMessage: { role: "assistant", content: "Patched cleanly." },
        usedNativeTools: true,
      }
    })

    let lockSeenDuringExecute = false
    mocks.executeUnifiedTool.mockImplementation(async () => {
      lockSeenDuringExecute = mocks.withAiEditLockDepth > 0
      return {
        toolCallId: "tc_1",
        name: "patch_shader",
        status: "success",
        summary: "Patched 1 hunk",
        checkpointId: "cp_1",
        durationMs: 12,
      }
    })

    const turnSnapshots: AIConversationTurn[] = []
    let latestHistory: ChatMessage[] = []
    const session = await runAIAgentLoop({
      userPrompt: "Make the shader bright white",
      settings: baseSettings,
      callbacks: {
        onTurnUpdate: (turn) => turnSnapshots.push(turn),
        onHistoryUpdate: (h) => {
          latestHistory = h
        },
      },
    })

    expect(session.status).toBe("success")
    expect(lockSeenDuringExecute).toBe(true)
    expect(mocks.withAiEditLockDepth).toBe(0)
    expect(session.checkpoints).toHaveLength(1)
    expect(session.checkpoints?.[0].id).toBe("cp_1")

    const assistantTurns = (session.turns ?? []).filter((t) => t.role === "assistant")
    expect(assistantTurns).toHaveLength(2)
    expect(assistantTurns[0].content).toBe("Checking shader...")
    expect(assistantTurns[1].content).toBe("Patched cleanly.")
    expect(assistantTurns[0].checkpointId).toBe("cp_1")
    expect(session.streamingContent).toBe("Patched cleanly.")
    expect(latestHistory.some((m) => m.role === "tool" && m.toolCallId === "tc_1")).toBe(true)
    expect(turnSnapshots.length).toBeGreaterThanOrEqual(3)
  })

  it("stops cleanly when AbortSignal is aborted", async () => {
    const controller = new AbortController()
    mocks.dispatchAICallWithTools.mockImplementation(async (opts) => {
      controller.abort()
      opts.onChunk?.("partial")
      return {
        text: "partial",
        toolCalls: [{ id: "tc_abort", name: "read_shader", arguments: { stage: "render" } }],
        rawMessage: { role: "assistant", content: "partial" },
        usedNativeTools: true,
      }
    })

    const session = await runAIAgentLoop({
      userPrompt: "Inspect shader",
      settings: baseSettings,
      signal: controller.signal,
    })

    expect(session.aborted).toBe(true)
    expect(session.status).toBe("error")
    expect(mocks.executeUnifiedTool).not.toHaveBeenCalled()
  })

  it("gates visualCritique on vision capability (attaches screenshot for vision model, skips with warning on text-only model)", async () => {
    // 1) Text-only model (ollama qwen2.5-coder:7b)
    let textTurn = 0
    mocks.dispatchAICallWithTools.mockImplementation(async () => {
      textTurn++
      if (textTurn === 1) {
        return {
          text: "Updating shader",
          toolCalls: [{ id: "tc_w", name: "write_shader", arguments: { stage: "render", source: "code" } }],
          rawMessage: { role: "assistant", content: "Updating shader" },
          usedNativeTools: true,
        }
      }
      return { text: "Done", toolCalls: [], rawMessage: { role: "assistant", content: "Done" }, usedNativeTools: true }
    })
    mocks.executeUnifiedTool.mockResolvedValue({
      toolCallId: "tc_w",
      name: "write_shader",
      status: "success",
      summary: "Wrote shader",
    })

    const textOnlySession = await runAIAgentLoop({
      userPrompt: "Create red pulse",
      settings: { ...baseSettings, activeProvider: "ollama", visualCritique: true },
    })

    expect(textOnlySession.status).toBe("success")
    expect(mocks.executeUnifiedTool).toHaveBeenCalledTimes(1)
    expect(textOnlySession.steps.some((s) => s.type === "visual_critique" && s.status === "warning")).toBe(true)

    // 2) Vision-capable model (gemini-2.5-flash)
    mocks.executeUnifiedTool.mockReset()
    mocks.dispatchAICallWithTools.mockReset()
    let visionTurn = 0
    let sawImageInHistory = false
    mocks.dispatchAICallWithTools.mockImplementation(async (opts) => {
      visionTurn++
      if (opts.messages.some((m: ChatMessage) => m.imageBase64 === "data:image/png;base64,frame123")) {
        sawImageInHistory = true
      }
      if (visionTurn === 1) {
        return {
          text: "Writing shader",
          toolCalls: [{ id: "tc_v1", name: "write_shader", arguments: { stage: "render", source: "code" } }],
          rawMessage: { role: "assistant", content: "Writing shader" },
          usedNativeTools: true,
        }
      }
      if (visionTurn === 2) {
        return {
          text: "Done writing",
          toolCalls: [],
          rawMessage: { role: "assistant", content: "Done writing" },
          usedNativeTools: true,
        }
      }
      return {
        text: "AESTHETIC_APPROVED",
        toolCalls: [],
        rawMessage: { role: "assistant", content: "AESTHETIC_APPROVED" },
        usedNativeTools: true,
      }
    })
    mocks.executeUnifiedTool
      .mockResolvedValueOnce({
        toolCallId: "tc_v1",
        name: "write_shader",
        status: "success",
        summary: "Wrote shader",
      })
      .mockResolvedValueOnce({
        toolCallId: "auto_capture",
        name: "capture_viewport",
        status: "success",
        summary: "Captured viewport",
        screenshotBase64: "data:image/png;base64,frame123",
      })

    const visionSession = await runAIAgentLoop({
      userPrompt: "Create glowing sphere",
      settings: { ...baseSettings, activeProvider: "gemini", visualCritique: true },
    })

    expect(visionSession.status).toBe("success")
    expect(sawImageInHistory).toBe(true)
    expect(visionSession.finalScreenshotBase64).toBe("data:image/png;base64,frame123")
  })

  it("enforces maxAutoFixRetries budget when compiler errors persist", async () => {
    mocks.dispatchAICallWithTools.mockResolvedValue({
      text: "Applying patch",
      toolCalls: [{ id: "tc_err", name: "patch_shader", arguments: { stage: "render", edits: [] } }],
      rawMessage: { role: "assistant", content: "Applying patch" },
      usedNativeTools: true,
    })
    mocks.executeUnifiedTool.mockResolvedValue({
      toolCallId: "tc_err",
      name: "patch_shader",
      status: "error",
      summary: "Compile failed",
      error: "type mismatch: expected f32, found i32",
      data: { errors: [{ line: 1, message: "type mismatch: expected f32, found i32" }] },
    })

    const session = await runAIAgentLoop({
      userPrompt: "Fix shader",
      settings: { ...baseSettings, maxAutoFixRetries: 1 },
    })

    expect(session.status).toBe("error")
    expect(session.errorMessage).toContain("1 auto-fix retries")
    expect(mocks.dispatchAICallWithTools).toHaveBeenCalledTimes(2)
  })
})
