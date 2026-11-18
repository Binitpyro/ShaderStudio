// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react"
import { OrientationGizmo } from "../OrientationGizmo"
import { Viewport } from "../Viewport"
import { useViewportModeStore } from "@/stores/viewportModeStore"
import { useProjectStore } from "@/stores/projectStore"

// Mock activeAdapter and heavy subsystems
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
  }),
}))

describe("OrientationGizmo", () => {
  beforeEach(() => {
    useViewportModeStore.getState().reset()
  })

  afterEach(() => {
    cleanup()
  })

  it("renders Blender-style SVG with X, Y, Z axis labels", () => {
    render(<OrientationGizmo />)
    const gizmo = screen.getByTestId("orientation-gizmo")
    expect(gizmo).toBeDefined()
    expect(screen.getByText("X")).toBeDefined()
    expect(screen.getByText("Y")).toBeDefined()
    expect(screen.getByText("Z")).toBeDefined()
  })

  it("snaps view orientation when axis endpoints are clicked", () => {
    render(<OrientationGizmo />)

    // Click X label / axis
    const xLabel = screen.getByText("X")
    fireEvent.click(xLabel)
    expect(useViewportModeStore.getState().camera.theta).toBeCloseTo(-Math.PI / 2, 4)
    expect(useViewportModeStore.getState().camera.phi).toBeCloseTo(0, 4)

    // Click Y axis
    const yLabel = screen.getByText("Y")
    fireEvent.click(yLabel)
    expect(useViewportModeStore.getState().camera.theta).toBeCloseTo(0, 4)
    expect(useViewportModeStore.getState().camera.phi).toBeCloseTo(Math.PI / 2 - 0.01, 4)

    // Click Z axis
    const zLabel = screen.getByText("Z")
    fireEvent.click(zLabel)
    expect(useViewportModeStore.getState().camera.theta).toBeCloseTo(0, 4)
    expect(useViewportModeStore.getState().camera.phi).toBeCloseTo(0, 4)
  })

  it("resets camera to default on double click", () => {
    useViewportModeStore.getState().orbit(1.5, 0.5)
    render(<OrientationGizmo />)
    const gizmo = screen.getByTestId("orientation-gizmo")

    fireEvent.doubleClick(gizmo)
    expect(useViewportModeStore.getState().camera.theta).toBe(0)
    expect(useViewportModeStore.getState().camera.phi).toBeCloseTo(Math.atan2(2, 4), 5)
  })
})

describe("Viewport and Mode Switching", () => {
  beforeEach(() => {
    useViewportModeStore.getState().reset()
    useProjectStore.getState().loadStarterScene()
  })

  afterEach(() => {
    cleanup()
  })

  it("renders the Viewport Mode switch toggle pill with '3D Object' and 'Fullscreen Canvas'", () => {
    render(<Viewport />)
    const toggle = screen.getByTestId("viewport-mode-toggle")
    expect(toggle).toBeDefined()
    expect(screen.getByText("3D Object")).toBeDefined()
    expect(screen.getByText("Fullscreen Canvas")).toBeDefined()
  })

  it("renders OrientationGizmo in '3d_object' mode and hides it in 'fullscreen_canvas' mode", () => {
    render(<Viewport />)
    expect(screen.getByTestId("orientation-gizmo")).toBeDefined()

    // Switch to Fullscreen Canvas
    const fullscreenBtn = screen.getByText("Fullscreen Canvas")
    fireEvent.click(fullscreenBtn)

    expect(useViewportModeStore.getState().mode).toBe("fullscreen_canvas")
    expect(screen.queryByTestId("orientation-gizmo")).toBeNull()

    // Switch back to 3D Object
    const objectBtn = screen.getByText("3D Object")
    fireEvent.click(objectBtn)

    expect(useViewportModeStore.getState().mode).toBe("3d_object")
    expect(screen.getByTestId("orientation-gizmo")).toBeDefined()
  })

  it("applies 2D pan/zoom transform style to canvas in 'fullscreen_canvas' mode", () => {
    const { container } = render(<Viewport />)
    const canvas = container.querySelector("canvas")!
    expect(canvas).toBeDefined()

    act(() => {
      useViewportModeStore.getState().setMode("fullscreen_canvas")
      useViewportModeStore.getState().pan(40, -20)
      useViewportModeStore.getState().zoom(0.2)
    })

    expect(canvas.style.transform).toContain("translate3d(40px, -20px, 0px)")
    expect(canvas.style.transform).toContain("scale(0.8)")
  })

  it("supports interactive mouse drag for orbit in 3d_object mode", () => {
    const { container } = render(<Viewport />)
    const viewportDiv = container.firstChild as HTMLDivElement

    const initialTheta = useViewportModeStore.getState().camera.theta

    // Mouse drag
    fireEvent.pointerDown(viewportDiv, { button: 0, clientX: 100, clientY: 100 })
    fireEvent.pointerMove(viewportDiv, { clientX: 150, clientY: 120 })
    fireEvent.pointerUp(viewportDiv)

    expect(useViewportModeStore.getState().camera.theta).not.toBe(initialTheta)
  })

  it("supports shift+drag for pan in 3d_object mode", () => {
    const { container } = render(<Viewport />)
    const viewportDiv = container.firstChild as HTMLDivElement

    // Shift+drag
    fireEvent.pointerDown(viewportDiv, { button: 0, shiftKey: true, clientX: 50, clientY: 50 })
    fireEvent.pointerMove(viewportDiv, { clientX: 70, clientY: 80 })
    fireEvent.pointerUp(viewportDiv)

    expect(useViewportModeStore.getState().panOffset).toEqual([20, 30])
  })
})
