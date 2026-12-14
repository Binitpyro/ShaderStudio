import { useState, useEffect, lazy, Suspense } from "react"
import { useProjectStore, type BackendType } from "@/stores/projectStore"
import { parseWgslUniforms } from "@/parsers/wgslUniforms"
import { parseGlslUniforms } from "@/parsers/glslUniforms"
import { connect } from "@/bridge/wsBridgeClient"
import { Toolbar } from "@/components/Toolbar"
import { WorkspaceLayout } from "@/components/layout/WorkspaceLayout"
import { ErrorBoundary } from "@/components/common/ErrorBoundary"
import { RecoveryPrompt } from "@/components/RecoveryPrompt"
import { WelcomeScreen } from "@/components/WelcomeScreen"

const ExportModal = lazy(() => import("@/components/ExportModal").then((m) => ({ default: m.ExportModal })))

/** Re-parse inspector uniforms for the active source. Always applies the result so a shader without uniforms clears the previous shader's. */
export function syncParsedUniforms(source: string, backend: BackendType) {
  const uniforms = !source ? [] : backend === "webgpu" ? parseWgslUniforms(source) : parseGlslUniforms(source)
  useProjectStore.getState().setParsedUniforms(uniforms)
}

function App() {
  const [isExportOpen, setIsExportOpen] = useState(false)
  const shaderSource = useProjectStore((state) => state.shaderSource)
  const activeBackend = useProjectStore((state) => state.activeBackend)

  // Connect to bridge on mount
  useEffect(() => {
    connect()
  }, [])

  // Auto-load starter scene if project is empty on startup
  useEffect(() => {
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

  // Autoplay procedural audio synth on first user window gesture
  useEffect(() => {
    let isCancelled = false
    const handleFirstInteraction = async () => {
      window.removeEventListener("pointerdown", handleFirstInteraction)
      window.removeEventListener("keydown", handleFirstInteraction)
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

    window.addEventListener("pointerdown", handleFirstInteraction)
    window.addEventListener("keydown", handleFirstInteraction)

    return () => {
      isCancelled = true
      window.removeEventListener("pointerdown", handleFirstInteraction)
      window.removeEventListener("keydown", handleFirstInteraction)
    }
  }, [])

  // Parse uniforms based on backend and shader source changes
  useEffect(() => {
    syncParsedUniforms(shaderSource, activeBackend)
  }, [shaderSource, activeBackend])

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-canvas text-fg">
      <Toolbar onOpenExport={() => setIsExportOpen(true)} />
      <main className="min-h-0 flex-1 overflow-hidden">
        <ErrorBoundary
          fallbackTitle="Workspace error"
          fallbackMessage="The workspace encountered an unexpected error. You can retry mounting the workspace below."
        >
          <WorkspaceLayout />
        </ErrorBoundary>
      </main>
      <WelcomeScreen />
      <RecoveryPrompt />
      {/* Mounted only while open so their chunks load on demand. */}
      <Suspense fallback={null}>
        {isExportOpen && <ExportModal isOpen onClose={() => setIsExportOpen(false)} />}
      </Suspense>
    </div>
  )
}

export default App
