import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { setupE2ETestEnvironment, teardownE2ETestEnvironment } from "../e2e/mocks"
import { WebGL2Adapter } from "@/adapters/webgl2"
import { useProjectStore } from "@/stores/projectStore"
import { performanceTelemetry } from "@/core/performanceTelemetry"
import { parseDiagnosticErrors } from "@/utils/diagnosticParser"
import type { RenderQueue } from "@/core/graphCompiler"

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

describe("WebGL2 adapter (fleet w3)", () => {
  let env: ReturnType<typeof setupE2ETestEnvironment>
  let adapter: WebGL2Adapter
  let gl: any
  const a = () => adapter as any

  beforeEach(async () => {
    env = setupE2ETestEnvironment()
    adapter = new WebGL2Adapter()
    adapter.setExternalLoopDriven(true)
    await adapter.mount(env.createCanvas() as any)
    gl = env.webgl2.getLastContext()!
  })
  afterEach(() => {
    adapter.dispose()
    vi.unstubAllGlobals()
    teardownE2ETestEnvironment()
  })

  const stubTextureLoading = () => {
    useProjectStore.setState({ textureResources: [{ id: "t1", name: "t1", src: "blob:t1" }] })
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["x"]) })))
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1, height: 1, close() {} })))
  }
  const textureQueue: RenderQueue = [
    { type: "mesh", geometry: "cube" },
    { type: "texture", id: "t1", src: "", binding: 0 },
    { type: "postprocess", id: "pp-v", pass: "vignette" },
    { type: "postprocess", id: "pp-b", pass: "bloom" },
  ]

  it("steady-state frames make zero getUniformLocation calls", () => {
    adapter.setRenderQueue(textureQueue)
    adapter.updateUniform("u_custom", { type: "float", value: 1 } as any)
    adapter.renderFrame(0, 16)
    adapter.renderFrame(16, 16)

    const spy = vi.spyOn(gl, "getUniformLocation")
    for (let i = 2; i < 12; i++) adapter.renderFrame(i * 16, 16)
    expect(spy).not.toHaveBeenCalled()
    expect(gl.drawCount).toBeGreaterThan(0)
  })

  it("reports real draw-call and triangle counts each frame", () => {
    const report = vi.spyOn(performanceTelemetry, "reportFrameStats")
    adapter.renderFrame(0, 16) // cube = 12 triangles, no post-process
    expect(report).toHaveBeenLastCalledWith({ drawCalls: 1, triangles: 12 })
  })

  it("a failing compile keeps the previous program and reports the error line", () => {
    adapter.recompileShader("#version 300 es\nvoid main(){}")
    const good = a().program
    expect(useProjectStore.getState().lastCompileError).toBeNull()

    vi.spyOn(gl, "getShaderInfoLog").mockImplementation((s: any) => (s.infoLog ? "ERROR: 0:7: 'x' : syntax error" : ""))
    adapter.recompileShader("SYNTAX_ERROR_TRIGGER")

    expect(a().program).toBe(good)
    expect(good.isDestroyed).toBe(false)
    const err = useProjectStore.getState().lastCompileError
    expect(parseDiagnosticErrors(err)[0]).toMatchObject({ line: 7 })
    gl.drawCount = 0
    adapter.renderFrame(0, 16)
    expect(gl.drawCount).toBeGreaterThan(0)

    adapter.recompileShader("#version 300 es\nvoid main(){ }") // success swaps and deletes the old program
    expect(a().program).not.toBe(good)
    expect(good.isDestroyed).toBe(true)
    expect(useProjectStore.getState().lastCompileError).toBeNull()
  })

  it("dispose releases the context via WEBGL_lose_context", () => {
    const loseContext = vi.fn()
    vi.spyOn(gl, "getExtension").mockImplementation((n: string) => (n === "WEBGL_lose_context" ? { loseContext } : {}))
    adapter.dispose()
    expect(loseContext).toHaveBeenCalledTimes(1)
  })

  it("context lost + restored rebuilds the user program, queue and textures, then renders", async () => {
    stubTextureLoading()
    adapter.recompileShader("#version 300 es\nprecision highp float; // user\nvoid main(){}")
    adapter.setRenderQueue(textureQueue)
    await flush()
    expect(a().loadedTextures.has("t1")).toBe(true)
    expect(a().postProcessPasses).toHaveLength(2)

    gl.simulateContextLost()
    expect(a().loadedTextures.size).toBe(0)
    expect(a().postProcessPasses).toHaveLength(0)
    gl.simulateContextRestored()
    await flush()

    expect(a().program.shaders[1].source).toContain("// user")
    expect(a().postProcessPasses).toHaveLength(2)
    expect(a().postProcessFramebuffers).toHaveLength(2)
    expect(a().loadedTextures.has("t1")).toBe(true)
    gl.drawCount = 0
    adapter.renderFrame(0, 16)
    expect(gl.drawCount).toBeGreaterThanOrEqual(3) // mesh + 2 post passes
  })

  it("textures removed from the queue are deleted", async () => {
    stubTextureLoading()
    adapter.setRenderQueue(textureQueue)
    await flush()
    const tex = a().loadedTextures.get("t1")
    expect(tex).toBeDefined()

    adapter.setRenderQueue([{ type: "mesh", geometry: "cube" }])
    expect(a().loadedTextures.has("t1")).toBe(false)
    expect(tex.isDestroyed).toBe(true)
  })

  it("post-process programs are rebuilt only when the chain changes", () => {
    adapter.setRenderQueue(textureQueue)
    const before = gl.createdPrograms.length
    adapter.setRenderQueue(textureQueue)
    expect(gl.createdPrograms.length).toBe(before)
    adapter.setRenderQueue(null)
    expect(a().hasPostProcess).toBe(false)
    expect(a().postProcessPasses).toHaveLength(0)
  })

  it("mesh rotation is a pure function of the time passed to renderFrame", () => {
    const mvp = () => Array.from<number>(gl.uniformValues.get("u_mvp"))
    adapter.renderFrame(1000, 16); const at1s = mvp()
    adapter.renderFrame(5000, 16); const at5s = mvp()
    adapter.renderFrame(1000, 16)
    expect(mvp()).toEqual(at1s)
    expect(at5s).not.toEqual(at1s)
    adapter.renderFrame(1000, 0) // delta is irrelevant
    expect(mvp()).toEqual(at1s)
  })

  it("uploads u_color cleanly for both FLOAT_VEC4 and FLOAT_VEC3 without dropping alpha or throwing", () => {
    const origCreateProgram = gl.createProgram.bind(gl)
    let colorType = 0x8b52 // FLOAT_VEC4
    vi.spyOn(gl, "createProgram").mockImplementation(() => {
      const p = origCreateProgram()
      p.activeUniforms = [
        { name: "u_mvp", size: 1, type: 0x8b5c },
        { name: "u_color", size: 1, type: colorType },
        { name: "u_time", size: 1, type: 0x1406 },
      ]
      return p
    })
    const u4Calls: Array<{ name: string | undefined; data: number[] }> = []
    const u3Calls: Array<{ name: string | undefined; data: number[] }> = []
    const origU4 = gl.uniform4fv.bind(gl)
    const origU3 = gl.uniform3fv.bind(gl)
    const u4Spy = vi.spyOn(gl, "uniform4fv").mockImplementation((loc: any, v: any) => {
      u4Calls.push({ name: loc?.name, data: Array.from(v as ArrayLike<number>) })
      origU4(loc, v)
    })
    const u3Spy = vi.spyOn(gl, "uniform3fv").mockImplementation((loc: any, v: any) => {
      u3Calls.push({ name: loc?.name, data: Array.from(v as ArrayLike<number>) })
      origU3(loc, v)
    })

    adapter.recompileShader("#version 300 es\nprecision highp float;\nuniform vec4 u_color;\nout vec4 fragColor;\nvoid main(){ fragColor = u_color; }")
    adapter.updateUniform("u_color", { type: "color", value: [0.2, 0.4, 0.6] } as any)
    adapter.renderFrame(0, 16)
    const colorCall4 = u4Calls.filter((c) => c.name === "u_color").at(-1)
    expect(colorCall4).toBeDefined()
    expect(colorCall4!.data.map((v) => Math.round(v * 100) / 100)).toEqual([0.2, 0.4, 0.6, 1])
    expect(gl.uniformValues.get("u_color").map((v: number) => Math.round(v * 100) / 100)).toEqual([0.2, 0.4, 0.6, 1])
    expect(a().authoritativeUniforms.has("u_color")).toBe(true)

    colorType = 0x8b51 // FLOAT_VEC3
    u4Calls.length = 0
    u3Calls.length = 0
    u4Spy.mockClear()
    u3Spy.mockClear()
    adapter.recompileShader("#version 300 es\nprecision highp float;\nuniform vec3 u_color;\nout vec4 fragColor;\nvoid main(){ fragColor = vec4(u_color, 1.0); }")
    adapter.updateUniform("u_color", { type: "color", value: [0.25, 0.5, 0.75, 0.5] } as any)
    adapter.renderFrame(16, 16)
    const colorCall3 = u3Calls.filter((c) => c.name === "u_color").at(-1)
    expect(colorCall3).toBeDefined()
    expect(colorCall3!.data.map((v) => Math.round(v * 100) / 100)).toEqual([0.25, 0.5, 0.75])
    expect(u4Calls.filter((c) => c.name === "u_color")).toHaveLength(0)
  })

  it("assigns sequential texture units to boundTextureList and queueTextures without TEXTURE0 collision", async () => {
    useProjectStore.setState({
      textureResources: [
        { id: "t1", name: "t1", src: "blob:t1" },
        { id: "t2", name: "t2", src: "blob:t2" },
      ],
    })
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["x"]) })))
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 2, height: 2, close() {} })))

    const origCreateProgram = gl.createProgram.bind(gl)
    vi.spyOn(gl, "createProgram").mockImplementation(() => {
      const p = origCreateProgram()
      p.activeUniforms = [
        { name: "u_mvp", size: 1, type: 0x8b5c },
        { name: "u_color", size: 1, type: 0x8b51 },
        { name: "u_userTex", size: 1, type: 0x8b5e },
      ]
      return p
    })
    adapter.recompileShader("#version 300 es\nprecision highp float;\nuniform sampler2D u_userTex;\nout vec4 fragColor;\nvoid main(){ fragColor = vec4(1.0); }")
    adapter.setRenderQueue([
      { type: "mesh", geometry: "cube" },
      { type: "material", textureBindings: { u_userTex: "t1" } } as any,
      { type: "texture", id: "t1", src: "", binding: 0 },
      { type: "texture", id: "t2", src: "", binding: 0 },
    ])
    await flush()

    const activeTexSpy = vi.spyOn(gl, "activeTexture")
    adapter.renderFrame(0, 16)
    const unitsUsed = activeTexSpy.mock.calls.map((c) => (c[0] as number) - gl.TEXTURE0)
    // boundTextureList (unit 0) + 2 queueTextures (units 1, 2) must all be distinct
    expect(unitsUsed.slice(0, 3)).toEqual([0, 1, 2])
  })

  it("closes ImageBitmaps immediately in loadTexture and loadCustomEnvironment", async () => {
    const closeSpy = vi.fn()
    useProjectStore.setState({ textureResources: [{ id: "t1", name: "t1", src: "blob:t1" }] })
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["x"]) })))
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 2, height: 2, close: closeSpy })))

    adapter.setRenderQueue([
      { type: "mesh", geometry: "cube" },
      { type: "texture", id: "t1", src: "", binding: 0 },
    ])
    await flush()
    expect(closeSpy).toHaveBeenCalledTimes(1)

    adapter.updateEnvironment({
      enabled: true,
      preset: "custom",
      intensity: 1,
      exposure: 1,
      rotation: 0,
      showBackground: false,
      customTextureSrc: "blob:custom-env",
    })
    await flush()
    expect(closeSpy).toHaveBeenCalledTimes(2)
  })

  it("resetUniformCache clears cached uniform state and dispose resets lastApplied", () => {
    adapter.updateUniform("u_test", { type: "float", value: 3.14 } as any)
    expect(a().uniformValues.size).toBeGreaterThan(0)
    expect(a().authoritativeUniforms.size).toBeGreaterThan(0)

    adapter.resetUniformCache()
    expect(a().uniformValues.size).toBe(0)
    expect(a().authoritativeUniforms.size).toBe(0)
    expect(a().uniformsDirty).toBe(true)

    adapter.applyRenderSettings({
      shadows: { enabled: true, resolution: 1024, filterMode: "pcf", bias: 0.002, normalBias: 0.02 },
      ssao: { enabled: false, radius: 0.5, intensity: 1, sampleCount: 16, bias: 0.025 },
      ssr: { enabled: false, maxSteps: 32, thickness: 0.02, falloff: 0.8, iblBlend: 0.5 },
      dof: { enabled: false, focalDistance: 4, aperture: 0.05, maxBlur: 8, bokehShape: "circle" },
      antiAliasing: "none",
      pipelineMode: "forward",
      environment: { enabled: false, preset: "studio", intensity: 1, exposure: 1, rotation: 0, showBackground: false },
      atmosphere: { enabled: false, mode: "procedural", timeOfDay: 12, sunIntensity: 1, turbidity: 2 },
    } as any)
    expect(a().lastApplied).not.toBeNull()
    adapter.dispose()
    expect(a().lastApplied).toBeNull()
  })
})
