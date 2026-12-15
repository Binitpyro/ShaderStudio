import { memo, useState, useEffect, useCallback } from "react"
import { Calculator } from "lucide-react"
import { useEdges, useReactFlow } from "@xyflow/react"
import { NodeShell, Port, Position, nodeSelectClass } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type { ShaderMathNodeData, MathOperation } from "@/core/shaderNodes/shaderNodeTypes"

const OPERATIONS: { value: MathOperation; label: string; group: string }[] = [
  { value: "add", label: "Add", group: "Arithmetic" },
  { value: "subtract", label: "Subtract", group: "Arithmetic" },
  { value: "multiply", label: "Multiply", group: "Arithmetic" },
  { value: "divide", label: "Divide", group: "Arithmetic" },
  { value: "power", label: "Power", group: "Arithmetic" },
  { value: "logarithm", label: "Logarithm", group: "Arithmetic" },
  { value: "sqrt", label: "Square Root", group: "Arithmetic" },
  { value: "inverse_sqrt", label: "Inverse Sqrt", group: "Arithmetic" },
  { value: "absolute", label: "Absolute", group: "Arithmetic" },
  { value: "exponent", label: "Exponent", group: "Arithmetic" },
  { value: "minimum", label: "Minimum", group: "Comparison" },
  { value: "maximum", label: "Maximum", group: "Comparison" },
  { value: "less_than", label: "Less Than", group: "Comparison" },
  { value: "greater_than", label: "Greater Than", group: "Comparison" },
  { value: "sign", label: "Sign", group: "Comparison" },
  { value: "clamp", label: "Clamp", group: "Comparison" },
  { value: "smooth_min", label: "Smooth Min", group: "Comparison" },
  { value: "smooth_max", label: "Smooth Max", group: "Comparison" },
  { value: "floor", label: "Floor", group: "Rounding" },
  { value: "ceil", label: "Ceil", group: "Rounding" },
  { value: "truncate", label: "Truncate", group: "Rounding" },
  { value: "fraction", label: "Fraction", group: "Rounding" },
  { value: "modulo", label: "Modulo", group: "Rounding" },
  { value: "sine", label: "Sine", group: "Trigonometric" },
  { value: "cosine", label: "Cosine", group: "Trigonometric" },
  { value: "tangent", label: "Tangent", group: "Trigonometric" },
]

const UNARY_OPS = new Set<MathOperation>([
  "sqrt",
  "inverse_sqrt",
  "absolute",
  "exponent",
  "sign",
  "clamp",
  "floor",
  "ceil",
  "truncate",
  "fraction",
  "sine",
  "cosine",
  "tangent",
])

function ShaderMathNodeComponent({ id, data, selected }: FlowNodeProps<ShaderMathNodeData>) {
  const edges = useEdges()
  const { updateNodeData } = useReactFlow()
  const isValue1Connected = edges.some((e) => e.target === id && (e.targetHandle === "value1" || !e.targetHandle))
  const isValue2Connected = edges.some((e) => e.target === id && e.targetHandle === "value2")

  const [operation, setOperation] = useState<MathOperation>(data.operation || "add")
  const [val1Text, setVal1Text] = useState<string>(String(data.value1 ?? 0.5))
  const [val2Text, setVal2Text] = useState<string>(String(data.value2 ?? 0.5))
  const [clampOut, setClampOut] = useState<boolean>(!!data.clamp)

  useEffect(() => {
    setOperation(data.operation || "add")
  }, [data.operation])

  useEffect(() => {
    const next = data.value1 ?? 0.5
    setVal1Text((prev) => (parseFloat(prev) === next ? prev : String(next)))
  }, [data.value1])

  useEffect(() => {
    const next = data.value2 ?? 0.5
    setVal2Text((prev) => (parseFloat(prev) === next ? prev : String(next)))
  }, [data.value2])

  useEffect(() => {
    setClampOut(!!data.clamp)
  }, [data.clamp])

  const commitPatch = useCallback(
    (patch: Partial<ShaderMathNodeData>) => {
      if (patch.operation !== undefined) setOperation(patch.operation)
      if (patch.clamp !== undefined) setClampOut(patch.clamp)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  const handleNumberChange = (field: "value1" | "value2", raw: string, setText: (s: string) => void) => {
    setText(raw)
    const parsed = parseFloat(raw)
    if (Number.isFinite(parsed)) {
      commitPatch({ [field]: parsed } as Partial<ShaderMathNodeData>)
    }
  }

  const handleNumberBlur = (field: "value1" | "value2", text: string, setText: (s: string) => void) => {
    const parsed = parseFloat(text)
    if (!Number.isFinite(parsed)) {
      setText("0")
      commitPatch({ [field]: 0 } as Partial<ShaderMathNodeData>)
    }
  }

  const isUnary = UNARY_OPS.has(operation)

  return (
    <NodeShell
      title="Math"
      icon={Calculator}
      size="sm"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="value1" portType="float" style={{ top: "45%" }} />
          {!isUnary && (
            <Port type="target" position={Position.Left} id="value2" portType="float" style={{ top: "72%" }} />
          )}
          <Port type="source" position={Position.Right} id="value" portType="float" style={{ top: "50%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <select
          value={operation}
          onChange={(e) => commitPatch({ operation: e.target.value as MathOperation })}
          className={nodeSelectClass}
          aria-label="Math Operation"
        >
          {["Arithmetic", "Comparison", "Rounding", "Trigonometric"].map((grp) => (
            <optgroup key={grp} label={grp}>
              {OPERATIONS.filter((o) => o.group === grp).map((op) => (
                <option key={op.value} value={op.value}>
                  {op.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        {/* Value 1 Slot */}
        <div className="flex items-center justify-between text-2xs text-fg-muted pl-1">
          <span>Value 1</span>
          {!isValue1Connected ? (
            <input
              type="number"
              step="0.05"
              value={val1Text}
              onChange={(e) => handleNumberChange("value1", e.target.value, setVal1Text)}
              onBlur={() => handleNumberBlur("value1", val1Text, setVal1Text)}
              className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
              aria-label="Math Value 1"
            />
          ) : (
            <span className="text-3xs text-fg-subtle italic">connected</span>
          )}
        </div>

        {/* Value 2 Slot */}
        {!isUnary && (
          <div className="flex items-center justify-between text-2xs text-fg-muted pl-1">
            <span>Value 2</span>
            {!isValue2Connected ? (
              <input
                type="number"
                step="0.05"
                value={val2Text}
                onChange={(e) => handleNumberChange("value2", e.target.value, setVal2Text)}
                onBlur={() => handleNumberBlur("value2", val2Text, setVal2Text)}
                className="nodrag h-5 w-16 rounded border border-line-strong bg-raised px-1 text-right text-xs text-fg"
                aria-label="Math Value 2"
              />
            ) : (
              <span className="text-3xs text-fg-subtle italic">connected</span>
            )}
          </div>
        )}

        <label className="flex items-center gap-1.5 text-2xs text-fg-muted pt-1">
          <input
            type="checkbox"
            checked={clampOut}
            onChange={(e) => commitPatch({ clamp: e.target.checked })}
            className="nodrag rounded border-line-strong accent-brand"
          />
          <span>Clamp (0.0 .. 1.0)</span>
        </label>
      </div>
    </NodeShell>
  )
}

export const ShaderMathNode = memo(ShaderMathNodeComponent)
