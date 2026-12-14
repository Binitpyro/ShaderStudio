import { describe, it, expect } from "vitest"
import { projectFingerprint } from "@/components/RecoveryPrompt"
import { useProjectStore } from "@/stores/projectStore"

describe("projectFingerprint (autosave change detection)", () => {
  it("ignores the timestamps exportProjectData stamps on every call", () => {
    const a = useProjectStore.getState().exportProjectData()
    const b = { ...a, createdAt: a.createdAt + 5000, updatedAt: a.updatedAt + 5000 }
    expect(projectFingerprint(b)).toBe(projectFingerprint(a))
  })

  it("changes when project content changes", () => {
    const a = useProjectStore.getState().exportProjectData()
    const b = { ...a, uniformValues: { ...a.uniformValues, u_x: { type: "float" as const, value: 1 } } }
    expect(projectFingerprint(b)).not.toBe(projectFingerprint(a))
  })
})
