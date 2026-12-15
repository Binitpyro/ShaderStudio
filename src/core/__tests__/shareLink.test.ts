import { describe, it, expect } from "vitest"
import { createShareLink, readShareHash, MAX_SHARE_CHARS } from "@/core/shareLink"
import { useProjectStore } from "@/stores/projectStore"

describe("share links", () => {
  it("round-trips a project through the URL fragment, without its library identity", async () => {
    useProjectStore.getState().loadStarterScene()
    const project = { ...useProjectStore.getState().exportProjectData(), projectId: "mine-123" }
    const link = await createShareLink(project, "https://example.test/app/#old")
    expect(link.ok).toBe(true)
    if (!link.ok) return
    expect(link.url.startsWith("https://example.test/app/#s=")).toBe(true)

    const read = await readShareHash(new URL(link.url).hash)
    expect(read?.ok).toBe(true)
    if (!read?.ok) return
    expect(read.data.name).toBe(project.name)
    expect(read.data.uniformValues).toEqual(project.uniformValues)
    expect(read.data.graphNodes?.length).toBe(project.graphNodes?.length)
    expect(read.data.projectId).not.toBe("mine-123") // import mints a fresh identity
    expect(link.url).not.toContain("mine-123")
  })

  it("ignores hashes that aren't share links", async () => {
    expect(await readShareHash("")).toBeNull()
    expect(await readShareHash("#section")).toBeNull()
  })

  it("reports a damaged link instead of throwing", async () => {
    const read = await readShareHash("#s=not!valid!data")
    expect(read?.ok).toBe(false)
  })

  it("refuses projects too large for a link", async () => {
    const project = useProjectStore.getState().exportProjectData()
    // Incompressible payload well past the limit.
    const noise = Array.from({ length: MAX_SHARE_CHARS }, () => Math.random().toString(36)).join("")
    const link = await createShareLink({ ...project, name: noise }, "https://example.test/")
    expect(link.ok).toBe(false)
  })
})
