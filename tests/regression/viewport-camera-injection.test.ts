import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { setupE2ETestEnvironment, teardownE2ETestEnvironment } from "../e2e/mocks"
import { WebGPUAdapter } from "@/adapters/webgpu"
import { WebGL2Adapter } from "@/adapters/webgl2"
import { useViewportModeStore } from "@/stores/viewportModeStore"

const flushGpu = () => new Promise<void>((r) => setTimeout(r, 0))

describe("Viewport & Camera dynamic uniform injection", () => {
  let env: ReturnType<typeof setupE2ETestEnvironment>

  beforeEach(() => {
    env = setupE2ETestEnvironment()
    useViewportModeStore.getState().reset()
  })

  afterEach(() => {
    teardownE2ETestEnvironment()
  })

  describe("WebGPU dynamic camera uniforms", () => {
    it("injects dynamic u_camera_pos, u_view_matrix, and u_proj_matrix every frame", async () => {
      const adapter = new WebGPUAdapter()
      adapter.setExternalLoopDriven(true)
      await adapter.mount(env.createCanvas() as any)
      const a = adapter as any
      const device = env.webgpu.getDevice()!

      const shaderWithCamera = `
struct Uniforms {
  mvp: mat4x4<f32>,
  u_camera_pos: vec3<f32>,
  u_view_matrix: mat4x4<f32>,
  u_proj_matrix: mat4x4<f32>,
}
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
struct VertexOutput { @builtin(position) clip_position: vec4<f32> }
@vertex fn vertex_main() -> VertexOutput {
  var o: VertexOutput;
  o.clip_position = uniforms.mvp * vec4<f32>(uniforms.u_camera_pos, 1.0);
  return o;
}
@fragment fn fragment_main() -> @location(0) vec4<f32> {
  return vec4<f32>(1.0, 1.0, 1.0, 1.0);
}
`
      adapter.recompileShader(shaderWithCamera)
      await flushGpu()

      // Initial frame
      adapter.renderFrame(16, 16)

      const camField = a.uniformLayout.fields["u_camera_pos"]
      expect(camField).toBeDefined()
      const viewField = a.uniformLayout.fields["u_view_matrix"]
      expect(viewField).toBeDefined()
      const projField = a.uniformLayout.fields["u_proj_matrix"]
      expect(projField).toBeDefined()

      // Read initial camera pos from uniform buffer
      const initialCamPos = Array.from(new Float32Array(a.uniformBuffer.data.slice(camField.offset, camField.offset + 12).buffer))
      expect(initialCamPos[0]).toBeCloseTo(0, 4)
      expect(initialCamPos[1]).toBeCloseTo(2, 4)
      expect(initialCamPos[2]).toBeCloseTo(4, 4)

      const initialViewMat = Array.from(new Float32Array(a.uniformBuffer.data.slice(viewField.offset, viewField.offset + 64).buffer))
      expect(initialViewMat.some((v) => v !== 0)).toBe(true)

      // Orbit camera dynamically
      useViewportModeStore.getState().orbit(1.0, 0.3)
      const expectedNewCam = useViewportModeStore.getState().getCameraPosition()

      adapter.renderFrame(32, 16)

      const updatedCamPos = Array.from(new Float32Array(a.uniformBuffer.data.slice(camField.offset, camField.offset + 12).buffer))
      expect(updatedCamPos[0]).toBeCloseTo(expectedNewCam[0], 4)
      expect(updatedCamPos[1]).toBeCloseTo(expectedNewCam[1], 4)
      expect(updatedCamPos[2]).toBeCloseTo(expectedNewCam[2], 4)

      const updatedViewMat = Array.from(new Float32Array(a.uniformBuffer.data.slice(viewField.offset, viewField.offset + 64).buffer))
      expect(updatedViewMat).not.toEqual(initialViewMat)

      adapter.dispose()
    })
  })

  describe("WebGL2 dynamic camera uniforms", () => {
    it("injects dynamic u_camera_pos, u_view_matrix, and u_proj_matrix every frame", async () => {
      const adapter = new WebGL2Adapter()
      adapter.setExternalLoopDriven(true)
      await adapter.mount(env.createCanvas() as any)
      const a = adapter as any
      const gl = a.gl

      const glslSource = `#version 300 es
precision highp float;
uniform mat4 u_mvp;
uniform vec3 u_camera_pos;
uniform mat4 u_view_matrix;
uniform mat4 u_proj_matrix;
out vec4 fragColor;
void main() {
  fragColor = vec4(u_camera_pos, 1.0);
}
`
      adapter.recompileShader(glslSource)

      const uniform3fSpy = vi.spyOn(gl, "uniform3f")
      const uniformMatrix4fvSpy = vi.spyOn(gl, "uniformMatrix4fv")

      adapter.renderFrame(16, 16)

      // Initial camera pos check [0, 2, 4]
      expect(uniform3fSpy).toHaveBeenCalled()
      const initialCamCall = uniform3fSpy.mock.calls.find((call) => Math.abs(call[1] - 0) < 0.01 && Math.abs(call[2] - 2) < 0.01 && Math.abs(call[3] - 4) < 0.01)
      expect(initialCamCall).toBeDefined()

      // Dynamically orbit camera
      useViewportModeStore.getState().orbit(0.8, -0.2)
      const expectedNewCam = useViewportModeStore.getState().getCameraPosition()

      uniform3fSpy.mockClear()
      adapter.renderFrame(32, 16)

      const updatedCamCall = uniform3fSpy.mock.calls.find((call) =>
        Math.abs(call[1] - expectedNewCam[0]) < 0.01 &&
        Math.abs(call[2] - expectedNewCam[1]) < 0.01 &&
        Math.abs(call[3] - expectedNewCam[2]) < 0.01
      )
      expect(updatedCamCall).toBeDefined()

      adapter.dispose()
    })
  })
})
