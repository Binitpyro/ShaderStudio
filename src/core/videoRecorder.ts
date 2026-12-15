import { renderCoordinator } from "./renderCoordinator"
import { isTauri, saveExportBinaryNative } from "../desktop/tauriBridge"

export interface RecordOptions {
  canvas: HTMLCanvasElement
  durationSeconds?: number
  fps?: number
  bitrateMbps?: number
  mimeType?: string
  /** When true, steps renderCoordinator.seek frame-by-frame instead of relying on real-time wall-clock timing */
  deterministic?: boolean
  /** Optional custom seek callback (defaults to renderCoordinator.seek when deterministic is true) */
  seek?: (timeSeconds: number) => void | Promise<void>
  /** Starting shader timestamp in seconds for deterministic capture (default 0) */
  startTimeSeconds?: number
  onProgress?: (progress: { elapsedSeconds: number; targetSeconds: number; percent: number }) => void
}

export interface RecordResult {
  blob: Blob
  url: string
  durationSeconds: number
  mimeType: string
  sizeBytes: number
}

const scheduleFrame = (cb: () => void): number => {
  if (typeof requestAnimationFrame !== "undefined") {
    return requestAnimationFrame(cb)
  }
  return setTimeout(cb, 16) as unknown as number
}

const cancelFrame = (id: number) => {
  if (typeof cancelAnimationFrame !== "undefined") {
    cancelAnimationFrame(id)
  } else {
    clearTimeout(id)
  }
}

class VideoLoopRecorderService {
  private mediaRecorder: MediaRecorder | null = null
  private recordedChunks: Blob[] = []
  private isRecording = false
  private timerId: number | null = null
  private startTime = 0
  private currentStream: MediaStream | null = null
  private lastObjectUrl: string | null = null

  public isSupported(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof MediaRecorder !== "undefined" &&
      typeof HTMLCanvasElement !== "undefined" &&
      typeof HTMLCanvasElement.prototype.captureStream === "function"
    )
  }

  public getSupportedMimeType(): string {
    if (typeof MediaRecorder === "undefined") return "video/webm"

    const candidates = [
      "video/webm;codecs=vp9",
      "video/webm;codecs=vp8",
      "video/webm",
      "video/mp4",
    ]

    for (const type of candidates) {
      if (MediaRecorder.isTypeSupported(type)) {
        return type
      }
    }
    return "video/webm"
  }

  public startRecording(options: RecordOptions): Promise<RecordResult> {
    return new Promise((resolve, reject) => {
      if (this.isRecording) {
        reject(new Error("Recording is already in progress"))
        return
      }

      if (!options.canvas) {
        reject(new Error("No canvas provided for recording"))
        return
      }

      const durationSeconds = options.durationSeconds || 4
      const fps = options.fps || 60
      const bitrate = (options.bitrateMbps || 20) * 1_000_000
      const mimeType = options.mimeType || this.getSupportedMimeType()

      if (this.lastObjectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(this.lastObjectUrl)
        this.lastObjectUrl = null
      }

      this.recordedChunks = []
      this.isRecording = true

      try {
        const useManualFrameRequest = Boolean(options.deterministic)
        const rawStream = options.canvas.captureStream(useManualFrameRequest ? 0 : fps)
        const videoTrack = typeof rawStream.getVideoTracks === "function" ? rawStream.getVideoTracks()[0] : undefined
        const canRequestFrame = typeof (videoTrack as { requestFrame?: unknown } | undefined)?.requestFrame === "function"
        const stream = useManualFrameRequest && !canRequestFrame
          ? options.canvas.captureStream(fps)
          : rawStream
        this.currentStream = stream

        const recorder = new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: bitrate,
        })
        this.mediaRecorder = recorder

        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            this.recordedChunks.push(event.data)
          }
        }

        recorder.onerror = (event: any) => {
          this.cleanup()
          reject(event.error || new Error("MediaRecorder runtime error"))
        }

        recorder.onstop = () => {
          this.cleanup()
          const finalBlob = new Blob(this.recordedChunks, { type: mimeType })
          const url = typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
            ? URL.createObjectURL(finalBlob)
            : ""
          this.lastObjectUrl = url
          resolve({
            blob: finalBlob,
            url,
            durationSeconds,
            mimeType,
            sizeBytes: finalBlob.size,
          })
        }

        this.startTime = performance.now()
        // Request chunks every 100ms
        recorder.start(100)

        if (options.deterministic) {
          const totalFrames = Math.max(1, Math.round(durationSeconds * fps))
          const startTime = options.startTimeSeconds ?? 0
          const seekFn = options.seek ?? ((t: number) => renderCoordinator.seek(t))
          const frameTrack = (typeof stream.getVideoTracks === "function" ? stream.getVideoTracks()[0] : undefined) as
            | (MediaStreamTrack & { requestFrame?: () => void })
            | undefined
          const stepDelayMs = Math.max(0, Math.min(16, Math.floor(1000 / Math.max(1, fps))))

          const runDeterministic = async () => {
            try {
              for (let frame = 0; frame < totalFrames; frame++) {
                if (!this.isRecording) break
                const frameTime = startTime + frame / fps
                await seekFn(frameTime)
                if (frameTrack && typeof frameTrack.requestFrame === "function") {
                  frameTrack.requestFrame()
                }
                if (options.onProgress) {
                  const elapsed = Math.min(durationSeconds, ((frame + 1) / totalFrames) * durationSeconds)
                  options.onProgress({
                    elapsedSeconds: Math.round(elapsed * 10) / 10,
                    targetSeconds: durationSeconds,
                    percent: Math.min(100, Math.round(((frame + 1) / totalFrames) * 100)),
                  })
                }
                if (frame + 1 < totalFrames && this.isRecording) {
                  await new Promise<void>((r) => {
                    this.timerId = setTimeout(r, stepDelayMs) as unknown as number
                  })
                  this.timerId = null
                }
              }
              if (this.isRecording) {
                this.stopRecording()
              }
            } catch (stepErr) {
              this.cleanup()
              reject(stepErr)
            }
          }
          void runDeterministic()
          return
        }

        // Progress polling loop (real-time mode)
        const checkProgress = () => {
          if (!this.isRecording) return
          const now = performance.now()
          const elapsed = (now - this.startTime) / 1000
          const percent = Math.min(100, Math.round((elapsed / durationSeconds) * 100))

          if (options.onProgress) {
            options.onProgress({
              elapsedSeconds: Math.min(durationSeconds, Math.round(elapsed * 10) / 10),
              targetSeconds: durationSeconds,
              percent,
            })
          }

          if (elapsed >= durationSeconds) {
            this.stopRecording()
          } else {
            this.timerId = scheduleFrame(checkProgress)
          }
        }

        this.timerId = scheduleFrame(checkProgress)
      } catch (err: any) {
        this.cleanup()
        reject(err)
      }
    })
  }

  public stopRecording() {
    if (!this.isRecording) return
    this.isRecording = false

    if (this.timerId !== null) {
      cancelFrame(this.timerId)
      clearTimeout(this.timerId)
      this.timerId = null
    }

    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.stop()
      } catch (e) {
        console.warn("Error stopping MediaRecorder:", e)
      }
    }
  }

  public getIsRecording(): boolean {
    return this.isRecording
  }

  private cleanup() {
    this.isRecording = false
    if (this.timerId !== null) {
      cancelFrame(this.timerId)
      clearTimeout(this.timerId)
      this.timerId = null
    }
    if (this.currentStream) {
      this.currentStream.getTracks().forEach((track) => track.stop())
      this.currentStream = null
    }
    this.mediaRecorder = null
  }

  public async saveVideo(blob: Blob, filename = "ShaderStudio_Loop_60fps.webm"): Promise<string | null> {
    if (isTauri()) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      return saveExportBinaryNative(filename, bytes)
    }
    this.downloadVideo(blob, filename)
    return filename
  }

  public downloadVideo(blob: Blob, filename = "ShaderStudio_Loop_60fps.webm") {
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    a.style.display = "none"
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => {
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url)
      }
    }, 1000)
  }

  public revokeLastUrl() {
    if (this.lastObjectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(this.lastObjectUrl)
      this.lastObjectUrl = null
    }
  }
}

export const videoLoopRecorder = new VideoLoopRecorderService()
