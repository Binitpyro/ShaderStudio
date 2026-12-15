import { useState, useRef, useEffect, useCallback } from "react"
import { useDialogA11y } from "@/lib/useDialogA11y"
import { useProjectStore } from "@/stores/projectStore"
import { SHADER_TEMPLATES, TEMPLATE_CATEGORY_NAMES, applyTemplate, type ShaderTemplate } from "@/core/templates"
import { Button, IconButton } from "@/components/ui"
import { X, FileCode2, LayoutTemplate, ArrowLeft, Layers, Sparkles, Check } from "lucide-react"

export const STARTUP_STORAGE_KEY = "shaderstudio:hide_startup_modal"

interface StartupModalProps {
  isOpen: boolean
  onClose: () => void
}

const geometryLabel = (g: string) => g.replace("_", " ").replace(/^./, (c) => c.toUpperCase())

export function StartupModal({ isOpen, onClose }: StartupModalProps) {
  const modalRef = useRef<HTMLDivElement>(null)
  const applyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const stableOnClose = useCallback(() => onCloseRef.current(), [])
  const [view, setView] = useState<"welcome" | "templates">("welcome")
  const [selectedCategory, setSelectedCategory] = useState<string>("All")
  const [loadedId, setLoadedId] = useState<string | null>(null)
  const [dontShowAgain, setDontShowAgain] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STARTUP_STORAGE_KEY) === "true"
    } catch {
      return false
    }
  })

  useDialogA11y(modalRef, isOpen, stableOnClose)

  useEffect(() => {
    if (isOpen) {
      setView("welcome")
      setLoadedId(null)
      try {
        setDontShowAgain(localStorage.getItem(STARTUP_STORAGE_KEY) === "true")
      } catch {
        setDontShowAgain(false)
      }
    }
    return () => {
      if (applyTimerRef.current !== null) {
        clearTimeout(applyTimerRef.current)
        applyTimerRef.current = null
      }
    }
  }, [isOpen])

  const savePreference = (hide: boolean) => {
    try {
      if (hide) {
        localStorage.setItem(STARTUP_STORAGE_KEY, "true")
      } else {
        localStorage.removeItem(STARTUP_STORAGE_KEY)
      }
    } catch {
      // ignore local storage errors
    }
  }

  const handleOpenEmpty = () => {
    savePreference(dontShowAgain)
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("shaderstudio:disarm-audio-autoplay"))
    }
    const store = useProjectStore.getState()
    store.resetProject()
    store.triggerRecompile()
    // Explicitly ensure any active audio engine instance is paused
    import("@/audio/audioEngine")
      .then(({ audioEngine }) => {
        audioEngine.pause()
        useProjectStore.getState().setIsAudioPlaying(false)
      })
      .catch(() => {})
    onClose()
  }

  const handleApplyTemplate = (template: ShaderTemplate) => {
    savePreference(dontShowAgain)
    setLoadedId(template.id)
    applyTemplate(template)
    if (applyTimerRef.current !== null) {
      clearTimeout(applyTimerRef.current)
    }
    applyTimerRef.current = setTimeout(() => {
      applyTimerRef.current = null
      onCloseRef.current()
    }, 300)
  }

  if (!isOpen) return null

  const extraCategories = [...new Set(SHADER_TEMPLATES.map((t) => t.category))].filter(
    (c) => !(TEMPLATE_CATEGORY_NAMES as readonly string[]).includes(c)
  )
  const categories = ["All", ...TEMPLATE_CATEGORY_NAMES, ...extraCategories]
  const filteredTemplates = selectedCategory === "All"
    ? SHADER_TEMPLATES
    : SHADER_TEMPLATES.filter((t) => t.category === selectedCategory)

  return (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="startup-modal-title"
        className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl text-fg focus:outline-none"
      >
        {/* Header */}
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-5">
          <div className="flex items-center gap-2">
            {view === "templates" ? (
              <button
                type="button"
                onClick={() => setView("welcome")}
                className="flex items-center gap-1.5 text-xs text-fg-muted hover:text-fg font-medium"
              >
                <ArrowLeft className="size-4" />
                <span>Back</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <div className="flex size-7 items-center justify-center rounded-lg bg-brand-soft text-brand">
                  <Sparkles className="size-4" />
                </div>
                <div>
                  <h2 id="startup-modal-title" className="text-sm font-semibold text-fg">
                    Welcome to ShaderStudio
                  </h2>
                </div>
              </div>
            )}
          </div>
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </div>

        {/* Content */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {view === "welcome" ? (
            <div className="flex flex-col gap-6 py-2">
              <div className="text-center">
                <p className="text-xs text-fg-muted">
                  Create, iterate, and inspect real-time shaders with instant GPU compilation, node graphs, and AI assistance.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {/* Option 1: Open Empty */}
                <div
                  onClick={handleOpenEmpty}
                  className="group flex cursor-pointer flex-col justify-between rounded-xl border border-line bg-raised p-5 text-left transition-all hover:border-brand/60 hover:bg-hover hover:shadow-lg"
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex size-10 items-center justify-center rounded-lg bg-canvas text-brand group-hover:scale-105 transition-transform">
                      <FileCode2 className="size-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-fg">Open Empty</h3>
                      <p className="mt-1 text-xs text-fg-muted leading-relaxed">
                        Start with a completely blank shader and canvas. Clean slate ready for manual coding or AI Copilot.
                      </p>
                    </div>
                  </div>
                  <div className="mt-5">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="w-full justify-center group-hover:bg-brand group-hover:text-white"
                      onClick={(e) => {
                        e.stopPropagation()
                        handleOpenEmpty()
                      }}
                    >
                      Start Empty Project
                    </Button>
                  </div>
                </div>

                {/* Option 2: Open Template */}
                <div
                  onClick={() => setView("templates")}
                  className="group flex cursor-pointer flex-col justify-between rounded-xl border border-line bg-raised p-5 text-left transition-all hover:border-brand/60 hover:bg-hover hover:shadow-lg"
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex size-10 items-center justify-center rounded-lg bg-canvas text-brand group-hover:scale-105 transition-transform">
                      <LayoutTemplate className="size-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-fg">Open Template</h3>
                      <p className="mt-1 text-xs text-fg-muted leading-relaxed">
                        Explore curated shaders: raymarching SDFs, atmospheric clouds, glowing sci-fi shields, and PBR surfaces.
                      </p>
                    </div>
                  </div>
                  <div className="mt-5">
                    <Button
                      variant="primary"
                      size="sm"
                      className="w-full justify-center"
                      onClick={(e) => {
                        e.stopPropagation()
                        setView("templates")
                      }}
                    >
                      Browse Templates
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 id="startup-modal-title" className="text-sm font-semibold text-fg">Shader Templates</h3>
                  <p className="text-xs text-fg-muted">Choose a template to load into the workspace</p>
                </div>
              </div>

              {/* Category Pills */}
              <div role="group" aria-label="Template category" className="flex flex-wrap gap-1">
                {categories.map((cat) => (
                  <Button
                    key={cat}
                    size="sm"
                    variant={selectedCategory === cat ? "secondary" : "ghost"}
                    aria-pressed={selectedCategory === cat}
                    onClick={() => setSelectedCategory(cat)}
                    className={selectedCategory === cat ? "text-fg font-medium" : "text-fg-muted"}
                  >
                    {cat}
                  </Button>
                ))}
              </div>

              {/* Template Grid */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {filteredTemplates.map((template) => (
                  <div
                    key={template.id}
                    className="flex flex-col justify-between rounded-lg border border-line bg-raised p-3.5 transition-colors hover:border-brand/40 hover:bg-hover"
                  >
                    <div>
                      <h4 className="text-xs font-semibold text-fg truncate">{template.name}</h4>
                      <p className="mt-1 line-clamp-2 text-2xs text-fg-muted leading-relaxed">
                        {template.description}
                      </p>
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2 border-t border-line/50 pt-2.5">
                      <span className="flex items-center gap-1 text-3xs text-fg-subtle">
                        <Layers className="size-3" />
                        {geometryLabel(template.geometry)} · {Object.keys(template.uniforms).length} uniforms
                      </span>
                      <Button
                        size="sm"
                        variant={loadedId === template.id ? "primary" : "secondary"}
                        onClick={() => handleApplyTemplate(template)}
                        className="h-6 text-2xs px-2"
                      >
                        {loadedId === template.id ? (
                          <>
                            <Check className="size-3 mr-1" /> Loaded
                          </>
                        ) : (
                          "Use Template"
                        )}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex h-12 shrink-0 items-center justify-between border-t border-line bg-raised/50 px-5">
          <label className="flex items-center gap-2 cursor-pointer text-xs text-fg-muted hover:text-fg select-none">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={(e) => {
                setDontShowAgain(e.target.checked)
                savePreference(e.target.checked)
              }}
              className="size-3.5 rounded border-line text-brand focus:ring-brand"
            />
            <span>Don't show on startup</span>
          </label>
          <Button size="sm" variant="ghost" onClick={onClose}>
            Dismiss
          </Button>
        </div>
      </div>
    </div>
  )
}
