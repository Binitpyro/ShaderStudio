import { useCallback, useLayoutEffect, useEffect } from "react"
import { Group, Panel, Separator, usePanelRef, type Layout } from "react-resizable-panels"
import { useLayoutStore } from "@/stores/layoutStore"
import { useTransportStore } from "@/stores/transportStore"
import { ActivityBar } from "./ActivityBar"
import { SidebarDock } from "./SidebarDock"
import { CenterStage } from "./CenterStage"
import { RightInspector } from "./RightInspector"
import { ConsoleDrawer } from "./ConsoleDrawer"
import { BottomTimelineDrawer } from "./BottomTimelineDrawer"
import { StatusBar } from "./StatusBar"
import { SEPARATOR_H, SEPARATOR_V, usePersistedGroup } from "./usePersistedGroup"
import { cn } from "@/lib/utils"

/** Collapse/expand a Panel from a store flag. Layout effect so a persisted-closed panel never paints open. */
function useCollapseSync(ref: ReturnType<typeof usePanelRef>, open: boolean) {
  useLayoutEffect(() => {
    const p = ref.current
    if (!p) return
    if (open && p.isCollapsed()) p.expand()
    else if (!open && !p.isCollapsed()) p.collapse()
  }, [open, ref])
}

const SPACE_INTERACTIVE_SELECTOR =
  'button, a[href], [role="button"], [role="switch"], [role="slider"], [role="tab"], [role="radio"], [role="dialog"], [data-space-passthrough]'
const SPACE_INTERACTIVE_ROLES = new Set(["button", "switch", "slider", "tab", "radio", "dialog"])
const SPACE_IGNORE_CONTAINER_SELECTOR = ".react-flow, [data-node-graph]"

/**
 * Keyboard shortcuts for Left/Right arrow to step frames,
 * and centralized Space to toggle play/pause (never in inputs, interactive controls, Monaco, or node graph).
 */
export function useWorkspaceShortcuts() {
  const stepFrame = useTransportStore((state) => state.stepFrame)
  const togglePlay = useTransportStore((state) => state.togglePlay)

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (!target) return

      const tagName = target.tagName ? target.tagName.toLowerCase() : ""
      // Never intercept inside text inputs, textareas, selects, or contentEditable
      if (
        tagName === "input" ||
        tagName === "textarea" ||
        tagName === "select" ||
        target.isContentEditable ||
        Boolean(target.closest?.('[contenteditable]:not([contenteditable="false"])'))
      ) {
        return
      }

      // Monaco editor owns its own arrows and shortcuts
      if (target.closest?.(".monaco-editor")) {
        return
      }

      const isTimeline = Boolean(target.closest?.('[data-testid="bottom-timeline-drawer"]'))
      const role = target.getAttribute?.("role")?.toLowerCase()

      if (e.code === "Space") {
        if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
        // Interactive controls and the node-graph canvas (node palette) own the Space key
        if (
          tagName === "button" ||
          (role && SPACE_INTERACTIVE_ROLES.has(role)) ||
          target.closest?.(SPACE_INTERACTIVE_SELECTOR) ||
          (target.closest?.(SPACE_IGNORE_CONTAINER_SELECTOR) && !isTimeline)
        ) {
          return
        }
        e.preventDefault()
        togglePlay()
        return
      }

      // Check if timeline drawer or canvas/viewport is focused for frame stepping
      const isCanvasOrStage = Boolean(
        target.closest?.('[data-testid="viewport-canvas"], canvas, [data-testid="viewport-container"], [data-center-stage], [data-testid="workspace-layout"]')
      )
      const isFocused = isTimeline || isCanvasOrStage || (typeof document !== "undefined" && target === document.body)

      if (!isFocused || role === "slider" || target.closest?.('[role="slider"]')) return

      if (e.key === "ArrowLeft") {
        e.preventDefault()
        stepFrame(-1)
      } else if (e.key === "ArrowRight") {
        e.preventDefault()
        stepFrame(1)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [stepFrame, togglePlay])
}

/**
 * Shell: activity bar | sidebar | (stage over console) | inspector, then status bar.
 * Every panel is always mounted; open/closed is a Panel collapse (plus `inert`), so toggling a panel can never
 * remount Viewport or Monaco.
 */
export function WorkspaceLayout() {
  useWorkspaceShortcuts()

  const isLeftSidebarOpen = useLayoutStore((state) => state.isLeftSidebarOpen)
  const isRightInspectorOpen = useLayoutStore((state) => state.isRightInspectorOpen)
  const isConsoleOpen = useLayoutStore((state) => state.isConsoleOpen)

  const sidebarRef = usePanelRef()
  const inspectorRef = usePanelRef()
  const consoleRef = usePanelRef()
  useCollapseSync(sidebarRef, isLeftSidebarOpen)
  useCollapseSync(inspectorRef, isRightInspectorOpen)
  useCollapseSync(consoleRef, isConsoleOpen)

  // The user dragged a panel shut (size 0) or back open: mirror it into the store so buttons and shortcuts agree.
  const onHorizontalUser = useCallback((layout: Layout) => {
    const st = useLayoutStore.getState()
    if ("left-sidebar" in layout && (layout["left-sidebar"] > 0) !== st.isLeftSidebarOpen) st.setLeftSidebarOpen(layout["left-sidebar"] > 0)
    if ("inspector-panel" in layout && (layout["inspector-panel"] > 0) !== st.isRightInspectorOpen) st.setRightInspectorOpen(layout["inspector-panel"] > 0)
  }, [])
  const onVerticalUser = useCallback((layout: Layout) => {
    const st = useLayoutStore.getState()
    if ("console-drawer-panel" in layout && (layout["console-drawer-panel"] > 0) !== st.isConsoleOpen) st.setConsoleOpen(layout["console-drawer-panel"] > 0)
  }, [])
  const horizontal = usePersistedGroup("shell-horizontal", onHorizontalUser)
  const vertical = usePersistedGroup("shell-vertical", onVerticalUser)

  return (
    <div data-testid="workspace-layout" className="flex h-full w-full overflow-hidden bg-canvas">
      <ActivityBar />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Group {...horizontal} orientation="horizontal" className="min-h-0 flex-1 overflow-hidden">
          <Panel id="left-sidebar" defaultSize={isLeftSidebarOpen ? "22%" : "0%"} minSize="240px" maxSize="45%" collapsible collapsedSize={0} panelRef={sidebarRef} className="overflow-hidden">
            <SidebarDock />
          </Panel>
          <Separator className={cn(SEPARATOR_H, !isLeftSidebarOpen && "hidden")} />

          <Panel id="center-column" minSize="30%" className="overflow-hidden">
            <Group {...vertical} orientation="vertical" className="h-full w-full">
              <Panel id="center-stage-panel" defaultSize={isConsoleOpen ? "75%" : "100%"} minSize="30%" className="overflow-hidden">
                <CenterStage />
              </Panel>
              <Separator className={cn(SEPARATOR_V, !isConsoleOpen && "hidden")} />
              <Panel id="console-drawer-panel" defaultSize={isConsoleOpen ? "25%" : "0%"} minSize="15%" maxSize="60%" collapsible collapsedSize={0} panelRef={consoleRef} className="overflow-hidden">
                <div aria-hidden={isConsoleOpen ? undefined : true} inert={!isConsoleOpen} className="h-full w-full">
                  <ConsoleDrawer />
                </div>
              </Panel>
            </Group>
          </Panel>

          <Separator className={cn(SEPARATOR_H, !isRightInspectorOpen && "hidden")} />
          <Panel id="inspector-panel" defaultSize={isRightInspectorOpen ? "20%" : "0%"} minSize="240px" maxSize="40%" collapsible collapsedSize={0} panelRef={inspectorRef} className="overflow-hidden">
            <RightInspector />
          </Panel>
        </Group>

        <BottomTimelineDrawer />
        <StatusBar />
      </div>
    </div>
  )
}
