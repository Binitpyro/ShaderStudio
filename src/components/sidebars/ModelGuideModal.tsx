import { useState, useRef } from "react"
import { useDialogA11y } from "@/lib/useDialogA11y"
import { Badge, Button, IconButton } from "@/components/ui"
import { X, Copy, Check, Terminal, Cpu, Cloud, BookOpen, ExternalLink, ShieldCheck, Zap } from "lucide-react"

interface ModelGuideModalProps {
  isOpen: boolean
  onClose: () => void
}

type GuideTab = "local" | "cloud" | "cheatsheet"

export function ModelGuideModal({ isOpen, onClose }: ModelGuideModalProps) {
  const [activeTab, setActiveTab] = useState<GuideTab>("local")
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  useDialogA11y(dialogRef, isOpen, onClose)

  if (!isOpen) return null

  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => setCopiedKey(null), 2000)
  }

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label="AI Model Setup and Prompting Guide"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 outline-none"
    >
      <div className="flex flex-col h-[85vh] w-full max-w-4xl rounded-xl border border-line bg-overlay shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4 bg-panel">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-brand-text" />
            <h2 className="text-sm font-semibold text-fg">AI Model Setup & Prompting Guide</h2>
            <Badge tone="brand">Local & Cloud</Badge>
          </div>
          <IconButton label="Close" onClick={onClose}>
            <X className="h-4 w-4" />
          </IconButton>
        </div>

        {/* Tab Switcher */}
        <div className="flex h-11 shrink-0 items-center border-b border-line bg-canvas px-4 gap-2">
          <button
            onClick={() => setActiveTab("local")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${
              activeTab === "local" ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg"
            }`}
          >
            <Cpu className="h-3.5 w-3.5" />
            Local Models (Ollama & LM Studio)
          </button>
          <button
            onClick={() => setActiveTab("cloud")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${
              activeTab === "cloud" ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg"
            }`}
          >
            <Cloud className="h-3.5 w-3.5" />
            Cloud Models (Gemini, Claude, GPT)
          </button>
          <button
            onClick={() => setActiveTab("cheatsheet")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${
              activeTab === "cheatsheet" ? "bg-brand text-brand-fg" : "text-fg-muted hover:text-fg"
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            Shader Pipeline & Uniforms Cheat Sheet
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-5 text-xs text-fg space-y-6">
          {activeTab === "local" && (
            <div className="space-y-6">
              <div className="rounded-lg border border-line bg-panel p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-brand-text" />
                  <h3 className="text-sm font-semibold text-fg">Recommended Local Models</h3>
                </div>
                <p className="text-fg-muted leading-relaxed">
                  Local models run 100% on your machine with zero cloud fees and full privacy. ShaderStudio uses
                  tailored skeletal prompts to ensure local code models output valid WGSL and GLSL syntax without
                  hallucinating invalid struct alignments.
                </p>
              </div>

              {/* Ollama Section */}
              <div className="rounded-lg border border-line bg-panel p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-semibold text-fg flex items-center gap-2">
                    <span className="size-2 rounded-full bg-success" />
                    Option 1: Ollama Setup
                  </h4>
                  <Badge tone="neutral">http://localhost:11434</Badge>
                </div>
                <p className="text-fg-muted">
                  Install Ollama from <a href="https://ollama.com" target="_blank" rel="noreferrer" className="text-brand-text underline inline-flex items-center gap-0.5">ollama.com <ExternalLink className="size-3" /></a>, then run one of these verified shader generation models:
                </p>

                <div className="space-y-2">
                  <div className="flex items-center justify-between rounded bg-canvas p-2 border border-line">
                    <div className="space-y-0.5">
                      <div className="font-mono font-medium text-fg">ollama run qwen2.5-coder:7b</div>
                      <div className="text-2xs text-fg-subtle">Recommended for 8GB VRAM GPUs (Fast &amp; Accurate)</div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleCopy("ollama run qwen2.5-coder:7b", "qwen7b")}
                    >
                      {copiedKey === "qwen7b" ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                      <span className="ml-1">Copy</span>
                    </Button>
                  </div>

                  <div className="flex items-center justify-between rounded bg-canvas p-2 border border-line">
                    <div className="space-y-0.5">
                      <div className="font-mono font-medium text-fg">ollama run qwen2.5-coder:14b</div>
                      <div className="text-2xs text-fg-subtle">Recommended for 16GB+ VRAM (Exceptional Math &amp; Raymarching)</div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleCopy("ollama run qwen2.5-coder:14b", "qwen14b")}
                    >
                      {copiedKey === "qwen14b" ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                      <span className="ml-1">Copy</span>
                    </Button>
                  </div>

                  <div className="flex items-center justify-between rounded bg-canvas p-2 border border-line">
                    <div className="space-y-0.5">
                      <div className="font-mono font-medium text-fg">ollama run deepseek-coder:6.7b</div>
                      <div className="text-2xs text-fg-subtle">Lightweight alternative coding model</div>
                    </div>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => handleCopy("ollama run deepseek-coder:6.7b", "ds6b")}
                    >
                      {copiedKey === "ds6b" ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
                      <span className="ml-1">Copy</span>
                    </Button>
                  </div>
                </div>
              </div>

              {/* LM Studio Section */}
              <div className="rounded-lg border border-line bg-panel p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="font-semibold text-fg flex items-center gap-2">
                    <span className="size-2 rounded-full bg-info" />
                    Option 2: LM Studio Setup
                  </h4>
                  <Badge tone="neutral">http://localhost:1234</Badge>
                </div>
                <p className="text-fg-muted">
                  In LM Studio, load your preferred GGUF model (such as Qwen 2.5 Coder), go to the <strong>Developer</strong> tab, and click <strong>Start Server</strong>.
                </p>
                <div className="rounded bg-canvas p-3 border border-line space-y-1.5 text-2xs">
                  <div className="font-semibold text-fg">Automatic CORS Dev Bridge</div>
                  <p className="text-fg-muted">
                    If your browser blocks direct local requests due to CORS, ShaderStudio automatically routes requests through its local bridge proxy (<code className="font-mono text-brand-text">http://localhost:8642</code>), ensuring smooth, zero-configuration local AI generation.
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeTab === "cloud" && (
            <div className="space-y-6">
              <div className="rounded-lg border border-line bg-panel p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <Cloud className="h-4 w-4 text-brand-text" />
                  <h3 className="text-sm font-semibold text-fg">Cloud Model Providers</h3>
                </div>
                <p className="text-fg-muted leading-relaxed">
                  Cloud models leverage massive context reasoning and multimodal vision to generate complex
                  Signed Distance Function (SDF) raymarching scenes, procedural materials, and visual critiques.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {/* Gemini */}
                <div className="rounded-lg border border-line bg-panel p-3.5 flex flex-col justify-between space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-fg">Google Gemini</span>
                      <Badge tone="success">Recommended</Badge>
                    </div>
                    <div className="font-mono text-2xs text-brand-text">gemini-2.5-flash</div>
                    <p className="text-fg-muted text-2xs">
                      Ultra-fast generation with native multimodal screenshot evaluation and visual self-critique.
                    </p>
                  </div>
                  <a
                    href="https://aistudio.google.com/app/apikey"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-secondary hover:bg-secondary/80 text-fg text-xs font-medium"
                  >
                    Get API Key <ExternalLink className="size-3" />
                  </a>
                </div>

                {/* Anthropic */}
                <div className="rounded-lg border border-line bg-panel p-3.5 flex flex-col justify-between space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-fg">Anthropic Claude</span>
                      <Badge tone="neutral">High Quality</Badge>
                    </div>
                    <div className="font-mono text-2xs text-brand-text">claude-3-7-sonnet</div>
                    <p className="text-fg-muted text-2xs">
                      Master-class procedural graphics coding and robust single-shot syntax generation.
                    </p>
                  </div>
                  <a
                    href="https://console.anthropic.com/settings/keys"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-secondary hover:bg-secondary/80 text-fg text-xs font-medium"
                  >
                    Get API Key <ExternalLink className="size-3" />
                  </a>
                </div>

                {/* OpenAI */}
                <div className="rounded-lg border border-line bg-panel p-3.5 flex flex-col justify-between space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-fg">OpenAI</span>
                      <Badge tone="neutral">Standard</Badge>
                    </div>
                    <div className="font-mono text-2xs text-brand-text">gpt-4o</div>
                    <p className="text-fg-muted text-2xs">
                      Reliable procedural shader synthesis with vision screenshot evaluation support.
                    </p>
                  </div>
                  <a
                    href="https://platform.openai.com/api-keys"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-secondary hover:bg-secondary/80 text-fg text-xs font-medium"
                  >
                    Get API Key <ExternalLink className="size-3" />
                  </a>
                </div>
              </div>

              <div className="rounded-lg border border-line bg-panel p-4 flex items-start gap-3">
                <ShieldCheck className="h-5 w-5 text-success shrink-0 mt-0.5" />
                <div className="space-y-1 text-2xs">
                  <div className="font-semibold text-fg">Key Storage Security</div>
                  <p className="text-fg-muted">
                    By default, API keys live in active memory only and are never saved to disk. If you check
                    <strong> "Remember keys on this device"</strong>, keys are persisted locally in your browser's
                    origin localStorage.
                  </p>
                </div>
              </div>
            </div>
          )}

          {activeTab === "cheatsheet" && (
            <div className="space-y-6">
              <div className="rounded-lg border border-line bg-panel p-4 space-y-2">
                <div className="flex items-center gap-2">
                  <Zap className="h-4 w-4 text-brand-text" />
                  <h3 className="text-sm font-semibold text-fg">ShaderStudio Pipeline Specifications</h3>
                </div>
                <p className="text-fg-muted leading-relaxed">
                  ShaderStudio automatically feeds the following authoritative uniforms into both WGSL and GLSL pipelines:
                </p>
              </div>

              {/* Uniform Table */}
              <div className="rounded-lg border border-line bg-panel overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line bg-canvas text-fg font-semibold">
                      <th className="p-2.5">Uniform Name</th>
                      <th className="p-2.5">Type (WGSL / GLSL)</th>
                      <th className="p-2.5">Description</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line font-mono text-2xs">
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_mvp / mvp</td>
                      <td className="p-2.5">mat4x4f / mat4</td>
                      <td className="p-2.5 font-sans">Model-View-Projection matrix for 3D mesh orbit, pan, and zoom (WGSL &amp; WebGL2; Three.js uses built-in <code className="font-mono">projectionMatrix * modelViewMatrix</code>).</td>
                    </tr>
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_time</td>
                      <td className="p-2.5">f32 / float</td>
                      <td className="p-2.5 font-sans">Elapsed playback time in seconds (synced with timeline scrubber).</td>
                    </tr>
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_resolution</td>
                      <td className="p-2.5">vec2f / vec2</td>
                      <td className="p-2.5 font-sans">Current canvas viewport width and height in device pixels.</td>
                    </tr>
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_color</td>
                      <td className="p-2.5">vec4f / vec4 (WebGL2) or vec3 (Three.js)</td>
                      <td className="p-2.5 font-sans">Active inspector parameter color picker tint (WebGL2 binds both <code className="font-mono">vec4</code> and <code className="font-mono">vec3</code>; Three.js binds <code className="font-mono">vec3</code>).</td>
                    </tr>
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_audio_bass</td>
                      <td className="p-2.5">f32 / float</td>
                      <td className="p-2.5 font-sans">Low frequency audio energy (20Hz - 250Hz), range 0.0 to 1.0.</td>
                    </tr>
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_audio_mid</td>
                      <td className="p-2.5">f32 / float</td>
                      <td className="p-2.5 font-sans">Mid frequency audio energy (250Hz - 4kHz), range 0.0 to 1.0.</td>
                    </tr>
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_audio_treble</td>
                      <td className="p-2.5">f32 / float</td>
                      <td className="p-2.5 font-sans">High frequency audio energy (4kHz - 20kHz), range 0.0 to 1.0.</td>
                    </tr>
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_audio_level</td>
                      <td className="p-2.5">f32 / float</td>
                      <td className="p-2.5 font-sans">Overall RMS sound loudness dynamics.</td>
                    </tr>
                    <tr>
                      <td className="p-2.5 font-bold text-brand-text">u_audio_beat</td>
                      <td className="p-2.5">f32 / float</td>
                      <td className="p-2.5 font-sans">Rhythmic pulse spike trigger on strong tempo beats.</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* WGSL 16-byte alignment box */}
              <div className="rounded-lg border border-line bg-panel p-4 space-y-2">
                <h4 className="font-semibold text-fg">Critical Naga / WGSL Struct Alignment Rules</h4>
                <p className="text-fg-muted leading-relaxed">
                  WebGPU requires uniform buffers to adhere to strict host-shareable alignment rules. In particular:
                </p>
                <ul className="list-disc list-inside text-fg-muted space-y-1">
                  <li><code className="text-fg font-mono">f32</code>, <code className="text-fg font-mono">i32</code>, <code className="text-fg font-mono">u32</code>: 4-byte size, 4-byte alignment.</li>
                  <li><code className="text-fg font-mono">vec2f</code>: 8-byte size, 8-byte alignment.</li>
                  <li><code className="text-fg font-mono">vec3f</code>: 12-byte size, but requires <strong>16-byte alignment</strong>!</li>
                  <li><code className="text-fg font-mono">vec4f</code>: 16-byte size, <strong>16-byte alignment</strong>.</li>
                  <li>The total struct size must be padded to a multiple of 16 bytes.</li>
                </ul>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex h-12 shrink-0 items-center justify-end border-t border-line px-4 bg-panel">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Close Guide
          </Button>
        </div>
      </div>
    </div>
  )
}
