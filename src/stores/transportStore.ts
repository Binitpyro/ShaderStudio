import { create } from "zustand"
import { renderCoordinator } from "@/core/renderCoordinator"

export type ResolutionScale = 0.5 | 1 | 2 | "native" | "auto"

export interface TransportState {
  isPlaying: boolean
  playbackTime: number // in seconds
  currentTime: number // alias for playbackTime for harness compatibility
  playbackSpeed: number // 1.0 = normal
  duration: number // default loop timeline duration in seconds
  resolutionScale: ResolutionScale
  currentAutoDpr: number

  // Timeline & Frames state
  fps: number // default 60
  currentFrame: number
  totalFrames: number // default 240
  loopStartFrame: number // default 0
  loopEndFrame: number // default 240
  isLooping: boolean
  isDrawerOpen: boolean

  // Actions
  setAutoDpr: (dpr: number) => void
  togglePlay: () => void
  setIsPlaying: (playing: boolean) => void
  seek: (timeSeconds: number) => void
  resetTime: () => void
  setPlaybackSpeed: (speed: number) => void
  setResolutionScale: (scale: ResolutionScale) => void
  setDuration: (duration: number) => void
  setCurrentTime: (timeSeconds: number) => void
  getEffectiveDpr: (hostDpr?: number) => number
  getFormattedTime: () => string

  // Frame & Timeline Actions
  setFps: (fps: number) => void
  setCurrentFrame: (frame: number) => void
  setTotalFrames: (totalFrames: number) => void
  setLoopStartFrame: (frame: number) => void
  setLoopEndFrame: (frame: number) => void
  setIsLooping: (isLooping: boolean) => void
  setIsDrawerOpen: (isOpen: boolean) => void
  toggleDrawer: () => void
  stepFrame: (delta: number) => void
  getFormattedTimecode: () => string
}

export function formatTimecode(frame: number, fps: number = 60): string {
  const safeFps = fps > 0 ? fps : 60
  const safeFrame = Math.max(0, Math.floor(frame))
  const totalSeconds = Math.floor(safeFrame / safeFps)
  const remFrames = safeFrame % safeFps
  const mins = Math.floor(totalSeconds / 60)
  const secs = totalSeconds % 60
  const minsStr = String(mins).padStart(2, "0")
  const secsStr = String(secs).padStart(2, "0")
  const framesStr = String(remFrames).padStart(2, "0")
  return `${minsStr}:${secsStr}:${framesStr}`
}

export function formatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const mins = Math.floor(safe / 60)
  const secs = safe % 60
  const minsStr = String(mins).padStart(2, "0")
  const secsStr = secs.toFixed(2).padStart(5, "0")
  return `${minsStr}:${secsStr}`
}

function clampResolutionScale(scale: ResolutionScale): ResolutionScale {
  if (scale === 0.5 || scale === 1 || scale === 2 || scale === "native" || scale === "auto") {
    return scale
  }
  const numeric = Number(scale)
  if (Number.isNaN(numeric)) return 1
  if (numeric <= 0.5) return 0.5
  if (numeric >= 2.0) return 2
  return 1
}

/** Last time value mirrored into the store; see the throttled sync at the bottom of this file. */
let lastSyncedTime = 0

export const useTransportStore = create<TransportState>((set, get, api) => {
  api.getInitialState = () => api.getState()

  return {
    isPlaying: true,
    playbackTime: 0.0,
    currentTime: 0.0,
    playbackSpeed: 1.0,
    duration: 300.0,
    resolutionScale: 1,
    currentAutoDpr: 1.0,

    // Timeline & Frames state
    fps: 60,
    currentFrame: 0,
    totalFrames: 240,
    loopStartFrame: 0,
    loopEndFrame: 240,
    isLooping: true,
    isDrawerOpen: true,

    setAutoDpr: (dpr: number) => {
      const safe = Math.max(0.5, Math.min(dpr, 2.0))
      set({ currentAutoDpr: safe })
    },

    togglePlay: () => {
      get().setIsPlaying(!get().isPlaying)
    },

    setIsPlaying: (playing: boolean) => {
      renderCoordinator.setPlaying(playing)
      // Time is only mirrored (throttled) while playing, so snap the store to the coordinator's clock now.
      const t = renderCoordinator.getPlaybackTime()
      const fps = get().fps || 60
      lastSyncedTime = t
      set({
        isPlaying: playing,
        playbackTime: t,
        currentTime: t,
        currentFrame: Math.round(t * fps),
      })
    },

    seek: (timeSeconds: number) => {
      const duration = get().duration
      const safeTime = Math.max(0.0, Math.min(timeSeconds, duration > 0 ? duration : Infinity))
      lastSyncedTime = safeTime
      const fps = get().fps || 60
      const frame = Math.round(safeTime * fps)
      set({ playbackTime: safeTime, currentTime: safeTime, currentFrame: frame })
      renderCoordinator.seek(safeTime)
    },

    setCurrentTime: (timeSeconds: number) => {
      get().seek(timeSeconds)
    },

    resetTime: () => {
      lastSyncedTime = 0
      set({ playbackTime: 0.0, currentTime: 0.0, currentFrame: 0 })
      renderCoordinator.resetTime()
    },

    setPlaybackSpeed: (speed: number) => {
      const safeSpeed = Math.max(0.1, Math.min(speed, 10.0))
      set({ playbackSpeed: safeSpeed })
      renderCoordinator.setPlaybackSpeed(safeSpeed)
    },

    setResolutionScale: (scale: ResolutionScale) => {
      const clamped = clampResolutionScale(scale)
      set({ resolutionScale: clamped })
    },

    setDuration: (duration: number) => {
      const safeDuration = Math.max(0.1, duration)
      set({ duration: safeDuration })
      if (get().playbackTime > safeDuration) {
        get().seek(safeDuration)
      }
    },

    getEffectiveDpr: (hostDpr = 1.0) => {
      const scale = get().resolutionScale
      if (scale === "auto") {
        return Math.min(get().currentAutoDpr, Math.min(hostDpr, 2.0))
      }
      if (scale === "native") {
        return Math.min(hostDpr, 2.0)
      }
      const targetScale = typeof scale === "number" ? scale : 1.0
      return Math.min(targetScale, 2.0)
    },

    getFormattedTime: () => {
      return formatTime(renderCoordinator.getPlaybackTime())
    },

    setFps: (fps: number) => {
      const safeFps = Math.max(1, Math.min(240, Math.round(fps)))
      const { currentFrame } = get()
      const newTime = currentFrame / safeFps
      lastSyncedTime = newTime
      set({ fps: safeFps, playbackTime: newTime, currentTime: newTime })
      renderCoordinator.seek(newTime)
    },

    setCurrentFrame: (frame: number) => {
      const state = get()
      const fps = state.fps || 60
      const totalFrames = state.totalFrames ?? 240
      const clamped = Math.max(0, Math.min(Math.round(frame), totalFrames))
      const targetTime = clamped / fps
      lastSyncedTime = targetTime
      set({
        currentFrame: clamped,
        playbackTime: targetTime,
        currentTime: targetTime,
      })
      renderCoordinator.seek(targetTime)
    },

    setTotalFrames: (total: number) => {
      const safe = Math.max(1, Math.round(total))
      const state = get()
      const loopStart = state.loopStartFrame ?? 0
      const loopEnd = state.loopEndFrame ?? 240
      const current = state.currentFrame ?? 0
      set({
        totalFrames: safe,
        loopStartFrame: Math.min(loopStart, safe),
        loopEndFrame: Math.min(loopEnd, safe),
        currentFrame: Math.min(current, safe),
      })
    },

    setLoopStartFrame: (frame: number) => {
      const state = get()
      const total = state.totalFrames ?? 240
      const safe = Math.max(0, Math.min(Math.round(frame), total))
      set({
        loopStartFrame: safe,
        loopEndFrame: Math.max(safe, state.loopEndFrame ?? safe),
      })
    },

    setLoopEndFrame: (frame: number) => {
      const state = get()
      const total = state.totalFrames ?? 240
      const safe = Math.max(0, Math.min(Math.round(frame), total))
      set({
        loopEndFrame: safe,
        loopStartFrame: Math.min(safe, state.loopStartFrame ?? 0),
      })
    },

    setIsLooping: (looping: boolean) => {
      set({ isLooping: looping })
    },

    setIsDrawerOpen: (open: boolean) => {
      set({ isDrawerOpen: open })
    },

    toggleDrawer: () => {
      set((s) => ({ isDrawerOpen: !s.isDrawerOpen }))
    },

    stepFrame: (delta: number) => {
      const state = get()
      const fps = state.fps || 60
      const totalFrames = state.totalFrames ?? 240
      const loopStart = state.loopStartFrame ?? 0
      const loopEnd = state.loopEndFrame ?? 240
      const isLooping = state.isLooping ?? true
      let targetFrame = (state.currentFrame ?? 0) + delta

      if (isLooping && loopEnd > loopStart) {
        if (targetFrame > loopEnd) {
          targetFrame = loopStart
        } else if (targetFrame < loopStart) {
          targetFrame = loopEnd
        }
      } else {
        targetFrame = Math.max(0, Math.min(targetFrame, totalFrames))
      }

      const targetTime = targetFrame / fps
      lastSyncedTime = targetTime
      set({
        currentFrame: targetFrame,
        playbackTime: targetTime,
        currentTime: targetTime,
      })
      renderCoordinator.seek(targetTime)
    },

    getFormattedTimecode: () => {
      const { currentFrame, fps } = get()
      return `${formatTimecode(currentFrame ?? 0, fps || 60)} / frame ${currentFrame ?? 0}`
    },
  }
})

// SSR and Test Parity
useTransportStore.getInitialState = () => useTransportStore.getState()

// The coordinator owns the authoritative clock (renderCoordinator.getPlaybackTime()). The store only
// mirrors it ~10Hz (wall-clock equivalent: the threshold scales with playback speed) for UI readers,
// instead of writing zustand state every frame.
renderCoordinator.onTimeUpdate((time: number) => {
  const threshold = 0.1 * renderCoordinator.getPlaybackSpeed()
  const state = useTransportStore.getState()
  const safeFps = state.fps > 0 ? state.fps : 60
  const loopStart = state.loopStartFrame ?? 0
  const loopEnd = state.loopEndFrame ?? 240
  const isLooping = state.isLooping ?? true
  const loopStartTime = loopStart / safeFps
  const loopEndTime = loopEnd / safeFps

  if (renderCoordinator.getIsPlaying() && isLooping && loopEnd > loopStart && time >= loopEndTime && lastSyncedTime < loopEndTime) {
    lastSyncedTime = loopStartTime
    renderCoordinator.seek(loopStartTime)
    useTransportStore.setState({
      playbackTime: loopStartTime,
      currentTime: loopStartTime,
      currentFrame: loopStart,
    })
    return
  }

  if (Math.abs(time - lastSyncedTime) >= threshold || time < lastSyncedTime) {
    lastSyncedTime = time
    const frame = Math.round(time * safeFps)
    useTransportStore.setState({ playbackTime: time, currentTime: time, currentFrame: frame })
  }
})
