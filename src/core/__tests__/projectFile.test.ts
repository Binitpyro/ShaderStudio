import { describe, it, expect, beforeEach } from "vitest"
import { useProjectStore } from "@/stores/projectStore"
import { serializeProjectFile, parseProjectFile } from "../projectFile"

describe("projectFile", () => {
  beforeEach(() => useProjectStore.getState().resetProject())

  const project = () => {
    const d = useProjectStore.getState().exportProjectData()
    d.name = "Round Trip"
    return d
  }

  it("round-trips a project through the envelope", () => {
    const p = project()
    const text = serializeProjectFile(p)
    const env = JSON.parse(text)
    expect(env.format).toBe("shaderstudio")
    expect(env.version).toBe(1)
    expect(Number.isNaN(Date.parse(env.savedAt))).toBe(false)
    const r = parseProjectFile(text)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.project.name).toBe("Round Trip")
      expect(r.project.graph?.nodes.length).toBe(p.graph?.nodes.length)
    }
  })

  it("accepts a legacy bare ProjectData file", () => {
    expect(parseProjectFile(JSON.stringify(project())).ok).toBe(true)
  })

  it("rejects wrong format", () => {
    const r = parseProjectFile(JSON.stringify({ format: "other", version: 1, project: project() }))
    expect(r.ok).toBe(false)
  })

  it("rejects a newer version with a clear message", () => {
    const r = parseProjectFile(JSON.stringify({ format: "shaderstudio", version: 2, savedAt: "x", project: project() }))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain("newer ShaderStudio")
  })

  it("rejects missing fields", () => {
    expect(parseProjectFile(JSON.stringify({ format: "shaderstudio", version: 1 })).ok).toBe(false)
    expect(parseProjectFile(JSON.stringify({ format: "shaderstudio", project: project() })).ok).toBe(false)
  })

  it("never throws on malformed input", () => {
    for (const bad of ["", "{nope", "[]", "null", "42"]) {
      expect(parseProjectFile(bad).ok).toBe(false)
    }
  })
})
