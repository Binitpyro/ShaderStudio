import { useEffect, useRef, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import { parseKeychainMarker } from "@/desktop/tauriBridge"
import { PROVIDER_MODEL_SUGGESTIONS, useAISettingsStore } from "@/core/ai/aiSettingsStore"
import { useCopilotSessionStore } from "@/stores/copilotSessionStore"
import { useProjectStore } from "@/stores/projectStore"
import { useLayoutStore } from "@/stores/layoutStore"
import type { AIConversationTurn, AIProvider, AIToolCall, AIToolExecutionResult } from "@/core/ai/types"
import { Badge, Button, Input, Label, Select, Switch, Textarea } from "@/components/ui"
import {
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Settings2,
  Sparkles,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  Terminal,
  Clock,
  Activity,
  Square,
  Trash2,
  RotateCcw,
  Wrench,
  History,
  ShieldAlert,
} from "lucide-react"
import { TipIconButton } from "@/components/layout/ShortcutTip"
import { getModelCapabilities, safeFetch } from "@/core/ai/providers"
import { SidebarFrame } from "./SidebarFrame"
import { ModelGuideModal } from "./ModelGuideModal"

const PRESET_PROMPTS = [
  { label: "Iridescent bubble", prompt: "An iridescent soap bubble with rainbow Fresnel rim lighting and subtle wave distortion" },
  { label: "Liquid gold", prompt: "Liquid molten gold with metallic sheen, reflective ripples and animated specular highlights" },
  { label: "Neon shield", prompt: "A glowing cyberpunk hexagonal forcefield with pulsating energy waves and edge bloom" },
  { label: "Cosmic nebula", prompt: "A deep space volumetric nebula with swirling purple and cyan dust clouds and twinkling stars" },
  { label: "Retro CRT", prompt: "A retro 80s arcade monitor effect with scanlines, chromatic aberration and subtle barrel curvature" },
]

const PROVIDERS: { value: AIProvider; label: string }[] = [
  { value: "gemini", label: "Google Gemini (cloud)" },
  { value: "anthropic", label: "Anthropic Claude (cloud)" },
  { value: "openai", label: "OpenAI (cloud)" },
  { value: "ollama", label: "Ollama (local)" },
  { value: "lmstudio", label: "LM Studio (local)" },
  { value: "custom", label: "Custom OpenAI-compatible endpoint" },
]

const KEYCHAIN_SAVED_PLACEHOLDER = "Saved in OS keychain. Type to replace."
const KEY_PLACEHOLDER = { gemini: "AIzaSy...", anthropic: "sk-ant-...", openai: "sk-..." } as const
const ENDPOINT_PLACEHOLDER = { ollama: "http://localhost:11434", lmstudio: "http://localhost:1234", custom: "http://localhost:8080/v1" } as const
const MODEL_PLACEHOLDER: Record<AIProvider, string> = {
  gemini: "gemini-2.5-flash",
  anthropic: "claude-3-7-sonnet-20250219",
  openai: "gpt-4o",
  ollama: "qwen2.5-coder:7b",
  lmstudio: "local-model",
  custom: "model-name",
}

type KeyProvider = keyof typeof KEY_PLACEHOLDER
type EndpointProvider = keyof typeof ENDPOINT_PLACEHOLDER

function summarizeToolArgs(args: unknown): string {
  if (!args || typeof args !== "object") return ""
  const entries = Object.entries(args as Record<string, unknown>)
  if (entries.length === 0) return ""
  const parts = entries.slice(0, 3).map(([k, v]) => {
    if (typeof v === "string") {
      const compact = v.replace(/\s+/g, " ").trim()
      return `${k}: ${compact.length > 24 ? compact.slice(0, 21) + "..." : compact}`
    }
    if (Array.isArray(v)) return `${k}: [${v.length}]`
    if (v && typeof v === "object") return `${k}: {...}`
    return `${k}: ${String(v)}`
  })
  return parts.join(", ") + (entries.length > 3 ? ", ..." : "")
}

function getToolResultTone(status?: AIToolExecutionResult["status"]): "success" | "danger" | "warning" | "info" {
  if (status === "success") return "success"
  if (status === "error") return "danger"
  if (status === "denied" || status === "reverted") return "warning"
  return "info"
}

/** The one Copilot surface (sidebar tab). Session state lives in copilotSessionStore so runs survive tab switches. */
export function AICopilotSidebar() {
  const activeBackend = useProjectStore((state) => state.activeBackend)
  const focusNonce = useLayoutStore((s) => s.copilotFocusNonce)
  const ai = useAISettingsStore(
    useShallow((s) => ({
      activeProvider: s.activeProvider,
      apiKeys: s.apiKeys,
      endpoints: s.endpoints,
      models: s.models,
      maxAutoFixRetries: s.maxAutoFixRetries,
      visualCritique: s.visualCritique,
      rememberKeys: s.rememberKeys,
      keysMigrationNotice: s.keysMigrationNotice,
      dismissKeysMigrationNotice: s.dismissKeysMigrationNotice,
      setRememberKeys: s.setRememberKeys,
      setActiveProvider: s.setActiveProvider,
      setApiKey: s.setApiKey,
      setEndpoint: s.setEndpoint,
      setModel: s.setModel,
      setMaxAutoFixRetries: s.setMaxAutoFixRetries,
      setVisualCritique: s.setVisualCritique,
    })),
  )
  const {
    prompt,
    setPrompt,
    isRunning,
    currentSession,
    turns,
    pendingApproval,
    streamingContentByTurn,
    savedThreads,
    run: handleGenerate,
    abort,
    clearSession,
    revertCheckpoint,
    resolveApproval,
    loadThread,
    refreshThreads,
    deleteThread,
  } = useCopilotSessionStore(
    useShallow((s) => ({
      prompt: s.prompt,
      setPrompt: s.setPrompt,
      isRunning: s.isRunning,
      currentSession: s.currentSession,
      turns: s.turns ?? [],
      pendingApproval: s.pendingApproval ?? null,
      streamingContentByTurn: s.streamingContentByTurn ?? {},
      savedThreads: s.savedThreads ?? [],
      run: s.run,
      abort: s.abort,
      clearSession: s.clearSession,
      revertCheckpoint: s.revertCheckpoint,
      resolveApproval: s.resolveApproval,
      loadThread: s.loadThread,
      refreshThreads: s.refreshThreads,
      deleteThread: s.deleteThread,
    })),
  )
  const [panels, setPanels] = useState<{
    settings: boolean
    guide: boolean
    showTranscript: boolean
    showHistory: boolean
    copiedTranscript: boolean
    elapsed: number
    expandedTools: Record<string, boolean>
  }>({
    settings: false,
    guide: false,
    showTranscript: true,
    showHistory: false,
    copiedTranscript: false,
    elapsed: 0,
    expandedTools: {},
  })
  const [testStatus, setTestStatus] = useState<string | null>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!isRunning) return
    const start = performance.now()
    setPanels((p) => ({ ...p, elapsed: 0 }))
    const interval = setInterval(() => {
      setPanels((p) => ({ ...p, elapsed: Math.floor((performance.now() - start) / 100) / 10 }))
    }, 100)
    return () => clearInterval(interval)
  }, [isRunning])

  const handleCopyTranscript = () => {
    if (!currentSession) return
    const backendLabel = (currentSession.backend || activeBackend).toUpperCase()
    const lines: string[] = [
      `# ShaderStudio Copilot Activity Transcript`,
      `Session ID: ${currentSession.id}`,
      `Backend: ${backendLabel} | Provider: ${currentSession.provider || ai.activeProvider} (${currentSession.model || "default"})`,
      `Prompt: ${currentSession.userPrompt || ""}`,
      `Status: ${currentSession.status}`,
      `--------------------------------------------------`,
    ]
    currentSession.transcript?.forEach((t) => {
      const time = new Date(t.timestamp).toLocaleTimeString()
      lines.push(`\n[${time}] [${t.type.toUpperCase()}] ${t.title}`)
      if (t.details) lines.push(`Details: ${t.details}`)
      if (t.codeSnippet) lines.push(`Code:\n${t.codeSnippet}`)
      if (t.errorMessages && t.errorMessages.length > 0) {
        lines.push(`Errors:\n${t.errorMessages.join("\n")}`)
      }
    })
    const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined
    if (clip && typeof clip.writeText === "function") {
      Promise.resolve(clip.writeText(lines.join("\n")))
        .then(() => {
          setPanels((p) => ({ ...p, copiedTranscript: true }))
          setTimeout(() => setPanels((p) => ({ ...p, copiedTranscript: false })), 2000)
        })
        .catch(() => {
          // Ignore clipboard write errors in restricted contexts
        })
    }
  }

  const showSettings = panels.settings
  const showGuide = panels.guide
  const showTranscript = panels.showTranscript
  const showHistory = panels.showHistory
  const copiedTranscript = panels.copiedTranscript
  const elapsed = panels.elapsed

  // The top-bar Copilot button bumps the nonce: focus the prompt whenever it changes.
  useEffect(() => {
    if (focusNonce > 0) promptRef.current?.focus()
  }, [focusNonce])

  const handleTestConnection = async () => {
    setTestStatus("Testing...")
    try {
      const provider = ai.activeProvider
      if (provider === "ollama") {
        const res = await safeFetch(`${ai.endpoints.ollama.replace(/\/+$/, "")}/api/tags`, { method: "GET" })
        if (res.ok) {
          const data = await res.json()
          setTestStatus(`Ollama online (${data.models?.length || 0} local models available)`)
        } else setTestStatus(`Ollama responded with status ${res.status}`)
      } else if (provider === "lmstudio") {
        const res = await safeFetch(`${ai.endpoints.lmstudio.replace(/\/+$/, "")}/v1/models`, { method: "GET" })
        setTestStatus(res.ok ? "LM Studio local server connected" : `LM Studio returned status ${res.status}`)
      } else if (provider === "custom") {
        let rawUrl = (ai.endpoints.custom || "").trim()
        if (!rawUrl) {
          setTestStatus("Please enter an endpoint URL first")
          return
        }
        if (!/^https?:\/\//i.test(rawUrl)) {
          rawUrl = /^(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)/i.test(rawUrl)
            ? `http://${rawUrl}`
            : `https://${rawUrl}`
        }
        let testUrl = rawUrl.replace(/\/+$/, "")
        if (testUrl.endsWith("/chat/completions")) {
          testUrl = testUrl.replace(/\/chat\/completions$/, "/models")
        } else if (!testUrl.endsWith("/models")) {
          testUrl = testUrl.endsWith("/v1") ? `${testUrl}/models` : `${testUrl}/v1/models`
        }

        const headers: Record<string, string> = {}
        if (ai.apiKeys.custom) headers["Authorization"] = `Bearer ${ai.apiKeys.custom}`
        if (testUrl.includes("openrouter.ai")) {
          headers["HTTP-Referer"] = "https://shaderstudio.dev"
          headers["X-Title"] = "ShaderStudio"
        }

        const res = await safeFetch(testUrl, { method: "GET", headers })
        if (res.ok) {
          const data = await res.json().catch(() => null)
          const count = Array.isArray(data?.data) ? data.data.length : null
          setTestStatus(`Connected (${count !== null ? `${count} models available` : "200 OK"})`)
        } else if (res.status === 401 || res.status === 403) {
          setTestStatus(`Authentication failed (${res.status}): please verify your API key`)
        } else if (res.status === 404) {
          setTestStatus(`Endpoint reachable (404 on /models; ready for chat generation)`)
        } else {
          setTestStatus(`Endpoint returned status ${res.status}`)
        }
      } else {
        setTestStatus("Provider configured")
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.toLowerCase().includes("failed to fetch")) {
        const isLocal = ai.endpoints.custom?.includes("localhost") || ai.endpoints.custom?.includes("127.0.0.1")
        if (isLocal) {
          setTestStatus(`Connection failed: server not reachable at ${ai.endpoints.custom}. Verify it is running and CORS is enabled.`)
        } else {
          setTestStatus(`Connection failed: cannot reach endpoint (network error or CORS blocked).`)
        }
      } else {
        setTestStatus(`Connection failed: ${msg}`)
      }
    }
  }

  const provider = ai.activeProvider
  const isKeyProvider = provider === "gemini" || provider === "anthropic" || provider === "openai"
  const isEndpointProvider = provider === "ollama" || provider === "lmstudio" || provider === "custom"
  const activeModel = ai.models?.[provider] || MODEL_PLACEHOLDER[provider]
  const modelSuggestions = PROVIDER_MODEL_SUGGESTIONS[provider] ?? []
  const modelCaps =
    typeof getModelCapabilities === "function"
      ? getModelCapabilities(provider, activeModel)
      : { supportsTools: true, supportsVision: true, contextWindowHint: 32000 }

  const displayTurns: AIConversationTurn[] = turns.length > 0 ? turns : (currentSession?.turns ?? [])
  const steps = currentSession?.steps ?? []
  const transcript = currentSession?.transcript ?? []

  return (
    <SidebarFrame
      title="Copilot"
      className="flex flex-col gap-4 p-3"
      actions={
        <div className="flex items-center gap-0.5">
          <TipIconButton
            label="Conversation history"
            aria-pressed={showHistory}
            onClick={() => {
              const next = !showHistory
              setPanels((p) => ({ ...p, showHistory: next }))
              if (next) void refreshThreads()
            }}
            className={showHistory ? "bg-active text-fg" : undefined}
          >
            <History />
          </TipIconButton>
          <TipIconButton
            label="Model setup & guide"
            aria-pressed={showGuide}
            onClick={() => setPanels((p) => ({ ...p, guide: !p.guide }))}
            className={showGuide ? "bg-active text-fg" : undefined}
          >
            <BookOpen />
          </TipIconButton>
          <TipIconButton
            label="Provider settings"
            aria-pressed={showSettings}
            onClick={() => setPanels((p) => ({ ...p, settings: !p.settings }))}
            className={showSettings ? "bg-active text-fg" : undefined}
          >
            <Settings2 />
          </TipIconButton>
        </div>
      }
    >
      {ai.keysMigrationNotice && (
        <div role="status" className="flex items-start justify-between gap-2 rounded-lg bg-raised p-3 text-xs text-fg-muted">
          <p>Saved API keys were cleared for security. Re-enter them and tick 'Remember keys on this device' to keep them.</p>
          <Button size="sm" variant="secondary" onClick={ai.dismissKeysMigrationNotice}>
            Dismiss
          </Button>
        </div>
      )}

      {showHistory && (
        <section aria-label="Saved conversation threads" className="flex flex-col gap-2 rounded-lg bg-raised p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-fg">Saved threads</span>
            <Button size="sm" variant="ghost" onClick={() => void refreshThreads()} className="h-6 px-2 text-2xs">
              Refresh
            </Button>
          </div>
          {savedThreads.length === 0 ? (
            <p className="text-xs text-fg-muted">No saved conversations yet.</p>
          ) : (
            <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto">
              {savedThreads.map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-1 rounded bg-canvas px-2 py-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      void loadThread(t.id)
                      setPanels((p) => ({ ...p, showHistory: false }))
                    }}
                    className="min-w-0 flex-1 truncate text-left text-fg hover:text-brand-text"
                  >
                    {t.title}
                  </button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Delete thread ${t.title}`}
                    onClick={() => void deleteThread(t.id)}
                    className="h-6 px-1.5 text-fg-muted hover:text-danger"
                  >
                    <Trash2 className="size-3" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {showSettings && (
        <section aria-label="Provider settings" className="flex flex-col gap-3 rounded-lg bg-raised p-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="copilot-provider">Provider</Label>
            <Select id="copilot-provider" value={provider} onChange={(e) => ai.setActiveProvider(e.target.value as AIProvider)}>
              {PROVIDERS.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </Select>
          </div>

          {isKeyProvider && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="copilot-key">API key</Label>
              <Input
                id="copilot-key"
                type="password"
                autoComplete="off"
                placeholder={parseKeychainMarker(ai.apiKeys[provider as KeyProvider] || "") ? KEYCHAIN_SAVED_PLACEHOLDER : KEY_PLACEHOLDER[provider as KeyProvider]}
                value={parseKeychainMarker(ai.apiKeys[provider as KeyProvider] || "") ? "" : ai.apiKeys[provider as KeyProvider] || ""}
                onChange={(e) => ai.setApiKey(provider as KeyProvider, e.target.value)}
                className="font-mono"
              />
              <div className="flex items-center justify-between gap-3">
                <Label htmlFor="copilot-remember-keys">Remember keys on this device</Label>
                <Switch id="copilot-remember-keys" checked={ai.rememberKeys} onCheckedChange={ai.setRememberKeys} />
              </div>
            </div>
          )}

          {isEndpointProvider && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="copilot-endpoint">Endpoint URL</Label>
                <Input
                  id="copilot-endpoint"
                  placeholder={ENDPOINT_PLACEHOLDER[provider as EndpointProvider]}
                  value={ai.endpoints[provider as EndpointProvider]}
                  onChange={(e) => ai.setEndpoint(provider as EndpointProvider, e.target.value)}
                  className="font-mono"
                />
                {provider === "custom" && (
                  <div className="flex flex-wrap items-center gap-1 text-2xs text-fg-muted pt-0.5">
                    <span>Presets:</span>
                    <button
                      type="button"
                      className="rounded bg-canvas px-1.5 py-0.5 border border-line hover:text-fg hover:border-fg-muted transition-colors cursor-pointer"
                      onClick={() => {
                        ai.setEndpoint("custom", "https://openrouter.ai/api/v1")
                        ai.setModel("custom", "anthropic/claude-3.5-sonnet")
                      }}
                    >
                      OpenRouter
                    </button>
                    <button
                      type="button"
                      className="rounded bg-canvas px-1.5 py-0.5 border border-line hover:text-fg hover:border-fg-muted transition-colors cursor-pointer"
                      onClick={() => {
                        ai.setEndpoint("custom", "https://api.groq.com/openai/v1")
                        ai.setModel("custom", "llama-3.3-70b-versatile")
                      }}
                    >
                      Groq
                    </button>
                    <button
                      type="button"
                      className="rounded bg-canvas px-1.5 py-0.5 border border-line hover:text-fg hover:border-fg-muted transition-colors cursor-pointer"
                      onClick={() => {
                        ai.setEndpoint("custom", "https://api.together.xyz/v1")
                        ai.setModel("custom", "meta-llama/Llama-3.3-70B-Instruct-Turbo")
                      }}
                    >
                      Together
                    </button>
                    <button
                      type="button"
                      className="rounded bg-canvas px-1.5 py-0.5 border border-line hover:text-fg hover:border-fg-muted transition-colors cursor-pointer"
                      onClick={() => {
                        ai.setEndpoint("custom", "http://localhost:8080/v1")
                        ai.setModel("custom", "default")
                      }}
                    >
                      Local:8080
                    </button>
                  </div>
                )}
              </div>
              {provider === "custom" && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="copilot-custom-key">API key (optional)</Label>
                  <Input
                    id="copilot-custom-key"
                    type="password"
                    autoComplete="off"
                    placeholder={parseKeychainMarker(ai.apiKeys.custom || "") ? KEYCHAIN_SAVED_PLACEHOLDER : "Bearer token for authenticated endpoints"}
                    value={parseKeychainMarker(ai.apiKeys.custom || "") ? "" : ai.apiKeys.custom || ""}
                    onChange={(e) => ai.setApiKey("custom", e.target.value)}
                    className="font-mono"
                  />
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="copilot-remember-keys">Remember keys on this device</Label>
                    <Switch id="copilot-remember-keys" checked={ai.rememberKeys} onCheckedChange={ai.setRememberKeys} />
                  </div>
                </div>
              )}
            </>
          )}

          {/* Model selector & input visible for BOTH cloud and local providers */}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="copilot-model">Model</Label>
            {modelSuggestions.length > 0 && (
              <Select
                id="copilot-model-preset"
                aria-label="Model preset"
                value={modelSuggestions.includes(activeModel) ? activeModel : "__custom__"}
                onChange={(e) => {
                  if (e.target.value !== "__custom__") {
                    ai.setModel(provider, e.target.value)
                  }
                }}
              >
                {modelSuggestions.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
                {!modelSuggestions.includes(activeModel) && (
                  <option value="__custom__">Custom ({activeModel})</option>
                )}
              </Select>
            )}
            <Input
              id="copilot-model"
              placeholder={MODEL_PLACEHOLDER[provider]}
              value={ai.models?.[provider] ?? ""}
              onChange={(e) => ai.setModel(provider, e.target.value)}
              className="font-mono"
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="copilot-max-retries">Max auto-fix retries</Label>
            <Select
              id="copilot-max-retries"
              className="w-20"
              value={String(ai.maxAutoFixRetries ?? 3)}
              onChange={(e) => ai.setMaxAutoFixRetries(Number(e.target.value))}
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={String(n)}>
                  {n}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <Label htmlFor="copilot-critique">Visual critique</Label>
                {!modelCaps.supportsVision ? (
                  <Badge tone="warning">Text-only</Badge>
                ) : (
                  <Badge tone="success">Vision</Badge>
                )}
              </div>
              <Switch id="copilot-critique" checked={ai.visualCritique} onCheckedChange={ai.setVisualCritique} />
            </div>
            {!modelCaps.supportsVision && (
              <p className="text-2xs text-fg-muted">
                Active model is text-only; visual critique screenshots will be skipped.
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Button size="sm" variant="secondary" onClick={handleTestConnection}>
              Test connection
            </Button>
            {testStatus && (
              <p role="status" className="text-xs text-fg-muted">
                {testStatus}
              </p>
            )}
          </div>
        </section>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="copilot-prompt">Describe a shader or edit</Label>
          <div className="flex items-center gap-1.5">
            <Badge>{activeBackend}</Badge>
            {(displayTurns.length > 0 || currentSession) && (
              <Button size="sm" variant="ghost" onClick={clearSession} className="h-6 gap-1 px-1.5 text-2xs">
                <Trash2 className="size-3" /> Clear
              </Button>
            )}
          </div>
        </div>
        <Textarea
          id="copilot-prompt"
          ref={promptRef}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault()
              if (!isRunning && prompt.trim()) {
                void handleGenerate()
              }
            }
          }}
          disabled={isRunning}
          rows={3}
          placeholder="Ask Copilot to inspect, patch, build a node graph, or create a shader..."
          className="resize-none"
        />
        <div className="flex items-center gap-2">
          <Button onClick={() => handleGenerate()} disabled={isRunning || !prompt.trim()} className="flex-1">
            {isRunning ? (
              <>
                <RefreshCw className="animate-spin" /> Running...
              </>
            ) : (
              <>
                <Sparkles /> Send
              </>
            )}
          </Button>
          {isRunning && (
            <Button variant="danger" onClick={abort} aria-label="Stop generation">
              <Square className="size-3.5" /> Stop
            </Button>
          )}
        </div>
      </div>

      {pendingApproval && (
        <section
          aria-label="Pending tool approval"
          className="flex flex-col gap-2 rounded-lg border border-warning/50 bg-warning-soft/30 p-3 text-xs"
        >
          <div className="flex items-center gap-1.5 font-semibold text-fg">
            <ShieldAlert className="size-4 text-warning" />
            <span>Confirm tool action: {pendingApproval.toolCall.name}</span>
          </div>
          <p className="text-fg-muted">{pendingApproval.reason}</p>
          {pendingApproval.affectedTargets.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {pendingApproval.affectedTargets.map((target) => (
                <Badge key={target} tone="neutral">
                  {target}
                </Badge>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2 pt-1">
            <Button size="sm" variant="primary" onClick={() => resolveApproval(true)}>
              Apply
            </Button>
            <Button size="sm" variant="secondary" onClick={() => resolveApproval(false)}>
              Reject
            </Button>
          </div>
        </section>
      )}

      {displayTurns.length === 0 && !currentSession && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium text-fg-muted">Try one</h3>
          <div className="flex flex-wrap gap-1">
            {PRESET_PROMPTS.map((p) => (
              <Button
                key={p.label}
                size="sm"
                variant="secondary"
                disabled={isRunning}
                onClick={() => {
                  setPrompt(p.prompt)
                  void handleGenerate(p.prompt)
                }}
              >
                {p.label}
              </Button>
            ))}
          </div>
        </div>
      )}

      {displayTurns.length > 0 && (
        <section aria-label="Conversation" className="flex flex-col gap-2.5">
          {displayTurns.map((turn, idx) => {
            const isUser = turn.role === "user"
            const liveStreamText = streamingContentByTurn[turn.id]
            const contentText = liveStreamText !== undefined ? liveStreamText : turn.content
            const isActiveStreamingTurn = isRunning && !isUser && idx === displayTurns.length - 1
            const toolCalls: AIToolCall[] = turn.toolCalls ?? []
            const toolResults: AIToolExecutionResult[] = turn.toolResults ?? []
            const resultById = new Map(toolResults.map((r) => [r.toolCallId, r]))
            const unmatchedResults = toolResults.filter((r) => !toolCalls.some((c) => c.id === r.toolCallId))

            return (
              <div
                key={turn.id}
                className={
                  isUser
                    ? "flex flex-col gap-1 rounded-lg bg-brand-soft/40 p-2.5 text-xs"
                    : "flex flex-col gap-2 rounded-lg border border-line bg-raised p-2.5 text-xs"
                }
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-fg">{isUser ? "You" : "Copilot"}</span>
                  <div className="flex items-center gap-1.5">
                    {isActiveStreamingTurn && (
                      <span className="flex items-center gap-1 text-2xs text-brand-text">
                        <Activity className="size-3 animate-pulse" /> Streaming
                      </span>
                    )}
                    {!isUser && turn.checkpointId && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={isRunning}
                        onClick={() => void revertCheckpoint(turn.checkpointId!)}
                        className="h-6 gap-1 px-2 text-2xs"
                      >
                        <RotateCcw className="size-3" /> Revert Checkpoint
                      </Button>
                    )}
                  </div>
                </div>

                {contentText && (
                  <div className="whitespace-pre-wrap text-fg-muted select-text">{contentText}</div>
                )}

                {toolCalls.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {toolCalls.map((call) => {
                      const res = resultById.get(call.id)
                      const expanded = Boolean(panels.expandedTools[call.id])
                      const argsPreview = summarizeToolArgs(call.arguments)
                      return (
                        <div key={call.id} className="rounded border border-line bg-canvas p-2 text-2xs">
                          <button
                            type="button"
                            onClick={() =>
                              setPanels((p) => ({
                                ...p,
                                expandedTools: { ...p.expandedTools, [call.id]: !expanded },
                              }))
                            }
                            className="flex w-full items-center justify-between gap-2 text-left"
                          >
                            <span className="flex min-w-0 items-center gap-1.5 font-medium text-fg">
                              {expanded ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" />}
                              <Wrench className="size-3 shrink-0 text-brand-text" />
                              <span className="font-mono">{call.name}</span>
                              {argsPreview && (
                                <span className="truncate font-mono text-fg-subtle">({argsPreview})</span>
                              )}
                            </span>
                            <span className="flex shrink-0 items-center gap-1">
                              {res?.durationMs !== undefined && (
                                <span className="font-mono text-fg-subtle">{res.durationMs}ms</span>
                              )}
                              <Badge tone={getToolResultTone(res?.status)}>{res?.status ?? "running"}</Badge>
                            </span>
                          </button>

                          {res?.screenshotBase64 && (
                            <img
                              src={res.screenshotBase64}
                              alt={`Captured viewport from ${call.name}`}
                              className="mt-1.5 h-24 w-full rounded bg-panel object-contain"
                            />
                          )}

                          {expanded && (
                            <div className="mt-2 flex flex-col gap-1.5 border-t border-line pt-1.5">
                              <pre className="max-h-28 overflow-y-auto rounded bg-panel p-1.5 font-mono text-3xs text-fg-muted whitespace-pre-wrap select-text">
                                {JSON.stringify(call.arguments ?? {}, null, 2)}
                              </pre>
                              {res?.summary && <p className="text-fg-muted">{res.summary}</p>}
                              {res?.error && (
                                <p className="rounded bg-danger-soft p-1.5 font-mono text-3xs text-danger">
                                  {res.error}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {unmatchedResults.length > 0 && (
                  <div className="flex flex-col gap-1">
                    {unmatchedResults.map((res) => (
                      <div key={res.toolCallId} className="flex flex-col gap-1 rounded border border-line bg-canvas p-2 text-2xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-fg">{res.name}</span>
                          <Badge tone={getToolResultTone(res.status)}>{res.status}</Badge>
                        </div>
                        {res.summary && <p className="text-fg-muted">{res.summary}</p>}
                        {res.error && <p className="rounded bg-danger-soft p-1 text-danger">{res.error}</p>}
                        {res.screenshotBase64 && (
                          <img
                            src={res.screenshotBase64}
                            alt={`Captured viewport from ${res.name}`}
                            className="h-24 w-full rounded bg-panel object-contain"
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </section>
      )}

      {currentSession && (
        <section aria-label="Generation progress" className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-fg-muted">Generation steps</h3>
            <div className="flex items-center gap-1.5">
              {isRunning && (
                <span className="flex items-center gap-1 font-mono text-2xs text-fg-muted">
                  <Clock className="size-3" />
                  {elapsed.toFixed(1)}s
                </span>
              )}
              <Badge tone={currentSession.status === "success" ? "success" : currentSession.status === "error" ? "danger" : "warning"}>
                {currentSession.status === "success" ? "Done" : currentSession.status === "error" ? "Failed" : "In progress"}
              </Badge>
            </div>
          </div>

          {currentSession.status === "error" && currentSession.errorMessage && (
            <p role="alert" className="rounded-md bg-danger-soft p-2 text-xs text-danger">{currentSession.errorMessage}</p>
          )}

          {isRunning && displayTurns.length === 0 && currentSession.streamingContent && (
            <div className="flex flex-col gap-1 rounded-lg border border-brand/30 bg-raised p-2">
              <div className="flex items-center justify-between text-2xs text-fg-muted">
                <span className="flex items-center gap-1 font-medium text-brand">
                  <Activity className="size-3 animate-pulse" /> Live token stream
                </span>
                <span className="font-mono">{currentSession.streamingContent.length} chars</span>
              </div>
              <pre className="max-h-36 overflow-y-auto rounded bg-canvas p-2 font-mono text-2xs text-fg-muted whitespace-pre-wrap select-text">
                {currentSession.streamingContent}
              </pre>
            </div>
          )}

          {steps.length > 0 && (
            <ol className="flex flex-col gap-2">
              {steps.map((step) => (
                <li key={step.stepNumber} className="flex flex-col gap-1.5 rounded-lg bg-raised p-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 font-medium text-fg">
                      {step.status === "success" && <CheckCircle2 className="size-3.5 text-success" />}
                      {step.status === "running" && <RefreshCw className="size-3.5 animate-spin text-warning" />}
                      {step.status === "error" && <AlertTriangle className="size-3.5 text-danger" />}
                      <span>
                        Step <span className="num">{step.stepNumber}</span>: {step.type}
                      </span>
                    </span>
                    {step.durationMs !== undefined && (
                      <span className="font-mono text-2xs text-fg-subtle">{(step.durationMs / 1000).toFixed(2)}s</span>
                    )}
                  </div>
                  {step.description && <p className="text-fg-muted">{step.description}</p>}
                  {step.screenshotBase64 && <img src={step.screenshotBase64} alt="Rendered preview" className="h-28 w-full rounded-md bg-canvas object-contain" />}
                  {step.errorMessages && step.errorMessages.length > 0 && <p className="line-clamp-3 rounded-md bg-danger-soft p-1.5 font-mono text-2xs text-danger">{step.errorMessages.join(", ")}</p>}
                </li>
              ))}
            </ol>
          )}

          {transcript.length > 0 && (
            <div className="flex flex-col gap-2 rounded-lg border border-line bg-panel p-2.5">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setPanels((p) => ({ ...p, showTranscript: !p.showTranscript }))}
                  className="flex items-center gap-1 text-xs font-medium text-fg hover:text-brand"
                >
                  {showTranscript ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                  <Terminal className="size-3.5 text-brand" />
                  <span>Activity Transcript ({transcript.length})</span>
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleCopyTranscript}
                  className="h-6 gap-1 px-1.5 text-2xs"
                  title="Copy full transcript"
                >
                  {copiedTranscript ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
                  <span>{copiedTranscript ? "Copied" : "Copy"}</span>
                </Button>
              </div>
              {showTranscript && (
                <div className="flex max-h-72 flex-col gap-2 overflow-y-auto pr-1">
                  {transcript.map((entry) => (
                    <div key={entry.id} className="flex flex-col gap-1 rounded bg-raised p-2 text-2xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-fg truncate">{entry.title}</span>
                        <span className="shrink-0 font-mono text-fg-subtle">
                          {new Date(entry.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                        </span>
                      </div>
                      {entry.details && (
                        <p className="whitespace-pre-wrap font-mono text-fg-muted select-text">{entry.details}</p>
                      )}
                      {entry.codeSnippet && (
                        <pre className="max-h-24 overflow-y-auto rounded bg-canvas p-1.5 font-mono text-3xs text-fg whitespace-pre-wrap select-text">
                          {entry.codeSnippet}
                        </pre>
                      )}
                      {entry.errorMessages && entry.errorMessages.length > 0 && (
                        <div className="rounded bg-danger-soft p-1.5 font-mono text-3xs text-danger">
                          {entry.errorMessages.map((e, i) => (
                            <div key={i}>{e}</div>
                          ))}
                        </div>
                      )}
                      {entry.screenshotBase64 && (
                        <img src={entry.screenshotBase64} alt="Viewport snapshot" className="h-20 w-full rounded bg-canvas object-contain" />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <ModelGuideModal isOpen={showGuide} onClose={() => setPanels((p) => ({ ...p, guide: false }))} />
    </SidebarFrame>
  )
}
