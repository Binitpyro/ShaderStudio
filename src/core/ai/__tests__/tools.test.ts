import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { initSync, transpile_wgsl_wasm } from "@/wasm/pkg/shaderstudio_wasm"

const adapterMocks = vi.hoisted(() => ({
  activeAdapter: null as any,
  webgpuAdapter: null as any,
  loadedAdapter: null as any,
  resetCacheCalls: 0,
}))

vi.mock("@/adapters/activeAdapter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/adapters/activeAdapter")>()
  return {
    ...actual,
    getActiveAdapter: () => adapterMocks.activeAdapter,
    getLoadedWebgpuAdapter: () => adapterMocks.webgpuAdapter,
    loadAdapter: async (backend: string) =>
      adapterMocks.loadedAdapter ?? actual.loadAdapter(backend),
    resetCachedAdapterUniforms: () => {
      adapterMocks.resetCacheCalls++
      adapterMocks.activeAdapter?.resetUniformCache?.()
    },
  }
})

import {
  ALL_AI_TOOLS,
  getToolDefinition,
  validateToolArgs,
  executeUnifiedTool,
  checkpointManager,
  registerMonacoEditorBridge,
} from "@/core/ai/tools"
import { useProjectStore } from "@/stores/projectStore"
import { useRenderSettingsStore } from "@/stores/renderSettingsStore"
import { useFileSystemStore } from "@/stores/fileSystemStore"
import { viewportCapture } from "@/utils/frameCapture"
import { pollFolderOnce } from "@/services/folderSync"
import {
  isAgentToolRequestMessage,
  isAgentToolResultMessage,
} from "@/bridge/bridgeProtocol"
import {
  connect,
  disconnect,
  setBridgeToken,
  executeShaderLocally,
} from "@/bridge/wsBridgeClient"
import { computeBridgeProof } from "@/bridge/bridgeProtocol"

beforeAll(() => {
  initSync({ module: readFileSync(resolve(process.cwd(), "src/wasm/pkg/shaderstudio_wasm_bg.wasm")) })
})

describe("Phase 1B Unified AI Tools, Checkpoints, Dry-Run & Monaco Bridge", () => {
  beforeEach(() => {
    adapterMocks.activeAdapter = null
    adapterMocks.webgpuAdapter = null
    adapterMocks.loadedAdapter = null
    adapterMocks.resetCacheCalls = 0
    registerMonacoEditorBridge(null)
    checkpointManager.clear()
    useProjectStore.getState().resetProject()
    useRenderSettingsStore.getState().reset()
    useFileSystemStore.setState({ syncMode: "local", fileHandles: new Map(), activeFilePath: null })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  describe("schemas & validateToolArgs", () => {
    it("exports all 19 unified tool definitions with valid categories", () => {
      const names = ALL_AI_TOOLS.map((t) => t.name)
      expect(names).toEqual([
        "get_project_state",
        "read_shader",
        "get_diagnostics",
        "capture_viewport",
        "get_graph",
        "list_uniforms",
        "get_render_settings",
        "list_templates",
        "patch_shader",
        "set_uniforms",
        "upsert_graph_nodes",
        "connect_graph_edges",
        "remove_graph_nodes",
        "set_environment",
        "set_render_settings",
        "set_backend",
        "transpile_shader",
        "write_shader",
        "load_template",
      ])
      expect(getToolDefinition("patch_shader")?.category).toBe("reversible_write")
      expect(getToolDefinition("write_shader")?.category).toBe("destructive")
      expect(getToolDefinition("read_shader")?.category).toBe("read")
      expect(getToolDefinition("nonexistent")).toBeUndefined()
    })

    it("validates tool arguments strictly and rejects invalid shapes", () => {
      expect(validateToolArgs("unknown_tool", {}).valid).toBe(false)
      expect(validateToolArgs("read_shader", { stage: "geometry" }).valid).toBe(false)
      expect(validateToolArgs("read_shader", { stage: "render", startLine: 5, endLine: 2 }).valid).toBe(false)
      expect(validateToolArgs("read_shader", { stage: "render", startLine: 1, endLine: 10 }).valid).toBe(true)
      expect(validateToolArgs("patch_shader", { stage: "render", edits: [] }).valid).toBe(false)
      expect(validateToolArgs("patch_shader", { stage: "render", edits: [{ search: "", replace: "x" }] }).valid).toBe(false)
      expect(validateToolArgs("set_uniforms", { values: {} }).valid).toBe(false)
      expect(validateToolArgs("set_environment", { timeOfDay: 30 }).valid).toBe(false)
      expect(validateToolArgs("set_backend", { backend: "vulkan" }).valid).toBe(false)
      expect(validateToolArgs("remove_graph_nodes", { nodeIds: [""] }).valid).toBe(false)
    })
  })

  describe("read tools", () => {
    it("reads project state, shader slices, diagnostics, uniforms, graph, render settings, and templates", async () => {
      useProjectStore.setState({
        activeBackend: "webgl2",
        activeEditorTab: "fragment",
        glslSource: "line1\nline2\nline3\nline4",
        shaderSource: "line1\nline2\nline3\nline4",
        lastCompileError: "ERROR: 0:2: syntax error",
      })

      const stateRes = await executeUnifiedTool({ id: "1", name: "get_project_state", arguments: {} })
      expect(stateRes.status).toBe("success")
      expect((stateRes.data as any).activeBackend).toBe("webgl2")
      expect((stateRes.data as any).lineCounts.glsl).toBe(4)

      const readRes = await executeUnifiedTool({
        id: "2",
        name: "read_shader",
        arguments: { stage: "render", startLine: 2, endLine: 3 },
      })
      expect(readRes.status).toBe("success")
      expect((readRes.data as any).source).toBe("line2\nline3")
      expect((readRes.data as any).numberedSource).toBe("2: line2\n3: line3")

      const diagRes = await executeUnifiedTool({ id: "3", name: "get_diagnostics", arguments: {} })
      expect(diagRes.status).toBe("success")
      expect((diagRes.data as any).errors[0]).toMatchObject({ line: 2, message: "syntax error" })

      const uniformRes = await executeUnifiedTool({ id: "4", name: "list_uniforms", arguments: {} })
      expect(uniformRes.status).toBe("success")

      const graphRes = await executeUnifiedTool({ id: "5", name: "get_graph", arguments: {} })
      expect(graphRes.status).toBe("success")

      const rsRes = await executeUnifiedTool({ id: "6", name: "get_render_settings", arguments: {} })
      expect(rsRes.status).toBe("success")
      expect((rsRes.data as any).renderSettings.renderMode).toBe("forward")

      const tplRes = await executeUnifiedTool({ id: "7", name: "list_templates", arguments: {} })
      expect(tplRes.status).toBe("success")
      expect((tplRes.data as any).templates.length).toBeGreaterThanOrEqual(6)
    })

    it("capture_viewport returns frame screenshot or clear error when canvas unavailable", async () => {
      vi.spyOn(viewportCapture, "captureFrameBase64").mockResolvedValueOnce(null)
      const fail = await executeUnifiedTool({ id: "c0", name: "capture_viewport", arguments: {} })
      expect(fail.status).toBe("error")

      vi.spyOn(viewportCapture, "captureFrameBase64").mockResolvedValueOnce("data:image/png;base64,QUJD")
      const ok = await executeUnifiedTool({
        id: "c1",
        name: "capture_viewport",
        arguments: { width: 320, height: 240 },
      })
      expect(ok.status).toBe("success")
      expect(ok.screenshotBase64).toBe("data:image/png;base64,QUJD")
    })
  })

  describe("patch_shader, write_shader, dry-run & Monaco bridge", () => {
    it("applies exact patches through Monaco bridge, compiles, and supports checkpoint revert", async () => {
      const initial = "void main() {\n  vec3 c = vec3(1.0, 0.0, 0.0);\n  fragColor = vec4(c, 1.0);\n}"
      useProjectStore.setState({
        activeBackend: "webgl2",
        activeEditorTab: "fragment",
        glslSource: initial,
        shaderSource: initial,
      })

      const applySpy = vi.fn(() => true)
      registerMonacoEditorBridge({ applyShaderEdit: applySpy })

      const recompileSpy = vi.fn(() => {
        useProjectStore.getState().setLastCompileError(null)
      })
      adapterMocks.activeAdapter = {
        backendType: "webgl2",
        initialized: true,
        recompileShader: recompileSpy,
        setRenderQueue: vi.fn(),
        updateUniform: vi.fn(),
        resetUniformCache: vi.fn(),
      }

      const res = await executeUnifiedTool({
        id: "p1",
        name: "patch_shader",
        arguments: {
          stage: "render",
          description: "Change color to green",
          edits: [
            { search: "vec3(1.0, 0.0, 0.0)", replace: "vec3(0.0, 1.0, 0.0)" },
            { search: "vec4(c, 1.0)", replace: "vec4(c * 0.5, 1.0)" },
          ],
        },
      })

      expect(res.status).toBe("success")
      expect(res.checkpointId).toBeTruthy()
      expect(applySpy).toHaveBeenCalledTimes(1)
      expect(recompileSpy).toHaveBeenCalledTimes(1)
      expect(useProjectStore.getState().glslSource).toContain("vec3(0.0, 1.0, 0.0)")
      expect(useProjectStore.getState().glslSource).toContain("vec4(c * 0.5, 1.0)")

      // Revert checkpoint restores prior shader and resets uniform cache
      const reverted = checkpointManager.revert(res.checkpointId!)
      expect(reverted).not.toBeNull()
      expect(useProjectStore.getState().glslSource).toBe(initial)
      expect(adapterMocks.resetCacheCalls).toBeGreaterThanOrEqual(1)
    })

    it("rejects missing or ambiguous search strings with clear errors", async () => {
      const src = "float a = 1.0;\nfloat b = 1.0;\n"
      useProjectStore.setState({ activeBackend: "webgl2", glslSource: src, shaderSource: src })

      const missing = await executeUnifiedTool({
        id: "p_miss",
        name: "patch_shader",
        arguments: { stage: "render", edits: [{ search: "not_in_file", replace: "x" }] },
      })
      expect(missing.status).toBe("error")
      expect(missing.error).toContain("not found")

      const ambig = await executeUnifiedTool({
        id: "p_amb",
        name: "patch_shader",
        arguments: { stage: "render", edits: [{ search: "= 1.0;", replace: "= 2.0;" }] },
      })
      expect(ambig.status).toBe("error")
      expect(ambig.error).toContain("matched 2 times")
      expect(ambig.error).toContain("lines 1, 2")
    })

    it("handles $& replacement tokens safely without regex substitution corruption", async () => {
      const src = "void main() { float x = 1.0; }"
      useProjectStore.setState({ activeBackend: "webgl2", glslSource: src, shaderSource: src })

      const res = await executeUnifiedTool({
        id: "p_dollar",
        name: "patch_shader",
        arguments: { stage: "render", edits: [{ search: "1.0", replace: "$& + $1" }] },
      })
      expect(res.status).toBe("success")
      expect(useProjectStore.getState().glslSource).toBe("void main() { float x = $& + $1; }")
    })

    it("returns compile diagnostics on failed patch_shader and keeps checkpoint for rollback", async () => {
      const src = "void main() { fragColor = vec4(1.0); }"
      useProjectStore.setState({ activeBackend: "webgl2", glslSource: src, shaderSource: src })
      adapterMocks.activeAdapter = {
        backendType: "webgl2",
        initialized: true,
        recompileShader: () => {
          useProjectStore.getState().setLastCompileError("ERROR: 0:1: 'bad_var' : undeclared identifier")
        },
        setRenderQueue: vi.fn(),
        updateUniform: vi.fn(),
      }

      const res = await executeUnifiedTool({
        id: "p_err",
        name: "patch_shader",
        arguments: { stage: "render", edits: [{ search: "vec4(1.0)", replace: "vec4(bad_var)" }] },
      })
      expect(res.status).toBe("error")
      expect(res.checkpointId).toBeTruthy()
      expect((res.data as any).errors[0].message).toContain("undeclared identifier")

      checkpointManager.revert(res.checkpointId!)
      expect(useProjectStore.getState().glslSource).toBe(src)
    })

    it("supports dryRun on patch_shader without persisting edits or checkpoints", async () => {
      const src = "void main() { fragColor = vec4(1.0); }"
      useProjectStore.setState({ activeBackend: "webgl2", glslSource: src, shaderSource: src })
      adapterMocks.activeAdapter = {
        backendType: "webgl2",
        initialized: true,
        recompileShader: (code: string) => {
          if (code.includes("bad")) useProjectStore.getState().setLastCompileError("ERROR: 0:1: bad")
          else useProjectStore.getState().setLastCompileError(null)
        },
        setRenderQueue: vi.fn(),
        updateUniform: vi.fn(),
      }

      const dryBad = await executeUnifiedTool({
        id: "dry_1",
        name: "patch_shader",
        arguments: { stage: "render", dryRun: true, edits: [{ search: "vec4(1.0)", replace: "bad" }] },
      })
      expect(dryBad.status).toBe("error")
      expect(useProjectStore.getState().glslSource).toBe(src)
      expect(useProjectStore.getState().lastCompileError).toBeNull()
      expect(checkpointManager.list()).toHaveLength(0)
    })

    it("gates write_shader with requireApproval when overwriting unsaved non-empty code", async () => {
      useProjectStore.setState({
        activeBackend: "webgl2",
        glslSource: "// user unsaved work",
        shaderSource: "// user unsaved work",
        hasUnsavedChanges: true,
      })

      const denied = await executeUnifiedTool(
        { id: "w_deny", name: "write_shader", arguments: { stage: "render", source: "// overwrite" } },
        { source: "copilot", requireApproval: async () => false }
      )
      expect(denied.status).toBe("denied")
      expect(useProjectStore.getState().glslSource).toBe("// user unsaved work")

      const allowed = await executeUnifiedTool(
        { id: "w_ok", name: "write_shader", arguments: { stage: "render", source: "// approved" } },
        { source: "copilot", requireApproval: async () => true }
      )
      expect(allowed.status).toBe("success")
      expect(useProjectStore.getState().glslSource).toBe("// approved")
    })
  })

  describe("uniforms, environment, render settings, backend, templates & transpiler", () => {
    it("set_uniforms accepts raw primitives and { type, value } objects and pushes to adapter", async () => {
      const updateUniform = vi.fn()
      adapterMocks.activeAdapter = {
        backendType: "webgpu",
        initialized: true,
        updateUniform,
      }

      const res = await executeUnifiedTool({
        id: "u1",
        name: "set_uniforms",
        arguments: {
          values: {
            u_speed: 2.5,
            u_tint: [0.1, 0.5, 0.9],
            u_gain: { type: "float", value: 1.8 },
          },
        },
      })

      expect(res.status).toBe("success")
      expect(useProjectStore.getState().uniformValues["u_speed"]).toEqual({ type: "float", value: 2.5 })
      expect(useProjectStore.getState().uniformValues["u_tint"]).toEqual({ type: "vec3", value: [0.1, 0.5, 0.9] })
      expect(useProjectStore.getState().uniformValues["u_gain"]).toEqual({ type: "float", value: 1.8 })
      expect(updateUniform).toHaveBeenCalledTimes(3)
    })

    it("set_environment and set_render_settings update stores and notify active adapter", async () => {
      const updateEnvironment = vi.fn()
      const applyRenderSettings = vi.fn()
      adapterMocks.activeAdapter = {
        backendType: "webgpu",
        initialized: true,
        updateEnvironment,
        applyRenderSettings,
      }

      const envRes = await executeUnifiedTool({
        id: "e1",
        name: "set_environment",
        arguments: { preset: "cyberpunk_neon", exposure: 2.4, rotation: 90, showSkybox: true, timeOfDay: 18 },
      })
      expect(envRes.status).toBe("success")
      expect(useProjectStore.getState().environmentSettings).toMatchObject({
        preset: "cyberpunk_neon",
        exposure: 2.4,
        rotation: 90,
        showSkybox: true,
        timeOfDay: 18,
      })
      expect(updateEnvironment).toHaveBeenCalledTimes(1)

      const rsRes = await executeUnifiedTool({
        id: "r1",
        name: "set_render_settings",
        arguments: {
          renderMode: "deferred",
          antiAliasing: "taa",
          ssao: { enabled: true, intensity: 2.0 },
        },
      })
      expect(rsRes.status).toBe("success")
      expect(useRenderSettingsStore.getState().settings.renderMode).toBe("deferred")
      expect(useRenderSettingsStore.getState().settings.antiAliasing).toBe("taa")
      expect(useRenderSettingsStore.getState().settings.ssao.enabled).toBe(true)
      expect(applyRenderSettings).toHaveBeenCalledTimes(1)
    })

    it("set_backend awaits waitForAdapterReady up to 3s", async () => {
      const mockAdapter = { backendType: "webgl2", initialized: false }
      adapterMocks.loadedAdapter = mockAdapter
      setTimeout(() => {
        mockAdapter.initialized = true
      }, 25)

      const res = await executeUnifiedTool({
        id: "b1",
        name: "set_backend",
        arguments: { backend: "webgl2" },
      })
      expect(res.status).toBe("success")
      expect(useProjectStore.getState().activeBackend).toBe("webgl2")
      expect((res.data as any).adapterReady).toBe(true)
    })

    it("load_template loads template, honors approval gate, and returns active uniforms", async () => {
      const denied = await executeUnifiedTool(
        { id: "lt_deny", name: "load_template", arguments: { templateId: "holographic-shield" } },
        { source: "copilot", requireApproval: async () => false }
      )
      expect(denied.status).toBe("denied")

      const ok = await executeUnifiedTool({
        id: "lt_ok",
        name: "load_template",
        arguments: { templateId: "holographic-shield", backend: "threejs" },
      })
      expect(ok.status).toBe("success")
      expect(useProjectStore.getState().activeBackend).toBe("threejs")
      expect((ok.data as any).activeUniforms.length).toBeGreaterThan(0)
    })

    it("transpile_shader handles unity, godot, shadertoy, r3f, and wgsl with raw primitive uniforms (Naga validated)", async () => {
      const glsl = `
uniform float u_speed;
uniform vec3 u_color;
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution.xy;
  vec3 c = u_color * (0.5 + 0.5 * sin(u_time * u_speed + uv.x));
  fragColor = vec4(c, 1.0);
}`
      for (const target of ["unity", "godot", "shadertoy", "r3f", "wgsl"] as const) {
        const res = await executeUnifiedTool({
          id: `tr_${target}`,
          name: "transpile_shader",
          arguments: {
            source: glsl,
            target,
            shaderName: "Custom/TestShader",
            uniforms: { u_speed: 2.0, u_color: [0.2, 0.8, 1.0] },
          },
        })
        expect(res.status, target).toBe("success")
        const code = (res.data as any).code as string
        expect(code.length).toBeGreaterThan(40)
        if (target === "wgsl") {
          const naga = transpile_wgsl_wasm(code, "glsl", null) as { code?: string; error?: string }
          expect(naga.error).toBeUndefined()
          expect(naga.code).toContain("fragColor")
        }
      }
    })
  })

  describe("node graph tools (upsert, connect, remove)", () => {
    it("rejects unsupported node types and missing edge endpoints", async () => {
      const badNode = await executeUnifiedTool({
        id: "g_bad_type",
        name: "upsert_graph_nodes",
        arguments: { nodes: [{ id: "n1", data: { type: "invalid_type" } }] },
      })
      expect(badNode.status).toBe("error")
      expect(badNode.error).toContain("Unsupported")

      const badEdge = await executeUnifiedTool({
        id: "g_bad_edge",
        name: "connect_graph_edges",
        arguments: { edges: [{ source: "missing_a", target: "missing_b" }] },
      })
      expect(badEdge.status).toBe("error")
      expect(badEdge.error).toContain("missing_a")
    })

    it("builds and compiles a shader_* graph end-to-end and supports node removal", async () => {
      useProjectStore.getState().resetProject()

      const upsert = await executeUnifiedTool({
        id: "g_up",
        name: "upsert_graph_nodes",
        arguments: {
          replaceGraph: true,
          nodes: [
            { id: "uv1", data: { type: "shader_tex_coord" } },
            {
              id: "noise1",
              data: { type: "shader_noise", noiseType: "simplex", scale: 4.0, detail: 2.0, roughness: 0.5, distortion: 0.0 },
            },
            {
              id: "bsdf1",
              data: {
                type: "shader_principled_bsdf",
                baseColor: [0.2, 0.6, 1.0, 1.0],
                metallic: 0.1,
                roughness: 0.3,
                ior: 1.45,
                alpha: 1.0,
                emissionColor: [0, 0, 0, 1],
                emissionStrength: 0,
              },
            },
            { id: "out1", data: { type: "output" } },
          ],
        },
      })
      expect(upsert.status).toBe("success")

      const connect = await executeUnifiedTool({
        id: "g_conn",
        name: "connect_graph_edges",
        arguments: {
          edges: [
            { source: "uv1", target: "noise1", sourceHandle: "uv", targetHandle: "vector" },
            { source: "noise1", target: "bsdf1", sourceHandle: "color", targetHandle: "baseColor" },
            { source: "bsdf1", target: "out1", sourceHandle: "bsdf", targetHandle: "surface" },
          ],
        },
      })
      expect(connect.status).toBe("success")
      expect((connect.data as any).compileStatus).toBe("success")
      expect((connect.data as any).hasGeneratedSources).toBe(true)
      expect(useProjectStore.getState().wgslSource).toContain("@fragment")
      expect(useProjectStore.getState().glslSource).toContain("fragColor")

      // Destructive confirmation when replacing non-empty custom graph
      const denyReplace = await executeUnifiedTool(
        {
          id: "g_rep_deny",
          name: "upsert_graph_nodes",
          arguments: { replaceGraph: true, nodes: [{ id: "only", data: { type: "output" } }] },
        },
        { source: "copilot", requireApproval: async () => false }
      )
      expect(denyReplace.status).toBe("denied")

      const rm = await executeUnifiedTool({
        id: "g_rm",
        name: "remove_graph_nodes",
        arguments: { nodeIds: ["noise1"] },
      })
      expect(rm.status).toBe("success")
      expect(useProjectStore.getState()._graphNodes.some((n) => n.id === "noise1")).toBe(false)
      expect(useProjectStore.getState()._graphEdges.some((e) => e.source === "noise1" || e.target === "noise1")).toBe(false)
    })

    it("builds and compiles an SDF raymarch graph end-to-end", async () => {
      useProjectStore.getState().resetProject()
      const up = await executeUnifiedTool({
        id: "sdf_up",
        name: "upsert_graph_nodes",
        arguments: {
          replaceGraph: true,
          nodes: [
            {
              id: "prim1",
              data: { type: "sdf_primitive", primitiveType: "sphere", params: { radius: 0.75, offset: [0, 0, 0] } },
            },
            { id: "rm1", data: { type: "raymarch", maxSteps: 64 } },
            { id: "out1", data: { type: "output" } },
          ],
        },
      })
      expect(up.status).toBe("success")

      const conn = await executeUnifiedTool({
        id: "sdf_conn",
        name: "connect_graph_edges",
        arguments: {
          edges: [
            { source: "prim1", target: "rm1" },
            { source: "rm1", target: "out1" },
          ],
        },
      })
      expect(conn.status).toBe("success")
      expect((conn.data as any).compileStatus).toBe("success")
      expect(useProjectStore.getState().wgslSource).toContain("vertex_main")
      expect(useProjectStore.getState().renderQueue?.some((s) => s.type === "raymarch")).toBe(true)
    })
  })

  describe("AI edit lock, folderSync/WS guards, bridge protocol & dry-run restore", () => {
    it("blocks pollFolderOnce and WS shader:push while withAiEditLock is active", async () => {
      useProjectStore.setState({ activeBackend: "webgpu", wgslSource: "// ai active", shaderSource: "// ai active" })
      useFileSystemStore.setState({
        syncMode: "folder",
        activeFilePath: "test.wgsl",
        fileHandles: new Map([
          [
            "test.wgsl",
            {
              path: "test.wgsl",
              lastModified: 1,
              handle: {
                getFile: async () => ({ lastModified: 99, text: async () => "// disk overwrite" }),
              } as unknown as FileSystemFileHandle,
            },
          ],
        ]),
      })

      await checkpointManager.withAiEditLock(async () => {
        expect(checkpointManager.isAiEditLocked()).toBe(true)
        await pollFolderOnce()
        expect(useProjectStore.getState().wgslSource).toBe("// ai active")
      })
      expect(checkpointManager.isAiEditLocked()).toBe(false)

      // Now unlocked -> folderSync applies disk edit
      await pollFolderOnce()
      expect(useProjectStore.getState().wgslSource).toBe("// disk overwrite")
    })

    it("WS client ignores shader:push when AI edit lock is active and handles agent:tool_request", async () => {
      class FakeWS {
        static OPEN = 1
        static instances: FakeWS[] = []
        readyState = 1
        onopen: (() => void) | null = null
        onmessage: ((e: { data: string }) => void) | null = null
        onclose: ((e: { code: number }) => void) | null = null
        onerror: (() => void) | null = null
        sent: string[] = []
        constructor(public url: string) {
          FakeWS.instances.push(this)
        }
        send(m: string) {
          this.sent.push(m)
        }
        close() {}
      }

      vi.stubGlobal("WebSocket", FakeWS)
      setBridgeToken("lock-token")
      useProjectStore.setState({ activeBackend: "webgpu", wgslSource: "// ai owns", shaderSource: "// ai owns" })
      connect()
      const sock = FakeWS.instances[0]
      const nonce = new URL(sock.url).searchParams.get("nonce")!
      await sock.onmessage?.({
        data: JSON.stringify({ type: "hello", proof: await computeBridgeProof("lock-token", nonce) }),
      })

      await checkpointManager.withAiEditLock(async () => {
        await sock.onmessage?.({
          data: JSON.stringify({ type: "file", path: "remote.wgsl", content: "// remote clobber" }),
        })
        expect(useProjectStore.getState().wgslSource).toBe("// ai owns")
      })

      await sock.onmessage?.({
        data: JSON.stringify({
          type: "agent:tool_request",
          id: "ws_tool_1",
          name: "read_shader",
          arguments: { stage: "render" },
        }),
      })

      const toolReply = sock.sent.map((s) => JSON.parse(s)).find((m) => m.type === "agent:tool_result")
      expect(toolReply).toBeDefined()
      expect(toolReply.id).toBe("ws_tool_1")
      expect(toolReply.result.status).toBe("success")
      expect(toolReply.result.data.source).toBe("// ai owns")

      disconnect()
      setBridgeToken(null)
    })

    it("executeShaderLocally restores prior state on dryRun failure and unverified timeout", async () => {
      useProjectStore.setState({
        activeBackend: "webgl2",
        glslSource: "// good shader",
        shaderSource: "// good shader",
        lastCompileError: null,
      })

      const recompileSpy = vi.fn((code: string) => {
        if (code.includes("bad")) {
          useProjectStore.getState().setLastCompileError("ERROR: 0:1: syntax error")
        } else {
          useProjectStore.getState().setLastCompileError(null)
        }
      })
      adapterMocks.loadedAdapter = {
        backendType: "webgl2",
        initialized: true,
        recompileShader: recompileSpy,
        updateUniform: vi.fn(),
        resetUniformCache: vi.fn(),
      }

      const dryErr = await executeShaderLocally({
        id: "dry_exec_err",
        source: "// bad shader",
        backend: "webgl2",
        dryRun: true,
        captureSnapshot: false,
      })
      expect(dryErr.status).toBe("error")
      expect(dryErr.errors.length).toBeGreaterThan(0)
      expect(useProjectStore.getState().glslSource).toBe("// good shader")
      expect(useProjectStore.getState().lastCompileError).toBeNull()

      // Unverified timeout must also restore prior state
      vi.useFakeTimers()
      adapterMocks.loadedAdapter = {
        backendType: "webgl2",
        initialized: true,
        recompileShader: () => {},
        updateUniform: vi.fn(),
        resetUniformCache: vi.fn(),
      }
      const unvPromise = executeShaderLocally({
        id: "unv_1",
        source: "// hung shader",
        backend: "webgl2",
        uniforms: { u_temp: 99 },
        captureSnapshot: false,
      })
      await vi.advanceTimersByTimeAsync(3100)
      const unv = await unvPromise
      expect(unv.status).toBe("unverified")
      expect(useProjectStore.getState().glslSource).toBe("// good shader")
      expect(useProjectStore.getState().uniformValues["u_temp"]).toBeUndefined()
    })

    it("checkpointManager restores backend switches and write_shader edits vertex/compute stages", async () => {
      useProjectStore.setState({
        activeBackend: "webgpu",
        activeEditorTab: "render",
        wgslSource: "// initial wgsl",
        shaderSource: "// initial wgsl",
        vertexShaderSource: "// initial vert",
        computeShaderSource: "// initial comp",
      })
      const wv = await executeUnifiedTool({
        id: "wv",
        name: "write_shader",
        arguments: { stage: "vertex", source: "// updated vert" },
      })
      expect(wv.status).toBe("success")
      expect(useProjectStore.getState().vertexShaderSource).toBe("// updated vert")

      const wc = await executeUnifiedTool({
        id: "wc",
        name: "write_shader",
        arguments: { stage: "compute", source: "// updated comp" },
      })
      expect(wc.status).toBe("success")
      expect(useProjectStore.getState().computeShaderSource).toBe("// updated comp")

      adapterMocks.loadedAdapter = { backendType: "webgl2", initialized: true }
      const sb = await executeUnifiedTool({
        id: "sb",
        name: "set_backend",
        arguments: { backend: "webgl2" },
      })
      expect(sb.status).toBe("success")
      expect(useProjectStore.getState().activeBackend).toBe("webgl2")

      // Revert back to initial WebGPU checkpoint
      checkpointManager.revert(wv.checkpointId!)
      expect(useProjectStore.getState().activeBackend).toBe("webgpu")
      expect(useProjectStore.getState().vertexShaderSource).toBe("// initial vert")
      expect(useProjectStore.getState().wgslSource).toBe("// initial wgsl")
    })

    it("validates agent:tool_request and agent:tool_result protocol messages", () => {
      expect(
        isAgentToolRequestMessage({
          type: "agent:tool_request",
          id: "t1",
          name: "read_shader",
          arguments: { stage: "render" },
        })
      ).toBe(true)
      expect(isAgentToolRequestMessage({ type: "agent:tool_request", id: 1, name: "x" })).toBe(false)

      expect(
        isAgentToolResultMessage({
          type: "agent:tool_result",
          id: "t1",
          result: { toolCallId: "t1", name: "read_shader", status: "success", summary: "ok" },
        })
      ).toBe(true)
      expect(
        isAgentToolResultMessage({
          type: "agent:tool_result",
          id: "t1",
          result: { toolCallId: "t1", name: "read_shader", status: "weird", summary: "ok" },
        })
      ).toBe(false)
    })
  })
})
