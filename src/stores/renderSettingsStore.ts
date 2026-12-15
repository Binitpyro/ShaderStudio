import { create } from "zustand"
import { persist, createJSONStorage, type StateStorage } from "zustand/middleware"
import type { RenderSettings } from "@/adapters/types"

export const RENDER_SETTINGS_STORAGE_KEY = "shaderstudio-render-settings"

/** Defaults mirror the values the adapters initialise their own state with. */
export const DEFAULT_RENDER_SETTINGS: RenderSettings = {
  renderMode: "forward",
  shadows: { enabled: false, resolution: 2048, filterMode: "pcf", bias: 0.005, normalBias: 0.01, pointShadows: false },
  antiAliasing: "none",
  ssao: { enabled: false, radius: 0.5, intensity: 1.5, sampleCount: 16, bias: 0.025 },
  ssr: { enabled: false, maxSteps: 64, thickness: 0.02, falloff: 0.8, iblBlend: 0.5 },
  dof: { enabled: false, focalDistance: 5.0, aperture: 0.05, bokehShape: "circle", maxBlur: 8 },
  atmosphere: { timeOfDay: 12.0, sunIntensity: 1.0, turbidity: 2.5, solarElevationDeg: 90.0 },
  gbufferDebugView: "none",
}

const safeStorage: StateStorage = {
  getItem: (name) => {
    try { return window.localStorage.getItem(name) } catch { return null }
  },
  setItem: (name, value) => {
    try { window.localStorage.setItem(name, value) } catch { /* quota or blocked */ }
  },
  removeItem: (name) => {
    try { window.localStorage.removeItem(name) } catch { /* blocked */ }
  },
}

const withLiveSnapshot: typeof persist = ((config: never, options: never) => (set: never, get: never, api: never) => {
  const result = (persist as any)(config, options)(set, get, api)
  ;(api as any).getInitialState = () => (api as any).getState()
  return result
}) as never

function mergeRenderSettings(raw: unknown): RenderSettings {
  const saved = raw && typeof raw === "object" ? (raw as Partial<RenderSettings>) : {}
  return {
    renderMode: saved.renderMode === "deferred" ? "deferred" : DEFAULT_RENDER_SETTINGS.renderMode,
    antiAliasing:
      saved.antiAliasing === "fxaa" || saved.antiAliasing === "taa"
        ? saved.antiAliasing
        : DEFAULT_RENDER_SETTINGS.antiAliasing,
    gbufferDebugView:
      saved.gbufferDebugView === "albedo" ||
      saved.gbufferDebugView === "normal" ||
      saved.gbufferDebugView === "roughness" ||
      saved.gbufferDebugView === "metallic" ||
      saved.gbufferDebugView === "depth" ||
      saved.gbufferDebugView === "motion"
        ? saved.gbufferDebugView
        : DEFAULT_RENDER_SETTINGS.gbufferDebugView,
    shadows: { ...DEFAULT_RENDER_SETTINGS.shadows, ...(saved.shadows && typeof saved.shadows === "object" ? saved.shadows : {}) },
    ssao: { ...DEFAULT_RENDER_SETTINGS.ssao, ...(saved.ssao && typeof saved.ssao === "object" ? saved.ssao : {}) },
    ssr: { ...DEFAULT_RENDER_SETTINGS.ssr, ...(saved.ssr && typeof saved.ssr === "object" ? saved.ssr : {}) },
    dof: { ...DEFAULT_RENDER_SETTINGS.dof, ...(saved.dof && typeof saved.dof === "object" ? saved.dof : {}) },
    atmosphere: { ...DEFAULT_RENDER_SETTINGS.atmosphere, ...(saved.atmosphere && typeof saved.atmosphere === "object" ? saved.atmosphere : {}) },
  }
}

type SettingsSection = "shadows" | "ssao" | "ssr" | "dof" | "atmosphere"

interface RenderSettingsState {
  settings: RenderSettings
  setRenderMode: (mode: RenderSettings["renderMode"]) => void
  setAntiAliasing: (mode: RenderSettings["antiAliasing"]) => void
  setGBufferDebugView: (view: RenderSettings["gbufferDebugView"]) => void
  /** Shallow-merges a patch into one settings section (shadows, ssao, ssr, dof, atmosphere). */
  updateSection: <K extends SettingsSection>(section: K, patch: Partial<RenderSettings[K]>) => void
  reset: () => void
}

export const useRenderSettingsStore = create<RenderSettingsState>()(
  withLiveSnapshot(
    (set) => ({
      settings: DEFAULT_RENDER_SETTINGS,
      setRenderMode: (renderMode) => set((s) => ({ settings: { ...s.settings, renderMode } })),
      setAntiAliasing: (antiAliasing) => set((s) => ({ settings: { ...s.settings, antiAliasing } })),
      setGBufferDebugView: (gbufferDebugView) => set((s) => ({ settings: { ...s.settings, gbufferDebugView } })),
      updateSection: (section, patch) =>
        set((s) => ({ settings: { ...s.settings, [section]: { ...s.settings[section], ...patch } } })),
      reset: () => set({ settings: DEFAULT_RENDER_SETTINGS }),
    }),
    {
      name: RENDER_SETTINGS_STORAGE_KEY,
      storage: createJSONStorage(() => safeStorage),
      partialize: (s) => ({ settings: s.settings }),
      merge: (persisted, current) => {
        const persistedObj = persisted && typeof persisted === "object" ? (persisted as { settings?: unknown }) : {}
        return {
          ...current,
          settings: mergeRenderSettings(persistedObj.settings),
        }
      },
    },
  ),
)

useRenderSettingsStore.getInitialState = () => useRenderSettingsStore.getState()
