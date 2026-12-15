import { memo, useState, useCallback, useMemo, useEffect } from "react"
import { Palette, Plus, Trash2 } from "lucide-react"
import { useEdges, useReactFlow } from "@xyflow/react"
import { NodeShell, Port, Position, nodeRangeClass } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type {
  ShaderColorRampNodeData,
  ColorRampInterpolation,
  ColorRampStop,
} from "@/core/shaderNodes/shaderNodeTypes"

const DEFAULT_STOPS: ColorRampStop[] = [
  { id: "s0", position: 0.0, color: [0.0, 0.0, 0.0, 1.0] },
  { id: "s1", position: 1.0, color: [1.0, 1.0, 1.0, 1.0] },
]

function ShaderColorRampComponent({ id, data, selected }: FlowNodeProps<ShaderColorRampNodeData>) {
  const { updateNodeData } = useReactFlow()
  const edges = useEdges()
  const isFacConnected = edges.some(
    (e) => e.target === id && (e.targetHandle === "factor" || !e.targetHandle)
  )

  const [stops, setStops] = useState<ColorRampStop[]>(
    data.stops && data.stops.length > 0 ? data.stops : DEFAULT_STOPS
  )
  const [interpolation, setInterpolation] = useState<ColorRampInterpolation>(
    data.interpolation || "linear"
  )
  const [factor, setFactor] = useState(data.factor ?? 0.5)
  const [activeStopIndex, setActiveStopIndex] = useState(0)

  useEffect(() => {
    const nextStops = data.stops && data.stops.length > 0 ? data.stops : DEFAULT_STOPS
    setStops(nextStops)
    setActiveStopIndex((prev) => Math.max(0, Math.min(nextStops.length - 1, prev)))
  }, [data.stops])

  useEffect(() => {
    setInterpolation(data.interpolation || "linear")
  }, [data.interpolation])

  useEffect(() => {
    setFactor(data.factor ?? 0.5)
  }, [data.factor])

  const patchData = useCallback(
    (patch: Partial<ShaderColorRampNodeData>) => {
      if (patch.stops !== undefined) setStops(patch.stops)
      if (patch.interpolation !== undefined) setInterpolation(patch.interpolation)
      if (patch.factor !== undefined) setFactor(patch.factor)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  const toHex = (c: [number, number, number, number] | undefined) => {
    if (!c) return "#ffffff"
    const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)))
    const r = clampByte(c[0]).toString(16).padStart(2, "0")
    const g = clampByte(c[1]).toString(16).padStart(2, "0")
    const b = clampByte(c[2]).toString(16).padStart(2, "0")
    return `#${r}${g}${b}`
  }

  const fromHex = (hex: string, prevAlpha = 1.0): [number, number, number, number] => {
    const val = hex.replace("#", "")
    const r = parseInt(val.substring(0, 2), 16) / 255 || 0
    const g = parseInt(val.substring(2, 4), 16) / 255 || 0
    const b = parseInt(val.substring(4, 6), 16) / 255 || 0
    return [r, g, b, Number.isFinite(prevAlpha) ? prevAlpha : 1.0]
  }

  const gradientCss = useMemo(() => {
    const sorted = [...stops].sort((a, b) => a.position - b.position)
    const colorStops = sorted.map((s) => `${toHex(s.color)} ${(s.position * 100).toFixed(1)}%`).join(", ")
    return `linear-gradient(to right, ${colorStops})`
  }, [stops])

  const safeActiveIndex = Math.max(0, Math.min(stops.length - 1, activeStopIndex))
  const activeStop = stops[safeActiveIndex] || stops[0]

  const addStop = () => {
    const newStop: ColorRampStop = {
      id: `s_${Date.now()}`,
      position: 0.5,
      color: [0.5, 0.5, 0.5, 1.0],
    }
    const nextStops = [...stops, newStop].sort((a, b) => a.position - b.position)
    setActiveStopIndex(nextStops.indexOf(newStop))
    patchData({ stops: nextStops })
  }

  const removeStop = (idx: number) => {
    if (stops.length <= 1) return
    const nextStops = stops.filter((_, i) => i !== idx)
    setActiveStopIndex(Math.max(0, Math.min(nextStops.length - 1, idx - 1)))
    patchData({ stops: nextStops })
  }

  return (
    <NodeShell
      title="Color Ramp"
      icon={Palette}
      size="md"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="factor" portType="float" style={{ top: "50%" }} />
          <Port type="source" position={Position.Right} id="color" portType="color" style={{ top: "40%" }} />
          <Port type="source" position={Position.Right} id="alpha" portType="float" style={{ top: "70%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="flex justify-between items-center gap-2">
          <select
            value={interpolation}
            onChange={(e) => patchData({ interpolation: e.target.value as ColorRampInterpolation })}
            className="nodrag h-6 flex-1 rounded border border-line-strong bg-raised px-1.5 text-2xs text-fg"
            aria-label="Color Ramp Interpolation"
          >
            <option value="linear">Linear</option>
            <option value="ease">Ease</option>
            <option value="constant">Constant</option>
          </select>

          <div className="flex gap-1">
            <button
              type="button"
              onClick={addStop}
              className="nodrag flex size-6 items-center justify-center rounded border border-line-strong bg-raised hover:bg-hover text-fg"
              title="Add Stop"
            >
              <Plus className="size-3" />
            </button>
            <button
              type="button"
              disabled={stops.length <= 1}
              onClick={() => removeStop(safeActiveIndex)}
              className="nodrag flex size-6 items-center justify-center rounded border border-line-strong bg-raised hover:bg-hover text-fg disabled:opacity-30"
              title="Remove Stop"
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        </div>

        {/* Gradient Bar */}
        <div
          className="relative h-6 w-full rounded border border-line-strong"
          style={{ background: gradientCss }}
        >
          {stops.map((s, idx) => (
            <div
              key={s.id || idx}
              onClick={() => setActiveStopIndex(idx)}
              className={`absolute top-0 bottom-0 w-2 -ml-1 cursor-pointer rounded-sm border-2 ${
                idx === safeActiveIndex ? "border-brand scale-110 shadow-sm" : "border-white"
              }`}
              style={{ left: `${(s.position * 100).toFixed(1)}%`, backgroundColor: toHex(s.color) }}
            />
          ))}
        </div>

        {/* Active Stop Controls */}
        {activeStop && (
          <div className="flex items-center justify-between gap-2 border-t border-line pt-1 text-2xs">
            <div className="flex items-center gap-1.5">
              <input
                type="color"
                value={toHex(activeStop.color)}
                onChange={(e) => {
                  const nextStops = stops.map((s, idx) =>
                    idx === safeActiveIndex
                      ? { ...s, color: fromHex(e.target.value, s.color?.[3]) }
                      : s
                  )
                  patchData({ stops: nextStops })
                }}
                className="nodrag h-5 w-8 cursor-pointer rounded border border-line-strong bg-transparent p-0"
                aria-label="Stop Color"
              />
              <span className="num text-fg-muted">#{safeActiveIndex + 1}</span>
            </div>

            <div className="flex items-center gap-1">
              <span className="text-fg-subtle">Pos</span>
              <input
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={activeStop.position}
                onChange={(e) => {
                  const parsed = parseFloat(e.target.value)
                  const pos = Math.max(0, Math.min(1, Number.isFinite(parsed) ? parsed : 0))
                  const updatedStop: ColorRampStop = { ...activeStop, position: pos }
                  const nextStops = stops
                    .map((s, idx) => (idx === safeActiveIndex ? updatedStop : s))
                    .sort((a, b) => a.position - b.position)
                  const nextIdx = nextStops.indexOf(updatedStop)
                  if (nextIdx >= 0) setActiveStopIndex(nextIdx)
                  patchData({ stops: nextStops })
                }}
                className="nodrag h-5 w-14 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
                aria-label="Stop Position"
              />
            </div>
          </div>
        )}

        {/* Unconnected Factor Slider */}
        {!isFacConnected && (
          <div className="flex flex-col gap-1 text-2xs text-fg-muted border-t border-line pt-1">
            <div className="flex justify-between items-center">
              <span>Factor</span>
              <span className="num text-fg">{factor.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={factor}
              onChange={(e) => {
                const parsed = parseFloat(e.target.value)
                patchData({ factor: Number.isFinite(parsed) ? parsed : 0 })
              }}
              className={nodeRangeClass}
              aria-label="Factor"
            />
          </div>
        )}
      </div>
    </NodeShell>
  )
}

export const ShaderColorRampNode = memo(ShaderColorRampComponent)
