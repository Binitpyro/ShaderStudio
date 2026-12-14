// @vitest-environment happy-dom
import "../../../tests/setup/rtl"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { AICopilotSidebar } from "../sidebars/AICopilotSidebar"
import { useCopilotSessionStore } from "@/stores/copilotSessionStore"
import { useAISettingsStore } from "@/core/ai/aiSettingsStore"
import { useProjectStore } from "@/stores/projectStore"

describe("AICopilotSidebar", () => {
  beforeEach(() => {
    useAISettingsStore.getState().resetToDefaults()
    useProjectStore.getState().resetProject()
    useCopilotSessionStore.setState({
      prompt: "",
      isRunning: false,
      currentSession: null,
      threadId: "thread_ui_test",
      turns: [],
      conversationHistory: [],
      checkpoints: [],
      pendingApproval: null,
      abortController: null,
      streamingContentByTurn: {},
      savedThreads: [],
    })
  })

  it("shows model selector and input for both cloud and local providers, maxAutoFixRetries, and vision capability hint", () => {
    useAISettingsStore.getState().setActiveProvider("gemini")
    render(<AICopilotSidebar />)

    fireEvent.click(screen.getByLabelText("Provider settings"))

    // Cloud providers show model preset & input + Vision badge + max retries
    for (const cloudProvider of ["gemini", "anthropic", "openai"] as const) {
      fireEvent.change(screen.getByLabelText("Provider"), { target: { value: cloudProvider } })
      const modelInput = screen.getByLabelText("Model") as HTMLInputElement
      expect(modelInput.value.length).toBeGreaterThan(0)
      expect(screen.getByLabelText("Model preset")).toBeTruthy()
      expect(screen.getByText("Vision")).toBeTruthy()
    }
    expect(screen.getByLabelText("Max auto-fix retries")).toBeTruthy()

    // Switch to text-only local model -> Model input still visible + Text-only badge & hint appear
    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "ollama" } })
    expect((screen.getByLabelText("Model") as HTMLInputElement).value).toBe("qwen2.5-coder:7b")
    expect(screen.getByText("Text-only")).toBeTruthy()
    expect(screen.getByText(/visual critique screenshots will be skipped/i)).toBeTruthy()

    // Check lmstudio & custom also expose Model input
    for (const localProvider of ["lmstudio", "custom"] as const) {
      fireEvent.change(screen.getByLabelText("Provider"), { target: { value: localProvider } })
      expect(screen.getByLabelText("Model")).toBeTruthy()
    }

    // Update maxAutoFixRetries
    fireEvent.change(screen.getByLabelText("Max auto-fix retries"), { target: { value: "5" } })
    expect(useAISettingsStore.getState().maxAutoFixRetries).toBe(5)
  })

  it("renders multi-turn chat, live per-turn streaming, collapsible tool-call cards with thumbnails, and revert checkpoint button", () => {
    const revertSpy = vi.fn(async () => true)
    useCopilotSessionStore.setState({
      isRunning: false,
      revertCheckpoint: revertSpy,
      turns: [
        {
          id: "u1",
          role: "user",
          content: "Make the torus gold",
          timestamp: 1000,
        },
        {
          id: "a1",
          role: "assistant",
          content: "I updated the shader and verified the viewport.",
          timestamp: 1005,
          checkpointId: "cp_gold",
          toolCalls: [
            {
              id: "tc_patch",
              name: "patch_shader",
              arguments: { stage: "render", edits: [{ search: "vec3(1.0)", replace: "vec3(1.0, 0.8, 0.2)" }] },
            },
            {
              id: "tc_cap",
              name: "capture_viewport",
              arguments: {},
            },
          ],
          toolResults: [
            {
              toolCallId: "tc_patch",
              name: "patch_shader",
              status: "success",
              summary: "Patched 1 hunk in render shader",
              durationMs: 18,
            },
            {
              toolCallId: "tc_cap",
              name: "capture_viewport",
              status: "success",
              summary: "Captured 512x512 preview",
              screenshotBase64: "data:image/png;base64,ZmFrZQ==",
              durationMs: 32,
            },
          ],
        },
      ],
    })

    render(<AICopilotSidebar />)

    expect(screen.getByText("Make the torus gold")).toBeTruthy()
    expect(screen.getByText("I updated the shader and verified the viewport.")).toBeTruthy()
    expect(screen.getByText("patch_shader")).toBeTruthy()
    expect(screen.getByText("capture_viewport")).toBeTruthy()
    expect(screen.getByAltText("Captured viewport from capture_viewport")).toBeTruthy()

    // Expand tool card to see summary and args JSON
    fireEvent.click(screen.getByText("patch_shader"))
    expect(screen.getByText("Patched 1 hunk in render shader")).toBeTruthy()

    // Revert checkpoint
    fireEvent.click(screen.getByRole("button", { name: /Revert Checkpoint/i }))
    expect(revertSpy).toHaveBeenCalledWith("cp_gold")
  })

  it("renders inline Apply/Reject approval card, Stop button while running, Clear button, and safe clipboard copy", async () => {
    const resolveSpy = vi.fn()
    const abortSpy = vi.fn()
    const clearSpy = vi.fn()
    const writeText = vi.fn().mockRejectedValue(new Error("clipboard denied"))
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    })

    useCopilotSessionStore.setState({
      isRunning: true,
      abort: abortSpy,
      clearSession: clearSpy,
      resolveApproval: resolveSpy,
      pendingApproval: {
        id: "app_1",
        toolCall: { id: "tc_w", name: "write_shader", arguments: { stage: "render", source: "x" } },
        reason: "Overwrite unsaved shader edits",
        affectedTargets: ["render.wgsl"],
      },
      turns: [
        { id: "u1", role: "user", content: "Rewrite shader", timestamp: 100 },
        { id: "a1", role: "assistant", content: "", timestamp: 101 },
      ],
      streamingContentByTurn: { a1: "Streaming turn output..." },
      currentSession: {
        id: "sess_1",
        userPrompt: "Rewrite shader",
        backend: "webgpu",
        provider: "gemini",
        model: "gemini-2.5-flash",
        startedAt: 100,
        steps: [],
        transcript: [{ id: "log_1", timestamp: 100, type: "prompt", title: "User prompt" }],
        status: "running",
      },
    })

    render(<AICopilotSidebar />)

    expect(screen.getByText("Streaming turn output...")).toBeTruthy()
    expect(screen.getByText(/Confirm tool action: write_shader/)).toBeTruthy()
    expect(screen.getByText("render.wgsl")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Apply" }))
    expect(resolveSpy).toHaveBeenCalledWith(true)

    fireEvent.click(screen.getByRole("button", { name: "Reject" }))
    expect(resolveSpy).toHaveBeenCalledWith(false)

    fireEvent.click(screen.getByRole("button", { name: /Stop/i }))
    expect(abortSpy).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole("button", { name: /Clear/i }))
    expect(clearSpy).toHaveBeenCalledTimes(1)

    // Safe clipboard copy does not throw or leak unhandled rejection
    fireEvent.click(screen.getByTitle("Copy full transcript"))
    expect(writeText).toHaveBeenCalledTimes(1)
  })
})
