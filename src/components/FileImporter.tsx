import { useState, useEffect, useRef } from "react"
import { FolderOpen, Unplug } from "lucide-react"
import { useFileSystemStore, isIframe } from "@/stores/fileSystemStore"
import { applyShaderFileToStore, detectShaderFileTarget, useProjectStore } from "@/stores/projectStore"
import { startFolderSync, stopFolderSync, scheduleFolderSnapshot } from "@/services/folderSync"
import { Badge, Button } from "@/components/ui"
import { cn } from "@/lib/utils"

interface DiscoveredShaderFile {
  path: string
  file: File
  depth: number
  isPrimaryRender: boolean
}

function selectPrimaryShader(files: DiscoveredShaderFile[]): DiscoveredShaderFile | undefined {
  if (files.length === 0) return undefined
  return [...files].sort((a, b) => {
    if (a.isPrimaryRender !== b.isPrimaryRender) return a.isPrimaryRender ? -1 : 1
    return a.depth - b.depth
  })[0]
}

/** Connect/disconnect UI. Polling itself lives in services/folderSync so it survives this component unmounting. */
export function FileImporter() {
  const [isDragging, setIsDragging] = useState(false)
  const [folderNotice, setFolderNotice] = useState<string | null>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)

  const setSyncMode = useFileSystemStore((state) => state.setSyncMode)
  const setFileHandle = useFileSystemStore((state) => state.setFileHandle)
  const setActiveFilePath = useFileSystemStore((state) => state.setActiveFilePath)
  const clearFileHandles = useFileSystemStore((state) => state.clearFileHandles)
  const syncMode = useFileSystemStore((state) => state.syncMode)
  const storeIsIframe = useFileSystemStore((state) => state.isIframe)

  const setActiveShaderPath = useProjectStore((state) => state.setActiveShaderPath)
  const triggerRecompile = useProjectStore((state) => state.triggerRecompile)

  const checkIframe = isIframe || storeIsIframe

  // Folder mode that survived a tab switch / remount: make sure the service is polling.
  useEffect(() => { if (syncMode === "folder") startFolderSync() }, [syncMode])

  function loadPrimaryShader(path: string, content: string) {
    const prevTrigger = useProjectStore.getState().recompileTrigger
    applyShaderFileToStore(path, content, { switchBackend: true, switchTab: true })
    setActiveShaderPath(path)
    setActiveFilePath(path)
    if (useProjectStore.getState().recompileTrigger === prevTrigger) {
      triggerRecompile()
    }
    scheduleFolderSnapshot(path, content)
  }

  async function connectLocalFolder() {
    setFolderNotice(null)
    if (!("showDirectoryPicker" in window)) {
      // Graceful fallback for non-Chromium or restricted environments: open standard folder picker
      folderInputRef.current?.click()
      return
    }
    try {
      const dirHandle = await (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker()
      clearFileHandles()
      const discovered = await readShaderFiles(dirHandle, "")
      const primary = selectPrimaryShader(discovered)
      if (primary) {
        const content = await primary.file.text()
        loadPrimaryShader(primary.path, content)
      }
      setSyncMode("folder")
      startFolderSync()
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return
      console.warn("showDirectoryPicker failed, falling back to folder input:", e)
      folderInputRef.current?.click()
    }
  }

  const handleFolderInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files || files.length === 0) return
    stopFolderSync()
    clearFileHandles()
    setSyncMode("local")

    const discovered: DiscoveredShaderFile[] = []
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
      const target = detectShaderFileTarget(file.name)
      if (target) {
        discovered.push({
          path,
          file,
          depth: path.split("/").length - 1,
          isPrimaryRender: target.kind === "render",
        })
      }
    }

    const primary = selectPrimaryShader(discovered)
    if (primary) {
      const content = await primary.file.text()
      loadPrimaryShader(primary.path, content)
      setFolderNotice("Opened folder snapshot in local mode (live folder watching requires File System Access API).")
    } else {
      setFolderNotice("No supported shader files (.wgsl, .glsl, .frag, .vert) found in folder.")
    }
    e.target.value = ""
  }

  async function readShaderFiles(
    dir: FileSystemDirectoryHandle,
    basePath: string,
    depth = 0,
    discovered: DiscoveredShaderFile[] = []
  ): Promise<DiscoveredShaderFile[]> {
    const entries: FileSystemHandle[] = []
    for await (const entry of (dir as unknown as Iterable<FileSystemHandle>)) { entries.push(entry) }
    for (const entry of entries) {
      const path = basePath ? `${basePath}/${entry.name}` : entry.name
      if (entry.kind === "directory") {
        await readShaderFiles(entry as FileSystemDirectoryHandle, path, depth + 1, discovered)
      } else if (entry.kind === "file") {
        const fileHandle = entry as FileSystemFileHandle
        const target = detectShaderFileTarget(entry.name)
        if (target) {
          const file = await fileHandle.getFile()
          setFileHandle(path, { handle: fileHandle, lastModified: file.lastModified, path })
          discovered.push({
            path,
            file,
            depth,
            isPrimaryRender: target.kind === "render",
          })
        }
      }
    }
    return discovered
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragging(false)
    setFolderNotice(null)
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return

    for (const file of files) {
      const ext = file.name.split(".").pop()?.toLowerCase()
      if (detectShaderFileTarget(file.name)) {
        const content = await file.text()
        loadPrimaryShader(file.name, content)
        break
      } else if (ext === "json" || ext === "shaderstudio") {
        const content = await file.text()
        try {
          const { parseProjectJson } = await import("@/db")
          const parsed = parseProjectJson(content)
          if (parsed.ok) {
            useProjectStore.getState().loadProjectData(parsed.data)
            useProjectStore.getState().triggerRecompile()
            break
          } else {
            setFolderNotice(parsed.error)
          }
        } catch (err) {
          console.warn("Failed to load dropped project file:", err)
          setFolderNotice("Failed to load dropped project file.")
        }
      }
    }
  }

  function disconnect() {
    stopFolderSync()
    clearFileHandles()
    setSyncMode("local")
    setActiveFilePath(null)
    setFolderNotice(null)
  }

  if (checkIframe) {
    return (
      <div className="flex flex-col gap-2">
        <Button variant="outline" size="sm" disabled className="w-full justify-start"><FolderOpen />Connect local folder</Button>
        <p className="text-xs text-fg-subtle">Open in a new tab to enable local folder sync.</p>
        <Button variant="secondary" size="sm" onClick={() => window.open(window.location.href, "_blank")} className="w-full">Open in new tab</Button>
      </div>
    )
  }

  if (syncMode === "folder") {
    return (
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2 text-xs text-fg-muted">
          <Badge tone="info">Folder</Badge>
          <span>Connected, watching for changes</span>
        </div>
        <Button variant="outline" size="sm" onClick={disconnect} className="w-full"><Unplug />Disconnect</Button>
      </div>
    )
  }

  return (
    <div
      className={cn("flex flex-col gap-2 rounded-lg border border-dashed border-line-strong p-2 transition-colors", isDragging && "border-brand bg-brand-soft")}
      onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      <input
        type="file"
        ref={folderInputRef}
        // @ts-expect-error webkitdirectory is standard in HTML5 but not typed on HTMLInputElement in all TS versions
        webkitdirectory=""
        directory=""
        multiple
        className="hidden"
        onChange={handleFolderInput}
      />
      <Button variant="outline" size="sm" onClick={connectLocalFolder} className="w-full justify-start">
        <FolderOpen className="h-3.5 w-3.5" />
        Connect local folder
      </Button>
      <p className="text-center text-xs text-fg-subtle">Or drag and drop shader files</p>
      {folderNotice && (
        <p role="status" className="text-center text-2xs text-fg-muted">
          {folderNotice}
        </p>
      )}
    </div>
  )
}
