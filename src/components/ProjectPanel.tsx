import { useState, useCallback, useRef } from "react"
import { applyShaderFileToStore, detectShaderFileTarget, useProjectStore, type ProjectData } from "@/stores/projectStore"
import { saveProject, loadProject, listProjects, deleteProject, parseProjectJson, uniqueImportName, resolveOpenedProject } from "@/db"
import { Button } from "@/components/ui/button"
import { Save, FolderOpen, Download, Upload, FilePlus, Trash2, Sparkles, HardDriveDownload, HardDriveUpload, LayoutTemplate } from "lucide-react"
import { createProjectFromShadertoy } from "@/core/shadertoyImporter"
import {
  isTauri,
  saveProjectNative,
  loadProjectNative,
  pickOpenProjectPath,
  pickSaveProjectPath,
} from "@/desktop/tauriBridge"

interface PendingSaveOverwrite {
  name: string
  clashProjectId?: string
  existingNames: string[]
}

interface PendingImportConflict {
  data: ProjectData
  fileProjectId?: string
  warnings: string[]
  existing: Array<{ name: string; projectId?: string }>
  reason: "id" | "name"
}

export function ProjectPanel() {
  const [projects, setProjects] = useState<Array<{ name: string; updatedAt: number; projectId?: string }>>([])
  const [showSaveDialog, setShowSaveDialog] = useState(false)
  const [showNewConfirmDialog, setShowNewConfirmDialog] = useState(false)
  const [projectName, setProjectName] = useState("")
  const [showLoadDialog, setShowLoadDialog] = useState(false)
  const [showShadertoyDialog, setShowShadertoyDialog] = useState(false)
  const [shadertoyCode, setShadertoyCode] = useState("")
  const [shadertoyName, setShadertoyName] = useState("Shadertoy Import")
  const [shadertoyError, setShadertoyError] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [pendingSaveOverwrite, setPendingSaveOverwrite] = useState<PendingSaveOverwrite | null>(null)
  const [pendingImportConflict, setPendingImportConflict] = useState<PendingImportConflict | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const currentProjectName = useProjectStore((s) => s.currentProjectName)
  const currentProjectId = useProjectStore((s) => s.currentProjectId)
  const setCurrentProjectName = useProjectStore((s) => s.setCurrentProjectName)
  const setCurrentProjectId = useProjectStore((s) => s.setCurrentProjectId)
  const loadProjectData = useProjectStore((s) => s.loadProjectData)
  const exportProjectData = useProjectStore((s) => s.exportProjectData)
  const resetProject = useProjectStore((s) => s.resetProject)
  const setHasUnsavedChanges = useProjectStore((s) => s.setHasUnsavedChanges)
  const triggerRecompile = useProjectStore((s) => s.triggerRecompile)

  const refreshProjects = useCallback(async () => {
    try {
      setImportError(null)
      const list = await listProjects()
      setProjects(list.sort((a, b) => b.updatedAt - a.updatedAt))
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to load saved projects")
    }
  }, [])

  const commitSave = useCallback(async (name: string, targetProjectId: string | undefined, mode: "same" | "overwrite" | "new") => {
    try {
      setImportError(null)
      const data = exportProjectData()
      data.name = name
      if (mode === "new") {
        data.projectId = crypto.randomUUID()
      } else if (mode === "overwrite") {
        // Legacy rows without projectId rely on data.projectId === undefined so upsertProject matches by name
        data.projectId = targetProjectId
      } else {
        data.projectId = targetProjectId ?? crypto.randomUUID()
      }
      await saveProject(data)
      if (!data.projectId) {
        const refreshed = await listProjects()
        const saved = refreshed.find((p) => p.name === name)
        setCurrentProjectId(saved?.projectId ?? null)
      } else {
        setCurrentProjectId(data.projectId)
      }
      setCurrentProjectName(name)
      setHasUnsavedChanges(false)
      setShowSaveDialog(false)
      setPendingSaveOverwrite(null)
      setProjectName("")
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to save project")
    }
  }, [exportProjectData, setCurrentProjectName, setCurrentProjectId, setHasUnsavedChanges])

  const handleSave = useCallback(async () => {
    try {
      setImportError(null)
      const name = (projectName || currentProjectName || "Untitled").trim() || "Untitled"
      const existing = await listProjects()
      const isSameProject = Boolean(currentProjectId && name === currentProjectName)
      if (!isSameProject) {
        const clash = existing.find((p) => p.name.toLowerCase() === name.toLowerCase() && p.projectId !== currentProjectId)
        if (clash) {
          setPendingSaveOverwrite({
            name,
            clashProjectId: clash.projectId,
            existingNames: existing.map((p) => p.name),
          })
          return
        }
      }
      await commitSave(name, isSameProject ? (currentProjectId ?? undefined) : undefined, isSameProject ? "same" : "new")
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to save project")
    }
  }, [projectName, currentProjectName, currentProjectId, commitSave])

  // Key = projectId (names are not unique); legacy rows without one are addressed by name.
  const handleLoad = useCallback(async (key: string) => {
    try {
      setImportError(null)
      const data = await loadProject(key) // validated against the same rules as imports
      if (data) {
        loadProjectData(data)
        triggerRecompile()
        setShowLoadDialog(false)
      } else {
        setImportError("Could not load that project: it is missing or invalid.")
      }
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to load project")
    }
  }, [loadProjectData, triggerRecompile])

  const handleDelete = useCallback(async (key: string) => {
    try {
      setImportError(null)
      await deleteProject(key)
      await refreshProjects()
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to delete project")
    }
  }, [refreshProjects])

  const handleExportBundle = useCallback(() => {
    const data = exportProjectData()
    const json = JSON.stringify(data, null, 2)
    const blob = new Blob([json], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${data.name || "project"}.shaderstudio`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }, [exportProjectData])

  const finalizeImportedProject = useCallback(async (data: ProjectData, warnings: string[]) => {
    try {
      setImportError(null)
      await saveProject(data)
      loadProjectData(data)
      triggerRecompile()
      setPendingImportConflict(null)
      if (warnings.length > 0) setImportError(`Imported with warnings: ${warnings.join("; ")}`)
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to save imported project")
    }
  }, [loadProjectData, triggerRecompile])

  const processProjectJSON = useCallback(async (jsonText: string) => {
    try {
      setImportError(null)
      const parsed = parseProjectJson(jsonText)
      if (!parsed.ok) {
        setImportError(parsed.error)
        return
      }
      const existing = await listProjects()
      const hasIdCollision = Boolean(parsed.fileProjectId && existing.some((p) => p.projectId === parsed.fileProjectId))
      const hasNameCollision = existing.some((p) => p.name.toLowerCase() === parsed.data.name.toLowerCase())

      if (hasIdCollision || (hasNameCollision && parsed.fileProjectId)) {
        setPendingImportConflict({
          data: parsed.data,
          fileProjectId: parsed.fileProjectId,
          warnings: parsed.warnings,
          existing,
          reason: hasIdCollision ? "id" : "name",
        })
        return
      }

      const data = resolveOpenedProject(parsed.data, parsed.fileProjectId, existing, () => false)
      await finalizeImportedProject(data, parsed.warnings)
    } catch (err: unknown) {
      setImportError(err instanceof Error ? err.message : "Failed to import project file")
    }
  }, [finalizeImportedProject])

  const handleFileChange = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return

    if (detectShaderFileTarget(file.name)) {
      try {
        setImportError(null)
        const content = await file.text()
        const store = useProjectStore.getState()
        const prevTrigger = store.recompileTrigger
        applyShaderFileToStore(file.name, content, { switchBackend: true, switchTab: true, markDirty: false })
        store.setCurrentProjectName(file.name.replace(/\.[^/.]+$/, ""))
        store.setCurrentProjectId(null)
        store.setActiveShaderPath(file.name)
        store.setHasUnsavedChanges(false)
        if (useProjectStore.getState().recompileTrigger === prevTrigger) {
          store.triggerRecompile()
        }
      } catch (err: unknown) {
        setImportError(err instanceof Error ? err.message : "Failed to read shader file")
      }
    } else {
      try {
        setImportError(null)
        const content = await file.text()
        if (content) await processProjectJSON(content)
      } catch (err: unknown) {
        setImportError(err instanceof Error ? err.message : "Failed to read project file")
      }
    }
    e.target.value = ""
  }, [processProjectJSON])

  const handleNewProject = useCallback(() => {
    const hasUnsaved = useProjectStore.getState().hasUnsavedChanges
    if (hasUnsaved) {
      setShowNewConfirmDialog(true)
    } else {
      resetProject()
      useProjectStore.getState().loadStarterScene()
      triggerRecompile()
      setHasUnsavedChanges(false)
    }
  }, [resetProject, triggerRecompile, setHasUnsavedChanges])

  const confirmNewProject = useCallback(() => {
    resetProject()
    useProjectStore.getState().loadStarterScene()
    triggerRecompile()
    setHasUnsavedChanges(false)
    setShowNewConfirmDialog(false)
  }, [resetProject, triggerRecompile, setHasUnsavedChanges])

  const handleImportShadertoy = useCallback(async () => {
    try {
      setShadertoyError(null)
      if (!shadertoyCode.trim()) {
        throw new Error("Please paste Shadertoy GLSL code.")
      }
      const data = createProjectFromShadertoy(shadertoyCode, shadertoyName || "Shadertoy Import")
      data.projectId = crypto.randomUUID()
      data.name = uniqueImportName(data.name, (await listProjects()).map((p) => p.name))
      loadProjectData(data)
      triggerRecompile()
      setCurrentProjectName(data.name)
      setHasUnsavedChanges(true)
      setShowShadertoyDialog(false)
      setShadertoyCode("")
    } catch (err: any) {
      setShadertoyError(err.message || "Failed to import Shadertoy shader")
    }
  }, [shadertoyCode, shadertoyName, loadProjectData, triggerRecompile, setCurrentProjectName, setHasUnsavedChanges])

  const handleNativeSave = useCallback(async () => {
    try {
      setImportError(null)
      const data = exportProjectData()
      let fileName = `${data.name || "project"}.shaderstudio`
      if (isTauri()) {
        const picked = await pickSaveProjectPath(fileName)
        if (!picked) return
        fileName = picked
      }
      const json = JSON.stringify(data, null, 2)
      await saveProjectNative(fileName, json)
      setHasUnsavedChanges(false)
    } catch (err: any) {
      setImportError(err.message || "Failed to save native project")
    }
  }, [exportProjectData, setHasUnsavedChanges])

  const handleNativeLoad = useCallback(async () => {
    try {
      setImportError(null)
      let targetPath: string | undefined = undefined
      if (isTauri()) {
        const picked = await pickOpenProjectPath()
        if (!picked) return
        targetPath = picked
      }
      const [, content] = await loadProjectNative(targetPath)
      if (content) {
        await processProjectJSON(content)
      }
    } catch (err: any) {
      setImportError(err.message || "Failed to load native project")
    }
  }, [processProjectJSON])

  return (
    <div className="flex flex-col gap-2">
      <input
        type="file"
        ref={fileInputRef}
        accept=".json,.shaderstudio,.wgsl,.glsl,.frag,.vert,.txt"
        className="hidden"
        onChange={handleFileChange}
      />

      <Button
        variant="secondary"
        size="sm"
        onClick={() => window.dispatchEvent(new CustomEvent("openStartupModal"))}
        className="w-full text-xs h-7 gap-1.5 justify-center font-medium"
      >
        <LayoutTemplate className="h-3.5 w-3.5 text-brand" />
        <span>Welcome & Templates...</span>
      </Button>

      <div className="grid grid-cols-3 gap-1.5">
        <Button
          variant="outline"
          size="sm"
          onClick={handleNewProject}
          title="New Project"
          className="text-xs h-7 px-1.5 gap-1 min-w-0"
        >
          <FilePlus className="h-3 w-3 shrink-0" />
          <span className="truncate">New</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowSaveDialog(true)}
          title="Save Project to DB"
          className="text-xs h-7 px-1.5 gap-1 min-w-0"
        >
          <Save className="h-3 w-3 shrink-0" />
          <span className="truncate">Save</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
          title="Open shader (.wgsl, .glsl) or project (.shaderstudio) file"
          className="text-xs h-7 px-1.5 gap-1 min-w-0"
        >
          <FolderOpen className="h-3 w-3 shrink-0" />
          <span className="truncate">Open</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => { refreshProjects(); setShowLoadDialog(true) }}
          title="Library of saved projects"
          className="text-xs h-7 px-1.5 gap-1 min-w-0"
        >
          <Upload className="h-3 w-3 shrink-0" />
          <span className="truncate">Library</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowShadertoyDialog(true)}
          title="Import Shadertoy shader"
          className="text-xs h-7 px-1.5 gap-1 min-w-0 text-brand-text hover:text-brand-text"
        >
          <Sparkles className="h-3 w-3 shrink-0" />
          <span className="truncate">Shadertoy</span>
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={handleExportBundle}
          title="Export as .shaderstudio bundle"
          className="text-xs h-7 px-1.5 gap-1 min-w-0"
        >
          <Download className="h-3 w-3 shrink-0" />
          <span className="truncate">Export</span>
        </Button>
      </div>

      {isTauri() && (
        <div className="grid grid-cols-2 gap-1 pt-1 border-t border-line">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleNativeSave}
            title="Save to native .shaderstudio file"
            className="text-xs h-7 px-1.5 gap-1 min-w-0"
          >
            <HardDriveDownload className="h-3 w-3 shrink-0" />
            <span className="truncate">Native Save</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleNativeLoad}
            title="Load from native .shaderstudio file"
            className="text-xs h-7 px-1.5 gap-1 min-w-0"
          >
            <HardDriveUpload className="h-3 w-3 shrink-0" />
            <span className="truncate">Native Open</span>
          </Button>
        </div>
      )}

      {importError && (
        <div role="alert" className="flex items-start justify-between gap-2 text-2xs text-danger bg-danger-soft p-1.5 rounded border border-destructive/20">
          <span className="min-w-0 break-words">{importError}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setImportError(null)}
            className="shrink-0 text-danger/80 hover:text-danger"
          >
            ✕
          </button>
        </div>
      )}

      {pendingImportConflict && (
        <div role="dialog" aria-label="Import conflict confirmation" className="flex flex-col gap-2 p-2 bg-canvas rounded border border-line">
          <p className="text-xs text-fg">
            {pendingImportConflict.reason === "id"
              ? `Project "${pendingImportConflict.data.name}" already exists in your library. Overwrite the existing project or import as a copy?`
              : `A different project named "${pendingImportConflict.data.name}" already exists. Overwrite it, or import as a renamed copy?`}
          </p>
          <div className="flex flex-wrap gap-1">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                const existingMatch = pendingImportConflict.existing.find(
                  (p) => p.name.toLowerCase() === pendingImportConflict.data.name.toLowerCase()
                )
                const resolved =
                  pendingImportConflict.reason === "id"
                    ? resolveOpenedProject(
                        pendingImportConflict.data,
                        pendingImportConflict.fileProjectId,
                        pendingImportConflict.existing,
                        () => true
                      )
                    : {
                        ...pendingImportConflict.data,
                        projectId: existingMatch?.projectId ?? pendingImportConflict.data.projectId,
                      }
                void finalizeImportedProject(resolved, pendingImportConflict.warnings)
              }}
              className="flex-1 text-xs"
            >
              Overwrite Existing
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                const copyData: ProjectData = {
                  ...pendingImportConflict.data,
                  projectId: crypto.randomUUID(),
                  name: uniqueImportName(
                    pendingImportConflict.data.name,
                    pendingImportConflict.existing.map((p) => p.name)
                  ),
                }
                void finalizeImportedProject(copyData, pendingImportConflict.warnings)
              }}
              className="flex-1 text-xs"
            >
              Import as Copy
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setPendingImportConflict(null)} className="text-xs">
              Cancel
            </Button>
          </div>
        </div>
      )}

      {showNewConfirmDialog && (
        <div className="flex flex-col gap-2 p-2 bg-canvas rounded border border-line">
          <p className="text-xs text-fg">Start a new project? Any unsaved changes will be cleared.</p>
          <div className="flex gap-1.5">
            <Button variant="secondary" size="sm" onClick={confirmNewProject} className="flex-1 text-xs">
              Start New
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setShowNewConfirmDialog(false)} className="flex-1 text-xs">
              Cancel
            </Button>
          </div>
        </div>
      )}

      {showSaveDialog && (
        <div className="flex flex-col gap-2 p-2 bg-canvas rounded border border-line">
          <input
            type="text"
            placeholder="Project name"
            value={projectName}
            onChange={(e) => {
              setProjectName(e.target.value)
              setPendingSaveOverwrite(null)
            }}
            className="text-xs border border-line rounded px-2 py-1 bg-canvas"
          />
          {pendingSaveOverwrite ? (
            <div role="dialog" aria-label="Overwrite confirmation" className="flex flex-col gap-1.5 pt-1 border-t border-line">
              <p className="text-2xs text-fg">
                A project named "{pendingSaveOverwrite.name}" already exists. Overwrite it or save as a new copy?
              </p>
              <div className="flex flex-wrap gap-1">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void commitSave(pendingSaveOverwrite.name, pendingSaveOverwrite.clashProjectId, "overwrite")}
                  className="flex-1 text-xs"
                >
                  Overwrite
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void commitSave(
                      uniqueImportName(pendingSaveOverwrite.name, pendingSaveOverwrite.existingNames),
                      undefined,
                      "new"
                    )
                  }
                  className="flex-1 text-xs"
                >
                  Save as Copy
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setPendingSaveOverwrite(null)} className="text-xs">
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-1">
              <Button variant="secondary" size="sm" onClick={handleSave} className="flex-1 text-xs">Save</Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShowSaveDialog(false)
                  setPendingSaveOverwrite(null)
                }}
                className="flex-1 text-xs"
              >
                Cancel
              </Button>
            </div>
          )}
        </div>
      )}

      {showLoadDialog && (
        <div className="flex flex-col gap-2 p-2 bg-canvas rounded border border-line max-h-48 overflow-auto">
          {projects.length === 0 && <span className="text-xs text-fg-muted">No saved projects</span>}
          {projects.map((p) => (
            <div key={p.projectId ?? p.name} className="flex items-center gap-2">
              <button
                onClick={() => handleLoad(p.projectId ?? p.name)}
                className="flex-1 text-xs text-left hover:text-brand-text truncate"
              >
                {p.name}
              </button>
              <button
                onClick={() => handleDelete(p.projectId ?? p.name)}
                className="text-xs text-fg-muted hover:text-danger p-1"
                title="Delete project"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          ))}
          <Button variant="ghost" size="sm" onClick={() => setShowLoadDialog(false)} className="text-xs mt-1">Cancel</Button>
        </div>
      )}

      {showShadertoyDialog && (
        <div className="flex flex-col gap-2 p-2 bg-canvas rounded border border-line">
          <div className="text-xs font-semibold text-fg flex items-center justify-between">
            <span className="flex items-center gap-1">
              <Sparkles className="h-3 w-3 text-brand-text" />
              Import from Shadertoy
            </span>
            <span className="text-2xs text-fg-muted font-mono">mainImage(...)</span>
          </div>
          <input
            type="text"
            placeholder="Project name"
            value={shadertoyName}
            onChange={(e) => setShadertoyName(e.target.value)}
            className="text-xs border border-line rounded px-2 py-1 bg-canvas"
          />
          <textarea
            placeholder="Paste Shadertoy GLSL code here (void mainImage...)"
            value={shadertoyCode}
            onChange={(e) => setShadertoyCode(e.target.value)}
            rows={5}
            className="text-xs border border-line rounded px-2 py-1 bg-canvas font-mono resize-none"
          />
          {shadertoyError && (
            <div className="text-2xs text-danger bg-danger-soft p-1 rounded">
              {shadertoyError}
            </div>
          )}
          <div className="flex gap-1">
            <Button variant="secondary" size="sm" onClick={handleImportShadertoy} className="flex-1 text-xs">Import Shader</Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setShowShadertoyDialog(false)
                setShadertoyError(null)
                setShadertoyCode("")
              }}
              className="flex-1 text-xs"
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
