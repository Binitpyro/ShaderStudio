import { useFileSystemStore } from "@/stores/fileSystemStore"
import { applyShaderFileToStore, useProjectStore } from "@/stores/projectStore"
import { isAiEditLocked } from "@/core/ai/tools/checkpointManager"

export const FOLDER_POLL_MS = 1000
const SNAPSHOT_DEBOUNCE = 5000

let timer: ReturnType<typeof setInterval> | null = null
let unsubscribe: (() => void) | null = null
let snapshotTimer: ReturnType<typeof setTimeout> | null = null
let ticking = false

/** Debounced IndexedDB snapshot of the active file (shared by the importer and the poller). */
export function scheduleFolderSnapshot(path: string, content: string) {
  if (snapshotTimer) clearTimeout(snapshotTimer)
  snapshotTimer = setTimeout(() => { snapshotTimer = null; void import("@/db").then((m) => m.saveSnapshot(path, content)).catch((e) => console.warn("[snapshot] save failed", e)) }, SNAPSHOT_DEBOUNCE)
}

/** One poll pass. Reads the LIVE handle map every call, so reconnects and clears are always honoured. */
export async function pollFolderOnce() {
  if (ticking) return
  if (useFileSystemStore.getState().syncMode !== "folder") return
  if (isAiEditLocked()) return
  ticking = true
  try {
    const entries = Array.from(useFileSystemStore.getState().fileHandles.entries())
    for (const [path, entry] of entries) {
      if (useFileSystemStore.getState().syncMode !== "folder" || isAiEditLocked()) break
      if (!entry?.handle || typeof entry.handle.getFile !== "function") continue
      try {
        const file = await entry.handle.getFile()
        const fsAfterStat = useFileSystemStore.getState()
        if (fsAfterStat.syncMode !== "folder" || !fsAfterStat.fileHandles.has(path) || isAiEditLocked()) continue
        if (file.lastModified <= entry.lastModified) continue

        const content = await file.text()
        const fs = useFileSystemStore.getState()
        if (fs.syncMode !== "folder" || !fs.fileHandles.has(path) || isAiEditLocked()) continue
        const currentEntry = fs.fileHandles.get(path)
        if (!currentEntry || currentEntry.handle !== entry.handle) continue

        fs.setFileHandle(path, { ...currentEntry, lastModified: file.lastModified })
        if (path === fs.activeFilePath) {
          const p = useProjectStore.getState()
          const applied = applyShaderFileToStore(path, content, { switchBackend: false, switchTab: false })
          if (!applied) {
            p.setShaderSource(content)
          }
          p.triggerRecompile()
          scheduleFolderSnapshot(path, content)
        }
      } catch { /* file deleted or unreadable: skip this tick */ }
    }
  } finally {
    ticking = false
  }
}

function sync(mode: string) {
  if (mode === "folder") {
    if (!timer) timer = setInterval(() => { void pollFolderOnce() }, FOLDER_POLL_MS)
  } else if (timer) {
    clearInterval(timer)
    timer = null
  }
}

/** Polls while syncMode === "folder"; stops itself on any other mode. Independent of React: survives tab unmount. Idempotent. */
export function startFolderSync() {
  if (!unsubscribe) {
    unsubscribe = useFileSystemStore.subscribe((s, prev) => { if (s.syncMode !== prev.syncMode) sync(s.syncMode) })
  }
  sync(useFileSystemStore.getState().syncMode)
}

export function stopFolderSync() {
  if (timer) { clearInterval(timer); timer = null }
  if (unsubscribe) { unsubscribe(); unsubscribe = null }
}

export function isFolderSyncRunning() { return timer !== null }
