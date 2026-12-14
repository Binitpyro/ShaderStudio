import { useCallback, useEffect, useState } from "react"
import type { Layout, LayoutChangedMeta } from "react-resizable-panels"
import { useLayoutStore, type LayoutState } from "@/stores/layoutStore"

interface PanelSpec {
  id: string
  min: number
  fallback: number
  allowCollapsed: (state: LayoutState) => boolean
}

const GROUP_SPECS: Record<string, PanelSpec[]> = {
  "center-split": [
    { id: "stage-viewport", min: 15, fallback: 55, allowCollapsed: (s) => s.maximizedPanel === "editor" },
    { id: "stage-editor", min: 15, fallback: 45, allowCollapsed: (s) => s.maximizedPanel === "viewport" },
  ],
  "shell-horizontal": [
    { id: "left-sidebar", min: 10, fallback: 22, allowCollapsed: (s) => !s.isLeftSidebarOpen },
    { id: "center-column", min: 30, fallback: 58, allowCollapsed: () => false },
    { id: "inspector-panel", min: 10, fallback: 20, allowCollapsed: (s) => !s.isRightInspectorOpen },
  ],
  "shell-vertical": [
    { id: "center-stage-panel", min: 30, fallback: 75, allowCollapsed: () => false },
    { id: "console-drawer-panel", min: 15, fallback: 25, allowCollapsed: (s) => !s.isConsoleOpen },
  ],
}

export function sanitizePersistedLayout(
  id: string,
  layout: Layout | undefined,
  state: LayoutState,
): Layout | undefined {
  if (!layout || typeof layout !== "object") return undefined
  const specs = GROUP_SPECS[id]
  if (!specs) return layout

  const needsRepair = specs.some((spec) => {
    const val = layout[spec.id]
    if (typeof val !== "number" || !Number.isFinite(val)) return true
    if (spec.allowCollapsed(state)) return val < 0
    return val < spec.min
  })
  if (!needsRepair) return layout

  // Clamp every non-collapsed panel to at least its safe minimum, then rebalance excess proportionally to sum to 100.
  const active: { spec: PanelSpec; value: number }[] = []
  const repaired: Layout = {}
  for (const spec of specs) {
    const raw = layout[spec.id]
    const validRaw = typeof raw === "number" && Number.isFinite(raw) ? raw : NaN
    if (spec.allowCollapsed(state) && validRaw === 0) {
      repaired[spec.id] = 0
      continue
    }
    const base = !Number.isFinite(validRaw) || validRaw < spec.min ? Math.max(spec.min, spec.fallback) : validRaw
    repaired[spec.id] = base
    active.push({ spec, value: base })
  }

  const minTotal = active.reduce((acc, item) => acc + item.spec.min, 0)
  const excessTotal = active.reduce((acc, item) => acc + Math.max(0, item.value - item.spec.min), 0)
  const budget = Math.max(0, 100 - minTotal)
  for (const item of active) {
    const share =
      excessTotal > 0
        ? (Math.max(0, item.value - item.spec.min) / excessTotal) * budget
        : budget / active.length
    repaired[item.spec.id] = item.spec.min + share
  }
  return repaired
}

/**
 * Props for a resizable Group whose sizes persist per user: read once at mount, saved after user drags only.
 * `onUserLayout` lets a group reconcile store flags when the user drags a panel shut or open.
 */
export function usePersistedGroup(id: string, onUserLayout?: (layout: Layout) => void) {
  const [initial] = useState(() => {
    const st = useLayoutStore.getState()
    const raw = st.panelLayouts[id]
    const defaultLayout = sanitizePersistedLayout(id, raw, st)
    return { defaultLayout, repaired: Boolean(defaultLayout && defaultLayout !== raw) }
  })

  useEffect(() => {
    if (initial.repaired && initial.defaultLayout) {
      useLayoutStore.getState().setPanelLayout(id, initial.defaultLayout)
    }
  }, [id, initial])

  const onLayoutChanged = useCallback(
    (layout: Layout, meta: LayoutChangedMeta) => {
      if (!meta.isUserInteraction) return
      if (id === "center-split") {
        const vp = layout["stage-viewport"]
        const ed = layout["stage-editor"]
        if (typeof vp !== "number" || typeof ed !== "number" || vp < 15 || ed < 15) {
          onUserLayout?.(layout)
          return
        }
      }
      useLayoutStore.getState().setPanelLayout(id, layout)
      onUserLayout?.(layout)
    },
    [id, onUserLayout],
  )
  return { id, defaultLayout: initial.defaultLayout, onLayoutChanged }
}

/** Shared separator look: 1px hairline, brand colour while hovered, focused or dragged. */
export const SEPARATOR_H = "w-px shrink-0 bg-line transition-colors data-[separator=hover]:bg-brand data-[separator=active]:bg-brand data-[separator=focus]:bg-brand"
export const SEPARATOR_V = "h-px shrink-0 bg-line transition-colors data-[separator=hover]:bg-brand data-[separator=active]:bg-brand data-[separator=focus]:bg-brand"
