// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, fireEvent, cleanup } from "@testing-library/react"
import { StartupModal, STARTUP_STORAGE_KEY } from "../StartupModal"
import { useProjectStore } from "@/stores/projectStore"

describe("StartupModal", () => {
  beforeEach(() => {
    localStorage.clear()
    useProjectStore.getState().loadStarterScene()
  })

  afterEach(() => {
    cleanup()
  })

  it("does not render when isOpen is false", () => {
    const { container } = render(<StartupModal isOpen={false} onClose={vi.fn()} />)
    expect(container.firstChild).toBeNull()
  })

  it("renders welcome choices when isOpen is true", () => {
    render(<StartupModal isOpen={true} onClose={vi.fn()} />)
    expect(screen.getByText("Welcome to ShaderStudio")).toBeDefined()
    expect(screen.getByText("Open Empty")).toBeDefined()
    expect(screen.getByText("Open Template")).toBeDefined()
  })

  it("resets project to blank when Open Empty is clicked", () => {
    const onClose = vi.fn()
    render(<StartupModal isOpen={true} onClose={onClose} />)

    const emptyBtn = screen.getByText("Start Empty Project")
    fireEvent.click(emptyBtn)

    expect(onClose).toHaveBeenCalled()
    const state = useProjectStore.getState()
    expect(state.shaderSource).toBe("")
    expect(state.currentProjectName).toBe("Untitled")
    expect(state._graphNodes.length).toBe(0)
    expect(state.isAudioPlaying).toBe(false)
  })

  it("dispatches disarm-audio-autoplay event when Open Empty is clicked", () => {
    const disarmListener = vi.fn()
    window.addEventListener("shaderstudio:disarm-audio-autoplay", disarmListener)
    render(<StartupModal isOpen={true} onClose={vi.fn()} />)

    fireEvent.click(screen.getByText("Start Empty Project"))
    expect(disarmListener).toHaveBeenCalledTimes(1)
    window.removeEventListener("shaderstudio:disarm-audio-autoplay", disarmListener)
  })

  it("switches to template gallery when Open Template is clicked", () => {
    render(<StartupModal isOpen={true} onClose={vi.fn()} />)

    const browseBtn = screen.getByText("Browse Templates")
    fireEvent.click(browseBtn)

    expect(screen.getByText("Shader Templates")).toBeDefined()
    expect(screen.getByText("Sci-Fi & VFX")).toBeDefined()
    expect(screen.getByText("Raymarching & SDF")).toBeDefined()
  })

  it("persists don't show on startup preference", () => {
    render(<StartupModal isOpen={true} onClose={vi.fn()} />)

    const checkbox = screen.getByRole("checkbox") as HTMLInputElement
    expect(checkbox.checked).toBe(false)

    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)
    expect(localStorage.getItem(STARTUP_STORAGE_KEY)).toBe("true")

    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(false)
    expect(localStorage.getItem(STARTUP_STORAGE_KEY)).toBeNull()
  })

  it("keeps a valid aria-labelledby heading in templates view and avoids nested button roles on welcome cards", () => {
    const { container } = render(<StartupModal isOpen={true} onClose={vi.fn()} />)
    const dialog = screen.getByRole("dialog")
    expect(dialog.getAttribute("aria-labelledby")).toBe("startup-modal-title")
    expect(container.querySelector("#startup-modal-title")).toBeTruthy()

    // No nested buttons inside role="button" cards
    const buttons = screen.getAllByRole("button")
    for (const btn of buttons) {
      expect(btn.parentElement?.closest('[role="button"], button')).toBeNull()
    }

    fireEvent.click(screen.getByText("Browse Templates"))
    const titleInTemplates = container.querySelector("#startup-modal-title")
    expect(titleInTemplates).toBeTruthy()
    expect(titleInTemplates?.textContent).toBe("Shader Templates")
  })
})
