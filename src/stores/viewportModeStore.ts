import { create } from "zustand"

export type ViewportMode = "3d_object" | "fullscreen_canvas"
export type Vec3 = [number, number, number]
export type Vec2 = [number, number]

export interface CameraOrbit {
  theta: number
  phi: number
  distance: number
}

const DEFAULT_THETA = 0
const DEFAULT_PHI = Math.atan2(2, 4) // ~0.4636476 rad (~26.565 deg)
const DEFAULT_DISTANCE = Math.sqrt(20) // ~4.472136 (from eye [0, 2, 4] to target [0, 0, 0])
const DEFAULT_TARGET: Vec3 = [0, 0, 0]
const DEFAULT_PAN_OFFSET: Vec2 = [0, 0]

export function computeCameraPosition(camera: CameraOrbit, target: Vec3): Vec3 {
  const { theta, phi, distance } = camera
  const cosPhi = Math.cos(phi)
  const sinPhi = Math.sin(phi)
  return [
    target[0] + distance * cosPhi * Math.sin(theta),
    target[1] + distance * sinPhi,
    target[2] + distance * cosPhi * Math.cos(theta),
  ]
}

export interface ViewportModeState {
  mode: ViewportMode
  camera: CameraOrbit
  theta: number
  phi: number
  distance: number
  target: Vec3
  panOffset: Vec2
  canvasZoom: number

  // Actions
  setMode: (mode: ViewportMode) => void
  toggleMode: () => void
  orbit: (deltaTheta: number, deltaPhi: number) => void
  pan: (deltaX: number, deltaY: number) => void
  zoom: (delta: number) => void
  reset: () => void

  // Setters & helpers
  setCameraOrbit: (orbit: Partial<CameraOrbit>) => void
  setTarget: (target: Vec3) => void
  setPanOffset: (offset: Vec2) => void
  setCanvasZoom: (zoom: number) => void
  getCameraPosition: () => Vec3
}

export const useViewportModeStore = create<ViewportModeState>((set, get) => ({
  mode: "3d_object",
  camera: {
    theta: DEFAULT_THETA,
    phi: DEFAULT_PHI,
    distance: DEFAULT_DISTANCE,
  },
  theta: DEFAULT_THETA,
  phi: DEFAULT_PHI,
  distance: DEFAULT_DISTANCE,
  target: [...DEFAULT_TARGET],
  panOffset: [...DEFAULT_PAN_OFFSET],
  canvasZoom: 1.0,

  setMode: (mode: ViewportMode) => set({ mode }),

  toggleMode: () =>
    set((state) => ({
      mode: state.mode === "3d_object" ? "fullscreen_canvas" : "3d_object",
    })),

  orbit: (deltaTheta: number, deltaPhi: number) => {
    set((state) => {
      const theta = state.camera.theta + deltaTheta
      const maxPhi = Math.PI / 2 - 0.01
      const minPhi = -Math.PI / 2 + 0.01
      const phi = Math.max(minPhi, Math.min(maxPhi, state.camera.phi + deltaPhi))
      const camera = { ...state.camera, theta, phi }
      return {
        camera,
        theta,
        phi,
      }
    })
  },

  pan: (deltaX: number, deltaY: number) => {
    set((state) => {
      const panOffset: Vec2 = [state.panOffset[0] + deltaX, state.panOffset[1] + deltaY]
      if (state.mode === "3d_object") {
        const { theta, phi, distance } = state.camera
        const rightX = Math.cos(theta)
        const rightZ = -Math.sin(theta)
        const upX = -Math.sin(phi) * Math.sin(theta)
        const upY = Math.cos(phi)
        const upZ = -Math.sin(phi) * Math.cos(theta)
        const scale = distance * 0.002
        const target: Vec3 = [
          state.target[0] - (rightX * deltaX + upX * deltaY) * scale,
          state.target[1] - upY * deltaY * scale,
          state.target[2] - (rightZ * deltaX + upZ * deltaY) * scale,
        ]
        return { panOffset, target }
      }
      return { panOffset }
    })
  },

  zoom: (delta: number) => {
    set((state) => {
      if (state.mode === "fullscreen_canvas") {
        const nextZoom = Math.max(0.1, Math.min(10, state.canvasZoom * (1 - delta)))
        return { canvasZoom: nextZoom }
      }
      const factor = 1 + delta
      const nextDist = Math.max(0.1, Math.min(100, state.camera.distance * factor))
      const camera = { ...state.camera, distance: nextDist }
      return {
        camera,
        distance: nextDist,
      }
    })
  },

  reset: () =>
    set({
      mode: "3d_object",
      camera: {
        theta: DEFAULT_THETA,
        phi: DEFAULT_PHI,
        distance: DEFAULT_DISTANCE,
      },
      theta: DEFAULT_THETA,
      phi: DEFAULT_PHI,
      distance: DEFAULT_DISTANCE,
      target: [...DEFAULT_TARGET],
      panOffset: [...DEFAULT_PAN_OFFSET],
      canvasZoom: 1.0,
    }),

  setCameraOrbit: (orbitPatch) =>
    set((state) => {
      const camera = { ...state.camera, ...orbitPatch }
      return {
        camera,
        theta: camera.theta,
        phi: camera.phi,
        distance: camera.distance,
      }
    }),

  setTarget: (target: Vec3) => set({ target }),
  setPanOffset: (panOffset: Vec2) => set({ panOffset }),
  setCanvasZoom: (canvasZoom: number) => set({ canvasZoom }),

  getCameraPosition: () => {
    const { camera, target } = get()
    return computeCameraPosition(camera, target)
  },
}))
