import { memo } from "react"
import { Tv } from "lucide-react"
import type { FlowNodeProps } from "./types"
import type { OutputNodeData } from "@/core/graphCompiler"
import { NodeShell, NodeDetails, DetailRow, Port, Position } from "./NodeShell"
import { Badge } from "@/components/ui"

function OutputNodeComponent({ selected }: FlowNodeProps<OutputNodeData>) {
  return (
    <NodeShell
      title="Output"
      icon={Tv}
      size="sm"
      selected={selected}
      meta={<Badge tone="success">Ready</Badge>}
      ports={
        <>
          <Port type="target" position={Position.Left} id="surface" portType="shader" style={{ top: "35%" }} />
          <Port type="target" position={Position.Left} id="displacement" portType="vector" style={{ top: "70%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-1 rounded-md bg-raised px-2 py-1.5 text-xs text-fg-muted">
        <div className="flex justify-between items-center">
          <span>Surface</span>
          <span className="text-3xs text-fg-subtle">BSDF / Color</span>
        </div>
        <div className="flex justify-between items-center">
          <span>Displacement</span>
          <span className="text-3xs text-fg-subtle">Bump Normal</span>
        </div>
      </div>
      {selected && (
        <NodeDetails title="Surface">
          <DetailRow label="Target" value="Canvas" />
          <DetailRow label="Format" value="BGRA8 / sRGB" />
          <DetailRow label="Alpha" value="Premultiplied" />
          <DetailRow label="Displacement" value="Screen-space normal" />
        </NodeDetails>
      )}
    </NodeShell>
  )
}
export const OutputNode = memo(OutputNodeComponent)
