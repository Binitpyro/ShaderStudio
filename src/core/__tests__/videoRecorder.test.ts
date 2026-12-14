import { describe, it, expect, vi, beforeEach } from "vitest"
import { videoLoopRecorder } from "../videoRecorder"

describe("Video Loop Recorder Service", () => {
  beforeEach(() => {
    videoLoopRecorder.stopRecording()
  })

  it("handles browser support checks and default mime types", () => {
    const mime = videoLoopRecorder.getSupportedMimeType()
    expect(mime).toBeDefined()
    expect(typeof mime).toBe("string")
    expect(mime).toContain("video/")
  })

  it("rejects recording if canvas is missing", async () => {
    await expect(
      videoLoopRecorder.startRecording({ canvas: null as any })
    ).rejects.toThrow("No canvas provided for recording")
  })

  it("records video stream with MediaRecorder mock and resolves result", async () => {
    let ondataavailableHandler: ((e: any) => void) | null = null
    let onstopHandler: (() => void) | null = null

    const mockTracks = [{ stop: vi.fn() }]
    const mockStream = {
      getTracks: () => mockTracks,
    }

    const mockCanvas = {
      captureStream: vi.fn(() => mockStream),
    } as unknown as HTMLCanvasElement

    class MockMediaRecorder {
      state = "recording"
      ondataavailable: any = null
      onstop: any = null
      onerror: any = null
      constructor() {
        setTimeout(() => {
          ondataavailableHandler = this.ondataavailable
          onstopHandler = this.onstop
          if (ondataavailableHandler) {
            ondataavailableHandler({ data: new Blob(["mock-video-chunk"]) })
          }
        }, 10)
      }
      start = vi.fn()
      stop = vi.fn(() => {
        this.state = "inactive"
        if (onstopHandler) onstopHandler()
      })
    }

    (globalThis as any).MediaRecorder = MockMediaRecorder as any
    ;(globalThis as any).MediaRecorder.isTypeSupported = vi.fn(() => true)

    let progressCalls = 0
    const recordPromise = videoLoopRecorder.startRecording({
      canvas: mockCanvas,
      durationSeconds: 0.1, // Quick timer
      fps: 60,
      onProgress: () => {
        progressCalls++
      },
    })

    // Wait a brief moment and stop recording
    await new Promise((r) => setTimeout(r, 20))
    videoLoopRecorder.stopRecording()

    const result = await recordPromise
    expect(result.durationSeconds).toBe(0.1)
    expect(result.blob).toBeInstanceOf(Blob)
    expect(result.sizeBytes).toBeGreaterThan(0)
    expect(mockCanvas.captureStream).toHaveBeenCalledWith(60)
  })

  it("supports deterministic frame-stepped capture with seek() and requestFrame(), and revokes object URL", async () => {
    const mockTrack = { stop: vi.fn(), requestFrame: vi.fn() }
    const mockStream = {
      getTracks: () => [mockTrack],
      getVideoTracks: () => [mockTrack],
    }
    const mockCanvas = {
      captureStream: vi.fn(() => mockStream),
    } as unknown as HTMLCanvasElement

    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    const createSpy = vi.fn(() => "blob:mock-video-loop")
    const revokeSpy = vi.fn()
    ;(URL as any).createObjectURL = createSpy
    ;(URL as any).revokeObjectURL = revokeSpy

    class MockMediaRecorder {
      state = "inactive"
      ondataavailable: any = null
      onstop: any = null
      onerror: any = null
      start = vi.fn(() => {
        this.state = "recording"
        if (this.ondataavailable) {
          this.ondataavailable({ data: new Blob(["det-frame"]) })
        }
      })
      stop = vi.fn(() => {
        this.state = "inactive"
        if (this.onstop) this.onstop()
      })
    }

    ;(globalThis as any).MediaRecorder = MockMediaRecorder as any
    ;(globalThis as any).MediaRecorder.isTypeSupported = vi.fn(() => true)

    try {
      const seekTimes: number[] = []
      const res = await videoLoopRecorder.startRecording({
        canvas: mockCanvas,
        durationSeconds: 0.1,
        fps: 20,
        deterministic: true,
        seek: (t) => {
          seekTimes.push(Number(t.toFixed(4)))
        },
      })

      expect(mockCanvas.captureStream).toHaveBeenCalledWith(0)
      expect(seekTimes).toEqual([0, 0.05])
      expect(mockTrack.requestFrame).toHaveBeenCalledTimes(2)
      expect(res.url).toBe("blob:mock-video-loop")

      videoLoopRecorder.revokeLastUrl()
      expect(revokeSpy).toHaveBeenCalledWith("blob:mock-video-loop")
    } finally {
      ;(URL as any).createObjectURL = origCreateObjectURL
      ;(URL as any).revokeObjectURL = origRevokeObjectURL
    }
  })
})
