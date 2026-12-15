import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import * as THREE from "three"
import { setupE2ETestEnvironment, teardownE2ETestEnvironment } from "../e2e/mocks"
import { ThreeJSAdapter } from "@/adapters/threejs"
import { useProjectStore } from "@/stores/projectStore"
import { STARTER_VERT_GLSL, STARTER_GLSL } from "@/core/defaultStarterScene"
import { SDF_VERT_GLSL } from "@/core/sdf/sdfCompiler"
import { performanceTelemetry } from "@/core/performanceTelemetry"

vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>()
  const { MockThreeRenderer } = await import("../e2e/mocks/mockThreeJS")
  return { ...actual, WebGLRenderer: MockThreeRenderer }
})

const queue = (pass: string, intensity = 0.5): any => [
  { type: "mesh", id: "m", geometry: "cube" },
  { type: "postprocess", id: "pp1", pass, uniforms: { intensity } },
]

describe("ThreeJSAdapter (fleet w3)", () => {
  let env: ReturnType<typeof setupE2ETestEnvironment>
  let adapter: ThreeJSAdapter
  let a: any

  beforeEach(async () => {
    env = setupE2ETestEnvironment()
    adapter = new ThreeJSAdapter()
    adapter.setExternalLoopDriven(true)
    await adapter.mount(env.createCanvas() as any)
    a = adapter as any
  })
  afterEach(() => {
    adapter.dispose()
    vi.restoreAllMocks()
    teardownE2ETestEnvironment()
  })

  it("keeps the previous material and reports line-numbered errors when a shader fails to compile", () => {
    const material = a.material as THREE.ShaderMaterial
    const goodFrag = material.fragmentShader
    const r = a.renderer
    r.compile.mockImplementation(() => {
      const gl = {
        getShaderInfoLog: () => "ERROR: 0:105: 'foo' : undeclared identifier",
        getShaderSource: (s: any) => `#define PREFIX\n`.repeat(100) + s.src,
        getProgramInfoLog: () => "",
      }
      r.debug.onShaderError(gl, {}, { src: "" }, { src: "void main() {\n\n\n\n foo; }" })
    })

    adapter.recompileShader("void main() {\n\n\n\n foo; }")

    expect(a.material).toBe(material)
    expect(material.fragmentShader).toBe(goodFrag)
    const err = useProjectStore.getState().lastCompileError!
    expect(err).toContain("Fragment shader error")
    expect(err).toContain("ERROR: 0:5:") // 105 minus the 100 prefix lines
    expect(r.debug.onShaderError).toBeNull() // debug hooks restored

    r.compile.mockImplementation(() => {})
    adapter.recompileShader("void main() { gl_FragColor = vec4(1.0); }")
    expect(material.fragmentShader).toContain("gl_FragColor = vec4(1.0)")
    expect(useProjectStore.getState().lastCompileError).toBeNull()
  })

  it("rebuilds the post chain only when it changes and disposes old pass materials", () => {
    adapter.setRenderQueue(queue("vignette"))
    const composer = a.composer
    const first = [...a.postPasses] as any[]
    expect(first.length).toBe(1)

    adapter.setRenderQueue(queue("vignette"))
    expect(a.composer).toBe(composer)
    expect(a.postPasses[0]).toBe(first[0])

    const disposed = vi.spyOn(first[0].material, "dispose")
    adapter.setRenderQueue(queue("bloom"))
    expect(disposed).toHaveBeenCalled()
    expect(a.composer).not.toBe(composer)
    expect(a.postPasses[0]).not.toBe(first[0])
  })

  it("dispose releases the renderer and the GL context", () => {
    const r = a.renderer
    adapter.dispose()
    expect(r.dispose).toHaveBeenCalled()
    expect(r.forceContextLoss).toHaveBeenCalled()
  })

  it("ignores an environment texture whose load finished after the preset changed, and frees it", () => {
    const callbacks: Array<(t: any) => void> = []
    vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(((_u: string, onLoad: any) => {
      callbacks.push(onLoad)
      return {} as any
    }) as any)
    const settings: any = { exposure: 1, rotation: 0, showSkybox: true, backgroundBlur: 0, preset: "custom", customTextureSrc: "a.png" }
    adapter.updateEnvironment(settings)
    adapter.updateEnvironment({ ...settings, preset: "custom", customTextureSrc: "b.png" })
    // same preset id => not reloaded; switch preset id to invalidate
    adapter.updateEnvironment({ ...settings, preset: "studio", customTextureSrc: undefined })

    const stale = { dispose: vi.fn() }
    callbacks[0](stale)
    expect(stale.dispose).toHaveBeenCalled()
    expect(a.currentEnvTexture).not.toBe(stale)
    expect(a.scene.environment).not.toBe(stale)
  })

  it("derives mesh rotation from the time passed to renderFrame", () => {
    adapter.renderFrame(1000, 16)
    const at1s = [a.mesh.rotation.x, a.mesh.rotation.y]
    adapter.renderFrame(5000, 16)
    adapter.renderFrame(1000, 0) // seek back
    expect([a.mesh.rotation.x, a.mesh.rotation.y]).toEqual(at1s)
    expect(at1s[0]).toBeGreaterThan(0)
  })

  it("reports renderer.info draw calls and triangles each frame", () => {
    const spy = vi.spyOn(performanceTelemetry, "reportFrameStats")
    a.renderer.info.render.calls = 7
    a.renderer.info.render.triangles = 1234
    adapter.renderFrame(16, 16)
    expect(a.renderer.info.autoReset).toBe(false)
    expect(a.renderer.info.reset).toHaveBeenCalled()
    expect(spy).toHaveBeenCalledWith({ drawCalls: 7, triangles: 1234 })
  })
})

describe("ThreeJSAdapter GLSL3 #version handling (w4-three-version)", () => {
  let env: ReturnType<typeof setupE2ETestEnvironment>
  let adapter: ThreeJSAdapter
  let a: any

  beforeEach(async () => {
    env = setupE2ETestEnvironment()
    adapter = new ThreeJSAdapter()
    adapter.setExternalLoopDriven(true)
    await adapter.mount(env.createCanvas() as any)
    a = adapter as any
  })
  afterEach(() => {
    adapter.dispose()
    vi.restoreAllMocks()
    teardownE2ETestEnvironment()
  })

  const glsl3Frag = "#version 300 es\r\nprecision highp float;\r\nout vec4 fragColor;\r\nvoid main() { fragColor = vec4(1.0); }\r\n"

  it("strips the user's leading #version line before handing GLSL3 source to ShaderMaterial", () => {
    adapter.recompileShader(glsl3Frag)

    expect(useProjectStore.getState().lastCompileError).toBeNull()
    expect(a.material.glslVersion).toBe(THREE.GLSL3)
    expect(a.material.fragmentShader.startsWith("#version")).toBe(false)
    expect(a.material.fragmentShader).toContain("out vec4 fragColor;")
  })

  it("starter vertex stage keeps its MVP on three: u_mvp is aliased to projection*modelView, a_position to position", () => {
    // regression: three never supplies a `u_mvp` uniform, so the starter vertex stage collapsed every vertex to 0 (blurry blob, no mesh)
    useProjectStore.setState({ vertexShaderSource: STARTER_VERT_GLSL })
    adapter.recompileShader(STARTER_GLSL)
    const vs = (a.material as THREE.ShaderMaterial).vertexShader
    expect(vs).not.toMatch(/uniform\s+mat4\s+u_mvp/)
    expect(vs).toContain("#define u_mvp (projectionMatrix * modelViewMatrix)")
    expect(vs).toContain("#define a_position position")
    expect(vs).not.toContain("#version")
    expect(vs.indexOf("#define u_mvp")).toBeLessThan(vs.indexOf("gl_Position = u_mvp"))
  })

  it("SDF fullscreen vertex stage still drives clip space straight from the plane position (no MVP)", () => {
    useProjectStore.setState({ vertexShaderSource: SDF_VERT_GLSL })
    adapter.recompileShader(STARTER_GLSL)
    const vs = (a.material as THREE.ShaderMaterial).vertexShader
    expect(vs).toContain("#define a_position position")
    expect(vs).not.toContain("u_mvp")
  })

  it("strips #version from the preview material used by renderToTarget", () => {
    const mat = a.getPreviewMaterial(glsl3Frag) as THREE.ShaderMaterial
    expect(mat).not.toBeNull()
    expect(mat.glslVersion).toBe(THREE.GLSL3)
    expect(mat.fragmentShader.startsWith("#version")).toBe(false)
  })

  it("maps driver error lines back to the user's original source (version line counted)", () => {
    const r = a.renderer
    r.compile.mockImplementation(() => {
      const gl = {
        getShaderInfoLog: (s: any) => (s.src ? "ERROR: 0:6: 'foo' : undeclared identifier" : ""),
        getShaderSource: (s: any) => "#define X\n".repeat(3) + s.src,
        getProgramInfoLog: () => "",
      }
      // Driver sees the stripped body; `foo;` is body line 3 => full line 6 => user line 4.
      r.debug.onShaderError(gl, {}, { src: "" }, { src: "void main() {\r\n\r\n foo; }" })
    })

    adapter.recompileShader("#version 300 es\r\nvoid main() {\r\n\r\n foo; }")

    const err = useProjectStore.getState().lastCompileError!
    expect(err).toContain("Fragment shader error")
    expect(err).toContain("ERROR: 0:4:")
  })

  it("defaultVertexShader exports GLSL3 canonical and legacy varyings without redeclaring attributes or #version", () => {
    const vs = a.defaultVertexShader as string
    expect(vs).not.toContain("#version")
    expect(vs).not.toMatch(/\bin\s+vec[23]\s+(position|normal|uv)\s*;/)
    expect(vs).toContain("out vec3 v_world_pos;")
    expect(vs).toContain("out vec3 v_normal;")
    expect(vs).toContain("out vec2 v_uv;")
    expect(vs).toContain("out vec3 vNormal;")
    expect(vs).toContain("out vec2 vUv;")
  })

  it("tracks lastCustomTextureSrc in updateEnvironment and falls back to procedural canvas on load error", () => {
    const loadSpy = vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(
      (_url: string, onLoad?: (tex: THREE.Texture) => void, _onProgress?: any, _onError?: (err: unknown) => void) => {
        const tex = new THREE.Texture()
        onLoad?.(tex)
        return tex
      },
    )
    const baseEnv = {
      enabled: true,
      preset: "custom" as const,
      intensity: 1,
      exposure: 1,
      rotation: 0,
      showBackground: false,
      customTextureSrc: "data:image/png;base64,AAA",
    }
    adapter.updateEnvironment(baseEnv)
    adapter.updateEnvironment({ ...baseEnv, intensity: 1.5 })
    expect(loadSpy).toHaveBeenCalledTimes(1)

    // Switching customTextureSrc reloads the texture
    adapter.updateEnvironment({ ...baseEnv, customTextureSrc: "data:image/png;base64,BBB" })
    expect(loadSpy).toHaveBeenCalledTimes(2)

    // Error callback falls back to procedural generateEnvironmentCanvas
    const origCreateElement = document.createElement.bind(document)
    const createElSpy = vi.spyOn(document, "createElement").mockImplementation(((tag: string, ...args: any[]) => {
      const el: any = origCreateElement(tag, ...args)
      if (tag === "canvas") {
        const origGetCtx = el.getContext?.bind(el)
        el.getContext = (type: string, opts?: any) =>
          type === "2d"
            ? { createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }
            : origGetCtx?.(type, opts) ?? null
      }
      return el
    }) as any)
    try {
      loadSpy.mockImplementationOnce((_url: string, _onLoad?: any, _onProgress?: any, onError?: (err: unknown) => void) => {
        onError?.(new Error("network fail"))
        return new THREE.Texture()
      })
      adapter.updateEnvironment({ ...baseEnv, customTextureSrc: "data:image/png;base64,ERR" })
      expect(a.scene.environment).toBeInstanceOf(THREE.CanvasTexture)
    } finally {
      createElSpy.mockRestore()
    }
  })

  it("setRenderQueue(null) and setRenderQueue([]) clear post-process state and loaded textures", async () => {
    useProjectStore.setState({ textureResources: [{ id: "t1", name: "t1", src: "blob:t1" }] })
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, blob: async () => new Blob(["x"]) })))
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 2, height: 2, close() {} })))
    adapter.setRenderQueue([
      { type: "mesh", id: "m", geometry: "cube" },
      { type: "texture", id: "t1", binding: 0 },
      { type: "postprocess", id: "pp1", pass: "vignette", uniforms: { intensity: 0.5 } },
    ] as any)
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(a.hasPostProcess).toBe(true)
    expect(a.postSteps.length).toBeGreaterThan(0)
    expect(a.loadedTextures.size).toBeGreaterThan(0)

    adapter.setRenderQueue([])
    expect(a.hasPostProcess).toBe(false)
    expect(a.postSteps).toHaveLength(0)
    expect(a.loadedTextures.size).toBe(0)
    expect(a.textureBindings).toEqual({})

    adapter.setRenderQueue(queue("bloom"))
    expect(a.hasPostProcess).toBe(true)
    adapter.setRenderQueue(null)
    expect(a.hasPostProcess).toBe(false)
    expect(a.postSteps).toHaveLength(0)
    vi.unstubAllGlobals()
  })

  it("binds u_camera_pos, u_view_matrix, and u_proj_matrix in renderFrame and renderToTarget", async () => {
    const camFrag = [
      "#version 300 es",
      "precision highp float;",
      "uniform vec3 u_camera_pos;",
      "uniform mat4 u_view_matrix;",
      "uniform mat4 u_proj_matrix;",
      "out vec4 fragColor;",
      "void main() { fragColor = vec4(u_camera_pos, 1.0); }",
    ].join("\n")
    adapter.recompileShader(camFrag)
    adapter.renderFrame(16, 16)
    const matU = a.material.uniforms
    expect(matU.u_camera_pos.value).toBeInstanceOf(THREE.Vector3)
    expect(matU.u_camera_pos.value.length()).toBeGreaterThan(0)
    expect(matU.u_view_matrix.value).toBeInstanceOf(THREE.Matrix4)
    expect(matU.u_proj_matrix.value).toBeInstanceOf(THREE.Matrix4)

    a.renderer.readRenderTargetPixels = vi.fn((_t: unknown, _x: number, _y: number, _w: number, _h: number, buf: Uint8Array) => buf.fill(1))
    await adapter.renderToTarget({ nodeId: "cam-preview", source: { glsl: camFrag }, width: 8, height: 8 })
    const previewMat = [...a.previewMaterials.values()].at(-1) as THREE.ShaderMaterial
    expect(previewMat.uniforms.u_camera_pos.value).toBeInstanceOf(THREE.Vector3)
    expect(previewMat.uniforms.u_camera_pos.value.length()).toBeGreaterThan(0)
    expect(previewMat.uniforms.u_view_matrix.value).toBeInstanceOf(THREE.Matrix4)
    expect(previewMat.uniforms.u_proj_matrix.value).toBeInstanceOf(THREE.Matrix4)
  })

  it("triggers loadFx when fidelity/postprocess settings are updated via adapter setters", async () => {
    const loadFxSpy = vi.spyOn(a, "loadFx")
    adapter.setPostProcessEnabled("ssr", true)
    adapter.updateSSRSettings({ maxSteps: 32 })
    adapter.updateDoFSettings({ enabled: true, focalDistance: 6 })
    adapter.updateSSAOSettings({ enabled: true, radius: 0.8 })
    adapter.setAntiAliasingMode("taa")
    expect(loadFxSpy).toHaveBeenCalledTimes(5)
    await a.whenFidelityReady()
    expect(a.taaPass).toBeTruthy()
  })

  it("registers webglcontextlost/restored listeners and removes them on dispose before forceContextLoss", () => {
    const canvas = env.createCanvas() as any
    const localAdapter = new ThreeJSAdapter()
    localAdapter.setExternalLoopDriven(true)
    return localAdapter.mount(canvas).then(() => {
      const preventDefault = vi.fn()
      canvas.dispatchEvent({ type: "webglcontextlost", preventDefault })
      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(useProjectStore.getState().deviceLost).toBe(true)

      canvas.dispatchEvent({ type: "webglcontextrestored" })
      expect(useProjectStore.getState().deviceLost).toBe(false)

      const removeSpy = vi.spyOn(canvas, "removeEventListener")
      const r = (localAdapter as any).renderer
      localAdapter.dispose()
      expect(removeSpy).toHaveBeenCalledWith("webglcontextlost", expect.any(Function))
      expect(removeSpy).toHaveBeenCalledWith("webglcontextrestored", expect.any(Function))
      expect(r.forceContextLoss).toHaveBeenCalledTimes(1)
    })
  })

  it("resetUniformCache clears cached uniform slots and dispose resets adapter caches", () => {
    adapter.updateUniform("u_test", { type: "float", value: 2.5 })
    expect(a.cachedUniformValues.size).toBeGreaterThan(0)
    adapter.resetUniformCache()
    expect(a.cachedUniformValues.size).toBe(0)

    adapter.updateUniform("u_test2", { type: "float", value: 1.0 })
    a.lastCustomTextureSrc = "blob:sky"
    a.lastQueue = [{ type: "mesh", geometry: "cube" }]
    adapter.dispose()
    expect(a.cachedUniformValues.size).toBe(0)
    expect(a.lastCustomTextureSrc).toBeUndefined()
    expect(a.lastQueue).toBeNull()
    expect(a.fxModules).toEqual({})
  })
})
