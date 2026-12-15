import { memo, useCallback, useEffect, useState } from "react"
import { Sparkles } from "lucide-react"
import { useEdges, useReactFlow } from "@xyflow/react"
import { NodeShell, Port, Position, nodeRangeClass } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type { ShaderPrincipledBsdfNodeData } from "@/core/shaderNodes/shaderNodeTypes"

function parseFloatOr(raw: string, fallback: number): number {
  const parsed = parseFloat(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

function ShaderPrincipledBsdfComponent({ id, data, selected }: FlowNodeProps<ShaderPrincipledBsdfNodeData>) {
  const { updateNodeData } = useReactFlow()
  const edges = useEdges()
  const isColorConnected = edges.some((e) => e.target === id && e.targetHandle === "base_color")
  const isMetConnected = edges.some((e) => e.target === id && e.targetHandle === "metallic")
  const isRouConnected = edges.some((e) => e.target === id && e.targetHandle === "roughness")
  const isIorConnected = edges.some((e) => e.target === id && e.targetHandle === "ior")
  const isNormConnected = edges.some((e) => e.target === id && e.targetHandle === "normal")
  const isEmiConnected = edges.some((e) => e.target === id && e.targetHandle === "emission_color")
  const isEmiStrConnected = edges.some((e) => e.target === id && e.targetHandle === "emission_strength")
  const isAlphaConnected = edges.some((e) => e.target === id && e.targetHandle === "alpha")

  const [baseColor, setBaseColor] = useState<[number, number, number, number]>(
    data.baseColor ?? [0.8, 0.8, 0.8, 1.0]
  )
  const [metallic, setMetallic] = useState(data.metallic ?? 0.0)
  const [roughness, setRoughness] = useState(data.roughness ?? 0.5)
  const [ior, setIor] = useState(data.ior ?? 1.45)
  const [emissionColor, setEmissionColor] = useState<[number, number, number, number]>(
    data.emissionColor ?? [0.0, 0.0, 0.0, 1.0]
  )
  const [emissionStrength, setEmissionStrength] = useState(data.emissionStrength ?? 0.0)
  const [alpha, setAlpha] = useState(data.alpha ?? 1.0)

  useEffect(() => {
    setBaseColor(data.baseColor ?? [0.8, 0.8, 0.8, 1.0])
    setMetallic(data.metallic ?? 0.0)
    setRoughness(data.roughness ?? 0.5)
    setIor(data.ior ?? 1.45)
    setEmissionColor(data.emissionColor ?? [0.0, 0.0, 0.0, 1.0])
    setEmissionStrength(data.emissionStrength ?? 0.0)
    setAlpha(data.alpha ?? 1.0)
  }, [
    data.baseColor,
    data.metallic,
    data.roughness,
    data.ior,
    data.emissionColor,
    data.emissionStrength,
    data.alpha,
  ])

  const patchData = useCallback(
    (patch: Partial<ShaderPrincipledBsdfNodeData>) => {
      if (patch.baseColor !== undefined) setBaseColor(patch.baseColor)
      if (patch.metallic !== undefined) setMetallic(patch.metallic)
      if (patch.roughness !== undefined) setRoughness(patch.roughness)
      if (patch.ior !== undefined) setIor(patch.ior)
      if (patch.emissionColor !== undefined) setEmissionColor(patch.emissionColor)
      if (patch.emissionStrength !== undefined) setEmissionStrength(patch.emissionStrength)
      if (patch.alpha !== undefined) setAlpha(patch.alpha)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  const toHex = (c: [number, number, number, number] | undefined) => {
    if (!c) return "#cccccc"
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
      title="Principled BSDF"
      icon={Sparkles}
      size="md"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="base_color" portType="color" style={{ top: "10%" }} />
          <Port type="target" position={Position.Left} id="metallic" portType="float" style={{ top: "22%" }} />
          <Port type="target" position={Position.Left} id="roughness" portType="float" style={{ top: "34%" }} />
          <Port type="target" position={Position.Left} id="ior" portType="float" style={{ top: "46%" }} />
          <Port type="target" position={Position.Left} id="normal" portType="vector" style={{ top: "58%" }} />
          <Port type="target" position={Position.Left} id="emission_color" portType="color" style={{ top: "70%" }} />
          <Port type="target" position={Position.Left} id="emission_strength" portType="float" style={{ top: "82%" }} />
          <Port type="target" position={Position.Left} id="alpha" portType="float" style={{ top: "94%" }} />
          <Port type="source" position={Position.Right} id="shader" portType="shader" style={{ top: "50%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {/* Base Color */}
        <div className="flex items-center justify-between text-2xs text-fg-muted pl-1">
          <span>Base Color</span>
          {!isColorConnected ? (
            <input
              type="color"
              value={toHex(baseColor)}
              onChange={(e) => patchData({ baseColor: fromHex(e.target.value, baseColor[3]) })}
              className="nodrag h-5 w-10 cursor-pointer rounded border border-line-strong bg-transparent p-0"
              aria-label="Base Color"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>

        {/* Metallic */}
        <div className="flex flex-col gap-0.5 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between items-center">
            <span>Metallic</span>
            <span className="num text-fg">
              {isMetConnected ? "connected" : metallic.toFixed(2)}
            </span>
          </div>
          {!isMetConnected && (
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={metallic}
              onChange={(e) => patchData({ metallic: parseFloatOr(e.target.value, 0) })}
              className={nodeRangeClass}
              aria-label="Metallic"
            />
          )}
        </div>

        {/* Roughness */}
        <div className="flex flex-col gap-0.5 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between items-center">
            <span>Roughness</span>
            <span className="num text-fg">
              {isRouConnected ? "connected" : roughness.toFixed(2)}
            </span>
          </div>
          {!isRouConnected && (
            <input
              type="range"
              min="0.0"
              max="1.0"
              step="0.01"
              value={roughness}
              onChange={(e) => patchData({ roughness: parseFloatOr(e.target.value, 0.5) })}
              className={nodeRangeClass}
              aria-label="Roughness"
            />
          )}
        </div>

        {/* IOR */}
        <div className="flex flex-col gap-0.5 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between items-center">
            <span>IOR</span>
            <span className="num text-fg">
              {isIorConnected ? "connected" : ior.toFixed(2)}
            </span>
          </div>
          {!isIorConnected && (
            <input
              type="range"
              min="1.0"
              max="3.0"
              step="0.01"
              value={ior}
              onChange={(e) => patchData({ ior: parseFloatOr(e.target.value, 1.45) })}
              className={nodeRangeClass}
              aria-label="IOR"
            />
          )}
        </div>

        {/* Normal */}
        <div className="flex items-center justify-between text-2xs text-fg-muted pl-1">
          <span>Normal</span>
          <span className="text-3xs text-fg-subtle italic">
            {isNormConnected ? "connected" : "default geometry"}
          </span>
        </div>

        {/* Emission Color */}
        <div className="flex items-center justify-between text-2xs text-fg-muted pl-1">
          <span>Emission</span>
          {!isEmiConnected ? (
            <input
              type="color"
              value={toHex(emissionColor)}
              onChange={(e) => patchData({ emissionColor: fromHex(e.target.value, emissionColor[3]) })}
              className="nodrag h-5 w-10 cursor-pointer rounded border border-line-strong bg-transparent p-0"
              aria-label="Emission Color"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>

        {/* Emission Strength */}
        <div className="flex flex-col gap-0.5 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between items-center">
            <span>Emission Strength</span>
            <span className="num text-fg">
              {isEmiStrConnected ? "connected" : emissionStrength.toFixed(2)}
            </span>
          </div>
          {!isEmiStrConnected && (
            <input
              type="range"
              min="0"
              max="10"
              step="0.1"
              value={emissionStrength}
              onChange={(e) => patchData({ emissionStrength: parseFloatOr(e.target.value, 0) })}
              className={nodeRangeClass}
              aria-label="Emission Strength"
            />
          )}
        </div>

        {/* Alpha */}
        <div className="flex flex-col gap-0.5 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between items-center">
            <span>Alpha</span>
            <span className="num text-fg">
              {isAlphaConnected ? "connected" : alpha.toFixed(2)}
            </span>
          </div>
          {!isAlphaConnected && (
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={alpha}
              onChange={(e) => patchData({ alpha: parseFloatOr(e.target.value, 1.0) })}
              className={nodeRangeClass}
              aria-label="Alpha"
            />
          )}
        </div>
      </div>
    </NodeShell>
  )
}

export const ShaderPrincipledBsdfNode = memo(ShaderPrincipledBsdfComponent)
