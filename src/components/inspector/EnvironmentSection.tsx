import { useState, useRef } from "react"
import { useShallow } from "zustand/react/shallow"
import { useProjectStore } from "@/stores/projectStore"
import type { EnvironmentPreset } from "@/core/environmentGenerator"
import { cn } from "@/lib/utils"
import { Switch } from "@/components/ui/switch"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select } from "@/components/ui/select"
import { Field } from "@/components/ui/panel"
import { NumericField } from "@/components/ui/numeric-field"
import { Upload } from "lucide-react"

export const ENVIRONMENT_PRESET_TILES: Array<{ id: EnvironmentPreset; label: string; desc: string }> = [
  { id: "atmosphere", label: "Atmosphere", desc: "Physically-based sky with time of day (see Render > Sky)" },
  { id: "daylight", label: "Daylight", desc: "Atmospheric daylight sky with 35° sun and horizon" },
  { id: "sunset", label: "Sunset", desc: "Golden hour gradient and amber horizon" },
  { id: "studio_warm", label: "Studio Warm", desc: "Key + warm rim softboxes" },
  { id: "nebula", label: "Nebula", desc: "Deep space Milky Way and starfield" },
  { id: "cyberpunk_neon", label: "Cyberpunk", desc: "Neon skyline and wet ground reflections" },
  { id: "clean_neutral", label: "Neutral", desc: "Balanced daylight softbox" },
  { id: "custom", label: "Custom", desc: "Upload or enter an equirectangular panorama" },
]

export const QUICK_SKYMAPS = [
  { name: "Daylight", src: `${import.meta.env.BASE_URL}environments/daylight.jpg` },
  { name: "Sunset", src: `${import.meta.env.BASE_URL}environments/sunset.jpg` },
  { name: "Night", src: `${import.meta.env.BASE_URL}environments/night.jpg` },
  { name: "Studio", src: `${import.meta.env.BASE_URL}environments/studio.jpg` },
  { name: "Cyberpunk", src: `${import.meta.env.BASE_URL}environments/cyberpunk.jpg` },
]

export const CLOUDY_SKYMAPS = Array.from({ length: 25 }, (_, i) => {
  const num = String(i + 1).padStart(2, "0")
  return {
    id: `cloudy_${num}`,
    name: `Cloudy Sky ${i + 1}`,
    src: `${import.meta.env.BASE_URL}environments/cloudy/cloudy_${num}.jpg`,
  }
})

const SAFE_LOCAL_ENV_SRC = /^\/environments\/(?!.*\.\.)[^\\?#\s]+$/
const SAFE_DATA_IMAGE_SRC = /^data:image\/[a-z0-9.+-]+(?:;[a-z0-9=.,+-]+)*,[^\s]*$/i

export function isSafeCustomTextureSrc(src: string): boolean {
  if (!src || /\s/.test(src)) return false
  if (SAFE_LOCAL_ENV_SRC.test(src) || SAFE_DATA_IMAGE_SRC.test(src)) return true
  try {
    const parsed = new URL(src)
    if (parsed.protocol === "https:") return Boolean(parsed.hostname)
    if (parsed.protocol === "blob:") return src.length > 5
    return false
  } catch {
    return false
  }
}

const FALLBACK_ENV = { preset: "studio_warm" as EnvironmentPreset, exposure: 1.0, rotation: 0, backgroundBlur: 0.0, showSkybox: false, customTextureSrc: undefined as string | undefined }

export function EnvironmentSection() {
  const env = useProjectStore(
    useShallow((s) => {
      const e = s.environmentSettings ?? FALLBACK_ENV
      return { preset: e.preset, exposure: e.exposure, rotation: e.rotation, backgroundBlur: e.backgroundBlur, showSkybox: e.showSkybox, customTextureSrc: e.customTextureSrc }
    }),
  )
  const setEnvironmentPreset = useProjectStore((s) => s.setEnvironmentPreset)
  const setEnvironmentExposure = useProjectStore((s) => s.setEnvironmentExposure)
  const setEnvironmentRotation = useProjectStore((s) => s.setEnvironmentRotation)
  const setEnvironmentSkybox = useProjectStore((s) => s.setEnvironmentSkybox)
  const setEnvironmentSettings = useProjectStore((s) => s.setEnvironmentSettings)

  const [customUrl, setCustomUrl] = useState("")
  const [customError, setCustomError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const currentCloudyIndex = CLOUDY_SKYMAPS.findIndex((c) => c.src === env.customTextureSrc)
  const currentCloudy = currentCloudyIndex !== -1 ? CLOUDY_SKYMAPS[currentCloudyIndex] : null

  const selectCloudy = (index: number) => {
    const target = (index + CLOUDY_SKYMAPS.length) % CLOUDY_SKYMAPS.length
    setCustomError(null)
    setEnvironmentSettings({ preset: "custom", customTextureSrc: CLOUDY_SKYMAPS[target].src })
  }

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    setCustomError(null)
    const reader = new FileReader()
    reader.onload = (evt) => {
      if (typeof evt.target?.result === "string") setEnvironmentSettings({ preset: "custom", customTextureSrc: evt.target.result })
    }
    reader.onerror = () => {
      setCustomError("Could not read the selected image file.")
    }
    reader.readAsDataURL(file)
  }

  const applyUrl = () => {
    const trimmed = customUrl.trim()
    if (!trimmed) return
    if (!isSafeCustomTextureSrc(trimmed)) {
      setCustomError("Use an https://, data:image/, blob:, or /environments/ image URL.")
      return
    }
    setCustomError(null)
    setEnvironmentSettings({ preset: "custom", customTextureSrc: trimmed })
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <span className="text-xs text-fg-muted">Lighting preset</span>
        <div role="group" aria-label="Lighting preset" className="grid grid-cols-2 gap-1.5">
          {ENVIRONMENT_PRESET_TILES.map((p) => {
            const selected = env.preset === p.id
            return (
              <button
                key={p.id}
                type="button"
                title={p.desc}
                aria-pressed={selected}
                onClick={() => setEnvironmentPreset(p.id)}
                className={cn(
                  "h-8 truncate rounded-md border px-2 text-xs font-medium transition-colors",
                  selected ? "border-brand bg-brand-soft text-brand-text" : "border-line bg-raised text-fg-muted hover:bg-hover hover:text-fg",
                )}
              >
                {p.label}
              </button>
            )
          })}
        </div>
      </div>

      {env.preset === "custom" ? (
        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-raised/50 p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-fg-muted">Panoramic skymap</span>
            {env.customTextureSrc ? <span className="text-xs text-success">Loaded</span> : null}
          </div>
          <input type="file" ref={fileInputRef} accept="image/*" aria-label="Upload skymap" className="hidden" onChange={handleFileUpload} />
          <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>
            <Upload className="size-3.5" />
            Upload image
          </Button>
          <div className="flex items-center gap-1.5">
            <Input
              placeholder="https://.../panorama.jpg"
              aria-label="Skymap URL"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") applyUrl()
              }}
              className="flex-1 font-mono text-xs"
            />
            <Button variant="secondary" size="sm" onClick={applyUrl}>Load</Button>
          </div>
          {customError ? <p role="alert" className="text-2xs text-danger">{customError}</p> : null}

          <div className="flex flex-col gap-1.5 pt-1">
            <div className="flex items-center justify-between">
              <span className="text-2xs text-fg-subtle">Cloudy Skymaps (25 Skies)</span>
              {currentCloudyIndex !== -1 && (
                <span className="text-2xs font-mono text-fg-muted">
                  {currentCloudyIndex + 1} / {CLOUDY_SKYMAPS.length}
                </span>
              )}
            </div>
            <Select
              aria-label="Cloudy sky selection"
              value={currentCloudy?.src ?? ""}
              onChange={(e) => {
                if (e.target.value) {
                  setEnvironmentSettings({ preset: "custom", customTextureSrc: e.target.value })
                }
              }}
            >
              <option value="" disabled>Select a cloudy sky...</option>
              {CLOUDY_SKYMAPS.map((c) => (
                <option key={c.id} value={c.src}>
                  {c.name}
                </option>
              ))}
            </Select>

            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex-1 text-xs"
                onClick={() => selectCloudy(currentCloudyIndex === -1 ? 0 : currentCloudyIndex - 1)}
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex-1 text-xs"
                onClick={() => selectCloudy(currentCloudyIndex === -1 ? 0 : currentCloudyIndex + 1)}
              >
                Next
              </Button>
            </div>

            {currentCloudy && (
              <div className="relative mt-0.5 h-14 w-full overflow-hidden rounded border border-line bg-surface">
                <img
                  src={currentCloudy.src}
                  alt={currentCloudy.name}
                  className="h-full w-full object-cover"
                />
                <span className="absolute bottom-1 left-1.5 rounded bg-black/60 px-1 py-0.5 text-3xs font-mono text-white backdrop-blur-xs">
                  {currentCloudy.name}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-1 pt-1">
            <span className="w-full text-2xs text-fg-subtle">Quick skymaps</span>
            {QUICK_SKYMAPS.map((q) => (
              <Button key={q.name} variant="ghost" size="sm" onClick={() => setEnvironmentSettings({ preset: "custom", customTextureSrc: q.src })}>
                {q.name}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <Field label="Exposure">
          <NumericField aria-label="Exposure" value={env.exposure} min={0.1} max={4} step={0.05} unit="x" onChange={setEnvironmentExposure} className="w-28" />
        </Field>
        <Field label="Rotation">
          <NumericField aria-label="Rotation" value={env.rotation} min={0} max={360} step={1} unit="°" onChange={setEnvironmentRotation} className="w-28" />
        </Field>
        <Field label="Background blur">
          <NumericField aria-label="Background blur" value={env.backgroundBlur} min={0} max={1} step={0.05} onChange={(v) => setEnvironmentSettings({ backgroundBlur: v })} className="w-28" />
        </Field>
        <Field label="Show skybox">
          <Switch aria-label="Show skybox" checked={env.showSkybox} onCheckedChange={setEnvironmentSkybox} />
        </Field>
      </div>
    </div>
  )
}
