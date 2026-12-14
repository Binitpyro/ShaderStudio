import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { useProjectStore } from "@/stores/projectStore"
import { useHistoryStore, undo, redo, resetHistory, BURST_MS, HISTORY_LIMIT } from "@/stores/history"

const value = (name: string) => useProjectStore.getState().uniformValues[name]?.value
const setU = (name: string, v: number) => useProjectStore.getState().setUniformValue(name, { type: "float", value: v })
/** End the current edit burst and the post-reset absorb window. */
const settle = () => vi.advanceTimersByTime(BURST_MS + 300)

describe("history (undo/redo)", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useProjectStore.getState().resetProject()
    resetHistory()
    settle()
    // Sliders only edit uniforms that already exist (parsed + default-filled); seed them the same way.
    const f = (v: number) => ({ type: "float" as const, value: v })
    useProjectStore.getState().mergeUniformValues({ u_speed: f(0), u_mix: f(0), u_a: f(0), u_n: f(-1) })
    settle()
  })
  afterEach(() => vi.useRealTimers())

  it("undoes and redoes a uniform edit", () => {
    setU("u_speed", 1)
    settle()
    setU("u_speed", 2)
    settle()
    expect(value("u_speed")).toBe(2)
    undo()
    expect(value("u_speed")).toBe(1)
    expect(useHistoryStore.getState().canRedo).toBe(true)
    settle()
    redo()
    expect(value("u_speed")).toBe(2)
  })

  it("coalesces a burst of slider ticks into one step", () => {
    for (let i = 1; i <= 20; i++) setU("u_mix", i / 20)
    settle()
    undo()
    expect(value("u_mix")).toBe(0)
    expect(useHistoryStore.getState().canUndo).toBe(false)
  })

  it("a new edit clears the redo stack", () => {
    setU("u_a", 1)
    settle()
    undo()
    settle()
    setU("u_a", 5)
    settle()
    expect(useHistoryStore.getState().canRedo).toBe(false)
  })

  it(`caps history at ${HISTORY_LIMIT} steps`, () => {
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) {
      setU("u_n", i)
      settle()
    }
    let steps = 0
    while (useHistoryStore.getState().canUndo) {
      undo()
      settle()
      steps++
    }
    expect(steps).toBe(HISTORY_LIMIT)
  })

  it("default values for newly parsed uniforms are not undo steps", () => {
    // (beforeEach's seeding already went through this path: no undo step yet.)
    expect(useHistoryStore.getState().canUndo).toBe(false)
    useProjectStore.getState().mergeUniformValues({ time: { type: "float", value: 0 } })
    settle()
    expect(useHistoryStore.getState().canUndo).toBe(false)
    setU("u_a", 1)
    settle()
    undo()
    expect(value("time")).toBe(0) // the filled default survives undoing a later edit
  })

  it("loading a project resets history", () => {
    setU("u_a", 1)
    settle()
    expect(useHistoryStore.getState().canUndo).toBe(true)
    useProjectStore.getState().loadStarterScene()
    expect(useHistoryStore.getState().canUndo).toBe(false)
  })
})
