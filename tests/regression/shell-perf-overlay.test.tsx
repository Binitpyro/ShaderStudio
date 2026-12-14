// @vitest-environment happy-dom
import "../setup/rtl"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import { PerfOverlay } from "@/components/PerfOverlay"
import { Viewport } from "@/components/Viewport"
import { performanceTelemetry } from "@/core/performanceTelemetry"
import { useTransportStore } from "@/stores/transportStore"
import { useViewportModeStore } from "@/stores/viewportModeStore"

vi.mock("@/adapters/activeAdapter", () => ({
  loadAdapter: vi.fn().mockResolvedValue({
    backendType: "webgl2",
    mount: vi.fn(),
    dispose: vi.fn(),
    resize: vi.fn(),
    recompileShader: vi.fn(),
    setRenderQueue: vi.fn(),
    updateUniform: vi.fn(),
    updateEnvironment: vi.fn(),
    applyRenderSettings: vi.fn(),
    resetUniformCache: vi.fn(),
  }),
  resetCachedAdapterUniforms: vi.fn(),
}))

describe("PerfOverlay", () => {
  beforeEach(() => {
    performanceTelemetry.reset()
    useViewportModeStore.getState().reset()
  })

  it("shows live FPS while playing and Paused (no stale number) while stopped", () => {
    useTransportStore.setState({ isPlaying: true })
    render(<PerfOverlay />)
    expect(screen.getByText("FPS")).toBeTruthy()
    expect(screen.queryByText("Paused")).toBeNull()
    act(() => useTransportStore.setState({ isPlaying: false }))
    expect(screen.getByText("Paused")).toBeTruthy()
    expect(screen.queryByText("FPS")).toBeNull()
  })

  it("holds a single throttled telemetry subscription and releases it on unmount", () => {
    const { unmount } = render(<PerfOverlay />)
    expect(performanceTelemetry.getSubscriberCount()).toBe(1)
    unmount()
    expect(performanceTelemetry.getSubscriberCount()).toBe(0)
  })

  it("offsets PerfOverlay horizontally from OrientationGizmo in 3d_object mode and returns to right-2 in fullscreen_canvas mode", () => {
    useViewportModeStore.getState().setMode("3d_object")
    render(<Viewport />)
    const overlay = screen.getByTestId("perf-overlay")
    const gizmo = screen.getByTestId("orientation-gizmo")
    expect(gizmo.className).toContain("right-3")
    expect(overlay.className).toContain("right-28")
    expect(overlay.className).not.toContain("right-2 ")

    act(() => useViewportModeStore.getState().setMode("fullscreen_canvas"))
    expect(screen.queryByTestId("orientation-gizmo")).toBeNull()
    expect(screen.getByTestId("perf-overlay").className).toContain("right-2")
  })
})
