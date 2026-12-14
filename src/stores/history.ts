import { create } from "zustand"
import { useProjectStore } from "@/stores/projectStore"

/**
 * App-wide undo/redo for non-text project state (graph, uniforms, audio bindings, graph uniforms).
 * Shader text is left to Monaco's own undo. Lives outside projectStore: it watches the tracked slices
 * and records the state *before* each burst of edits, so a slider drag or node drag is one entry.
 */
const TRACKED = ["_graphNodes", "_graphEdges", "uniformValues", "audioBindings", "graphUniforms"] as const
type ProjectState = ReturnType<typeof useProjectStore.getState>
type Snapshot = Pick<ProjectState, (typeof TRACKED)[number]>

export const HISTORY_LIMIT = 100
/** Edits closer together than this are one undo step. */
export const BURST_MS = 400

export const useHistoryStore = create<{ canUndo: boolean; canRedo: boolean }>(() => ({ canUndo: false, canRedo: false }))

const pick = (s: ProjectState): Snapshot => ({
  _graphNodes: s._graphNodes,
  _graphEdges: s._graphEdges,
  uniformValues: s.uniformValues,
  audioBindings: s.audioBindings,
  graphUniforms: s.graphUniforms,
})
const changed = (a: Snapshot, b: Snapshot) => TRACKED.some((k) => a[k] !== b[k])

/** The new entries when the only change is uniformValues gaining keys (existing ones untouched); else null. */
function addedUniformsOnly(next: Snapshot, prev: Snapshot): Snapshot["uniformValues"] | null {
  if (TRACKED.some((k) => k !== "uniformValues" && next[k] !== prev[k])) return null
  const added: Snapshot["uniformValues"] = {}
  for (const [key, val] of Object.entries(next.uniformValues)) {
    if (!(key in prev.uniformValues)) added[key] = val
    else if (prev.uniformValues[key] !== val) return null
  }
  if (Object.keys(prev.uniformValues).some((key) => !(key in next.uniformValues))) return null
  return Object.keys(added).length > 0 ? added : null
}

let past: Snapshot[] = []
let future: Snapshot[] = []
let stable: Snapshot = pick(useProjectStore.getState())
let burstTimer: ReturnType<typeof setTimeout> | null = null
let applying = false

function publish() {
  useHistoryStore.setState({ canUndo: past.length > 0, canRedo: future.length > 0 })
}

function endBurst() {
  if (burstTimer) clearTimeout(burstTimer)
  burstTimer = null
  stable = pick(useProjectStore.getState())
}

/**
 * After undo/redo, NodeGraph re-syncs and remounted nodes write derived state (addGraphUniform, SDF values).
 * Those echoes are folded into the restored state instead of being recorded as edits that clear redo.
 * ponytail: time window, not causal tracking; an edit within ABSORB_MS of an undo is not undoable.
 */
const ABSORB_MS = 250
let absorbUntil = 0

function apply(snapshot: Snapshot) {
  applying = true
  try {
    useProjectStore.setState({ ...snapshot, hasUnsavedChanges: true })
  } finally {
    applying = false
  }
  stable = snapshot
  absorbUntil = Date.now() + ABSORB_MS
}

useProjectStore.subscribe((state, prev) => {
  if (applying) return
  const next = pick(state)
  if (!changed(next, pick(prev))) return
  // resetProject / loadStarterScene / loadProjectData bump recompileTrigger and clear the dirty flag in one
  // write: that's a new baseline, not an edit.
  if (state.recompileTrigger !== prev.recompileTrigger && !state.hasUnsavedChanges) {
    resetHistory()
    return
  }
  if (Date.now() < absorbUntil) {
    stable = next
    return
  }
  // Default values filled in for newly parsed uniforms follow a shader text edit (Monaco's undo), not a user edit.
  const added = addedUniformsOnly(next, pick(prev))
  if (added) {
    stable = { ...stable, uniformValues: { ...stable.uniformValues, ...added } }
    return
  }
  if (burstTimer === null) {
    past.push(stable)
    if (past.length > HISTORY_LIMIT) past.shift()
    future = []
  } else {
    clearTimeout(burstTimer)
  }
  burstTimer = setTimeout(endBurst, BURST_MS)
  publish()
})

export function undo() {
  if (burstTimer) endBurst()
  const target = past.pop()
  if (!target) return
  future.push(stable)
  apply(target)
  publish()
}

export function redo() {
  if (burstTimer) endBurst()
  const target = future.pop()
  if (!target) return
  past.push(stable)
  apply(target)
  publish()
}

export function resetHistory() {
  if (burstTimer) clearTimeout(burstTimer)
  burstTimer = null
  past = []
  future = []
  stable = pick(useProjectStore.getState())
  absorbUntil = Date.now() + ABSORB_MS // loads also echo derived writes as the graph remounts
  publish()
}
