// @vitest-environment happy-dom
import "../../../../tests/setup/rtl"
import { describe, it, expect, beforeEach, vi } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { BottomTimelineDrawer } from "../BottomTimelineDrawer"
import { WorkspaceLayout } from "../WorkspaceLayout"
import { useTransportStore } from "@/stores/transportStore"
import { useLayoutStore } from "@/stores/layoutStore"
import { useProjectStore } from "@/stores/projectStore"
import { renderCoordinator } from "@/core/renderCoordinator"

vi.mock("@/components/Viewport", () => ({ Viewport: () => <div data-testid="mock-viewport">Mock Viewport</div> }))
vi.mock("@/components/ShaderEditor", () => ({ ShaderEditor: () => <div data-testid="mock-shader-editor">Mock Shader Editor</div>, COMPILER_MARKER_OWNER: "shaderstudio-compiler" }))
vi.mock("@/components/ParameterPanel", () => ({ ParameterPanel: () => <div data-testid="mock-parameter-panel">Mock Parameter Panel</div> }))
vi.mock("@/components/NodeGraph", () => ({ NodeGraph: () => <div data-testid="mock-node-graph">Mock Node Graph</div> }))
vi.mock("@/components/ProjectPanel", () => ({ ProjectPanel: () => <div>Mock Project Panel</div> }))
vi.mock("@/components/FileImporter", () => ({ FileImporter: () => <div>Mock File Importer</div> }))
vi.mock("@/components/layout/ConsoleDrawer", () => ({ ConsoleDrawer: () => <div data-testid="console-drawer">Mock Console</div> }))

describe("BottomTimelineDrawer", () => {
  beforeEach(() => {
    useTransportStore.setState({
      isPlaying: false,
      playbackTime: 0.0,
      currentTime: 0.0,
      playbackSpeed: 1.0,
      duration: 300.0,
      resolutionScale: 1,
      fps: 60,
      currentFrame: 0,
      totalFrames: 240,
      loopStartFrame: 0,
      loopEndFrame: 240,
      isLooping: true,
      isDrawerOpen: true,
    })
    renderCoordinator.resetTime()
    renderCoordinator.setPlaying(false)
  })

  it("renders the Blender-style bottom timeline drawer with all core controls", () => {
    render(<BottomTimelineDrawer />)

    expect(screen.getByTestId("bottom-timeline-drawer")).toBeTruthy()
    expect(screen.getByTestId("timeline-drawer-toggle-btn")).toBeTruthy()
    expect(screen.getByTestId("timeline-timecode")).toBeTruthy()
    expect(screen.getByTestId("timeline-play-pause-btn")).toBeTruthy()
    expect(screen.getByTestId("timeline-prev-frame-btn")).toBeTruthy()
    expect(screen.getByTestId("timeline-next-frame-btn")).toBeTruthy()
    expect(screen.getByTestId("timeline-loop-toggle-btn")).toBeTruthy()
    expect(screen.getByTestId("timeline-beat-indicator")).toBeTruthy()
    expect(screen.getByTestId("timeline-loop-start-input")).toBeTruthy()
    expect(screen.getByTestId("timeline-loop-end-input")).toBeTruthy()
    expect(screen.getByTestId("timeline-total-frames-input")).toBeTruthy()
    expect(screen.getByTestId("timeline-fps-input")).toBeTruthy()
    expect(screen.getByTestId("timeline-ruler")).toBeTruthy()
    expect(screen.getByTestId("timeline-playhead")).toBeTruthy()
    expect(screen.getByTestId("timeline-audio-waveform")).toBeTruthy()
  })

  it("displays timecode format correctly (e.g. 00:01:12 / frame 72)", () => {
    useTransportStore.getState().setCurrentFrame(72)
    render(<BottomTimelineDrawer />)

    const timecode = screen.getByTestId("timeline-timecode")
    expect(timecode.textContent).toContain("00:01:12")
    expect(timecode.textContent).toContain("frame 72")
  })

  it("toggles play/pause when play button is clicked", () => {
    render(<BottomTimelineDrawer />)
    const playBtn = screen.getByTestId("timeline-play-pause-btn")

    expect(useTransportStore.getState().isPlaying).toBe(false)
    fireEvent.click(playBtn)
    expect(useTransportStore.getState().isPlaying).toBe(true)

    fireEvent.click(playBtn)
    expect(useTransportStore.getState().isPlaying).toBe(false)
  })

  it("steps forward and backward with next and prev frame buttons", () => {
    render(<BottomTimelineDrawer />)
    const nextBtn = screen.getByTestId("timeline-next-frame-btn")
    const prevBtn = screen.getByTestId("timeline-prev-frame-btn")

    expect(useTransportStore.getState().currentFrame).toBe(0)

    fireEvent.click(nextBtn)
    expect(useTransportStore.getState().currentFrame).toBe(1)
    expect(useTransportStore.getState().playbackTime).toBeCloseTo(1 / 60, 4)

    fireEvent.click(nextBtn)
    expect(useTransportStore.getState().currentFrame).toBe(2)

    fireEvent.click(prevBtn)
    expect(useTransportStore.getState().currentFrame).toBe(1)
  })

  it("toggles loop state when loop button is clicked", () => {
    render(<BottomTimelineDrawer />)
    const loopBtn = screen.getByTestId("timeline-loop-toggle-btn")

    expect(useTransportStore.getState().isLooping).toBe(true)
    fireEvent.click(loopBtn)
    expect(useTransportStore.getState().isLooping).toBe(false)

    fireEvent.click(loopBtn)
    expect(useTransportStore.getState().isLooping).toBe(true)
  })

  it("updates In/Out loop markers via editable inputs", () => {
    render(<BottomTimelineDrawer />)
    const startInput = screen.getByTestId("timeline-loop-start-input") as HTMLInputElement
    const endInput = screen.getByTestId("timeline-loop-end-input") as HTMLInputElement
    const totalInput = screen.getByTestId("timeline-total-frames-input") as HTMLInputElement

    fireEvent.change(startInput, { target: { value: "30" } })
    expect(useTransportStore.getState().loopStartFrame).toBe(30)

    fireEvent.change(endInput, { target: { value: "150" } })
    expect(useTransportStore.getState().loopEndFrame).toBe(150)

    fireEvent.change(totalInput, { target: { value: "300" } })
    expect(useTransportStore.getState().totalFrames).toBe(300)
  })

  it("collapses and expands the timeline drawer when toggle button is clicked", () => {
    render(<BottomTimelineDrawer />)
    const toggleBtn = screen.getByTestId("timeline-drawer-toggle-btn")

    // Initially open
    expect(useTransportStore.getState().isDrawerOpen).toBe(true)
    expect(screen.getByTestId("timeline-ruler")).toBeTruthy()

    // Collapse
    fireEvent.click(toggleBtn)
    expect(useTransportStore.getState().isDrawerOpen).toBe(false)
    expect(screen.queryByTestId("timeline-ruler")).toBeNull()

    // Expand
    fireEvent.click(screen.getByTestId("timeline-drawer-toggle-btn"))
    expect(useTransportStore.getState().isDrawerOpen).toBe(true)
    expect(screen.getByTestId("timeline-ruler")).toBeTruthy()
  })

  it("scrubs playhead on ruler pointerDown", () => {
    render(<BottomTimelineDrawer />)
    const ruler = screen.getByTestId("timeline-ruler")

    // Mock getBoundingClientRect
    ruler.getBoundingClientRect = vi.fn(() => ({
      left: 0,
      top: 0,
      width: 1000,
      height: 40,
      right: 1000,
      bottom: 40,
      x: 0,
      y: 0,
      toJSON: () => {},
    }))

    // Click at 50% (x = 500 / 1000 = frame 120 of 240)
    fireEvent.pointerDown(ruler, { clientX: 500, pointerId: 1 })
    expect(useTransportStore.getState().currentFrame).toBe(120)
    expect(useTransportStore.getState().playbackTime).toBe(2.0)
  })
})

describe("WorkspaceLayout timeline keyboard shortcuts", () => {
  beforeEach(() => {
    useLayoutStore.setState({
      activeActivityTab: "graph",
      isLeftSidebarOpen: true,
      isRightInspectorOpen: true,
      isConsoleOpen: false,
      splitOrientation: "vertical",
      maximizedPanel: "none",
      editorMinimap: false,
      jumpTarget: null,
    })
    useProjectStore.getState().resetProject()
    useTransportStore.setState({
      isPlaying: false,
      playbackTime: 0.0,
      currentTime: 0.0,
      currentFrame: 10,
      fps: 60,
      totalFrames: 240,
      loopStartFrame: 0,
      loopEndFrame: 240,
      isLooping: true,
      isDrawerOpen: true,
    })
    renderCoordinator.resetTime()
    renderCoordinator.setPlaying(false)
  })

  it("mounts BottomTimelineDrawer above the status bar", () => {
    render(<WorkspaceLayout />)
    const drawer = screen.getByTestId("bottom-timeline-drawer")
    const statusBar = screen.getByTestId("status-bar")
    expect(drawer).toBeTruthy()
    expect(statusBar).toBeTruthy()
  })

  it("steps frames on ArrowLeft and ArrowRight keys when timeline or canvas is focused", () => {
    render(<WorkspaceLayout />)
    const drawer = screen.getByTestId("bottom-timeline-drawer")
    drawer.focus()

    expect(useTransportStore.getState().currentFrame).toBe(10)

    // ArrowRight steps forward
    fireEvent.keyDown(drawer, { key: "ArrowRight", code: "ArrowRight" })
    expect(useTransportStore.getState().currentFrame).toBe(11)

    // ArrowLeft steps backward
    fireEvent.keyDown(drawer, { key: "ArrowLeft", code: "ArrowLeft" })
    expect(useTransportStore.getState().currentFrame).toBe(10)
  })

  it("toggles play/pause on Space key when timeline or canvas is focused", () => {
    render(<WorkspaceLayout />)
    const drawer = screen.getByTestId("bottom-timeline-drawer")
    drawer.focus()

    expect(useTransportStore.getState().isPlaying).toBe(false)

    fireEvent.keyDown(drawer, { key: " ", code: "Space" })
    expect(useTransportStore.getState().isPlaying).toBe(true)

    fireEvent.keyDown(drawer, { key: " ", code: "Space" })
    expect(useTransportStore.getState().isPlaying).toBe(false)
  })

  it("does not intercept Arrow keys or Space inside input fields", () => {
    render(<WorkspaceLayout />)
    const startInput = screen.getByTestId("timeline-loop-start-input")
    startInput.focus()

    expect(useTransportStore.getState().currentFrame).toBe(10)
    expect(useTransportStore.getState().isPlaying).toBe(false)

    fireEvent.keyDown(startInput, { key: "ArrowLeft", code: "ArrowLeft" })
    expect(useTransportStore.getState().currentFrame).toBe(10) // Not stepped

    fireEvent.keyDown(startInput, { key: " ", code: "Space" })
    expect(useTransportStore.getState().isPlaying).toBe(false) // Not toggled
  })
})
