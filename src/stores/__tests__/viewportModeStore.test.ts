import { describe, it, expect, beforeEach } from "vitest"
import { useViewportModeStore, computeCameraPosition } from "../viewportModeStore"

describe("viewportModeStore", () => {
  beforeEach(() => {
    useViewportModeStore.getState().reset()
  })

  it("initializes with default mode '3d_object', camera orbit, target, and pan offset", () => {
    const state = useViewportModeStore.getState()
    expect(state.mode).toBe("3d_object")
    expect(state.camera.theta).toBe(0)
    expect(state.camera.phi).toBeCloseTo(Math.atan2(2, 4), 5)
    expect(state.camera.distance).toBeCloseTo(Math.sqrt(20), 5)
    expect(state.theta).toBe(0)
    expect(state.phi).toBeCloseTo(Math.atan2(2, 4), 5)
    expect(state.distance).toBeCloseTo(Math.sqrt(20), 5)
    expect(state.target).toEqual([0, 0, 0])
    expect(state.panOffset).toEqual([0, 0])
    expect(state.canvasZoom).toBe(1.0)
  })

  it("computes default camera position matching CAM_EYE [0, 2, 4]", () => {
    const pos = useViewportModeStore.getState().getCameraPosition()
    expect(pos[0]).toBeCloseTo(0, 5)
    expect(pos[1]).toBeCloseTo(2, 5)
    expect(pos[2]).toBeCloseTo(4, 5)
  })

  it("toggles and sets viewport mode between '3d_object' and 'fullscreen_canvas'", () => {
    const store = useViewportModeStore.getState()
    expect(store.mode).toBe("3d_object")

    store.toggleMode()
    expect(useViewportModeStore.getState().mode).toBe("fullscreen_canvas")

    store.toggleMode()
    expect(useViewportModeStore.getState().mode).toBe("3d_object")

    store.setMode("fullscreen_canvas")
    expect(useViewportModeStore.getState().mode).toBe("fullscreen_canvas")

    store.setMode("3d_object")
    expect(useViewportModeStore.getState().mode).toBe("3d_object")
  })

  it("orbits camera theta and phi with pole clamping", () => {
    const store = useViewportModeStore.getState()
    const initialPhi = store.camera.phi

    store.orbit(0.5, 0.2)
    const updated = useViewportModeStore.getState()
    expect(updated.camera.theta).toBeCloseTo(0.5, 5)
    expect(updated.camera.phi).toBeCloseTo(initialPhi + 0.2, 5)
    expect(updated.theta).toBeCloseTo(0.5, 5)
    expect(updated.phi).toBeCloseTo(initialPhi + 0.2, 5)

    // Clamp test: attempting to orbit way past +PI/2
    store.orbit(0, 5.0)
    expect(useViewportModeStore.getState().camera.phi).toBeLessThan(Math.PI / 2)
    expect(useViewportModeStore.getState().camera.phi).toBeCloseTo(Math.PI / 2 - 0.01, 5)

    // Clamp test: attempting to orbit way past -PI/2
    store.orbit(0, -10.0)
    expect(useViewportModeStore.getState().camera.phi).toBeGreaterThan(-Math.PI / 2)
    expect(useViewportModeStore.getState().camera.phi).toBeCloseTo(-Math.PI / 2 + 0.01, 5)
  })

  it("pans target and panOffset in 3d_object mode", () => {
    const store = useViewportModeStore.getState()
    store.pan(10, 5)

    const updated = useViewportModeStore.getState()
    expect(updated.panOffset).toEqual([10, 5])
    // Target should have shifted from [0, 0, 0]
    expect(updated.target).not.toEqual([0, 0, 0])
  })

  it("pans only panOffset in fullscreen_canvas mode", () => {
    const store = useViewportModeStore.getState()
    store.setMode("fullscreen_canvas")
    store.pan(25, -15)

    const updated = useViewportModeStore.getState()
    expect(updated.panOffset).toEqual([25, -15])
    expect(updated.target).toEqual([0, 0, 0])
  })

  it("zooms camera distance in 3d_object mode", () => {
    const store = useViewportModeStore.getState()
    const initDist = store.camera.distance

    store.zoom(0.1) // zoom out
    expect(useViewportModeStore.getState().camera.distance).toBeCloseTo(initDist * 1.1, 4)

    store.zoom(-0.2) // zoom in
    expect(useViewportModeStore.getState().camera.distance).toBeLessThan(initDist)
  })

  it("zooms canvasZoom in fullscreen_canvas mode", () => {
    const store = useViewportModeStore.getState()
    store.setMode("fullscreen_canvas")
    expect(store.canvasZoom).toBe(1.0)

    store.zoom(0.2)
    expect(useViewportModeStore.getState().canvasZoom).toBeCloseTo(0.8, 4)

    store.zoom(-0.5)
    expect(useViewportModeStore.getState().canvasZoom).toBeGreaterThan(1.0)
  })

  it("resets all state back to defaults", () => {
    const store = useViewportModeStore.getState()
    store.setMode("fullscreen_canvas")
    store.orbit(1.2, 0.4)
    store.pan(50, 50)
    store.zoom(0.5)

    store.reset()
    const resetState = useViewportModeStore.getState()
    expect(resetState.mode).toBe("3d_object")
    expect(resetState.camera.theta).toBe(0)
    expect(resetState.camera.phi).toBeCloseTo(Math.atan2(2, 4), 5)
    expect(resetState.camera.distance).toBeCloseTo(Math.sqrt(20), 5)
    expect(resetState.target).toEqual([0, 0, 0])
    expect(resetState.panOffset).toEqual([0, 0])
    expect(resetState.canvasZoom).toBe(1.0)
  })

  it("computes camera position correctly for arbitrary theta and phi", () => {
    const target: [number, number, number] = [1, 2, 3]
    // Looking directly from +X: theta = PI/2, phi = 0, distance = 10
    const pos = computeCameraPosition({ theta: Math.PI / 2, phi: 0, distance: 10 }, target)
    expect(pos[0]).toBeCloseTo(1 + 10, 5)
    expect(pos[1]).toBeCloseTo(2, 5)
    expect(pos[2]).toBeCloseTo(3, 5)
  })
})
