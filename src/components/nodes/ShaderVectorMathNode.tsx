import { memo, useState, useEffect, useCallback } from "react"
import { Compass } from "lucide-react"
import { useEdges, useReactFlow } from "@xyflow/react"
import { NodeShell, Port, Position, nodeSelectClass } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type { ShaderVectorMathNodeData, VectorMathOperation } from "@/core/shaderNodes/shaderNodeTypes"

const OPERATIONS: { value: VectorMathOperation; label: string }[] = [
  { value: "add", label: "Add" },
  { value: "subtract", label: "Subtract" },
  { value: "multiply", label: "Multiply" },
  { value: "divide", label: "Divide" },
  { value: "cross_product", label: "Cross Product" },
  { value: "dot_product", label: "Dot Product" },
  { value: "distance", label: "Distance" },
  { value: "length", label: "Length" },
  { value: "scale", label: "Scale" },
  { value: "normalize", label: "Normalize" },
  { value: "reflect", label: "Reflect" },
  { value: "refract", label: "Refract" },
  { value: "absolute", label: "Absolute" },
  { value: "minimum", label: "Minimum" },
  { value: "maximum", label: "Maximum" },
  { value: "floor", label: "Floor" },
  { value: "ceil", label: "Ceil" },
  { value: "fraction", label: "Fraction" },
  { value: "modulo", label: "Modulo" },
  { value: "sine", label: "Sine" },
  { value: "cosine", label: "Cosine" },
]

const UNARY_OPS = new Set<VectorMathOperation>([
  "length",
  "normalize",
  "absolute",
  "floor",
  "ceil",
  "fraction",
  "sine",
  "cosine",
])

const SCALAR_ONLY_OPS = new Set<VectorMathOperation>(["dot_product", "distance", "length"])

function ShaderVectorMathNodeComponent({ id, data, selected }: FlowNodeProps<ShaderVectorMathNodeData>) {
  const edges = useEdges()
  const { updateNodeData } = useReactFlow()
  const isV1Connected = edges.some((e) => e.target === id && (e.targetHandle === "vector1" || !e.targetHandle))
  const isV2Connected = edges.some((e) => e.target === id && e.targetHandle === "vector2")
  const isScaleConnected = edges.some((e) => e.target === id && e.targetHandle === "scale")

  const [operation, setOperation] = useState<VectorMathOperation>(data.operation || "add")
  const [vector1, setVector1] = useState<[number, number, number]>(data.vector1 || [0, 0, 0])
  const [vector2, setVector2] = useState<[number, number, number]>(data.vector2 || [0, 0, 0])
  const [scale, setScale] = useState<number>(data.scale ?? 1.0)

  useEffect(() => {
    setOperation(data.operation || "add")
  }, [data.operation])

  useEffect(() => {
    setVector1(data.vector1 || [0, 0, 0])
  }, [data.vector1])

  useEffect(() => {
    setVector2(data.vector2 || [0, 0, 0])
  }, [data.vector2])

  useEffect(() => {
    setScale(data.scale ?? 1.0)
  }, [data.scale])

  const commitPatch = useCallback(
    (patch: Partial<ShaderVectorMathNodeData>) => {
      if (patch.operation !== undefined) setOperation(patch.operation)
      if (patch.vector1 !== undefined) setVector1(patch.vector1)
      if (patch.vector2 !== undefined) setVector2(patch.vector2)
      if (patch.scale !== undefined) setScale(patch.scale)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  const isUnary = UNARY_OPS.has(operation)
  const isScalarOnly = SCALAR_ONLY_OPS.has(operation)
  const hasScaleInput = operation === "scale" || operation === "refract"

  return (
    <NodeShell
      title="Vector Math"
      icon={Compass}
      size="md"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="vector1" portType="vector" style={{ top: "35%" }} />
          {!isUnary && (
            <Port type="target" position={Position.Left} id="vector2" portType="vector" style={{ top: "60%" }} />
          )}
          {hasScaleInput && (
            <Port type="target" position={Position.Left} id="scale" portType="float" style={{ top: "82%" }} />
          )}
          {!isScalarOnly && (
            <Port type="source" position={Position.Right} id="vector" portType="vector" style={{ top: "40%" }} />
          )}
          <Port type="source" position={Position.Right} id="value" portType="float" style={{ top: isScalarOnly ? "50%" : "70%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <select
          value={operation}
          onChange={(e) => commitPatch({ operation: e.target.value as VectorMathOperation })}
          className={nodeSelectClass}
          aria-label="Vector Math Operation"
        >
          {OPERATIONS.map((op) => (
            <option key={op.value} value={op.value}>
              {op.label}
            </option>
          ))}
        </select>

        {/* Vector 1 */}
        <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between">
            <span>Vector 1</span>
            {isV1Connected && <span className="text-3xs text-fg-subtle italic">connected</span>}
          </div>
          {!isV1Connected && (
            <div className="flex gap-1">
              {[0, 1, 2].map((idx) => (
                <input
                  key={idx}
                  type="number"
                  step="0.1"
                  value={vector1[idx] ?? 0}
                  onChange={(e) => {
                    const parsed = parseFloat(e.target.value)
                    if (!Number.isFinite(parsed)) return
                    const next = [...vector1] as [number, number, number]
                    next[idx] = parsed
                    commitPatch({ vector1: next })
                  }}
                  className="nodrag h-5 w-full rounded border border-line-strong bg-raised px-1 text-center text-xs text-fg"
                />
              ))}
            </div>
          )}
        </div>

        {/* Vector 2 */}
        {!isUnary && (
          <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
            <div className="flex justify-between">
              <span>Vector 2</span>
              {isV2Connected && <span className="text-3xs text-fg-subtle italic">connected</span>}
            </div>
            {!isV2Connected && (
              <div className="flex gap-1">
                {[0, 1, 2].map((idx) => (
                  <input
                    key={idx}
                    type="number"
                    step="0.1"
                    value={vector2[idx] ?? 0}
                    onChange={(e) => {
                      const parsed = parseFloat(e.target.value)
                      if (!Number.isFinite(parsed)) return
                      const next = [...vector2] as [number, number, number]
                      next[idx] = parsed
                      commitPatch({ vector2: next })
                    }}
                    className="nodrag h-5 w-full rounded border border-line-strong bg-raised px-1 text-center text-xs text-fg"
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Scale / IOR */}
        {hasScaleInput && (
          <div className="flex items-center justify-between text-2xs text-fg-muted pl-1">
            <span>{operation === "refract" ? "IOR" : "Scale"}</span>
            {!isScaleConnected ? (
              <input
                type="number"
                step="0.05"
                value={scale}
                onChange={(e) => {
                  const parsed = parseFloat(e.target.value)
                  if (Number.isFinite(parsed)) commitPatch({ scale: parsed })
                }}
                className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
                aria-label={operation === "refract" ? "Refract IOR" : "Vector Scale"}
              />
            ) : (
              <span className="text-3xs text-fg-subtle italic">connected</span>
            )}
          </div>
        )}
      </div>
    </NodeShell>
  )
}

export const ShaderVectorMathNode = memo(ShaderVectorMathNodeComponent)
