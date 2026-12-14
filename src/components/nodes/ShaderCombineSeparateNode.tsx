import { memo, useState, useEffect, useCallback } from "react"
import { Layers, Split } from "lucide-react"
import { useEdges, useReactFlow } from "@xyflow/react"
import { NodeShell, Port, Position, nodeSelectClass } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type {
  ShaderCombineXyzNodeData,
  ShaderSeparateXyzNodeData,
  ShaderCombineColorNodeData,
  ShaderSeparateColorNodeData,
} from "@/core/shaderNodes/shaderNodeTypes"

// --- Combine XYZ ---
function ShaderCombineXyzComponent({ id, data, selected }: FlowNodeProps<ShaderCombineXyzNodeData>) {
  const edges = useEdges()
  const { updateNodeData } = useReactFlow()
  const isXConnected = edges.some((e) => e.target === id && e.targetHandle === "x")
  const isYConnected = edges.some((e) => e.target === id && e.targetHandle === "y")
  const isZConnected = edges.some((e) => e.target === id && e.targetHandle === "z")

  const [x, setX] = useState(data.x ?? 0)
  const [y, setY] = useState(data.y ?? 0)
  const [z, setZ] = useState(data.z ?? 0)

  useEffect(() => { setX(data.x ?? 0) }, [data.x])
  useEffect(() => { setY(data.y ?? 0) }, [data.y])
  useEffect(() => { setZ(data.z ?? 0) }, [data.z])

  const commitPatch = useCallback(
    (patch: Partial<ShaderCombineXyzNodeData>) => {
      if (patch.x !== undefined) setX(patch.x)
      if (patch.y !== undefined) setY(patch.y)
      if (patch.z !== undefined) setZ(patch.z)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  return (
    <NodeShell
      title="Combine XYZ"
      icon={Layers}
      size="sm"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="x" portType="float" style={{ top: "30%" }} />
          <Port type="target" position={Position.Left} id="y" portType="float" style={{ top: "55%" }} />
          <Port type="target" position={Position.Left} id="z" portType="float" style={{ top: "80%" }} />
          <Port type="source" position={Position.Right} id="vector" portType="vector" style={{ top: "50%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-1.5 pl-1 text-2xs text-fg-muted">
        <div className="flex items-center justify-between">
          <span>X</span>
          {!isXConnected ? (
            <input
              type="number"
              step="0.1"
              value={x}
              onChange={(e) => {
                const v = parseFloat(e.target.value)
                if (Number.isFinite(v)) commitPatch({ x: v })
              }}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span>Y</span>
          {!isYConnected ? (
            <input
              type="number"
              step="0.1"
              value={y}
              onChange={(e) => {
                const v = parseFloat(e.target.value)
                if (Number.isFinite(v)) commitPatch({ y: v })
              }}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span>Z</span>
          {!isZConnected ? (
            <input
              type="number"
              step="0.1"
              value={z}
              onChange={(e) => {
                const v = parseFloat(e.target.value)
                if (Number.isFinite(v)) commitPatch({ z: v })
              }}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>
      </div>
    </NodeShell>
  )
}
export const ShaderCombineXyzNode = memo(ShaderCombineXyzComponent)

// --- Separate XYZ ---
function ShaderSeparateXyzComponent({ selected }: FlowNodeProps<ShaderSeparateXyzNodeData>) {
  return (
    <NodeShell
      title="Separate XYZ"
      icon={Split}
      size="sm"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="vector" portType="vector" style={{ top: "50%" }} />
          <Port type="source" position={Position.Right} id="x" portType="float" style={{ top: "30%" }} />
          <Port type="source" position={Position.Right} id="y" portType="float" style={{ top: "55%" }} />
          <Port type="source" position={Position.Right} id="z" portType="float" style={{ top: "80%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-1.5 pr-1 text-right text-2xs text-fg-muted">
        <span>X</span>
        <span>Y</span>
        <span>Z</span>
      </div>
    </NodeShell>
  )
}
export const ShaderSeparateXyzNode = memo(ShaderSeparateXyzComponent)

// --- Combine Color ---
function ShaderCombineColorComponent({ id, data, selected }: FlowNodeProps<ShaderCombineColorNodeData>) {
  const edges = useEdges()
  const { updateNodeData } = useReactFlow()
  const isRConnected = edges.some((e) => e.target === id && e.targetHandle === "red")
  const isGConnected = edges.some((e) => e.target === id && e.targetHandle === "green")
  const isBConnected = edges.some((e) => e.target === id && e.targetHandle === "blue")

  const [mode, setMode] = useState<"rgb" | "hsv">(data.mode || "rgb")
  const [red, setRed] = useState(data.red ?? 1.0)
  const [green, setGreen] = useState(data.green ?? 1.0)
  const [blue, setBlue] = useState(data.blue ?? 1.0)

  useEffect(() => { setMode(data.mode || "rgb") }, [data.mode])
  useEffect(() => { setRed(data.red ?? 1.0) }, [data.red])
  useEffect(() => { setGreen(data.green ?? 1.0) }, [data.green])
  useEffect(() => { setBlue(data.blue ?? 1.0) }, [data.blue])

  const commitPatch = useCallback(
    (patch: Partial<ShaderCombineColorNodeData>) => {
      if (patch.mode !== undefined) setMode(patch.mode)
      if (patch.red !== undefined) setRed(patch.red)
      if (patch.green !== undefined) setGreen(patch.green)
      if (patch.blue !== undefined) setBlue(patch.blue)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  const isHsv = mode === "hsv"

  return (
    <NodeShell
      title="Combine Color"
      icon={Layers}
      size="sm"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="red" portType="float" style={{ top: "38%" }} />
          <Port type="target" position={Position.Left} id="green" portType="float" style={{ top: "61%" }} />
          <Port type="target" position={Position.Left} id="blue" portType="float" style={{ top: "84%" }} />
          <Port type="source" position={Position.Right} id="color" portType="color" style={{ top: "55%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-1.5 pl-1 text-2xs text-fg-muted">
        <select
          value={mode}
          onChange={(e) => commitPatch({ mode: e.target.value as "rgb" | "hsv" })}
          className={nodeSelectClass}
          aria-label="Combine Color Mode"
        >
          <option value="rgb">RGB</option>
          <option value="hsv">HSV</option>
        </select>
        <div className="flex items-center justify-between">
          <span>{isHsv ? "Hue" : "Red"}</span>
          {!isRConnected ? (
            <input
              type="number"
              step="0.05"
              min="0"
              max="1"
              value={red}
              onChange={(e) => {
                const v = parseFloat(e.target.value)
                if (Number.isFinite(v)) commitPatch({ red: v })
              }}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span>{isHsv ? "Sat" : "Green"}</span>
          {!isGConnected ? (
            <input
              type="number"
              step="0.05"
              min="0"
              max="1"
              value={green}
              onChange={(e) => {
                const v = parseFloat(e.target.value)
                if (Number.isFinite(v)) commitPatch({ green: v })
              }}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>
        <div className="flex items-center justify-between">
          <span>{isHsv ? "Val" : "Blue"}</span>
          {!isBConnected ? (
            <input
              type="number"
              step="0.05"
              min="0"
              max="1"
              value={blue}
              onChange={(e) => {
                const v = parseFloat(e.target.value)
                if (Number.isFinite(v)) commitPatch({ blue: v })
              }}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>
      </div>
    </NodeShell>
  )
}
export const ShaderCombineColorNode = memo(ShaderCombineColorComponent)

// --- Separate Color ---
function ShaderSeparateColorComponent({ id, data, selected }: FlowNodeProps<ShaderSeparateColorNodeData>) {
  const { updateNodeData } = useReactFlow()
  const [mode, setMode] = useState<"rgb" | "hsv">(data.mode || "rgb")

  useEffect(() => { setMode(data.mode || "rgb") }, [data.mode])

  const commitMode = useCallback(
    (nextMode: "rgb" | "hsv") => {
      setMode(nextMode)
      updateNodeData(id, { mode: nextMode })
    },
    [id, updateNodeData]
  )

  const isHsv = mode === "hsv"

  return (
    <NodeShell
      title="Separate Color"
      icon={Split}
      size="sm"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="color" portType="color" style={{ top: "55%" }} />
          <Port type="source" position={Position.Right} id="red" portType="float" style={{ top: "38%" }} />
          <Port type="source" position={Position.Right} id="green" portType="float" style={{ top: "61%" }} />
          <Port type="source" position={Position.Right} id="blue" portType="float" style={{ top: "84%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-1.5 text-2xs text-fg-muted">
        <select
          value={mode}
          onChange={(e) => commitMode(e.target.value as "rgb" | "hsv")}
          className={nodeSelectClass}
          aria-label="Separate Color Mode"
        >
          <option value="rgb">RGB</option>
          <option value="hsv">HSV</option>
        </select>
        <div className="flex flex-col gap-1.5 pr-1 text-right">
          <span>{isHsv ? "Hue" : "Red"}</span>
          <span>{isHsv ? "Sat" : "Green"}</span>
          <span>{isHsv ? "Val" : "Blue"}</span>
        </div>
      </div>
    </NodeShell>
  )
}
export const ShaderSeparateColorNode = memo(ShaderSeparateColorComponent)
