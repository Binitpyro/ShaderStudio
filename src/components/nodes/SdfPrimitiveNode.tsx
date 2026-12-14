import { memo, useCallback } from "react"
import { useReactFlow } from "@xyflow/react"
import { Label, Slider } from "@/components/ui"
import { NodeShell, Port, Position } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import { cn } from "@/lib/utils"
import { Shapes } from "lucide-react"
import type { SdfPrimitiveNodeData } from "@/core/graphCompiler"
import type { SdfPrimitiveType } from "@/core/sdf/sdfPrimitives"
import { DEFAULT_PRIMITIVE_PARAMS } from "@/core/sdf/sdfPrimitives"

const PRIMITIVE_TYPES: Array<{ id: SdfPrimitiveType; label: string }> = [
  { id: "sphere", label: "Sphere" },
  { id: "box", label: "Box" },
  { id: "torus", label: "Torus" },
  { id: "cylinder", label: "Cylinder" },
  { id: "capsule", label: "Capsule" },
  { id: "plane", label: "Plane" },
]

function SdfPrimitiveNodeComponent({ id, data, selected }: FlowNodeProps<SdfPrimitiveNodeData>) {
  const primitiveType = data.primitiveType || "sphere"
  const params = data.params || DEFAULT_PRIMITIVE_PARAMS[primitiveType]

  const { updateNodeData } = useReactFlow()

  // React Flow owns node data: update through its API instead of mutating props.
  const updateData = useCallback(
    (newType: SdfPrimitiveType, newParams: any) => {
      updateNodeData(id, { primitiveType: newType, params: newParams })
    },
    [id, updateNodeData]
  )

  const handleTypeChange = (newType: SdfPrimitiveType) => {
    const defaultParams = { ...DEFAULT_PRIMITIVE_PARAMS[newType] }
    updateData(newType, defaultParams)
  }

  const handleOffsetChange = (axis: 0 | 1 | 2, val: number) => {
    const newOffset: [number, number, number] = [
      axis === 0 ? val : (params.offset?.[0] ?? 0),
      axis === 1 ? val : (params.offset?.[1] ?? 0),
      axis === 2 ? val : (params.offset?.[2] ?? 0),
    ]
    updateData(primitiveType, { ...params, offset: newOffset })
  }

  const handleRadiusChange = (radius: number) => {
    updateData(primitiveType, { ...params, radius })
  }

  const handleMajorRadiusChange = (majorRadius: number) => {
    updateData(primitiveType, { ...params, majorRadius })
  }

  const handleMinorRadiusChange = (minorRadius: number) => {
    updateData(primitiveType, { ...params, minorRadius })
  }

  const handleBoxSizeChange = (axis: 0 | 1 | 2, val: number) => {
    const curSize = params.size ?? [0.8, 0.8, 0.8]
    const newSize: [number, number, number] = [
      axis === 0 ? val : curSize[0],
      axis === 1 ? val : curSize[1],
      axis === 2 ? val : curSize[2],
    ]
    updateData(primitiveType, { ...params, size: newSize })
  }

  const handleHeightChange = (height: number) => {
    updateData(primitiveType, { ...params, height })
  }

  const handleCapsuleEndChange = (end: "capsuleA" | "capsuleB", axis: 0 | 1 | 2, val: number) => {
    const fallback: [number, number, number] = end === "capsuleA" ? [0, -0.6, 0] : [0, 0.6, 0]
    const cur = params[end] ?? fallback
    const next: [number, number, number] = [
      axis === 0 ? val : cur[0],
      axis === 1 ? val : cur[1],
      axis === 2 ? val : cur[2],
    ]
    updateData(primitiveType, { ...params, [end]: next })
  }

  const handlePlaneNormalChange = (axis: 0 | 1 | 2, val: number) => {
    const cur = params.planeNormal ?? [0, 1, 0]
    const next: [number, number, number] = [
      axis === 0 ? val : cur[0],
      axis === 1 ? val : cur[1],
      axis === 2 ? val : cur[2],
    ]
    updateData(primitiveType, { ...params, planeNormal: next })
  }

  const handlePlaneDistanceChange = (planeDistance: number) => {
    updateData(primitiveType, { ...params, planeDistance })
  }

  const row = (label: string, value: string, slider: React.ReactNode) => (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between">
        <Label className="text-xs">{label}</Label>
        <span className="num text-xs text-fg-muted">{value}</span>
      </div>
      {slider}
    </div>
  )

  return (
    <NodeShell
      title="SDF Primitive"
      icon={Shapes}
      selected={selected}
      meta={<span>{primitiveType}</span>}
      ports={<Port type="source" position={Position.Right} id="sdf" portType="geometry" />}
    >
      <div className="grid grid-cols-3 gap-1">
        {PRIMITIVE_TYPES.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => handleTypeChange(p.id)}
            aria-pressed={primitiveType === p.id}
            className={cn(
              "h-7 truncate rounded-md px-1 text-2xs font-medium transition-colors nodrag",
              primitiveType === p.id ? "bg-brand text-brand-fg" : "bg-raised text-fg-muted hover:bg-hover hover:text-fg"
            )}
          >
            {p.label}
          </button>
        ))}
      </div>

      {primitiveType === "sphere" &&
        row("Radius", (params.radius ?? 1.0).toFixed(2),
          <Slider value={[params.radius ?? 1.0]} min={0.1} max={3.0} step={0.05} onValueChange={([v]) => handleRadiusChange(v)} />)}

      {primitiveType === "box" && (
        <div className="flex flex-col gap-1.5">
          {(["X", "Y", "Z"] as const).map((axisLabel, axisIdx) => {
            const val = (params.size ?? [0.8, 0.8, 0.8])[axisIdx] ?? 0.8
            return (
              <div key={axisLabel}>
                {row(`Half-extent ${axisLabel}`, val.toFixed(2),
                  <Slider value={[val]} min={0.1} max={2.5} step={0.05} onValueChange={([v]) => handleBoxSizeChange(axisIdx as 0 | 1 | 2, v)} />)}
              </div>
            )
          })}
        </div>
      )}

      {primitiveType === "torus" && (
        <>
          {row("Major radius", (params.majorRadius ?? 1.0).toFixed(2),
            <Slider value={[params.majorRadius ?? 1.0]} min={0.2} max={3.0} step={0.05} onValueChange={([v]) => handleMajorRadiusChange(v)} />)}
          {row("Minor radius", (params.minorRadius ?? 0.35).toFixed(2),
            <Slider value={[params.minorRadius ?? 0.35]} min={0.05} max={1.0} step={0.02} onValueChange={([v]) => handleMinorRadiusChange(v)} />)}
        </>
      )}

      {primitiveType === "cylinder" && (
        <>
          {row("Radius", (params.radius ?? 0.7).toFixed(2),
            <Slider value={[params.radius ?? 0.7]} min={0.1} max={3.0} step={0.05} onValueChange={([v]) => handleRadiusChange(v)} />)}
          {row("Half-height", (params.height ?? 1.0).toFixed(2),
            <Slider value={[params.height ?? 1.0]} min={0.1} max={3.0} step={0.05} onValueChange={([v]) => handleHeightChange(v)} />)}
        </>
      )}

      {primitiveType === "capsule" && (
        <>
          {row("Radius", (params.radius ?? 0.4).toFixed(2),
            <Slider value={[params.radius ?? 0.4]} min={0.05} max={2.0} step={0.05} onValueChange={([v]) => handleRadiusChange(v)} />)}
          {row("Start Y", (params.capsuleA?.[1] ?? -0.6).toFixed(2),
            <Slider value={[params.capsuleA?.[1] ?? -0.6]} min={-2.5} max={2.5} step={0.05} onValueChange={([v]) => handleCapsuleEndChange("capsuleA", 1, v)} />)}
          {row("End Y", (params.capsuleB?.[1] ?? 0.6).toFixed(2),
            <Slider value={[params.capsuleB?.[1] ?? 0.6]} min={-2.5} max={2.5} step={0.05} onValueChange={([v]) => handleCapsuleEndChange("capsuleB", 1, v)} />)}
        </>
      )}

      {primitiveType === "plane" && (
        <>
          {row("Distance", (params.planeDistance ?? 0.0).toFixed(2),
            <Slider value={[params.planeDistance ?? 0.0]} min={-3.0} max={3.0} step={0.05} onValueChange={([v]) => handlePlaneDistanceChange(v)} />)}
          {(["X", "Y", "Z"] as const).map((axisLabel, axisIdx) => {
            const val = (params.planeNormal ?? [0, 1, 0])[axisIdx] ?? 0
            return (
              <div key={axisLabel}>
                {row(`Normal ${axisLabel}`, val.toFixed(2),
                  <Slider value={[val]} min={-1.0} max={1.0} step={0.05} onValueChange={([v]) => handlePlaneNormalChange(axisIdx as 0 | 1 | 2, v)} />)}
              </div>
            )
          })}
        </>
      )}

      <div className="flex flex-col gap-1.5 border-t border-line pt-2">
        {(["X", "Y", "Z"] as const).map((axisLabel, axisIdx) => {
          const val = (params.offset ?? [0, 0, 0])[axisIdx] ?? 0
          return (
            <div key={axisLabel}>
              {row(`Offset ${axisLabel}`, val.toFixed(1),
                <Slider value={[val]} min={-3.0} max={3.0} step={0.1} onValueChange={([v]) => handleOffsetChange(axisIdx as 0 | 1 | 2, v)} />)}
            </div>
          )
        })}
      </div>
    </NodeShell>
  )
}

export const SdfPrimitiveNode = memo(SdfPrimitiveNodeComponent)
