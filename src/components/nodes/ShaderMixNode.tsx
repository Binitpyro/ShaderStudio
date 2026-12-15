import { memo, useState, useEffect, useCallback } from "react"
import { Blend } from "lucide-react"
import { useEdges, useReactFlow } from "@xyflow/react"
import { NodeShell, Port, Position, nodeRangeClass } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type { ShaderMixNodeData, MixDataType, MixBlendMode } from "@/core/shaderNodes/shaderNodeTypes"

const BLEND_MODES: { value: MixBlendMode; label: string }[] = [
  { value: "mix", label: "Mix" },
  { value: "darken", label: "Darken" },
  { value: "multiply", label: "Multiply" },
  { value: "lighten", label: "Lighten" },
  { value: "screen", label: "Screen" },
  { value: "color_dodge", label: "Color Dodge" },
  { value: "add", label: "Add" },
  { value: "overlay", label: "Overlay" },
  { value: "soft_light", label: "Soft Light" },
  { value: "linear_light", label: "Linear Light" },
  { value: "difference", label: "Difference" },
  { value: "subtract", label: "Subtract" },
  { value: "divide", label: "Divide" },
]

function toHex(c: [number, number, number, number] | undefined): string {
  if (!c) return "#ffffff"
  const r = Math.round(c[0] * 255).toString(16).padStart(2, "0")
  const g = Math.round(c[1] * 255).toString(16).padStart(2, "0")
  const b = Math.round(c[2] * 255).toString(16).padStart(2, "0")
  return `#${r}${g}${b}`
}

function fromHex(hex: string, alpha = 1.0): [number, number, number, number] {
  const val = hex.replace("#", "")
  const r = parseInt(val.substring(0, 2), 16) / 255 || 0
  const g = parseInt(val.substring(2, 4), 16) / 255 || 0
  const b = parseInt(val.substring(4, 6), 16) / 255 || 0
  return [r, g, b, alpha]
}

function ShaderMixNodeComponent({ id, data, selected }: FlowNodeProps<ShaderMixNodeData>) {
  const edges = useEdges()
  const { updateNodeData } = useReactFlow()
  const isFacConnected = edges.some((e) => e.target === id && e.targetHandle === "factor")
  const isAConnected = edges.some((e) => e.target === id && (e.targetHandle === "a" || !e.targetHandle))
  const isBConnected = edges.some((e) => e.target === id && e.targetHandle === "b")

  const [dType, setDType] = useState<MixDataType>(data.dataType || "color")
  const [blendMode, setBlendMode] = useState<MixBlendMode>(data.blendMode || "mix")
  const [factor, setFactor] = useState<number>(data.factor ?? 0.5)
  const [clampFactor, setClampFactor] = useState<boolean>(!!data.clampFactor)
  const [floatA, setFloatA] = useState<number>(data.floatA ?? 0.0)
  const [floatB, setFloatB] = useState<number>(data.floatB ?? 1.0)
  const [vectorA, setVectorA] = useState<[number, number, number]>(data.vectorA ?? [0, 0, 0])
  const [vectorB, setVectorB] = useState<[number, number, number]>(data.vectorB ?? [1, 1, 1])
  const [colorA, setColorA] = useState<[number, number, number, number]>(data.colorA ?? [0, 0, 0, 1])
  const [colorB, setColorB] = useState<[number, number, number, number]>(data.colorB ?? [1, 1, 1, 1])

  useEffect(() => { setDType(data.dataType || "color") }, [data.dataType])
  useEffect(() => { setBlendMode(data.blendMode || "mix") }, [data.blendMode])
  useEffect(() => { setFactor(data.factor ?? 0.5) }, [data.factor])
  useEffect(() => { setClampFactor(!!data.clampFactor) }, [data.clampFactor])
  useEffect(() => { setFloatA(data.floatA ?? 0.0) }, [data.floatA])
  useEffect(() => { setFloatB(data.floatB ?? 1.0) }, [data.floatB])
  useEffect(() => { setVectorA(data.vectorA ?? [0, 0, 0]) }, [data.vectorA])
  useEffect(() => { setVectorB(data.vectorB ?? [1, 1, 1]) }, [data.vectorB])
  useEffect(() => { setColorA(data.colorA ?? [0, 0, 0, 1]) }, [data.colorA])
  useEffect(() => { setColorB(data.colorB ?? [1, 1, 1, 1]) }, [data.colorB])

  const commitPatch = useCallback(
    (patch: Partial<ShaderMixNodeData>) => {
      if (patch.dataType !== undefined) setDType(patch.dataType)
      if (patch.blendMode !== undefined) setBlendMode(patch.blendMode)
      if (patch.factor !== undefined) setFactor(patch.factor)
      if (patch.clampFactor !== undefined) setClampFactor(patch.clampFactor)
      if (patch.floatA !== undefined) setFloatA(patch.floatA)
      if (patch.floatB !== undefined) setFloatB(patch.floatB)
      if (patch.vectorA !== undefined) setVectorA(patch.vectorA)
      if (patch.vectorB !== undefined) setVectorB(patch.vectorB)
      if (patch.colorA !== undefined) setColorA(patch.colorA)
      if (patch.colorB !== undefined) setColorB(patch.colorB)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  const portType = dType === "float" ? "float" : dType === "vector" ? "vector" : "color"

  return (
    <NodeShell
      title="Mix"
      icon={Blend}
      size="md"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="factor" portType="float" style={{ top: "32%" }} />
          <Port type="target" position={Position.Left} id="a" portType={portType} style={{ top: "58%" }} />
          <Port type="target" position={Position.Left} id="b" portType={portType} style={{ top: "84%" }} />
          <Port type="source" position={Position.Right} id="result" portType={portType} style={{ top: "50%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="flex gap-2">
          <select
            value={dType}
            onChange={(e) => commitPatch({ dataType: e.target.value as MixDataType })}
            className="nodrag h-7 flex-1 rounded-md border border-line-strong bg-raised px-2 text-xs text-fg"
            aria-label="Mix Data Type"
          >
            <option value="color">Color</option>
            <option value="vector">Vector</option>
            <option value="float">Float</option>
          </select>

          {dType === "color" && (
            <select
              value={blendMode}
              onChange={(e) => commitPatch({ blendMode: e.target.value as MixBlendMode })}
              className="nodrag h-7 flex-1 rounded-md border border-line-strong bg-raised px-2 text-xs text-fg"
              aria-label="Mix Blend Mode"
            >
              {BLEND_MODES.map((bm) => (
                <option key={bm.value} value={bm.value}>
                  {bm.label}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Factor */}
        <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between items-center">
            <span>Factor</span>
            <span className="num text-fg">{factor.toFixed(2)}</span>
          </div>
          {!isFacConnected && (
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={factor}
              onChange={(e) => {
                const v = parseFloat(e.target.value)
                if (Number.isFinite(v)) commitPatch({ factor: v })
              }}
              className={nodeRangeClass}
              aria-label="Mix Factor"
            />
          )}
          <label className="flex items-center gap-1.5 text-2xs text-fg-muted pt-0.5">
            <input
              type="checkbox"
              checked={clampFactor}
              onChange={(e) => commitPatch({ clampFactor: e.target.checked })}
              className="nodrag rounded border-line-strong accent-brand"
            />
            <span>Clamp Factor</span>
          </label>
        </div>

        {/* Input A */}
        <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
          <div className="flex items-center justify-between">
            <span>A</span>
            {!isAConnected ? (
              dType === "color" ? (
                <input
                  type="color"
                  value={toHex(colorA)}
                  onChange={(e) => commitPatch({ colorA: fromHex(e.target.value, colorA[3] ?? 1.0) })}
                  className="nodrag h-6 w-12 cursor-pointer rounded border border-line-strong bg-transparent p-0"
                  aria-label="Mix Color A"
                />
              ) : dType === "float" ? (
                <input
                  type="number"
                  step="0.1"
                  value={floatA}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (Number.isFinite(v)) commitPatch({ floatA: v })
                  }}
                  className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
                  aria-label="Mix Float A"
                />
              ) : null
            ) : (
              <span className="text-3xs text-fg-subtle italic">connected</span>
            )}
          </div>
          {!isAConnected && dType === "vector" && (
            <div className="flex gap-1">
              {[0, 1, 2].map((idx) => (
                <input
                  key={idx}
                  type="number"
                  step="0.1"
                  value={vectorA[idx] ?? 0}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (!Number.isFinite(v)) return
                    const next = [...vectorA] as [number, number, number]
                    next[idx] = v
                    commitPatch({ vectorA: next })
                  }}
                  className="nodrag h-5 w-full rounded border border-line-strong bg-raised px-1 text-center text-xs text-fg"
                  aria-label={`Mix Vector A ${["X", "Y", "Z"][idx]}`}
                />
              ))}
            </div>
          )}
        </div>

        {/* Input B */}
        <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
          <div className="flex items-center justify-between">
            <span>B</span>
            {!isBConnected ? (
              dType === "color" ? (
                <input
                  type="color"
                  value={toHex(colorB)}
                  onChange={(e) => commitPatch({ colorB: fromHex(e.target.value, colorB[3] ?? 1.0) })}
                  className="nodrag h-6 w-12 cursor-pointer rounded border border-line-strong bg-transparent p-0"
                  aria-label="Mix Color B"
                />
              ) : dType === "float" ? (
                <input
                  type="number"
                  step="0.1"
                  value={floatB}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (Number.isFinite(v)) commitPatch({ floatB: v })
                  }}
                  className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
                  aria-label="Mix Float B"
                />
              ) : null
            ) : (
              <span className="text-3xs text-fg-subtle italic">connected</span>
            )}
          </div>
          {!isBConnected && dType === "vector" && (
            <div className="flex gap-1">
              {[0, 1, 2].map((idx) => (
                <input
                  key={idx}
                  type="number"
                  step="0.1"
                  value={vectorB[idx] ?? 1}
                  onChange={(e) => {
                    const v = parseFloat(e.target.value)
                    if (!Number.isFinite(v)) return
                    const next = [...vectorB] as [number, number, number]
                    next[idx] = v
                    commitPatch({ vectorB: next })
                  }}
                  className="nodrag h-5 w-full rounded border border-line-strong bg-raised px-1 text-center text-xs text-fg"
                  aria-label={`Mix Vector B ${["X", "Y", "Z"][idx]}`}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </NodeShell>
  )
}

export const ShaderMixNode = memo(ShaderMixNodeComponent)
