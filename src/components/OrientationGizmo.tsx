import React, { useRef, useState, useCallback } from "react"
import { useViewportModeStore } from "@/stores/viewportModeStore"
import { renderCoordinator } from "@/core/renderCoordinator"

interface AxisDef {
  id: string
  label: string
  dir: [number, number, number]
  color: string
  isPositive: boolean
  targetTheta: number
  targetPhi: number
}

const AXES: AxisDef[] = [
  {
    id: "+x",
    label: "X",
    dir: [1, 0, 0],
    color: "#ef4444", // Red
    isPositive: true,
    targetTheta: -Math.PI / 2,
    targetPhi: 0,
  },
  {
    id: "-x",
    label: "-X",
    dir: [-1, 0, 0],
    color: "#b91c1c",
    isPositive: false,
    targetTheta: Math.PI / 2,
    targetPhi: 0,
  },
  {
    id: "+y",
    label: "Y",
    dir: [0, 1, 0],
    color: "#22c55e", // Green
    isPositive: true,
    targetTheta: 0,
    targetPhi: Math.PI / 2 - 0.01,
  },
  {
    id: "-y",
    label: "-Y",
    dir: [0, -1, 0],
    color: "#15803d",
    isPositive: false,
    targetTheta: 0,
    targetPhi: -Math.PI / 2 + 0.01,
  },
  {
    id: "+z",
    label: "Z",
    dir: [0, 0, 1],
    color: "#3b82f6", // Blue
    isPositive: true,
    targetTheta: 0,
    targetPhi: 0,
  },
  {
    id: "-z",
    label: "-Z",
    dir: [0, 0, -1],
    color: "#1d4ed8",
    isPositive: false,
    targetTheta: Math.PI,
    targetPhi: 0,
  },
]

export function OrientationGizmo({ className = "" }: { className?: string }) {
  const camera = useViewportModeStore((state) => state.camera)
  const orbit = useViewportModeStore((state) => state.orbit)
  const setCameraOrbit = useViewportModeStore((state) => state.setCameraOrbit)
  const reset = useViewportModeStore((state) => state.reset)

  const isDraggingRef = useRef(false)
  const lastPosRef = useRef({ x: 0, y: 0 })
  const [hoveredAxis, setHoveredAxis] = useState<string | null>(null)

  const { theta, phi } = camera
  const size = 84
  const cx = size / 2
  const cy = size / 2
  const radius = 28

  // Project 3D direction to 2D screen space based on camera theta & phi
  const cosT = Math.cos(theta)
  const sinT = Math.sin(theta)
  const cosP = Math.cos(phi)
  const sinP = Math.sin(phi)

  const projectedAxes = AXES.map((axis) => {
    const [x, y, z] = axis.dir
    // Screen X = dot(dir, Right) where Right = [cosT, 0, -sinT]
    const px = x * cosT - z * sinT
    // Screen Y = -dot(dir, Up) where Up = [-sinP*sinT, cosP, -sinP*cosT]
    const py = -(-x * sinP * sinT + y * cosP - z * sinP * cosT)
    // Depth Z = -dot(dir, Forward) where Forward = [-cosP*sinT, -sinP, -cosP*cosT]
    const pz = -(-x * cosP * sinT - y * sinP - z * cosP * cosT)

    return {
      ...axis,
      sx: cx + px * radius,
      sy: cy + py * radius,
      pz,
    }
  })

  // Sort back-to-front by depth (pz ascending)
  projectedAxes.sort((a, b) => a.pz - b.pz)

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    isDraggingRef.current = true
    lastPosRef.current = { x: e.clientX, y: e.clientY }
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!isDraggingRef.current) return
    const dx = e.clientX - lastPosRef.current.x
    const dy = e.clientY - lastPosRef.current.y
    lastPosRef.current = { x: e.clientX, y: e.clientY }
    orbit(-dx * 0.015, dy * 0.015)
    renderCoordinator.requestRender()
  }

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    isDraggingRef.current = false
    try {
      ;(e.currentTarget as Element).releasePointerCapture(e.pointerId)
    } catch {}
  }

  const handleAxisClick = useCallback(
    (e: React.MouseEvent, axis: AxisDef) => {
      e?.stopPropagation?.()
      setCameraOrbit({ theta: axis.targetTheta, phi: axis.targetPhi })
      renderCoordinator.requestRender()
    },
    [setCameraOrbit]
  )

  const handleCenterDoubleClick = (e: React.MouseEvent) => {
    e?.stopPropagation?.()
    reset()
    renderCoordinator.requestRender()
  }

  return (
    <div
      data-testid="orientation-gizmo"
      className={`select-none touch-none ${className}`}
      title="Blender 3D Orientation Gizmo — Click axis to snap view, drag to orbit"
      onDoubleClick={handleCenterDoubleClick}
    >
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="cursor-grab active:cursor-grabbing drop-shadow-md"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
      >
        {/* Background circular guide ring */}
        <circle
          cx={cx}
          cy={cy}
          r={radius + 8}
          fill="rgba(18, 18, 22, 0.45)"
          stroke="rgba(255, 255, 255, 0.12)"
          strokeWidth="1"
          className="backdrop-blur-xs"
        />

        {/* Render axes from back to front */}
        {projectedAxes.map((axis) => {
          const isHovered = hoveredAxis === axis.id
          if (!axis.isPositive) {
            // Negative axis: rendered as small circle or faint guide dot
            return (
              <g key={axis.id}>
                {axis.pz < 0 && (
                  <line
                    x1={cx}
                    y1={cy}
                    x2={axis.sx}
                    y2={axis.sy}
                    stroke={axis.color}
                    strokeWidth="1.2"
                    strokeDasharray="2,2"
                    opacity={0.35}
                  />
                )}
                <circle
                  cx={axis.sx}
                  cy={axis.sy}
                  r={isHovered ? 5 : 3.5}
                  fill={axis.color}
                  opacity={isHovered ? 0.9 : 0.4}
                  className="cursor-pointer transition-all"
                  onMouseEnter={() => setHoveredAxis(axis.id)}
                  onMouseLeave={() => setHoveredAxis(null)}
                  onClick={(e) => handleAxisClick(e, axis)}
                />
              </g>
            )
          }

          // Positive axis: colored line + endpoint circle with text label
          const isFront = axis.pz >= -0.1
          const circleR = isHovered ? 9.5 : 8.5
          return (
            <g
              key={axis.id}
              data-testid={`gizmo-axis-${axis.label.toLowerCase()}`}
              className="cursor-pointer"
              onClick={(e) => handleAxisClick(e, axis)}
            >
              {/* Axis line */}
              <line
                x1={cx}
                y1={cy}
                x2={axis.sx}
                y2={axis.sy}
                stroke={axis.color}
                strokeWidth={isHovered ? "2.5" : "2"}
                opacity={isFront ? 0.9 : 0.45}
              />
              {/* Axis endpoint bubble */}
              <circle
                cx={axis.sx}
                cy={axis.sy}
                r={circleR}
                fill={axis.color}
                stroke="rgba(255,255,255,0.7)"
                strokeWidth={isHovered ? "1.5" : "0.5"}
                className="transition-transform hover:scale-110"
                onMouseEnter={() => setHoveredAxis(axis.id)}
                onMouseLeave={() => setHoveredAxis(null)}
              />
              {/* Label (X, Y, Z) */}
              <text
                x={axis.sx}
                y={axis.sy + 3.2}
                textAnchor="middle"
                fontSize="9"
                fontWeight="700"
                fill="#ffffff"
                fontFamily="system-ui, sans-serif"
              >
                {axis.label}
              </text>
            </g>
          )
        })}

        {/* Center pivot dot */}
        <circle cx={cx} cy={cy} r={2} fill="rgba(255,255,255,0.6)" pointerEvents="none" />
      </svg>
    </div>
  )
}
