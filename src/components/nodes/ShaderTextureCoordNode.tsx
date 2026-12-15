import { memo } from "react"
import { Grid } from "lucide-react"
import { NodeShell, Port, Position } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type { ShaderTextureCoordNodeData } from "@/core/shaderNodes/shaderNodeTypes"

function ShaderTextureCoordComponent({ selected }: FlowNodeProps<ShaderTextureCoordNodeData>) {
  return (
    <NodeShell
      title="Texture Coordinate"
      icon={Grid}
      size="sm"
      selected={selected}
      ports={
        <>
          <Port type="source" position={Position.Right} id="uv" portType="vector" style={{ top: "30%" }} />
          <Port type="source" position={Position.Right} id="normal" portType="vector" style={{ top: "55%" }} />
          <Port type="source" position={Position.Right} id="world_pos" portType="vector" style={{ top: "80%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-1.5 pr-1 text-right text-2xs text-fg-muted">
        <span>UV</span>
        <span>Normal</span>
        <span>World Position</span>
      </div>
    </NodeShell>
  )
}

export const ShaderTextureCoordNode = memo(ShaderTextureCoordComponent)
