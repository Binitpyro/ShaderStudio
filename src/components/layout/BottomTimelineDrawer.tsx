import React, { useEffect, useRef, useCallback, memo } from "react"
import { useTransportStore, formatTimecode } from "@/stores/transportStore"
import { useProjectStore } from "@/stores/projectStore"
import { getAudioEngine } from "@/audio/audioRegistry"
import { IconButton } from "@/components/ui/icon-button"
import { Button } from "@/components/ui/button"
import { Tooltip } from "@/components/ui/tooltip"
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Repeat,
  Film,
  Music,
} from "lucide-react"
import { cn } from "@/lib/utils"

export interface BottomTimelineDrawerProps {
  className?: string
}

/**
 * Blender-style bottom timeline drawer with collapsible toggle,
 * frame numbers ruler (0..totalFrames), play/pause, prev/next frame buttons,
 * loop toggle, editable In/Out loop markers, current frame timecode display,
 * and an audio waveform preview bar that highlights beat triggers.
 */
export const BottomTimelineDrawer = memo(function BottomTimelineDrawer({
  className,
}: BottomTimelineDrawerProps) {
  const isPlaying = useTransportStore((s) => s.isPlaying)
  const togglePlay = useTransportStore((s) => s.togglePlay)
  const currentFrame = useTransportStore((s) => s.currentFrame)
  const setCurrentFrame = useTransportStore((s) => s.setCurrentFrame)
  const stepFrame = useTransportStore((s) => s.stepFrame)
  const totalFrames = useTransportStore((s) => s.totalFrames)
  const setTotalFrames = useTransportStore((s) => s.setTotalFrames)
  const loopStartFrame = useTransportStore((s) => s.loopStartFrame)
  const setLoopStartFrame = useTransportStore((s) => s.setLoopStartFrame)
  const loopEndFrame = useTransportStore((s) => s.loopEndFrame)
  const setLoopEndFrame = useTransportStore((s) => s.setLoopEndFrame)
  const isLooping = useTransportStore((s) => s.isLooping)
  const setIsLooping = useTransportStore((s) => s.setIsLooping)
  const fps = useTransportStore((s) => s.fps)
  const setFps = useTransportStore((s) => s.setFps)
  const isDrawerOpen = useTransportStore((s) => s.isDrawerOpen)
  const toggleDrawer = useTransportStore((s) => s.toggleDrawer)
  const isAudioPlaying = useProjectStore((s) => s.isAudioPlaying)

  const rulerRef = useRef<HTMLDivElement>(null)
  const waveformCanvasRef = useRef<HTMLCanvasElement>(null)
  const beatIndicatorRef = useRef<HTMLDivElement>(null)
  const lastBeatActiveRef = useRef(false)

  const updateBeatIndicator = useCallback((isBeat: boolean) => {
    if (isBeat === lastBeatActiveRef.current) return
    lastBeatActiveRef.current = isBeat
    const el = beatIndicatorRef.current
    if (!el) return
    el.dataset.beatActive = isBeat ? "true" : "false"
    el.classList.toggle("bg-warning", isBeat)
    el.classList.toggle("text-canvas", isBeat)
    el.classList.toggle("shadow-sm", isBeat)
    el.classList.toggle("bg-raised", !isBeat)
    el.classList.toggle("text-fg-disabled", !isBeat)
    el.classList.toggle("border", !isBeat)
    el.classList.toggle("border-line/40", !isBeat)
  }, [])

  const drawTimelineCanvas = useCallback(() => {
    const engine = getAudioEngine()
    const beatVal = engine?.uniforms?.beat ?? 0
    updateBeatIndicator(beatVal > 0.08)

    const canvas = waveformCanvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return

    const state = useTransportStore.getState()
    const safeFps = state.fps > 0 ? state.fps : 60
    const safeTotalFrames = Math.max(1, state.totalFrames || 240)
    const frame = state.currentFrame ?? 0
    const loopStart = state.loopStartFrame ?? 0
    const loopEnd = state.loopEndFrame ?? safeTotalFrames

    const w = canvas.width
    const h = canvas.height
    ctx.clearRect(0, 0, w, h)

    // Beat interval grid lines (quarter notes e.g. every 15 frames at 60fps)
    const beatIntervalFrames = Math.max(1, Math.round(safeFps / 4))
    const numBeats = Math.floor(safeTotalFrames / beatIntervalFrames)
    ctx.strokeStyle = "rgba(148, 163, 184, 0.16)"
    ctx.lineWidth = 1
    for (let b = 0; b <= numBeats; b++) {
      const bx = ((b * beatIntervalFrames) / safeTotalFrames) * w
      ctx.beginPath()
      ctx.moveTo(bx, 0)
      ctx.lineTo(bx, h)
      ctx.stroke()
    }

    const buf = engine?.textureBuffer
    if (buf && engine.getIsPlaying()) {
      ctx.beginPath()
      ctx.strokeStyle = beatVal > 0.1 ? "#f59e0b" : "#4d5fd6"
      ctx.lineWidth = 1.5
      const sliceWidth = w / 256
      let x = 0

      for (let i = 0; i < 256; i++) {
        const v = buf[512 + i * 2] / 128.0
        const y = (v * h) / 2
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
        x += sliceWidth
      }
      ctx.stroke()
    } else {
      const numBars = Math.min(120, Math.floor(w / 4))
      const barW = Math.max(1, w / numBars - 1)
      for (let i = 0; i < numBars; i++) {
        const norm = i / numBars
        const barFrame = Math.round(norm * safeTotalFrames)
        const isQuarter = barFrame % beatIntervalFrames === 0
        const pseudoHeight = (Math.sin(i * 0.28) * 0.35 + Math.cos(i * 0.12) * 0.25 + 0.5) * (h * 0.7)
        const finalH = isQuarter ? Math.max(pseudoHeight, h * 0.6) : pseudoHeight

        const isInLoop = barFrame >= loopStart && barFrame <= loopEnd
        ctx.fillStyle = beatVal > 0.1
          ? "rgba(245, 158, 11, 0.7)"
          : isInLoop
            ? "rgba(77, 95, 214, 0.45)"
            : "rgba(148, 163, 184, 0.24)"
        ctx.fillRect(i * (barW + 1), (h - finalH) / 2, barW, finalH)
      }
    }

    if (beatVal > 0.08) {
      ctx.fillStyle = `rgba(245, 158, 11, ${Math.min(0.25, beatVal * 0.3)})`
      ctx.fillRect(0, 0, w, h)
    }

    const playheadX = (frame / safeTotalFrames) * w
    ctx.strokeStyle = "#4d5fd6"
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(playheadX, 0)
    ctx.lineTo(playheadX, h)
    ctx.stroke()
  }, [updateBeatIndicator])

  // Draw static frame updates when expanded without spinning rAF while paused
  useEffect(() => {
    if (!isDrawerOpen) return
    drawTimelineCanvas()
  }, [isDrawerOpen, currentFrame, fps, totalFrames, loopStartFrame, loopEndFrame, drawTimelineCanvas])

  // Audio beat trigger detection and waveform rAF loop only while drawer is expanded and transport/audio is active
  useEffect(() => {
    if (!isDrawerOpen || (!isPlaying && !isAudioPlaying)) {
      updateBeatIndicator(false)
      return
    }
    let animId = 0
    const tick = () => {
      drawTimelineCanvas()
      animId = requestAnimationFrame(tick)
    }
    animId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(animId)
  }, [isDrawerOpen, isPlaying, isAudioPlaying, drawTimelineCanvas, updateBeatIndicator])

  // Scrubbing on pointer down / drag across ruler or waveform
  const handlePointerScrub = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = e.currentTarget
      el.setPointerCapture(e.pointerId)

      const updateFrame = (clientX: number) => {
        const rect = el.getBoundingClientRect()
        if (rect.width <= 0) return
        const relX = Math.max(0, Math.min(clientX - rect.left, rect.width))
        const ratio = relX / rect.width
        const targetFrame = Math.round(ratio * totalFrames)
        setCurrentFrame(targetFrame)
      }

      updateFrame(e.clientX)

      const handleMove = (ev: PointerEvent) => updateFrame(ev.clientX)
      const handleUp = (ev: PointerEvent) => {
        try {
          el.releasePointerCapture(ev.pointerId)
        } catch {}
        window.removeEventListener("pointermove", handleMove)
        window.removeEventListener("pointerup", handleUp)
      }

      window.addEventListener("pointermove", handleMove)
      window.addEventListener("pointerup", handleUp)
    },
    [totalFrames, setCurrentFrame],
  )

  // Sync canvas width with element width
  useEffect(() => {
    const canvas = waveformCanvasRef.current
    if (!canvas) return
    const updateSize = () => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        canvas.width = rect.width
        canvas.height = rect.height
        drawTimelineCanvas()
      }
    }
    updateSize()
    const ro = new ResizeObserver(updateSize)
    ro.observe(canvas)
    return () => ro.disconnect()
  }, [isDrawerOpen, drawTimelineCanvas])

  // Compute tick markers for ruler (0..totalFrames)
  const tickStep = totalFrames <= 60 ? 5 : totalFrames <= 120 ? 10 : 20
  const ticks: { frame: number; isMajor: boolean; label?: string }[] = []
  for (let f = 0; f <= totalFrames; f += 5) {
    const isMajor = f % tickStep === 0
    ticks.push({
      frame: f,
      isMajor,
      label: isMajor ? String(f) : undefined,
    })
  }

  const loopStartPct = (loopStartFrame / totalFrames) * 100
  const loopEndPct = (loopEndFrame / totalFrames) * 100
  const playheadPct = Math.max(0, Math.min(100, (currentFrame / totalFrames) * 100))

  return (
    <section
      data-testid="bottom-timeline-drawer"
      tabIndex={0}
      aria-label="Timeline Drawer"
      className={cn(
        "flex w-full flex-col border-t border-line bg-panel select-none outline-none transition-all duration-150",
        isDrawerOpen ? "h-32" : "h-8",
        className,
      )}
    >
      {/* Header bar / transport toolbar */}
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-line/60 bg-raised/40 px-2 text-xs">
        {/* Left: Collapsible toggle, title, timecode readout */}
        <div className="flex items-center gap-2">
          <IconButton
            data-testid="timeline-drawer-toggle-btn"
            label={isDrawerOpen ? "Collapse timeline" : "Expand timeline"}
            onClick={toggleDrawer}
            className="size-6 text-fg-muted hover:text-fg"
          >
            {isDrawerOpen ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
          </IconButton>

          <div className="flex items-center gap-1 text-fg-subtle font-medium">
            <Film className="size-3.5 text-brand-text" />
            <span className="hidden sm:inline text-[11px] font-semibold uppercase tracking-wider">
              Timeline
            </span>
          </div>

          <div
            data-testid="timeline-timecode"
            title="Current Timecode / Frame"
            className="flex items-center gap-1 rounded bg-panel/80 px-2 py-0.5 font-mono text-[11px] font-medium text-brand-text border border-line"
          >
            <span>{formatTimecode(currentFrame, fps)}</span>
            <span className="text-fg-subtle">/</span>
            <span className="text-fg">frame {currentFrame}</span>
          </div>
        </div>

        {/* Center: Transport controls (play/pause, prev/next frame, jump start/end, loop) */}
        <div className="flex items-center gap-0.5">
          <Tooltip label="Jump to Start">
            <Button
              variant="ghost"
              size="icon"
              className="size-6 text-fg-muted hover:text-fg"
              onClick={() => setCurrentFrame(loopStartFrame)}
              aria-label="Jump to Start"
            >
              <SkipBack className="size-3.5" />
            </Button>
          </Tooltip>

          <Tooltip label="Previous Frame (Left Arrow)">
            <Button
              data-testid="timeline-prev-frame-btn"
              variant="ghost"
              size="icon"
              className="size-6 text-fg-muted hover:text-fg"
              onClick={() => stepFrame(-1)}
              aria-label="Previous Frame"
            >
              <ChevronLeft className="size-4" />
            </Button>
          </Tooltip>

          <Tooltip label={isPlaying ? "Pause (Space)" : "Play (Space)"}>
            <Button
              data-testid="timeline-play-pause-btn"
              variant="ghost"
              size="icon"
              className={cn(
                "size-6 transition-colors",
                isPlaying
                  ? "bg-brand-soft text-brand-text hover:bg-brand-soft"
                  : "text-fg hover:bg-hover",
              )}
              onClick={togglePlay}
              aria-label={isPlaying ? "Pause" : "Play"}
            >
              {isPlaying ? <Pause className="size-3.5 fill-current" /> : <Play className="size-3.5 fill-current" />}
            </Button>
          </Tooltip>

          <Tooltip label="Next Frame (Right Arrow)">
            <Button
              data-testid="timeline-next-frame-btn"
              variant="ghost"
              size="icon"
              className="size-6 text-fg-muted hover:text-fg"
              onClick={() => stepFrame(1)}
              aria-label="Next Frame"
            >
              <ChevronRight className="size-4" />
            </Button>
          </Tooltip>

          <Tooltip label="Jump to End">
            <Button
              variant="ghost"
              size="icon"
              className="size-6 text-fg-muted hover:text-fg"
              onClick={() => setCurrentFrame(loopEndFrame)}
              aria-label="Jump to End"
            >
              <SkipForward className="size-3.5" />
            </Button>
          </Tooltip>

          <div className="mx-1 h-3.5 w-px bg-line/80" />

          <Tooltip label={isLooping ? "Loop Enabled" : "Loop Disabled"}>
            <Button
              data-testid="timeline-loop-toggle-btn"
              variant="ghost"
              size="icon"
              className={cn(
                "size-6 transition-colors",
                isLooping
                  ? "bg-brand-soft text-brand-text hover:bg-brand-soft"
                  : "text-fg-disabled hover:text-fg-muted",
              )}
              onClick={() => setIsLooping(!isLooping)}
              aria-label="Toggle Loop"
              aria-pressed={isLooping}
            >
              <Repeat className="size-3.5" />
            </Button>
          </Tooltip>
        </div>

        {/* Right: In/Out markers, total frames, FPS, beat trigger badge */}
        <div className="flex items-center gap-2">
          {/* Audio Beat Trigger Indicator (updated via DOM ref to avoid 60fps React re-renders) */}
          <div
            ref={beatIndicatorRef}
            data-testid="timeline-beat-indicator"
            data-beat-active="false"
            title="Audio Beat Pulse"
            className="flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] uppercase font-bold tracking-wider transition-all duration-75 bg-raised text-fg-disabled border border-line/40"
          >
            <Music className="size-2.5" />
            <span>BEAT</span>
          </div>

          {/* In / Out Markers */}
          <div className="hidden md:flex items-center gap-1 font-mono text-[11px] text-fg-muted">
            <label className="flex items-center gap-1">
              <span className="text-fg-subtle">In:</span>
              <input
                data-testid="timeline-loop-start-input"
                type="number"
                min={0}
                max={loopEndFrame}
                value={loopStartFrame}
                onChange={(e) => setLoopStartFrame(Number(e.target.value))}
                className="w-11 rounded border border-line bg-panel px-1 py-0.5 text-center text-[11px] text-fg focus:border-brand focus:outline-none"
                aria-label="Loop Start Frame"
              />
            </label>

            <label className="flex items-center gap-1">
              <span className="text-fg-subtle">Out:</span>
              <input
                data-testid="timeline-loop-end-input"
                type="number"
                min={loopStartFrame}
                max={totalFrames}
                value={loopEndFrame}
                onChange={(e) => setLoopEndFrame(Number(e.target.value))}
                className="w-11 rounded border border-line bg-panel px-1 py-0.5 text-center text-[11px] text-fg focus:border-brand focus:outline-none"
                aria-label="Loop End Frame"
              />
            </label>

            <label className="flex items-center gap-1">
              <span className="text-fg-subtle">Total:</span>
              <input
                data-testid="timeline-total-frames-input"
                type="number"
                min={1}
                value={totalFrames}
                onChange={(e) => setTotalFrames(Number(e.target.value))}
                className="w-12 rounded border border-line bg-panel px-1 py-0.5 text-center text-[11px] text-fg focus:border-brand focus:outline-none"
                aria-label="Total Frames"
              />
            </label>

            <label className="flex items-center gap-1">
              <span className="text-fg-subtle">FPS:</span>
              <input
                data-testid="timeline-fps-input"
                type="number"
                min={1}
                max={240}
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="w-10 rounded border border-line bg-panel px-1 py-0.5 text-center text-[11px] text-fg focus:border-brand focus:outline-none"
                aria-label="Frames Per Second"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Expanded Timeline Drawer Body: Ruler + Audio Waveform Preview Bar */}
      {isDrawerOpen && (
        <div className="flex flex-1 flex-col overflow-hidden bg-canvas">
          {/* Frame Numbers Ruler */}
          <div
            ref={rulerRef}
            data-testid="timeline-ruler"
            onPointerDown={handlePointerScrub}
            className="relative h-11 w-full cursor-pointer overflow-hidden border-b border-line/40 bg-panel"
            title="Click or drag to scrub playhead"
          >
            {/* Loop In/Out highlighted region */}
            {isLooping && (
              <div
                className="pointer-events-none absolute top-0 bottom-0 bg-brand-soft border-x border-brand/40"
                style={{
                  left: `${loopStartPct}%`,
                  width: `${Math.max(0, loopEndPct - loopStartPct)}%`,
                }}
              >
                <span className="absolute top-0.5 left-1 font-mono text-[9px] font-bold text-brand-text">
                  [{loopStartFrame}]
                </span>
                <span className="absolute top-0.5 right-1 font-mono text-[9px] font-bold text-brand-text">
                  [{loopEndFrame}]
                </span>
              </div>
            )}

            {/* SVG Tick marks & Frame Numbers */}
            <svg className="pointer-events-none absolute inset-0 h-full w-full text-fg-subtle">
              {ticks.map((t) => {
                const xPct = (t.frame / totalFrames) * 100
                return (
                  <g key={t.frame}>
                    <line
                      x1={`${xPct}%`}
                      y1={t.isMajor ? 16 : 24}
                      x2={`${xPct}%`}
                      y2={32}
                      stroke="currentColor"
                      strokeOpacity={t.isMajor ? 0.55 : 0.25}
                      strokeWidth={t.isMajor ? 1.5 : 1}
                    />
                    {t.label && (
                      <text
                        x={`${xPct}%`}
                        y={12}
                        textAnchor="middle"
                        fill="currentColor"
                        fillOpacity={0.75}
                        fontSize="9"
                        fontFamily="monospace"
                      >
                        {t.label}
                      </text>
                    )}
                  </g>
                )
              })}
            </svg>

            {/* Playhead Scrubber */}
            <div
              data-testid="timeline-playhead"
              className="pointer-events-none absolute top-0 bottom-0 z-20 flex flex-col items-center -translate-x-1/2"
              style={{ left: `${playheadPct}%` }}
            >
              {/* Playhead Badge Handle */}
              <div className="rounded-b bg-brand px-1 py-0.2 font-mono text-[9px] font-bold text-brand-fg shadow-sm">
                {currentFrame}
              </div>
              {/* Playhead Needle Line */}
              <div className="w-0.5 flex-1 bg-brand shadow-[0_0_8px_rgba(77,95,214,0.7)]" />
            </div>
          </div>

          {/* Audio Waveform Preview Bar */}
          <div
            data-testid="timeline-audio-waveform-container"
            onPointerDown={handlePointerScrub}
            className="relative flex-1 cursor-pointer overflow-hidden bg-canvas"
            title="Audio Waveform & Beat Triggers Preview (Click to scrub)"
          >
            <canvas
              ref={waveformCanvasRef}
              data-testid="timeline-audio-waveform"
              className="h-full w-full block"
            />

            {/* Waveform track label */}
            <div className="pointer-events-none absolute bottom-1 left-2 flex items-center gap-1 font-mono text-[9px] text-fg-disabled/60">
              <Music className="size-2.5" />
              <span>AUDIO TRACK / BEAT TRIGGERS</span>
            </div>

            {/* Playhead needle extension through audio waveform bar */}
            <div
              className="pointer-events-none absolute top-0 bottom-0 z-20 w-0.5 bg-brand/80 -translate-x-1/2 shadow-[0_0_6px_rgba(77,95,214,0.5)]"
              style={{ left: `${playheadPct}%` }}
            />
          </div>
        </div>
      )}
    </section>
  )
})
