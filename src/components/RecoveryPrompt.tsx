import { useEffect, useRef, useState } from "react"
import { useProjectStore, type ProjectData } from "@/stores/projectStore"
import { writeAutosave, readAutosave, clearAutosave } from "@/db"
import { useDialogA11y } from "@/lib/useDialogA11y"
import { Button } from "@/components/ui"

export const AUTOSAVE_DEBOUNCE_MS = 3000
/** After a load or save, wait for the graph remount's derived writes before taking the "unchanged" baseline. */
const BASELINE_DELAY_MS = 1000

/** Project content without the timestamps exportProjectData stamps on every call. */
export function projectFingerprint(data: ProjectData): string {
  const { createdAt: _c, updatedAt: _u, ...content } = data
  return JSON.stringify(content)
}

/**
 * Autosaves unsaved work (debounced) for crash recovery, and on launch offers to restore it.
 * Writes only when the content really differs from the last load/save, so an untouched project never
 * produces a recovery prompt next launch. An explicit save or a load clears the autosave.
 */
export function RecoveryPrompt() {
  const [pending, setPending] = useState<{ project: ProjectData; savedAt: number } | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  /** Autosave stays off while a recovery decision is pending, so it can't overwrite the work on offer. */
  const enableRef = useRef<() => void>(() => {})

  useEffect(() => {
    let disposed = false
    let enabled = false
    let baseline: string | null = null
    let saveTimer: ReturnType<typeof setTimeout> | undefined
    let baselineTimer: ReturnType<typeof setTimeout> | undefined
    const store = useProjectStore

    const takeBaseline = () => {
      clearTimeout(baselineTimer)
      baselineTimer = setTimeout(() => {
        baseline = projectFingerprint(store.getState().exportProjectData())
      }, BASELINE_DELAY_MS)
    }
    const flush = () => {
      if (!enabled || !store.getState().hasUnsavedChanges) return
      const data = store.getState().exportProjectData()
      if (baseline !== null && projectFingerprint(data) === baseline) return
      writeAutosave(data).catch((e) => console.warn("Autosave failed:", e))
    }

    enableRef.current = () => {
      enabled = true
    }
    takeBaseline()
    readAutosave()
      .then((found) => {
        if (disposed) return
        if (found) setPending(found)
        else enabled = true
      })
      .catch(() => {
        enabled = true
      })

    const unsubscribe = store.subscribe((state, prev) => {
      if (prev.hasUnsavedChanges && !state.hasUnsavedChanges) {
        // Explicit save or a load: the work is safe (or deliberately replaced).
        clearTimeout(saveTimer)
        if (enabled) clearAutosave().catch(() => {})
        takeBaseline()
        return
      }
      if (!state.hasUnsavedChanges) return
      clearTimeout(saveTimer)
      saveTimer = setTimeout(flush, AUTOSAVE_DEBOUNCE_MS)
    })

    return () => {
      disposed = true
      unsubscribe()
      clearTimeout(saveTimer)
      clearTimeout(baselineTimer)
    }
  }, [])

  const discard = () => {
    setPending(null)
    clearAutosave().catch(() => {})
    enableRef.current()
  }
  const restore = () => {
    if (!pending) return
    const store = useProjectStore.getState()
    store.loadProjectData(pending.project)
    // Still unsaved: keep it dirty (and keep the autosave row) until the user saves.
    store.setHasUnsavedChanges(true)
    setPending(null)
    enableRef.current()
  }

  useDialogA11y(dialogRef, pending !== null, discard, false)

  if (!pending) return null
  const when = new Date(pending.savedAt).toLocaleString()
  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="recovery-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 outline-none"
    >
      <div className="w-full max-w-sm rounded-xl border border-line bg-overlay p-5 shadow-lg">
        <h2 id="recovery-title" className="text-sm font-medium text-fg">
          Restore unsaved work?
        </h2>
        <p className="mt-2 text-sm text-fg-muted">
          ShaderStudio closed with unsaved changes to “{pending.project.name || "Untitled"}”, autosaved {when}.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={discard} data-testid="recovery-discard">
            Discard
          </Button>
          <Button size="sm" variant="primary" onClick={restore} data-testid="recovery-restore">
            Restore
          </Button>
        </div>
      </div>
    </div>
  )
}
