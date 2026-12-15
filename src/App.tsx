import { useState, useEffect, useRef, lazy, Suspense } from "react"
import { useProjectStore, type BackendType } from "@/stores/projectStore"
import { parseWgslUniforms } from "@/parsers/wgslUniforms"
import { parseGlslUniforms } from "@/parsers/glslUniforms"
import { connect } from "@/bridge/wsBridgeClient"
import { isTauri } from "@/desktop/tauriBridge"
import { Toolbar } from "@/components/Toolbar"
import { WorkspaceLayout } from "@/components/layout/WorkspaceLayout"
import { ErrorBoundary } from "@/components/common/ErrorBoundary"
import { RecoveryPrompt } from "@/components/RecoveryPrompt"
import { StartupModal, STARTUP_STORAGE_KEY } from "@/components/StartupModal"

const ExportModal = lazy(() => import("@/components/ExportModal").then((m) => ({ default: m.ExportModal })))

function isBridgeExplicitlyEnabled(): boolean {
  try {
    const params = new URLSearchParams(window.location.search)
    if (params.has("token") || params.has("bridge_token") || params.get("bridge") === "1" || params.get("bridge") === "true") {
      return true
    }
    return localStorage.getItem("shaderstudio_bridge_enabled") === "true"
  } catch {
    return false
  }
}

/** Re-parse inspector uniforms for the active source. Always applies the result so a shader without uniforms clears the previous shader's. */
export function syncParsedUniforms(source: string, backend: BackendType) {
  const uniforms = !source ? [] : backend === "webgpu" ? parseWgslUniforms(source) : parseGlslUniforms(source)
  useProjectStore.getState().setParsedUniforms(uniforms)
}

function App() {
  const [isExportOpen, setIsExportOpen] = useState(false)
  const [isStartupOpen, setIsStartupOpen] = useState(() => {
    // Never over a share link: the shared project is what they came for.
    if (window.location.hash.startsWith("#s=")) return false
    try {
      return localStorage.getItem(STARTUP_STORAGE_KEY) !== "true"
    } catch {
      return true
    }
  })
  const [workspaceResetCount, setWorkspaceResetCount] = useState(0)
  const initialStartupOpenRef = useRef(isStartupOpen)
  const shaderSource = useProjectStore((state) => state.shaderSource)
  const activeBackend = useProjectStore((state) => state.activeBackend)

  // Connect to bridge on mount (in standalone Tauri desktop mode, connect only when explicitly enabled)
  useEffect(() => {
    if (!isTauri() || isBridgeExplicitlyEnabled()) {
      connect()
    }
  }, [])

  // Auto-load starter scene on mount when project is empty and startup modal is suppressed
  useEffect(() => {
    if (initialStartupOpenRef.current) return
    const state = useProjectStore.getState()
    if (!state.shaderSource && state._graphNodes.length === 0) {
      state.loadStarterScene()
    }
  }, [])

  // Opened from a share link (#s=...): load the shared project, then drop the fragment so a reload doesn't redo it.
  useEffect(() => {
    if (!window.location.hash.startsWith("#s=")) return
    import("@/core/shareLink").then(async ({ readShareHash }) => {
      const result = await readShareHash(window.location.hash)
      window.history.replaceState(null, "", window.location.pathname + window.location.search)
      if (!result) return
      if (result.ok) useProjectStore.getState().loadProjectData(result.data)
      else window.alert(result.error)
    })
  }, [])

  // Listen for custom trigger to open startup modal from menus / sidebars
  useEffect(() => {
    const handleOpen = () => setIsStartupOpen(true)
    window.addEventListener("openStartupModal", handleOpen)
    return () => window.removeEventListener("openStartupModal", handleOpen)
  }, [])

  // Autoplay procedural audio synth on first user window gesture
  useEffect(() => {
    let isCancelled = false
    const handleFirstInteraction = async () => {
      window.removeEventListener("pointerdown", handleFirstInteraction)
      window.removeEventListener("keydown", handleFirstInteraction)
      window.removeEventListener("shaderstudio:disarm-audio-autoplay", handleDisarm)
      if (isCancelled) return

      const store = useProjectStore.getState()
      if (!store.isAudioPlaying) {
        try {
          const { audioEngine } = await import("@/audio/audioEngine")
          await audioEngine.play()
          store.setIsAudioPlaying(true)
        } catch (e) {
          console.warn("Audio autoplay on first gesture:", e)
        }
      }
    }

    const handleDisarm = () => {
      isCancelled = true
      window.removeEventListener("pointerdown", handleFirstInteraction)
      window.removeEventListener("keydown", handleFirstInteraction)
      window.removeEventListener("shaderstudio:disarm-audio-autoplay", handleDisarm)
      import("@/audio/audioEngine")
        .then(({ audioEngine }) => {
          audioEngine.pause()
          useProjectStore.getState().setIsAudioPlaying(false)
        })
        .catch(() => {})
    }

    window.addEventListener("pointerdown", handleFirstInteraction)
    window.addEventListener("keydown", handleFirstInteraction)
    window.addEventListener("shaderstudio:disarm-audio-autoplay", handleDisarm)

    return () => {
      isCancelled = true
      window.removeEventListener("pointerdown", handleFirstInteraction)
      window.removeEventListener("keydown", handleFirstInteraction)
      window.removeEventListener("shaderstudio:disarm-audio-autoplay", handleDisarm)
    }
  }, [])


  // Parse uniforms based on backend and shader source changes
  useEffect(() => {
    syncParsedUniforms(shaderSource, activeBackend)
  }, [shaderSource, activeBackend])

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-canvas text-fg">
      <ErrorBoundary fallbackTitle="Toolbar error" fallbackMessage="The toolbar encountered an error.">
        <Toolbar onOpenExport={() => setIsExportOpen(true)} />
      </ErrorBoundary>
      <main className="min-h-0 flex-1 overflow-hidden">
        <ErrorBoundary
          fallbackTitle="Workspace error"
          fallbackMessage="The workspace encountered an unexpected error. You can retry mounting the workspace below."
          onReset={() => {
            useProjectStore.getState().setDeviceLost(false)
            useProjectStore.getState().setLastCompileError(null)
            setWorkspaceResetCount((c) => c + 1)
          }}
        >
          <WorkspaceLayout key={workspaceResetCount} />
        </ErrorBoundary>
      </main>
      {/* Mounted only while open so their chunks load on demand. */}
      <ErrorBoundary
        fallbackTitle="Export modal error"
        fallbackMessage="The export dialog encountered an error."
        onReset={() => setIsExportOpen(false)}
      >
        <Suspense fallback={null}>
          {isExportOpen && <ExportModal isOpen onClose={() => setIsExportOpen(false)} />}
        </Suspense>
      </ErrorBoundary>
      <ErrorBoundary
        fallbackTitle="Startup dialog error"
        fallbackMessage="The startup dialog encountered an error."
        onReset={() => setIsStartupOpen(false)}
      >
        {isStartupOpen && <StartupModal isOpen onClose={() => setIsStartupOpen(false)} />}
      </ErrorBoundary>
      {/* Last, so a crash-recovery offer sits above the startup dialog. */}
      <RecoveryPrompt />
    </div>
  )
}

export default App
