import { useEffect, useRef, useState } from "react"
import { useProjectStore } from "@/stores/projectStore"
import { useLayoutStore } from "@/stores/layoutStore"
import { listProjects, loadProject } from "@/db"
import { SHADER_TEMPLATES, applyTemplate } from "@/core/templates"
import { useDialogA11y } from "@/lib/useDialogA11y"
import { Button, IconButton, Kbd } from "@/components/ui"
import { FilePlus2, FolderOpen, Sparkles, X } from "lucide-react"

export const WELCOME_SEEN_KEY = "shaderstudio.welcomeSeen"

const SHORTCUTS: Array<[string[], string]> = [
  [["Ctrl", "Z"], "Undo"],
  [["Ctrl", "Shift", "Z"], "Redo"],
  [["Space"], "Play / pause"],
  [["Ctrl", "B"], "Toggle sidebar"],
  [["Ctrl", "I"], "Toggle inspector"],
  [["Ctrl", "J"], "Toggle console"],
]

/** Show on first launch only, and never over a share link (the shared project is what they came for). */
export function shouldShowWelcome(storage: Pick<Storage, "getItem">, hash: string): boolean {
  if (hash.startsWith("#s=")) return false
  try {
    return storage.getItem(WELCOME_SEEN_KEY) === null
  } catch {
    return false
  }
}

/** First-run welcome: recent projects, a blank start, featured templates and the key shortcuts. */
export function WelcomeScreen() {
  const [open, setOpen] = useState(() => typeof window !== "undefined" && shouldShowWelcome(window.localStorage, window.location.hash))
  const [recent, setRecent] = useState<Array<{ name: string; updatedAt: number; projectId?: string }>>([])
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    listProjects()
      .then((list) => setRecent(list.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4)))
      .catch(() => {})
  }, [open])

  const close = () => {
    try {
      window.localStorage.setItem(WELCOME_SEEN_KEY, "1")
    } catch {
      /* private mode: it just shows again next launch */
    }
    setOpen(false)
  }
  useDialogA11y(dialogRef, open, close)

  if (!open) return null

  const startBlank = () => {
    useProjectStore.getState().resetProject()
    close()
  }
  const openRecent = async (key: string) => {
    const data = await loadProject(key)
    if (data) useProjectStore.getState().loadProjectData(data)
    close()
  }
  const openFile = () => {
    useLayoutStore.getState().openActivityTab("project")
    close()
  }

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 outline-none"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-overlay shadow-lg">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
          <h2 id="welcome-title" className="text-sm font-medium text-fg">
            Welcome to ShaderStudio
          </h2>
          <IconButton label="Close" onClick={close}>
            <X />
          </IconButton>
        </div>

        <div className="grid min-h-0 flex-1 gap-6 overflow-y-auto p-5 md:grid-cols-[1fr_14rem]">
          <section aria-labelledby="welcome-templates">
            <h3 id="welcome-templates" className="mb-2 text-xs font-medium text-fg-muted">
              Start from a template
            </h3>
            <div className="grid gap-2 sm:grid-cols-2">
              {SHADER_TEMPLATES.slice(0, 6).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    applyTemplate(t)
                    close()
                  }}
                  className="rounded-lg border border-line bg-panel p-3 text-left transition-colors hover:border-brand hover:bg-active focus-visible:outline-2 focus-visible:outline-brand"
                >
                  <span className="block text-sm text-fg">{t.name}</span>
                  <span className="mt-0.5 line-clamp-2 block text-xs text-fg-muted">{t.description}</span>
                </button>
              ))}
            </div>
          </section>

          <div className="flex flex-col gap-6">
            <section aria-label="Start" className="flex flex-col gap-2">
              <Button variant="primary" size="sm" onClick={close} className="justify-start gap-2">
                <Sparkles className="h-3.5 w-3.5" /> Explore the example scene
              </Button>
              <Button variant="secondary" size="sm" onClick={startBlank} className="justify-start gap-2">
                <FilePlus2 className="h-3.5 w-3.5" /> New blank project
              </Button>
              <Button variant="ghost" size="sm" onClick={openFile} className="justify-start gap-2">
                <FolderOpen className="h-3.5 w-3.5" /> Open a project file…
              </Button>
            </section>

            {recent.length > 0 && (
              <section aria-labelledby="welcome-recent">
                <h3 id="welcome-recent" className="mb-2 text-xs font-medium text-fg-muted">
                  Recent
                </h3>
                <ul className="flex flex-col gap-1">
                  {recent.map((p) => (
                    <li key={p.projectId ?? p.name}>
                      <button
                        type="button"
                        onClick={() => openRecent(p.projectId ?? p.name)}
                        className="w-full truncate rounded px-2 py-1 text-left text-sm text-fg hover:bg-active"
                      >
                        {p.name}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section aria-labelledby="welcome-keys">
              <h3 id="welcome-keys" className="mb-2 text-xs font-medium text-fg-muted">
                Shortcuts
              </h3>
              <dl className="flex flex-col gap-1.5 text-xs">
                {SHORTCUTS.map(([keys, label]) => (
                  <div key={label} className="flex items-center justify-between gap-2">
                    <dt className="text-fg-muted">{label}</dt>
                    <dd className="flex gap-0.5">
                      {keys.map((k) => (
                        <Kbd key={k}>{k}</Kbd>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}
