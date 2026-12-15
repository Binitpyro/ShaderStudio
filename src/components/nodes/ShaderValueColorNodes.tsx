import { memo, useCallback, useEffect, useState } from "react"
import { Hash, Palette, Sliders } from "lucide-react"
import { useEdges, useReactFlow } from "@xyflow/react"
import { NodeShell, Port, Position, nodeSelectClass } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type {
  ShaderValueNodeData,
  ShaderColorNodeData,
  ShaderMapRangeNodeData,
  MapRangeInterpolation,
} from "@/core/shaderNodes/shaderNodeTypes"

function parseFloatInput(raw: string): number {
  const parsed = parseFloat(raw)
  return Number.isFinite(parsed) ? parsed : 0
}

// --- Value Node ---
function ShaderValueComponent({ id, data, selected }: FlowNodeProps<ShaderValueNodeData>) {
  const { updateNodeData } = useReactFlow()
  const [value, setValue] = useState(data.value ?? 1.0)

  useEffect(() => {
    setValue(data.value ?? 1.0)
  }, [data.value])

  const handleChange = useCallback(
    (next: number) => {
      setValue(next)
      updateNodeData(id, { value: next })
    },
    [id, updateNodeData]
  )

  return (
    <NodeShell
      title="Value"
      icon={Hash}
      size="sm"
      selected={selected}
      ports={<Port type="source" position={Position.Right} id="value" portType="float" style={{ top: "50%" }} />}
    >
      <div className="flex flex-col gap-1.5 pl-1">
        <input
          type="number"
          step="0.05"
          value={value}
          onChange={(e) => handleChange(parseFloatInput(e.target.value))}
          className="nodrag h-7 w-full rounded border border-line-strong bg-raised px-2 text-right text-xs text-fg"
          aria-label="Value"
        />
      </div>
    </NodeShell>
  )
}
export const ShaderValueNode = memo(ShaderValueComponent)

// --- RGB / Color Node ---
function ShaderColorComponent({ id, data, selected }: FlowNodeProps<ShaderColorNodeData>) {
  const { updateNodeData } = useReactFlow()
  const [color, setColor] = useState<[number, number, number, number]>(
    data.color ?? [1.0, 1.0, 1.0, 1.0]
  )

  useEffect(() => {
    setColor(data.color ?? [1.0, 1.0, 1.0, 1.0])
  }, [data.color])

  const handleChange = useCallback(
    (nextColor: [number, number, number, number]) => {
      setColor(nextColor)
      updateNodeData(id, { color: nextColor })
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

  return (
    <NodeShell
      title="RGB Color"
      icon={Palette}
      size="sm"
      selected={selected}
      ports={<Port type="source" position={Position.Right} id="color" portType="color" style={{ top: "50%" }} />}
    >
      <div className="flex items-center gap-2 pl-1">
        <input
          type="color"
          value={toHex(color)}
          onChange={(e) => handleChange(fromHex(e.target.value, color[3]))}
          className="nodrag h-7 w-12 cursor-pointer rounded border border-line-strong bg-transparent p-0"
          aria-label="Color Picker"
        />
        <span className="num text-2xs text-fg-muted font-mono">{toHex(color).toUpperCase()}</span>
      </div>
    </NodeShell>
  )
}
export const ShaderColorNode = memo(ShaderColorComponent)

// --- Map Range Node ---
function ShaderMapRangeComponent({ id, data, selected }: FlowNodeProps<ShaderMapRangeNodeData>) {
  const { updateNodeData } = useReactFlow()
  const edges = useEdges()
  const isValConnected = edges.some(
    (e) => e.target === id && (e.targetHandle === "value" || !e.targetHandle)
  )

  const [interpolation, setInterpolation] = useState<MapRangeInterpolation>(
    data.interpolation || "linear"
  )
  const [value, setValue] = useState(data.value ?? 0.5)
  const [fromMin, setFromMin] = useState(data.fromMin ?? 0.0)
  const [fromMax, setFromMax] = useState(data.fromMax ?? 1.0)
  const [toMin, setToMin] = useState(data.toMin ?? 0.0)
  const [toMax, setToMax] = useState(data.toMax ?? 1.0)
  const [steps, setSteps] = useState(data.steps ?? 4.0)
  const [clamp, setClamp] = useState(!!data.clamp)

  useEffect(() => {
    setInterpolation(data.interpolation || "linear")
    setValue(data.value ?? 0.5)
    setFromMin(data.fromMin ?? 0.0)
    setFromMax(data.fromMax ?? 1.0)
    setToMin(data.toMin ?? 0.0)
    setToMax(data.toMax ?? 1.0)
    setSteps(data.steps ?? 4.0)
    setClamp(!!data.clamp)
  }, [
    data.interpolation,
    data.value,
    data.fromMin,
    data.fromMax,
    data.toMin,
    data.toMax,
    data.steps,
    data.clamp,
  ])

  const patchData = useCallback(
    (patch: Partial<ShaderMapRangeNodeData>) => {
      if (patch.interpolation !== undefined) setInterpolation(patch.interpolation)
      if (patch.value !== undefined) setValue(patch.value)
      if (patch.fromMin !== undefined) setFromMin(patch.fromMin)
      if (patch.fromMax !== undefined) setFromMax(patch.fromMax)
      if (patch.toMin !== undefined) setToMin(patch.toMin)
      if (patch.toMax !== undefined) setToMax(patch.toMax)
      if (patch.steps !== undefined) setSteps(patch.steps)
      if (patch.clamp !== undefined) setClamp(patch.clamp)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  return (
    <NodeShell
      title="Map Range"
      icon={Sliders}
      size="md"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="value" portType="float" style={{ top: "25%" }} />
          <Port type="source" position={Position.Right} id="value" portType="float" style={{ top: "50%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <select
          value={interpolation}
          onChange={(e) => patchData({ interpolation: e.target.value as MapRangeInterpolation })}
          className={nodeSelectClass}
          aria-label="Map Range Interpolation"
        >
          <option value="linear">Linear</option>
          <option value="smoothstep">Smoothstep</option>
          <option value="smootherstep">Smootherstep</option>
          <option value="stepped">Stepped</option>
        </select>

        {/* Value */}
        <div className="flex items-center justify-between text-2xs text-fg-muted pl-1">
          <span>Value</span>
          {!isValConnected ? (
            <input
              type="number"
              step="0.05"
              value={value}
              onChange={(e) => patchData({ value: parseFloatInput(e.target.value) })}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
              aria-label="Value"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>

        {/* From Range */}
        <div className="flex items-center justify-between text-2xs text-fg-muted pl-1 gap-1">
          <span>From</span>
          <div className="flex gap-1">
            <input
              type="number"
              step="0.1"
              value={fromMin}
              onChange={(e) => patchData({ fromMin: parseFloatInput(e.target.value) })}
              className="nodrag h-5 w-12 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
              title="From Min"
              aria-label="From Min"
            />
            <input
              type="number"
              step="0.1"
              value={fromMax}
              onChange={(e) => patchData({ fromMax: parseFloatInput(e.target.value) })}
              className="nodrag h-5 w-12 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
              title="From Max"
              aria-label="From Max"
            />
          </div>
        </div>

        {/* To Range */}
        <div className="flex items-center justify-between text-2xs text-fg-muted pl-1 gap-1">
          <span>To</span>
          <div className="flex gap-1">
            <input
              type="number"
              step="0.1"
              value={toMin}
              onChange={(e) => patchData({ toMin: parseFloatInput(e.target.value) })}
              className="nodrag h-5 w-12 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
              title="To Min"
              aria-label="To Min"
            />
            <input
              type="number"
              step="0.1"
              value={toMax}
              onChange={(e) => patchData({ toMax: parseFloatInput(e.target.value) })}
              className="nodrag h-5 w-12 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
              title="To Max"
              aria-label="To Max"
            />
          </div>
        </div>

        {interpolation === "stepped" && (
          <div className="flex items-center justify-between text-2xs text-fg-muted pl-1 gap-1">
            <span>Steps</span>
            <input
              type="number"
              min="1"
              step="1"
              value={steps}
              onChange={(e) => patchData({ steps: Math.max(1, parseFloatInput(e.target.value) || 1) })}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
              title="Steps"
              aria-label="Steps"
            />
          </div>
        )}

        <label className="flex items-center gap-1.5 text-2xs text-fg-muted pt-1">
          <input
            type="checkbox"
            checked={clamp}
            onChange={(e) => patchData({ clamp: e.target.checked })}
            className="nodrag rounded border-line-strong accent-brand"
          />
          <span>Clamp Result</span>
        </label>
      </div>
    </NodeShell>
  )
}
export const ShaderMapRangeNode = memo(ShaderMapRangeComponent)
