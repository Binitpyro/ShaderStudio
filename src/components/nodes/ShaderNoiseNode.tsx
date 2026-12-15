import { memo, useCallback, useEffect, useState } from "react"
import { Sparkles } from "lucide-react"
import { useEdges, useReactFlow } from "@xyflow/react"
import { NodeShell, Port, Position, nodeSelectClass, nodeRangeClass } from "./NodeShell"
import type { FlowNodeProps } from "./types"
import type { ShaderNoiseNodeData, NoiseType } from "@/core/shaderNodes/shaderNodeTypes"

function parseFloatOr(raw: string, fallback: number): number {
  const parsed = parseFloat(raw)
  return Number.isFinite(parsed) ? parsed : fallback
}

function ShaderNoiseComponent({ id, data, selected }: FlowNodeProps<ShaderNoiseNodeData>) {
  const { updateNodeData } = useReactFlow()
  const edges = useEdges()
  const isCoordConnected = edges.some(
    (e) => e.target === id && (e.targetHandle === "vector" || !e.targetHandle)
  )
  const isScaleConnected = edges.some((e) => e.target === id && e.targetHandle === "scale")
  const isDetailConnected = edges.some((e) => e.target === id && e.targetHandle === "detail")
  const isRoughnessConnected = edges.some((e) => e.target === id && e.targetHandle === "roughness")
  const isDistortionConnected = edges.some((e) => e.target === id && e.targetHandle === "distortion")

  const [noiseType, setNoiseType] = useState<NoiseType>(data.noiseType || "simplex")
  const [scale, setScale] = useState(data.scale ?? 5.0)
  const [detail, setDetail] = useState(data.detail ?? 2.0)
  const [roughness, setRoughness] = useState(data.roughness ?? 0.5)
  const [distortion, setDistortion] = useState(data.distortion ?? 0.0)

  useEffect(() => {
    setNoiseType(data.noiseType || "simplex")
    setScale(data.scale ?? 5.0)
    setDetail(data.detail ?? 2.0)
    setRoughness(data.roughness ?? 0.5)
    setDistortion(data.distortion ?? 0.0)
  }, [data.noiseType, data.scale, data.detail, data.roughness, data.distortion])

  const patchData = useCallback(
    (patch: Partial<ShaderNoiseNodeData>) => {
      if (patch.noiseType !== undefined) setNoiseType(patch.noiseType)
      if (patch.scale !== undefined) setScale(patch.scale)
      if (patch.detail !== undefined) setDetail(patch.detail)
      if (patch.roughness !== undefined) setRoughness(patch.roughness)
      if (patch.distortion !== undefined) setDistortion(patch.distortion)
      updateNodeData(id, patch)
    },
    [id, updateNodeData]
  )

  return (
    <NodeShell
      title="Noise Texture"
      icon={Sparkles}
      size="sm"
      selected={selected}
      ports={
        <>
          <Port type="target" position={Position.Left} id="vector" portType="vector" style={{ top: "24%" }} />
          <Port type="target" position={Position.Left} id="scale" portType="float" style={{ top: "40%" }} />
          <Port type="target" position={Position.Left} id="detail" portType="float" style={{ top: "56%" }} />
          <Port type="target" position={Position.Left} id="roughness" portType="float" style={{ top: "72%" }} />
          <Port type="target" position={Position.Left} id="distortion" portType="float" style={{ top: "88%" }} />
          <Port type="source" position={Position.Right} id="factor" portType="float" style={{ top: "40%" }} />
          <Port type="source" position={Position.Right} id="color" portType="color" style={{ top: "70%" }} />
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <select
          value={noiseType}
          onChange={(e) => patchData({ noiseType: e.target.value as NoiseType })}
          className={nodeSelectClass}
          aria-label="Noise Type"
        >
          <option value="simplex">Simplex Noise</option>
          <option value="perlin">Perlin Noise</option>
          <option value="voronoi">Voronoi Noise</option>
        </select>

        <div className="flex justify-between items-center text-2xs text-fg-muted pl-1">
          <span>Vector</span>
          <span className="text-3xs text-fg-subtle italic">
            {isCoordConnected ? "connected" : "default (UV)"}
          </span>
        </div>

        <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between items-center">
            <span>Scale</span>
            <span className="num text-fg">
              {isScaleConnected ? "connected" : scale.toFixed(1)}
            </span>
          </div>
          {!isScaleConnected && (
            <input
              type="range"
              min="0.5"
              max="30"
              step="0.5"
              value={scale}
              onChange={(e) => patchData({ scale: parseFloatOr(e.target.value, 1.0) })}
              className={nodeRangeClass}
              aria-label="Scale"
            />
          )}
        </div>

        {noiseType !== "voronoi" && (
          <>
            <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
              <div className="flex justify-between items-center">
                <span>Detail</span>
                <span className="num text-fg">
                  {isDetailConnected ? "connected" : detail.toFixed(1)}
                </span>
              </div>
              {!isDetailConnected && (
                <input
                  type="range"
                  min="1"
                  max="8"
                  step="0.5"
                  value={detail}
                  onChange={(e) => patchData({ detail: parseFloatOr(e.target.value, 2.0) })}
                  className={nodeRangeClass}
                  aria-label="Detail"
                />
              )}
            </div>

            <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
              <div className="flex justify-between items-center">
                <span>Roughness</span>
                <span className="num text-fg">
                  {isRoughnessConnected ? "connected" : roughness.toFixed(2)}
                </span>
              </div>
              {!isRoughnessConnected && (
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  value={roughness}
                  onChange={(e) => patchData({ roughness: parseFloatOr(e.target.value, 0.5) })}
                  className={nodeRangeClass}
                  aria-label="Roughness"
                />
              )}
            </div>
          </>
        )}

        <div className="flex flex-col gap-1 text-2xs text-fg-muted pl-1">
          <div className="flex justify-between items-center">
            <span>Distortion</span>
            <span className="num text-fg">
              {isDistortionConnected ? "connected" : distortion.toFixed(2)}
            </span>
          </div>
          {!isDistortionConnected && (
            <input
              type="range"
              min="0"
              max="5"
              step="0.05"
              value={distortion}
              onChange={(e) => patchData({ distortion: parseFloatOr(e.target.value, 0.0) })}
              className={nodeRangeClass}
              aria-label="Distortion"
            />
          )}
        </div>
      </div>
    </NodeShell>
  )
}

export const ShaderNoiseNode = memo(ShaderNoiseComponent)
