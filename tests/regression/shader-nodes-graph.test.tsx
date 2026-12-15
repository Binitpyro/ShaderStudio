// @vitest-environment happy-dom
import "../setup/rtl"
import { describe, it, expect, beforeEach } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { ReactFlowProvider } from "@xyflow/react"
import { ShaderMathNode } from "@/components/nodes/ShaderMathNode"
import { ShaderVectorMathNode } from "@/components/nodes/ShaderVectorMathNode"
import {
  ShaderCombineColorNode,
  ShaderSeparateColorNode,
} from "@/components/nodes/ShaderCombineSeparateNode"
import { ShaderPrincipledBsdfNode } from "@/components/nodes/ShaderPrincipledBsdfNode"
import { ShaderMixNode } from "@/components/nodes/ShaderMixNode"
import { ShaderMapRangeNode } from "@/components/nodes/ShaderValueColorNodes"
import { ShaderNoiseNode } from "@/components/nodes/ShaderNoiseNode"
import { ShaderColorRampNode } from "@/components/nodes/ShaderColorRampNode"
import { useProjectStore } from "@/stores/projectStore"
import { compileGraph, type GraphNodeData } from "@/core/graphCompiler"
import { compileAndPublish } from "@/components/NodeGraph"
import type { Node, Edge } from "@xyflow/react"

describe("Blender-Style Shader Nodes Graph & Interaction", () => {
  beforeEach(() => {
    useProjectStore.getState().resetProject()
  })

  it("renders ShaderMathNode with operation dropdown and inputs", () => {
    render(
      <ReactFlowProvider>
        <ShaderMathNode
          id="node_math_1"
          data={{ type: "shader_math", operation: "add", value1: 1.5, value2: 2.5 }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    expect(screen.getByText("Math")).toBeDefined()
    const select = screen.getByLabelText("Math Operation") as HTMLSelectElement
    expect(select.value).toBe("add")

    // Change operation to multiply
    fireEvent.change(select, { target: { value: "multiply" } })
    expect(select.value).toBe("multiply")
  })

  it("renders ShaderPrincipledBsdfNode with Base Color, Metallic, and Roughness", () => {
    render(
      <ReactFlowProvider>
        <ShaderPrincipledBsdfNode
          id="node_bsdf_1"
          data={{
            type: "shader_principled_bsdf",
            baseColor: [0.8, 0.2, 0.3, 1.0],
            metallic: 0.75,
            roughness: 0.25,
            ior: 1.45,
            alpha: 1.0,
            emissionColor: [0, 0, 0, 1],
            emissionStrength: 0,
          }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    expect(screen.getByText("Principled BSDF")).toBeDefined()
    expect(screen.getByText("Base Color")).toBeDefined()
    expect(screen.getByText("Metallic")).toBeDefined()
    expect(screen.getByText("Roughness")).toBeDefined()
  })

  it("renders ShaderMixNode and toggles data type", () => {
    render(
      <ReactFlowProvider>
        <ShaderMixNode
          id="node_mix_1"
          data={{
            type: "shader_mix",
            dataType: "color",
            blendMode: "multiply",
            factor: 0.6,
          }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    expect(screen.getAllByText("Mix").length).toBeGreaterThanOrEqual(1)
    const typeSelect = screen.getByLabelText("Mix Data Type") as HTMLSelectElement
    expect(typeSelect.value).toBe("color")
  })

  it("renders ShaderColorRampNode and handles stops", () => {
    render(
      <ReactFlowProvider>
        <ShaderColorRampNode
          id="node_ramp_1"
          data={{
            type: "shader_color_ramp",
            factor: 0.5,
            interpolation: "linear",
            stops: [
              { id: "s0", position: 0.0, color: [0, 0, 0, 1] },
              { id: "s1", position: 1.0, color: [1, 1, 1, 1] },
            ],
          }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    expect(screen.getByText("Color Ramp")).toBeDefined()
    expect(screen.getByLabelText("Color Ramp Interpolation")).toBeDefined()
  })

  it("compiles full Blender-style flow into shader sources and publishes to project store", () => {
    const nodes: Node<GraphNodeData>[] = [
      { id: "mesh-1", type: "mesh", position: { x: 0, y: 0 }, data: { type: "mesh", geometry: "torus_knot" } },
      { id: "tc-1", type: "shader_tex_coord", position: { x: 50, y: 50 }, data: { type: "shader_tex_coord" } },
      { id: "noise-1", type: "shader_noise", position: { x: 200, y: 50 }, data: { type: "shader_noise", noiseType: "simplex", scale: 4.0, detail: 2.0, roughness: 0.5, distortion: 0.0 } },
      {
        id: "ramp-1",
        type: "shader_color_ramp",
        position: { x: 350, y: 50 },
        data: {
          type: "shader_color_ramp",
          factor: 0.5,
          interpolation: "linear",
          stops: [
            { id: "s1", position: 0.0, color: [0.1, 0.4, 0.9, 1.0] },
            { id: "s2", position: 1.0, color: [0.9, 0.8, 0.2, 1.0] },
          ],
        },
      },
      {
        id: "bsdf-1",
        type: "shader_principled_bsdf",
        position: { x: 550, y: 50 },
        data: {
          type: "shader_principled_bsdf",
          baseColor: [0.8, 0.8, 0.8, 1.0],
          metallic: 0.6,
          roughness: 0.25,
          ior: 1.45,
          alpha: 1.0,
          emissionColor: [0, 0, 0, 1],
          emissionStrength: 0,
        },
      },
      { id: "out-1", type: "output", position: { x: 800, y: 50 }, data: { type: "output" } },
    ]

    const edges: Edge[] = [
      { id: "e1", source: "tc-1", target: "noise-1", sourceHandle: "uv", targetHandle: "vector" },
      { id: "e2", source: "noise-1", target: "ramp-1", sourceHandle: "factor", targetHandle: "factor" },
      { id: "e3", source: "ramp-1", target: "bsdf-1", sourceHandle: "color", targetHandle: "base_color" },
      { id: "e4", source: "bsdf-1", target: "out-1", sourceHandle: "shader", targetHandle: "surface" },
    ]

    compileAndPublish(nodes, edges)

    const state = useProjectStore.getState()
    expect(state.lastCompileError).toBeNull()
    expect(state.wgslSource).toContain("@fragment")
    expect(state.wgslSource).toContain("evaluatePbrBsdf")
    expect(state.glslSource).toContain("#version 300 es")
    expect(state.glslSource).toContain("evaluatePbrBsdf")
  })

  it("ShaderMathNode supports clamp without mutating input data props", () => {
    const data = { type: "shader_math" as const, operation: "add" as const, value1: 1.5, value2: 2.5 }
    render(
      <ReactFlowProvider>
        <ShaderMathNode
          id="m_clamp"
          data={data}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    const select = screen.getByLabelText("Math Operation") as HTMLSelectElement
    expect(Array.from(select.options).some((o) => o.value === "clamp")).toBe(true)
    fireEvent.change(select, { target: { value: "clamp" } })
    expect(select.value).toBe("clamp")
    expect(data.operation).toBe("add")
  })

  it("ShaderVectorMathNode exposes fraction, modulo, and refract scale/IOR input", () => {
    render(
      <ReactFlowProvider>
        <ShaderVectorMathNode
          id="vm_1"
          data={{ type: "shader_vector_math", operation: "add", vector1: [1, 0, 0], vector2: [0, 1, 0], scale: 1.45 }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    const select = screen.getByLabelText("Vector Math Operation") as HTMLSelectElement
    const values = Array.from(select.options).map((o) => o.value)
    expect(values).toEqual(expect.arrayContaining(["fraction", "modulo", "refract"]))
    fireEvent.change(select, { target: { value: "refract" } })
    expect(screen.getByText("IOR")).toBeDefined()
    fireEvent.change(select, { target: { value: "fraction" } })
    expect(screen.queryByText("Vector 2")).toBeNull()
  })

  it("ShaderCombineColorNode and ShaderSeparateColorNode allow switching rgb/hsv mode", () => {
    render(
      <ReactFlowProvider>
        <ShaderCombineColorNode
          id="cc_1"
          data={{ type: "shader_combine_color", mode: "rgb", red: 0.2, green: 0.4, blue: 0.6 }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
        <ShaderSeparateColorNode
          id="sc_1"
          data={{ type: "shader_separate_color", mode: "rgb", color: [1, 1, 1, 1] }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    const combMode = screen.getByLabelText("Combine Color Mode") as HTMLSelectElement
    fireEvent.change(combMode, { target: { value: "hsv" } })
    expect(combMode.value).toBe("hsv")

    const sepMode = screen.getByLabelText("Separate Color Mode") as HTMLSelectElement
    fireEvent.change(sepMode, { target: { value: "hsv" } })
    expect(sepMode.value).toBe("hsv")
    expect(screen.getAllByText("Hue").length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText("Sat").length).toBeGreaterThanOrEqual(2)
    expect(screen.getAllByText("Val").length).toBeGreaterThanOrEqual(2)
  })

  it("ShaderMixNode supports vector A/B inputs, all blend modes, and clampFactor", () => {
    render(
      <ReactFlowProvider>
        <ShaderMixNode
          id="mix_vec"
          data={{ type: "shader_mix", dataType: "color", blendMode: "overlay", factor: 0.5, clampFactor: true }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    const blendSelect = screen.getByLabelText("Mix Blend Mode") as HTMLSelectElement
    expect(Array.from(blendSelect.options).map((o) => o.value)).toEqual(
      expect.arrayContaining(["overlay", "color_dodge", "soft_light", "linear_light", "divide"])
    )
    expect(screen.getByText("Clamp Factor")).toBeDefined()

    const typeSelect = screen.getByLabelText("Mix Data Type") as HTMLSelectElement
    fireEvent.change(typeSelect, { target: { value: "vector" } })
    expect(screen.getByLabelText("Mix Vector A X")).toBeDefined()
    expect(screen.getByLabelText("Mix Vector B Z")).toBeDefined()
  })

  it("ShaderMapRangeNode supports smootherstep and Steps input when stepped", () => {
    render(
      <ReactFlowProvider>
        <ShaderMapRangeNode
          id="mr_1"
          data={{ type: "shader_map_range", interpolation: "linear", clamp: true, value: 0.5, fromMin: 0, fromMax: 1, toMin: 0, toMax: 1, steps: 4 }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    const interp = screen.getByLabelText("Map Range Interpolation") as HTMLSelectElement
    expect(Array.from(interp.options).some((o) => o.value === "smootherstep")).toBe(true)
    expect(screen.queryByLabelText("Steps")).toBeNull()
    fireEvent.change(interp, { target: { value: "stepped" } })
    expect((screen.getByLabelText("Steps") as HTMLInputElement).value).toBe("4")
  })

  it("ShaderNoiseNode includes perlin and detail/roughness/distortion controls, and ShaderPrincipledBsdfNode exposes IOR and Emission Strength", () => {
    render(
      <ReactFlowProvider>
        <ShaderNoiseNode
          id="noise_ui"
          data={{ type: "shader_noise", noiseType: "simplex", scale: 5, detail: 3, roughness: 0.5, distortion: 0.2 }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
        <ShaderPrincipledBsdfNode
          id="bsdf_ui"
          data={{ type: "shader_principled_bsdf", baseColor: [0.8, 0.8, 0.8, 1], metallic: 0, roughness: 0.5, ior: 1.45, alpha: 1, emissionColor: [0, 0, 0, 1], emissionStrength: 1.5 }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    const noiseSelect = screen.getByLabelText("Noise Type") as HTMLSelectElement
    expect(Array.from(noiseSelect.options).map((o) => o.value)).toEqual(
      expect.arrayContaining(["simplex", "perlin", "voronoi"])
    )
    expect(screen.getByLabelText("Detail")).toBeDefined()
    expect(screen.getByLabelText("Distortion")).toBeDefined()
    expect(screen.getByLabelText("IOR")).toBeDefined()
    expect(screen.getByLabelText("Emission Strength")).toBeDefined()
  })

  it("ShaderColorRampNode remaps activeStopIndex cleanly when stop position reordering occurs", () => {
    render(
      <ReactFlowProvider>
        <ShaderColorRampNode
          id="ramp_sort"
          data={{
            type: "shader_color_ramp",
            factor: 0.5,
            interpolation: "linear",
            stops: [
              { id: "s0", position: 0.1, color: [1, 0, 0, 1] },
              { id: "s1", position: 0.6, color: [0, 0, 1, 1] },
            ],
          }}
          selected={false}
          zIndex={1}
          isConnectable={true}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
          dragging={false}
          deletable={true}
          selectable={true}
          draggable={true}
        />
      </ReactFlowProvider>
    )

    const posInput = screen.getByLabelText("Stop Position") as HTMLInputElement
    expect(posInput.value).toBe("0.1")
    expect(screen.getByText("#1")).toBeDefined()

    fireEvent.change(posInput, { target: { value: "0.9" } })
    expect(screen.getByText("#2")).toBeDefined()
    expect((screen.getByLabelText("Stop Position") as HTMLInputElement).value).toBe("0.9")
    expect((screen.getByLabelText("Stop Color") as HTMLInputElement).value.toLowerCase()).toBe("#ff0000")
  })
})
