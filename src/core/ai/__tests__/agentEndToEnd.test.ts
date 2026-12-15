import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest"
import { spawn } from "node:child_process"
import { createInterface } from "node:readline"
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
      adapterMocks.loadedAdapter ?? actual.loadAdapter(backend as any),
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
import { runAIAgentLoop } from "@/core/ai/aiAgentRunner"
import type {
  AISettings,
  AIToolPropertySchema,
  PendingToolApproval,
} from "@/core/ai/types"
import { compileGraph } from "@/core/graphCompiler"
import { STARTER_VERT_GLSL } from "@/core/defaultStarterScene"
import { SDF_VERT_GLSL } from "@/core/sdf/sdfCompiler"
import { useProjectStore, type BackendType } from "@/stores/projectStore"
import { useRenderSettingsStore } from "@/stores/renderSettingsStore"
import { viewportCapture } from "@/utils/frameCapture"

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const INITIAL_WGSL = `struct Uniforms {
  mvp: mat4x4<f32>,
  u_time: f32,
  u_speed: f32,
  u_tint: vec3<f32>,
};
@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@vertex
fn vertex_main(@location(0) position: vec3<f32>) -> @builtin(position) vec4<f32> {
  return uniforms.mvp * vec4<f32>(position, 1.0);
}
@fragment
fn fragment_main() -> @location(0) vec4<f32> {
  let wave = 0.5 + 0.5 * sin(uniforms.u_time * uniforms.u_speed);
  return vec4<f32>(0.2, 0.4, 0.8, 1.0) * wave;
}`

const INITIAL_GLSL = `#version 300 es
precision highp float;
uniform float u_time;
uniform float u_speed;
uniform vec3 u_tint;
out vec4 fragColor;
void main() {
  float wave = 0.5 + 0.5 * sin(u_time * u_speed);
  fragColor = vec4(0.2, 0.4, 0.8, 1.0) * wave;
}`

const EXPECTED_TOOL_NAMES = [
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
] as const

const VALID_SCHEMA_TYPES = new Set([
  "string",
  "number",
  "integer",
  "boolean",
  "array",
  "object",
])

function createTestSettings(overrides?: Partial<AISettings>): AISettings {
  return {
    activeProvider: "openai",
    apiKeys: {
      gemini: "test-gemini-key",
      anthropic: "test-anthropic-key",
      openai: "test-openai-key",
      custom: "test-custom-key",
    },
    endpoints: {
      ollama: "http://localhost:11434",
      lmstudio: "http://localhost:1234",
      custom: "http://localhost:8080/v1",
    },
    models: {
      gemini: "gemini-2.5-flash",
      anthropic: "claude-3-7-sonnet-20250219",
      openai: "gpt-4o",
      ollama: "qwen2.5-coder:7b",
      lmstudio: "local-model",
      custom: "default",
    },
    maxAutoFixRetries: 2,
    visualCritique: false,
    rememberKeys: false,
    ...overrides,
  }
}

function createSseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk))
      }
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  })
}

function createJsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  })
}

function installMockAdapter(backendType: BackendType = "webgpu") {
  const adapter = {
    backendType,
    initialized: true,
    recompileShader: vi.fn((_source: string) => {
      useProjectStore.getState().setLastCompileError(null)
    }),
    recompileComputeShader: vi.fn((_source: string) => {
      useProjectStore.getState().setLastCompileError(null)
    }),
    updateUniform: vi.fn(),
    setRenderQueue: vi.fn(),
    updateEnvironment: vi.fn(),
    applyRenderSettings: vi.fn(),
    resetUniformCache: vi.fn(),
  }
  adapterMocks.activeAdapter = adapter
  adapterMocks.loadedAdapter = adapter
  if (backendType === "webgpu") {
    adapterMocks.webgpuAdapter = adapter
  }
  return adapter
}

function validateJsonSchemaNode(
  schema: AIToolPropertySchema | (typeof ALL_AI_TOOLS)[number]["parameters"],
  path: string
): void {
  expect(VALID_SCHEMA_TYPES.has(schema.type), `${path} has invalid type`).toBe(true)

  if ("enum" in schema && schema.enum !== undefined) {
    expect(Array.isArray(schema.enum), `${path}.enum must be array`).toBe(true)
    expect(schema.enum.length, `${path}.enum must be non-empty`).toBeGreaterThan(0)
  }

  if (schema.type === "array" && "items" in schema && schema.items) {
    validateJsonSchemaNode(schema.items, `${path}[]`)
  }

  if (schema.type === "object") {
    const props = "properties" in schema ? schema.properties : undefined
    if (props) {
      expect(typeof props, `${path}.properties must be object`).toBe("object")
      for (const [key, propSchema] of Object.entries(props)) {
        validateJsonSchemaNode(propSchema, `${path}.${key}`)
      }
    }
    if ("required" in schema && schema.required !== undefined) {
      expect(Array.isArray(schema.required), `${path}.required must be array`).toBe(true)
      for (const reqKey of schema.required) {
        expect(
          props && Object.prototype.hasOwnProperty.call(props, reqKey),
          `${path}.required key "${reqKey}" missing from properties`
        ).toBe(true)
      }
    }
  }
}

function nagaValidateWgsl(
  wgsl: string,
  target: "glsl" | "glsl330" | "hlsl" = "glsl",
  stage: "fragment" | "vertex" | "compute" | null = "fragment"
): string {
  const res = transpile_wgsl_wasm(wgsl, target, stage) as
    | { code?: string; error?: string; line?: number }
    | Map<string, unknown>
  const error = res instanceof Map ? (res.get("error") as string | undefined) : res?.error
  const code = res instanceof Map ? (res.get("code") as string | undefined) : res?.code
  expect(error, `Naga error for ${target}/${stage}: ${error}`).toBeUndefined()
  expect(typeof code).toBe("string")
  expect((code ?? "").trim().length).toBeGreaterThan(0)
  return code!
}

interface McpToolDescriptor {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

async function queryMcpToolsList(): Promise<McpToolDescriptor[]> {
  const child = spawn(
    process.execPath,
    [resolve(process.cwd(), "scripts/mcp-server.js")],
    { stdio: ["pipe", "pipe", "pipe"] }
  )
  const pending = new Map<number, (msg: any) => void>()
  const rl = createInterface({ input: child.stdout })

  rl.on("line", (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    const msg = JSON.parse(trimmed)
    if (typeof msg.id === "number") {
      pending.get(msg.id)?.(msg)
      pending.delete(msg.id)
    }
  })

  const rpc = (id: number, method: string, params?: unknown) =>
    new Promise<any>((resolveRpc, rejectRpc) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        rejectRpc(new Error(`MCP ${method} timed out`))
      }, 15_000)
      pending.set(id, (msg) => {
        clearTimeout(timer)
        resolveRpc(msg)
      })
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }) +
          "\n"
      )
    })

  try {
    const init = await rpc(1, "initialize", {})
    expect(init.result?.serverInfo?.name).toBe("shader-studio-mcp")
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n"
    )
    const listResp = await rpc(2, "tools/list", {})
    expect(listResp.error).toBeUndefined()
    return listResp.result.tools as McpToolDescriptor[]
  } finally {
    rl.close()
    child.kill()
  }
}

function seedShaderWorkspace(backend: BackendType = "webgpu") {
  useProjectStore.setState({
    activeBackend: backend,
    activeEditorTab: backend === "webgpu" ? "render" : "fragment",
    wgslSource: INITIAL_WGSL,
    glslSource: INITIAL_GLSL,
    shaderSource: backend === "webgpu" ? INITIAL_WGSL : INITIAL_GLSL,
    vertexShaderSource: STARTER_VERT_GLSL,
    computeShaderSource: "@compute @workgroup_size(64) fn main() {}",
    uniformValues: {
      u_speed: { type: "float", value: 1.0 },
      u_tint: { type: "vec3", value: [0.2, 0.4, 0.8] },
    },
    lastCompileError: null,
    hasUnsavedChanges: false,
  })
}

beforeAll(() => {
  initSync({
    module: readFileSync(
      resolve(process.cwd(), "src/wasm/pkg/shaderstudio_wasm_bg.wasm")
    ),
  })
})

describe("Phase 3B End-to-End AI Tool Runtime & MCP Parity Suite", () => {
  beforeEach(() => {
    adapterMocks.activeAdapter = null
    adapterMocks.webgpuAdapter = null
    adapterMocks.loadedAdapter = null
    adapterMocks.resetCacheCalls = 0
    registerMonacoEditorBridge(null)
    checkpointManager.clear()
    useProjectStore.getState().resetProject()
    useRenderSettingsStore.getState().reset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    registerMonacoEditorBridge(null)
  })

  describe("1. Tool Registry & MCP Schema Parity", () => {
    it("ALL_AI_TOOLS has zero duplicate names, valid categories, and valid JSON schemas", () => {
      const names = ALL_AI_TOOLS.map((t) => t.name)
      expect(new Set(names).size).toBe(names.length)
      expect(names).toEqual([...EXPECTED_TOOL_NAMES])

      for (const tool of ALL_AI_TOOLS) {
        expect(tool.description.trim().length).toBeGreaterThan(10)
        expect(["read", "reversible_write", "destructive"]).toContain(tool.category)
        expect(getToolDefinition(tool.name)).toBe(tool)
        expect(tool.parameters.type).toBe("object")
        expect(tool.parameters.properties).toBeTypeOf("object")
        validateJsonSchemaNode(tool.parameters, tool.name)
      }

      expect(validateToolArgs("read_shader", { stage: "render" }).valid).toBe(true)
      expect(validateToolArgs("read_shader", { stage: "invalid_stage" }).valid).toBe(false)
      expect(validateToolArgs("nonexistent_tool", {}).valid).toBe(false)
    })

    it("scripts/mcp-server.js stdio tools/list exposes every ALL_AI_TOOLS entry with identical inputSchema", async () => {
      const mcpTools = await queryMcpToolsList()
      const mcpNames = mcpTools.map((t) => t.name)
      expect(new Set(mcpNames).size).toBe(mcpNames.length)

      const mcpByName = new Map(mcpTools.map((t) => [t.name, t]))
      for (const tool of ALL_AI_TOOLS) {
        const mcpTool = mcpByName.get(tool.name)
        expect(mcpTool, `MCP server missing tool ${tool.name}`).toBeDefined()
        expect(mcpTool!.description).toBe(tool.description)
        expect(mcpTool!.inputSchema).toEqual(tool.parameters)
      }

      const bridgeStatusTool = mcpByName.get("get_bridge_status")
      expect(bridgeStatusTool).toBeDefined()
      expect(bridgeStatusTool!.inputSchema).toMatchObject({ type: "object" })
    })
  })

  describe("2. Multi-Turn Agentic Loop (runAIAgentLoop) across Providers", () => {
    it("OpenAI SSE loop: executes read_shader -> patch_shader (with Monaco bridge) -> set_uniforms -> capture_viewport -> final response", async () => {
      seedShaderWorkspace("webgpu")
      const mockAdapter = installMockAdapter("webgpu")
      const monacoApplySpy = vi.fn(() => true)
      registerMonacoEditorBridge({ applyShaderEdit: monacoApplySpy })

      const captureSpy = vi
        .spyOn(viewportCapture, "captureFrameBase64")
        .mockResolvedValue(SAMPLE_PNG_DATA_URL)

      let turn = 0
      const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        turn++
        const body = JSON.parse(String(init?.body))

        if (turn === 1) {
          expect(body.tools).toHaveLength(ALL_AI_TOOLS.length)
          return createSseResponse([
            'data: {"choices":[{"delta":{"content":"Inspecting shader. "}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_oai_1","function":{"name":"read_shader","arguments":"{\\"stage\\":\\"render\\"}"}}]}}]}\n\n',
            "data: [DONE]\n\n",
          ])
        }

        if (turn === 2) {
          const readMsg = body.messages.find((m: any) => m.role === "tool")
          expect(readMsg?.content).toContain("vec4<f32>(0.2, 0.4, 0.8, 1.0)")
          const patchArgs = JSON.stringify({
            stage: "render",
            description: "Shift tint to coral red",
            edits: [
              {
                search: "vec4<f32>(0.2, 0.4, 0.8, 1.0)",
                replace: "vec4<f32>(0.95, 0.25, 0.15, 1.0)",
              },
            ],
          })
          const splitAt = Math.floor(patchArgs.length / 2)
          return createSseResponse([
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_oai_2","function":{"name":"patch_shader","arguments":${JSON.stringify(patchArgs.slice(0, splitAt))}}}]}}]}\n\n`,
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":${JSON.stringify(patchArgs.slice(splitAt))}}}]}}]}\n\n`,
            "data: [DONE]\n\n",
          ])
        }

        if (turn === 3) {
          const uniformArgs = JSON.stringify({
            values: { u_speed: 3.5, u_tint: [0.95, 0.25, 0.15] },
          })
          return createSseResponse([
            `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_oai_3","function":{"name":"set_uniforms","arguments":${JSON.stringify(uniformArgs)}}}]}}]}\n\n`,
            "data: [DONE]\n\n",
          ])
        }

        if (turn === 4) {
          return createSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_oai_4","function":{"name":"capture_viewport","arguments":"{\\"width\\":320,\\"height\\":180}"}}]}}]}\n\n',
            "data: [DONE]\n\n",
          ])
        }

        // Turn 5 receives the captured screenshot as a multimodal user image_url message
        const imageTurn = body.messages.find(
          (m: any) =>
            m.role === "user" &&
            Array.isArray(m.content) &&
            m.content.some((part: any) => part.type === "image_url")
        )
        expect(imageTurn).toBeDefined()

        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"Patched shader, updated u_speed to 3.5, and verified viewport capture."}}]}\n\n',
          "data: [DONE]\n\n",
        ])
      })
      vi.stubGlobal("fetch", fetchMock)

      const streamedChunks: string[] = []
      const session = await runAIAgentLoop({
        userPrompt: "Make the wave coral red, speed it up, and inspect the render",
        settings: createTestSettings({ activeProvider: "openai" }),
        callbacks: {
          onTokenStream: (chunk) => streamedChunks.push(chunk),
        },
      })

      expect(session.status).toBe("success")
      expect(fetchMock).toHaveBeenCalledTimes(5)
      expect(session.toolResults?.map((r) => r.name)).toEqual([
        "read_shader",
        "patch_shader",
        "set_uniforms",
        "capture_viewport",
      ])
      expect(session.toolResults?.every((r) => r.status === "success")).toBe(true)

      expect(monacoApplySpy).toHaveBeenCalledTimes(1)
      expect(monacoApplySpy).toHaveBeenCalledWith(
        "render",
        expect.stringContaining("vec4<f32>(0.95, 0.25, 0.15, 1.0)")
      )
      expect(useProjectStore.getState().wgslSource).toContain("vec4<f32>(0.95, 0.25, 0.15, 1.0)")
      expect(mockAdapter.recompileShader).toHaveBeenCalledTimes(1)
      expect(useProjectStore.getState().uniformValues.u_speed).toEqual({
        type: "float",
        value: 3.5,
      })
      expect(useProjectStore.getState().uniformValues.u_tint).toEqual({
        type: "vec3",
        value: [0.95, 0.25, 0.15],
      })
      expect(mockAdapter.updateUniform).toHaveBeenCalledWith("u_speed", {
        type: "float",
        value: 3.5,
      })
      expect(captureSpy).toHaveBeenCalledWith({ width: 320, height: 180 })
      expect(session.finalScreenshotBase64).toBe(SAMPLE_PNG_DATA_URL)
      expect(session.checkpoints?.length).toBe(2)
      expect(streamedChunks.join("")).toContain("Patched shader, updated u_speed to 3.5")
      expect(checkpointManager.isAiEditLocked()).toBe(false)
    })

    it("Anthropic SSE loop: executes read_shader -> patch_shader (Monaco) -> set_uniforms -> capture_viewport -> final response", async () => {
      seedShaderWorkspace("webgl2")
      installMockAdapter("webgl2")
      const monacoApplySpy = vi.fn(() => true)
      registerMonacoEditorBridge({ applyShaderEdit: monacoApplySpy })
      vi.spyOn(viewportCapture, "captureFrameBase64").mockResolvedValue(SAMPLE_PNG_DATA_URL)

      let turn = 0
      const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        turn++
        const headers = init?.headers as Record<string, string>
        expect(headers["x-api-key"]).toBe("test-anthropic-key")
        expect(headers["anthropic-version"]).toBe("2023-06-01")
        const body = JSON.parse(String(init?.body))
        expect(body.tools[0].input_schema).toBeDefined()

        if (turn === 1) {
          return createSseResponse([
            'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_1","name":"read_shader","input":{}}}\n\n',
            'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"stage\\":\\"render\\"}"}}\n\n',
            "data: [DONE]\n\n",
          ])
        }

        if (turn === 2) {
          const patchPayload = JSON.stringify({
            stage: "render",
            edits: [
              {
                search: "vec4(0.2, 0.4, 0.8, 1.0)",
                replace: "vec4(0.1, 0.9, 0.4, 1.0)",
              },
            ],
          })
          return createSseResponse([
            'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_2","name":"patch_shader","input":{}}}\n\n',
            `data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(patchPayload)}}}\n\n`,
            "data: [DONE]\n\n",
          ])
        }

        if (turn === 3) {
          const setUniformsPayload = JSON.stringify({ values: { u_speed: 2.25 } })
          return createSseResponse([
            'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_3","name":"set_uniforms","input":{}}}\n\n',
            `data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(setUniformsPayload)}}}\n\n`,
            "data: [DONE]\n\n",
          ])
        }

        if (turn === 4) {
          return createSseResponse([
            'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_4","name":"capture_viewport","input":{}}}\n\n',
            'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{}"}}\n\n',
            "data: [DONE]\n\n",
          ])
        }

        // Turn 5 receives Anthropic base64 image block merged after tool_result
        const lastMsg = body.messages[body.messages.length - 1]
        expect(lastMsg.role).toBe("user")
        expect(
          lastMsg.content.some(
            (b: any) => b.type === "image" && b.source?.type === "base64"
          )
        ).toBe(true)

        return createSseResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Anthropic multi-step complete."}}\n\n',
          "data: [DONE]\n\n",
        ])
      })
      vi.stubGlobal("fetch", fetchMock)

      const session = await runAIAgentLoop({
        userPrompt: "Make GLSL emerald green and verify",
        settings: createTestSettings({ activeProvider: "anthropic" }),
      })

      expect(session.status).toBe("success")
      expect(fetchMock).toHaveBeenCalledTimes(5)
      expect(monacoApplySpy).toHaveBeenCalledWith(
        "render",
        expect.stringContaining("vec4(0.1, 0.9, 0.4, 1.0)")
      )
      expect(useProjectStore.getState().glslSource).toContain("vec4(0.1, 0.9, 0.4, 1.0)")
      expect(useProjectStore.getState().uniformValues.u_speed).toEqual({
        type: "float",
        value: 2.25,
      })
      expect(session.finalScreenshotBase64).toBe(SAMPLE_PNG_DATA_URL)
      expect(session.turns?.at(-1)?.content).toBe("Anthropic multi-step complete.")
    })

    it("Gemini loop: filters thought:true parts, preserves thoughtSignature, and runs full tool workflow", async () => {
      seedShaderWorkspace("webgpu")
      installMockAdapter("webgpu")
      const monacoApplySpy = vi.fn(() => true)
      registerMonacoEditorBridge({ applyShaderEdit: monacoApplySpy })
      vi.spyOn(viewportCapture, "captureFrameBase64").mockResolvedValue(SAMPLE_PNG_DATA_URL)

      let turn = 0
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        turn++
        expect(String(url)).toContain("streamGenerateContent?alt=sse")
        const headers = init?.headers as Record<string, string>
        expect(headers["x-goog-api-key"]).toBe("test-gemini-key")

        const body = JSON.parse(String(init?.body))
        expect(
          body.tools[0].functionDeclarations[0].parameters.additionalProperties
        ).toBeUndefined()

        if (turn === 1) {
          return createSseResponse([
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      { text: "SECRET_THOUGHT_STEP_1", thought: true },
                      { text: "Reading shader. " },
                      {
                        functionCall: { name: "read_shader", args: { stage: "render" } },
                        thoughtSignature: "GEM_SIG_1",
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          ])
        }

        if (turn === 2) {
          // Verify thoughtSignature round-trips in model parts and thought:true text was omitted
          const modelParts = body.contents.flatMap((c: any) =>
            c.role === "model" ? c.parts : []
          )
          expect(
            modelParts.some(
              (p: any) =>
                p.functionCall?.name === "read_shader" &&
                p.thoughtSignature === "GEM_SIG_1"
            )
          ).toBe(true)
          expect(JSON.stringify(body.contents)).not.toContain("SECRET_THOUGHT_STEP_1")

          return createSseResponse([
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      { text: "SECRET_THOUGHT_STEP_2", thought: true },
                      {
                        functionCall: {
                          name: "patch_shader",
                          args: {
                            stage: "render",
                            edits: [
                              {
                                search: "vec4<f32>(0.2, 0.4, 0.8, 1.0)",
                                replace: "vec4<f32>(0.6, 0.2, 0.9, 1.0)",
                              },
                            ],
                          },
                        },
                        thoughtSignature: "GEM_SIG_2",
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          ])
        }

        if (turn === 3) {
          return createSseResponse([
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        functionCall: {
                          name: "set_uniforms",
                          args: { values: { u_speed: 4.0 } },
                        },
                      },
                    ],
                  },
                },
              ],
            })}\n\n`,
          ])
        }

        if (turn === 4) {
          return createSseResponse([
            `data: ${JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [{ functionCall: { name: "capture_viewport", args: {} } }],
                  },
                },
              ],
            })}\n\n`,
          ])
        }

        // Turn 5 receives inlineData screenshot in contents
        const hasInlineData = body.contents.some(
          (c: any) =>
            c.role === "user" &&
            c.parts.some((p: any) => p.inlineData?.mimeType === "image/png")
        )
        expect(hasInlineData).toBe(true)

        return createSseResponse([
          `data: ${JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: "SECRET_FINAL_THOUGHT", thought: true },
                    { text: "Violet wave shader verified." },
                  ],
                },
              },
            ],
          })}\n\n`,
        ])
      })
      vi.stubGlobal("fetch", fetchMock)

      const session = await runAIAgentLoop({
        userPrompt: "Make the wave violet and check viewport",
        settings: createTestSettings({ activeProvider: "gemini" }),
      })

      expect(session.status).toBe("success")
      expect(fetchMock).toHaveBeenCalledTimes(5)
      expect(monacoApplySpy).toHaveBeenCalledTimes(1)
      expect(useProjectStore.getState().wgslSource).toContain("vec4<f32>(0.6, 0.2, 0.9, 1.0)")
      expect(useProjectStore.getState().uniformValues.u_speed).toEqual({
        type: "float",
        value: 4.0,
      })
      expect(session.finalScreenshotBase64).toBe(SAMPLE_PNG_DATA_URL)
      const allTurnText = (session.turns ?? []).map((t) => t.content).join("\n")
      expect(allTurnText).not.toContain("SECRET_THOUGHT_STEP_1")
      expect(allTurnText).not.toContain("SECRET_THOUGHT_STEP_2")
      expect(allTurnText).not.toContain("SECRET_FINAL_THOUGHT")
      expect(allTurnText).toContain("Violet wave shader verified.")
    })

    it("Ollama structured JSON fallback: retries without native tools on HTTP 400 and parses <tool_call> blocks across multi-step flow", async () => {
      seedShaderWorkspace("webgpu")
      installMockAdapter("webgpu")
      const monacoApplySpy = vi.fn(() => true)
      registerMonacoEditorBridge({ applyShaderEdit: monacoApplySpy })
      vi.spyOn(viewportCapture, "captureFrameBase64").mockResolvedValue(SAMPLE_PNG_DATA_URL)

      let step = 0
      const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        expect(String(url)).toBe("http://localhost:11434/v1/chat/completions")
        const body = JSON.parse(String(init?.body))
        step++

        // Turn 1: initial native-tool attempt -> HTTP 400 unsupported -> fallback retry
        if (step === 1) {
          expect(Array.isArray(body.tools)).toBe(true)
          return createJsonResponse(
            { error: { message: "registry.ollama.ai/library/qwen2.5-coder:7b does not support tools" } },
            400
          )
        }
        if (step === 2) {
          expect(body.tools).toBeUndefined()
          expect(body.messages[0].content).toContain("<tool_call>")
          return createJsonResponse({
            choices: [
              {
                message: {
                  content:
                    'Reading shader.\n<tool_call>{"tool":"read_shader","arguments":{"stage":"render"}}</tool_call>',
                },
              },
            ],
          })
        }

        // Turn 2: HTTP 400 -> retry with <tool_call> patch_shader
        if (step === 3) {
          return createJsonResponse(
            { error: { message: "tools are not supported by this model" } },
            400
          )
        }
        if (step === 4) {
          expect(body.tools).toBeUndefined()
          return createJsonResponse({
            choices: [
              {
                message: {
                  content:
                    'Patching shader.\n<tool_call>{"tool":"patch_shader","arguments":{"stage":"render","edits":[{"search":"vec4<f32>(0.2, 0.4, 0.8, 1.0)","replace":"vec4<f32>(1.0, 0.85, 0.1, 1.0)"}]}}</tool_call>',
                },
              },
            ],
          })
        }

        // Turn 3: direct 200 with inline <tool_call> set_uniforms
        if (step === 5) {
          return createJsonResponse({
            choices: [
              {
                message: {
                  content:
                    'Updating uniforms.\n<tool_call>{"tool":"set_uniforms","arguments":{"values":{"u_speed":2.0}}}</tool_call>',
                },
              },
            ],
          })
        }

        // Turn 4: direct 200 with <tool_call> capture_viewport
        if (step === 6) {
          return createJsonResponse({
            choices: [
              {
                message: {
                  content:
                    'Capturing frame.\n<tool_call>{"tool":"capture_viewport","arguments":{}}</tool_call>',
                },
              },
            ],
          })
        }

        // Turn 5: text-only model (qwen2.5-coder:7b) must NOT receive imageBase64, receives visionNote instead
        expect(JSON.stringify(body.messages)).not.toContain(SAMPLE_PNG_DATA_URL)
        expect(JSON.stringify(body.messages)).toContain("visionNote")
        return createJsonResponse({
          choices: [{ message: { content: "Gold shader update finished." } }],
        })
      })
      vi.stubGlobal("fetch", fetchMock)

      const session = await runAIAgentLoop({
        userPrompt: "Turn shader gold",
        settings: createTestSettings({ activeProvider: "ollama", visualCritique: false }),
      })

      expect(session.status).toBe("success")
      expect(fetchMock).toHaveBeenCalledTimes(7)
      expect(session.toolResults?.map((r) => r.name)).toEqual([
        "read_shader",
        "patch_shader",
        "set_uniforms",
        "capture_viewport",
      ])
      expect(monacoApplySpy).toHaveBeenCalledTimes(1)
      expect(useProjectStore.getState().wgslSource).toContain("vec4<f32>(1.0, 0.85, 0.1, 1.0)")
      expect(useProjectStore.getState().uniformValues.u_speed).toEqual({
        type: "float",
        value: 2.0,
      })
      expect(
        session.transcript.some((e) => e.title === "Screenshot omitted for text-only model")
      ).toBe(true)
    })

    it("retries transient HTTP 429 responses with Retry-After cleanly inside runAIAgentLoop", async () => {
      seedShaderWorkspace("webgpu")
      installMockAdapter("webgpu")

      let attempts = 0
      const fetchMock = vi.fn(async () => {
        attempts++
        if (attempts === 1) {
          return new Response(JSON.stringify({ error: { message: "Rate limit" } }), {
            status: 429,
            headers: { "Retry-After": "0.02" },
          })
        }
        if (attempts === 2) {
          return createSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_r1","function":{"name":"read_shader","arguments":"{\\"stage\\":\\"render\\"}"}}]}}]}\n\n',
            "data: [DONE]\n\n",
          ])
        }
        if (attempts === 3) {
          return new Response("Too many requests", {
            status: 429,
            headers: { "Retry-After": "0.01" },
          })
        }
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"Recovered cleanly after 429 retries."}}]}\n\n',
          "data: [DONE]\n\n",
        ])
      })
      vi.stubGlobal("fetch", fetchMock)

      const session = await runAIAgentLoop({
        userPrompt: "Read shader reliably",
        settings: createTestSettings({ activeProvider: "openai" }),
      })

      expect(attempts).toBe(4)
      expect(session.status).toBe("success")
      expect(session.toolResults).toHaveLength(1)
      expect(session.toolResults?.[0].name).toBe("read_shader")
      expect(session.turns?.at(-1)?.content).toBe("Recovered cleanly after 429 retries.")
    })

    it("cancels an in-flight streaming and multi-tool loop cleanly when AbortSignal aborts", async () => {
      seedShaderWorkspace("webgpu")
      const controller = new AbortController()
      const encoder = new TextEncoder()

      const hangingStream = new ReadableStream<Uint8Array>({
        start(streamCtrl) {
          streamCtrl.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":"Partial output "}}]}\n\n')
          )
          setTimeout(() => controller.abort("User cancelled"), 20)
        },
      })

      const fetchMock = vi.fn().mockResolvedValue(
        new Response(hangingStream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        })
      )
      vi.stubGlobal("fetch", fetchMock)

      const streamed: string[] = []
      const session = await runAIAgentLoop({
        userPrompt: "Stream forever until aborted",
        settings: createTestSettings({ activeProvider: "openai" }),
        signal: controller.signal,
        callbacks: {
          onTokenStream: (chunk) => streamed.push(chunk),
        },
      })

      expect(session.aborted).toBe(true)
      expect(session.status).toBe("error")
      expect(session.errorMessage).toBe("Generation stopped by user.")
      expect(streamed).toEqual(["Partial output "])
      expect(session.turns?.some((t) => t.status === "aborted")).toBe(true)
      expect(checkpointManager.isAiEditLocked()).toBe(false)

      // Also verify abort during multi-tool execution prevents subsequent tools and LLM turns
      const toolAbortCtrl = new AbortController()
      let turnCalls = 0
      const toolAbortFetch = vi.fn(async () => {
        turnCalls++
        return createSseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_shader","arguments":"{\\"stage\\":\\"render\\"}"}},{"index":1,"id":"c2","function":{"name":"set_uniforms","arguments":"{\\"values\\":{\\"u_speed\\":99}}"}}]}}]}\n\n',
          "data: [DONE]\n\n",
        ])
      })
      vi.stubGlobal("fetch", toolAbortFetch)

      const session2 = await runAIAgentLoop({
        userPrompt: "Abort mid-tool batch",
        settings: createTestSettings({ activeProvider: "openai" }),
        signal: toolAbortCtrl.signal,
        callbacks: {
          onToolResult: () => {
            toolAbortCtrl.abort()
          },
        },
      })

      expect(turnCalls).toBe(1)
      expect(session2.aborted).toBe(true)
      expect(session2.toolResults).toHaveLength(1)
      expect(session2.toolResults?.[0].name).toBe("read_shader")
      expect(useProjectStore.getState().uniformValues.u_speed).toEqual({
        type: "float",
        value: 1.0,
      })
      expect(checkpointManager.isAiEditLocked()).toBe(false)
    })
  })

  describe("3. Node Graph Authoring via AI Tools (shaderNodes + compileGraph + Naga)", () => {
    it("builds shader_tex_coord -> shader_noise -> shader_color_ramp -> shader_principled_bsdf -> output via AI tools and validates compiled WGSL via Naga", async () => {
      const mockAdapter = installMockAdapter("webgpu")

      const upsertRes = await executeUnifiedTool({
        id: "ng_upsert",
        name: "upsert_graph_nodes",
        arguments: {
          replaceGraph: true,
          nodes: [
            {
              id: "texcoord",
              position: { x: 0, y: 100 },
              data: { type: "shader_tex_coord" },
            },
            {
              id: "noise",
              position: { x: 240, y: 100 },
              data: {
                type: "shader_noise",
                noiseType: "simplex",
                scale: 5.5,
                detail: 3.0,
                roughness: 0.55,
                distortion: 0.2,
              },
            },
            {
              id: "ramp",
              position: { x: 480, y: 100 },
              data: {
                type: "shader_color_ramp",
                factor: 0.5,
                interpolation: "linear",
                stops: [
                  { id: "s0", position: 0.0, color: [0.05, 0.12, 0.35, 1.0] },
                  { id: "s1", position: 0.5, color: [0.15, 0.72, 0.92, 1.0] },
                  { id: "s2", position: 1.0, color: [1.0, 0.92, 0.75, 1.0] },
                ],
              },
            },
            {
              id: "bsdf",
              position: { x: 720, y: 100 },
              data: {
                type: "shader_principled_bsdf",
                baseColor: [0.8, 0.8, 0.8, 1.0],
                metallic: 0.3,
                roughness: 0.25,
                ior: 1.45,
                alpha: 1.0,
                emissionColor: [0.0, 0.0, 0.0, 1.0],
                emissionStrength: 0.0,
              },
            },
            {
              id: "out",
              position: { x: 960, y: 100 },
              data: { type: "output" },
            },
          ],
        },
      })
      expect(upsertRes.status).toBe("success")

      const connectRes = await executeUnifiedTool({
        id: "ng_connect",
        name: "connect_graph_edges",
        arguments: {
          edges: [
            {
              source: "texcoord",
              sourceHandle: "world_pos",
              target: "noise",
              targetHandle: "vector",
            },
            {
              source: "noise",
              sourceHandle: "factor",
              target: "ramp",
              targetHandle: "factor",
            },
            {
              source: "ramp",
              sourceHandle: "color",
              target: "bsdf",
              targetHandle: "base_color",
            },
            {
              source: "bsdf",
              sourceHandle: "shader",
              target: "out",
              targetHandle: "surface",
            },
          ],
        },
      })

      expect(connectRes.status).toBe("success")
      expect((connectRes.data as any).compileStatus).toBe("success")
      expect((connectRes.data as any).hasGeneratedSources).toBe(true)
      expect(mockAdapter.setRenderQueue).toHaveBeenCalled()

      const store = useProjectStore.getState()
      const compiled = compileGraph(store._graphNodes, store._graphEdges)
      expect(compiled.error).toBeNull()
      expect(compiled.shaderSources).toBeTruthy()
      expect(compiled.shaderSources!.wgsl).toBe(store.wgslSource)

      const generatedWgsl = compiled.shaderSources!.wgsl
      expect(generatedWgsl).toContain("fbmSimplex3d")
      expect(generatedWgsl).toContain("ramp_ramp")
      expect(generatedWgsl).toContain("evaluatePbrBsdf(ramp_ramp.rgb")
      expect(generatedWgsl).toContain("return bsdf_bsdf;")

      // Validate the compiled WGSL shader through real Naga WASM (fragment, vertex, and HLSL)
      const nagaFragGlsl = nagaValidateWgsl(generatedWgsl, "glsl", "fragment")
      expect(nagaFragGlsl).toContain("void main()")
      expect(nagaFragGlsl).toContain("evaluatePbrBsdf")
      expect(nagaFragGlsl).toContain("fbmSimplex3d")

      const nagaVertGlsl = nagaValidateWgsl(generatedWgsl, "glsl", "vertex")
      expect(nagaVertGlsl).toContain("gl_Position")

      const nagaHlsl = nagaValidateWgsl(generatedWgsl, "hlsl", null)
      expect(nagaHlsl).toContain("evaluatePbrBsdf")

      // Verify read tools inspect the live compiled graph and generated uniforms
      const graphInspect = await executeUnifiedTool({ id: "ng_get", name: "get_graph", arguments: {} })
      expect(graphInspect.status).toBe("success")
      expect((graphInspect.data as any).nodes).toHaveLength(5)
      expect((graphInspect.data as any).edges).toHaveLength(4)

      const uniformsInspect = await executeUnifiedTool({
        id: "ng_uni",
        name: "list_uniforms",
        arguments: {},
      })
      expect(uniformsInspect.status).toBe("success")
      expect(Object.keys((uniformsInspect.data as any).uniformValues)).toContain("u_sn_ns_noise")

      const projectState = await executeUnifiedTool({
        id: "ng_state",
        name: "get_project_state",
        arguments: {},
      })
      expect(projectState.status).toBe("success")
      expect((projectState.data as any).nodeCount).toBe(5)
      expect((projectState.data as any).edgeCount).toBe(4)

      const diagClean = await executeUnifiedTool({
        id: "ng_diag",
        name: "get_diagnostics",
        arguments: {},
      })
      expect(diagClean.status).toBe("success")
      expect((diagClean.data as any).status).toBe("clean")

      // Exercise remove_graph_nodes cleanly
      const removeRes = await executeUnifiedTool({
        id: "ng_rm",
        name: "remove_graph_nodes",
        arguments: { nodeIds: ["ramp"] },
      })
      expect(removeRes.status).toBe("success")
      expect(useProjectStore.getState()._graphNodes.some((n) => n.id === "ramp")).toBe(false)
      expect(
        useProjectStore
          .getState()
          ._graphEdges.some((e) => e.source === "ramp" || e.target === "ramp")
      ).toBe(false)
    })
  })

  describe("4. Safety Gates, Checkpoints & Revert, Backend, Templates & Transpiler", () => {
    it("gates write_shader (over dirty user code) and replaceGraph upsert_graph_nodes with requireApproval and leaves store untouched when denied", async () => {
      seedShaderWorkspace("webgpu")
      useProjectStore.setState({
        hasUnsavedChanges: true,
        _graphNodes: [
          { id: "v1", type: "shader_value", position: { x: 0, y: 0 }, data: { type: "shader_value", value: 1.0 } },
          { id: "out1", type: "output", position: { x: 200, y: 0 }, data: { type: "output" } },
        ],
        _graphEdges: [
          { id: "e1", source: "v1", target: "out1", sourceHandle: "value", targetHandle: "surface" },
        ],
      })
      const initialSnap = {
        wgslSource: useProjectStore.getState().wgslSource,
        shaderSource: useProjectStore.getState().shaderSource,
        hasUnsavedChanges: useProjectStore.getState().hasUnsavedChanges,
        graphNodes: structuredClone(useProjectStore.getState()._graphNodes),
        graphEdges: structuredClone(useProjectStore.getState()._graphEdges),
      }

      const approvals: PendingToolApproval[] = []
      const denyApproval = vi.fn(async (pending: PendingToolApproval) => {
        approvals.push(pending)
        return false
      })

      const writeDenied = await executeUnifiedTool(
        {
          id: "sg_write_deny",
          name: "write_shader",
          arguments: {
            stage: "render",
            source: "@fragment fn fragment_main() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }",
          },
        },
        { source: "copilot", requireApproval: denyApproval }
      )
      expect(writeDenied.status).toBe("denied")
      expect(approvals).toHaveLength(1)
      expect(approvals[0].affectedTargets).toContain("render")
      expect(approvals[0].reason).toContain("Overwrite unsaved changes")
      expect(useProjectStore.getState().wgslSource).toBe(initialSnap.wgslSource)
      expect(useProjectStore.getState().shaderSource).toBe(initialSnap.shaderSource)
      expect(checkpointManager.list()).toHaveLength(0)

      const replaceDenied = await executeUnifiedTool(
        {
          id: "sg_graph_deny",
          name: "upsert_graph_nodes",
          arguments: {
            replaceGraph: true,
            nodes: [{ id: "only_out", data: { type: "output" } }],
          },
        },
        { source: "copilot", requireApproval: denyApproval }
      )
      expect(replaceDenied.status).toBe("denied")
      expect(approvals).toHaveLength(2)
      expect(approvals[1].affectedTargets).toEqual(["graph"])
      expect(useProjectStore.getState()._graphNodes).toEqual(initialSnap.graphNodes)
      expect(useProjectStore.getState()._graphEdges).toEqual(initialSnap.graphEdges)
      expect(checkpointManager.list()).toHaveLength(0)

      const templateDenied = await executeUnifiedTool(
        {
          id: "sg_tpl_deny",
          name: "load_template",
          arguments: { templateId: "holographic-shield" },
        },
        { source: "copilot", requireApproval: denyApproval }
      )
      expect(templateDenied.status).toBe("denied")
      expect(useProjectStore.getState().wgslSource).toBe(initialSnap.wgslSource)

      const writeApproved = await executeUnifiedTool(
        {
          id: "sg_write_allow",
          name: "write_shader",
          arguments: {
            stage: "render",
            source: "@fragment fn fragment_main() -> @location(0) vec4<f32> { return vec4<f32>(1.0); }",
          },
        },
        { source: "copilot", requireApproval: async () => true }
      )
      expect(writeApproved.status).toBe("success")
      expect(useProjectStore.getState().wgslSource).toContain("vec4<f32>(1.0)")
    })

    it("checkpointManager.revert restores prior shader source, uniforms, backend, environment, render settings, and graph state cleanly", async () => {
      seedShaderWorkspace("webgpu")
      useProjectStore.setState({
        _graphNodes: [
          {
            id: "init_val",
            type: "shader_value",
            position: { x: 0, y: 0 },
            data: { type: "shader_value", value: 0.4 },
          },
          {
            id: "init_out",
            type: "output",
            position: { x: 220, y: 0 },
            data: { type: "output" },
          },
        ],
        _graphEdges: [
          {
            id: "init_edge",
            source: "init_val",
            target: "init_out",
            sourceHandle: "value",
            targetHandle: "surface",
          },
        ],
      })

      const mockAdapter = installMockAdapter("webgpu")
      const initialEnv = structuredClone(useProjectStore.getState().environmentSettings)
      const initialRender = structuredClone(useRenderSettingsStore.getState().settings)
      const initialUniforms = structuredClone(useProjectStore.getState().uniformValues)
      const initialNodes = structuredClone(useProjectStore.getState()._graphNodes)
      const initialEdges = structuredClone(useProjectStore.getState()._graphEdges)

      const patchRes = await executeUnifiedTool({
        id: "rev_1",
        name: "patch_shader",
        arguments: {
          stage: "render",
          edits: [
            {
              search: "vec4<f32>(0.2, 0.4, 0.8, 1.0)",
              replace: "vec4<f32>(0.3, 0.7, 0.2, 1.0)",
            },
          ],
        },
      })
      expect(patchRes.status).toBe("success")
      const firstCheckpointId = patchRes.checkpointId!
      expect(firstCheckpointId).toBeTruthy()

      const uniformRes = await executeUnifiedTool({
        id: "rev_2",
        name: "set_uniforms",
        arguments: { values: { u_speed: 8.5, u_extra: [1, 2, 3] } },
      })
      expect(uniformRes.status).toBe("success")

      const graphRes = await executeUnifiedTool({
        id: "rev_3",
        name: "upsert_graph_nodes",
        arguments: {
          replaceGraph: true,
          nodes: [
            { id: "new_col", data: { type: "shader_color", color: [1, 0, 0, 1] } },
            { id: "new_out", data: { type: "output" } },
          ],
        },
      })
      expect(graphRes.status).toBe("success")

      const edgeRes = await executeUnifiedTool({
        id: "rev_4",
        name: "connect_graph_edges",
        arguments: {
          edges: [
            {
              source: "new_col",
              sourceHandle: "color",
              target: "new_out",
              targetHandle: "surface",
            },
          ],
        },
      })
      expect(edgeRes.status).toBe("success")

      const envRes = await executeUnifiedTool({
        id: "rev_5",
        name: "set_environment",
        arguments: { preset: "cyberpunk_neon", exposure: 2.8, showSkybox: true },
      })
      expect(envRes.status).toBe("success")

      const renderRes = await executeUnifiedTool({
        id: "rev_6",
        name: "set_render_settings",
        arguments: { renderMode: "deferred", antiAliasing: "taa", ssao: { enabled: true } },
      })
      expect(renderRes.status).toBe("success")

      const inspectRender = await executeUnifiedTool({
        id: "rev_6b",
        name: "get_render_settings",
        arguments: {},
      })
      expect(inspectRender.status).toBe("success")
      expect((inspectRender.data as any).renderSettings.renderMode).toBe("deferred")
      expect((inspectRender.data as any).environmentSettings.preset).toBe("cyberpunk_neon")

      const backendRes = await executeUnifiedTool({
        id: "rev_7",
        name: "set_backend",
        arguments: { backend: "webgl2" },
      })
      expect(backendRes.status).toBe("success")
      expect(useProjectStore.getState().activeBackend).toBe("webgl2")

      // Revert back to the checkpoint captured prior to the first mutation
      const revertedCp = checkpointManager.revert(firstCheckpointId)
      expect(revertedCp).not.toBeNull()

      const restored = useProjectStore.getState()
      expect(restored.activeBackend).toBe("webgpu")
      expect(restored.activeEditorTab).toBe("render")
      expect(restored.wgslSource).toBe(INITIAL_WGSL)
      expect(restored.glslSource).toBe(INITIAL_GLSL)
      expect(restored.shaderSource).toBe(INITIAL_WGSL)
      expect(restored.uniformValues).toEqual(initialUniforms)
      expect(restored.uniformValues.u_extra).toBeUndefined()
      expect(restored._graphNodes).toEqual(initialNodes)
      expect(restored._graphEdges).toEqual(initialEdges)
      expect(restored.environmentSettings).toEqual(initialEnv)
      expect(useRenderSettingsStore.getState().settings).toEqual(initialRender)

      expect(adapterMocks.resetCacheCalls).toBeGreaterThanOrEqual(1)
      expect(mockAdapter.setRenderQueue).toHaveBeenCalled()
      expect(mockAdapter.updateUniform).toHaveBeenCalledWith("u_speed", {
        type: "float",
        value: 1.0,
      })
      expect(mockAdapter.recompileShader).toHaveBeenCalledWith(INITIAL_WGSL)
      expect(checkpointManager.revert("cp_nonexistent")).toBeNull()
    })

    it("handles set_backend readiness, load_template (uniforms & vertex stage), and transpile_shader (unity, godot, shadertoy, wgsl, r3f)", async () => {
      seedShaderWorkspace("webgpu")

      // 1. set_backend awaits async adapter initialization
      const delayedAdapter = {
        backendType: "webgl2",
        initialized: false,
        recompileShader: vi.fn(() => {
          useProjectStore.getState().setLastCompileError(null)
        }),
        updateUniform: vi.fn(),
        setRenderQueue: vi.fn(),
        resetUniformCache: vi.fn(),
      }
      adapterMocks.loadedAdapter = delayedAdapter
      setTimeout(() => {
        delayedAdapter.initialized = true
      }, 20)

      const backendOk = await executeUnifiedTool({
        id: "sb_ready",
        name: "set_backend",
        arguments: { backend: "webgl2" },
      })
      expect(backendOk.status).toBe("success")
      expect((backendOk.data as any).adapterReady).toBe(true)
      expect((backendOk.data as any).activeEditorTab).toBe("fragment")
      expect(useProjectStore.getState().activeBackend).toBe("webgl2")

      // Also verify waitForAdapterReady timeout branch returns adapterReady: false
      vi.useFakeTimers()
      adapterMocks.loadedAdapter = { backendType: "threejs", initialized: false }
      const pendingBackend = executeUnifiedTool({
        id: "sb_timeout",
        name: "set_backend",
        arguments: { backend: "threejs" },
      })
      await vi.advanceTimersByTimeAsync(3100)
      const backendTimeout = await pendingBackend
      expect(backendTimeout.status).toBe("success")
      expect((backendTimeout.data as any).adapterReady).toBe(false)
      vi.useRealTimers()

      // 2. list_templates + load_template updates uniforms and vertexShaderSource (SDF fullscreen pass -> starter mesh pass)
      const listTpl = await executeUnifiedTool({
        id: "tpl_list",
        name: "list_templates",
        arguments: {},
      })
      expect(listTpl.status).toBe("success")
      const templateIds = ((listTpl.data as any).templates as Array<{ id: string }>).map((t) => t.id)
      expect(templateIds).toContain("sdf-metaball-fusion")
      expect(templateIds).toContain("holographic-shield")

      const meshAdapter = installMockAdapter("threejs")
      adapterMocks.activeAdapter = meshAdapter

      const sdfLoad = await executeUnifiedTool({
        id: "tpl_sdf",
        name: "load_template",
        arguments: { templateId: "sdf-metaball-fusion", backend: "threejs" },
      })
      expect(sdfLoad.status).toBe("success")
      expect((sdfLoad.data as any).isGraphTemplate).toBe(true)
      expect(useProjectStore.getState().vertexShaderSource).toBe(SDF_VERT_GLSL)
      expect(useProjectStore.getState().uniformValues.u_pulseSpeed).toEqual({
        type: "float",
        value: 0,
      })
      expect(Object.keys(useProjectStore.getState().uniformValues)).toContain("u_color")

      const meshLoad = await executeUnifiedTool({
        id: "tpl_mesh",
        name: "load_template",
        arguments: { templateId: "holographic-shield", backend: "threejs" },
      })
      expect(meshLoad.status).toBe("success")
      expect((meshLoad.data as any).isGraphTemplate).toBe(false)
      expect(useProjectStore.getState().vertexShaderSource).toBe(STARTER_VERT_GLSL)
      expect(useProjectStore.getState().uniformValues).toMatchObject({
        u_shieldColor: expect.objectContaining({ type: "color" }),
        u_fresnelPower: expect.objectContaining({ type: "float" }),
        u_scanlineSpeed: expect.objectContaining({ type: "float" }),
        u_hexScale: expect.objectContaining({ type: "float" }),
        u_pulseSpeed: { type: "float", value: 0 },
      })

      // 3. transpile_shader handles unity, godot, shadertoy, wgsl, and r3f from GLSL and validates WGSL via Naga
      const glslSource = `
uniform float u_speed;
uniform vec3 u_color;
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution.xy;
  vec3 c = u_color * (0.5 + 0.5 * sin(u_time * u_speed + uv.x));
  fragColor = vec4(c, 1.0);
}`

      const expectedSnippets: Record<
        "unity" | "godot" | "shadertoy" | "wgsl" | "r3f",
        string
      > = {
        unity: 'Shader "Custom/E2ETest"',
        godot: "shader_type spatial;",
        shadertoy: "void mainImage( out vec4 fragColor, in vec2 fragCoord )",
        wgsl: "@fragment",
        r3f: "shaderMaterial",
      }

      for (const target of ["unity", "godot", "shadertoy", "wgsl", "r3f"] as const) {
        const res = await executeUnifiedTool({
          id: `tr_glsl_${target}`,
          name: "transpile_shader",
          arguments: {
            source: glslSource,
            target,
            shaderName: "Custom/E2ETest",
            uniforms: { u_speed: 2.0, u_color: [0.2, 0.8, 1.0] },
          },
        })
        expect(res.status, `GLSL -> ${target} failed: ${res.error}`).toBe("success")
        const code = (res.data as any).code as string
        expect(code).toContain(expectedSnippets[target])
        if (target === "wgsl") {
          const nagaGlsl = nagaValidateWgsl(code, "glsl", "fragment")
          expect(nagaGlsl).toContain("fragColor")
        }
      }

      // Also verify WGSL -> engine targets via Naga path in executeUnifiedTool
      for (const target of ["unity", "godot", "shadertoy", "r3f"] as const) {
        const res = await executeUnifiedTool({
          id: `tr_wgsl_${target}`,
          name: "transpile_shader",
          arguments: {
            source: INITIAL_WGSL,
            target,
            shaderName: "Custom/E2EFromWgsl",
            uniforms: { u_speed: 1.5, u_tint: [0.2, 0.4, 0.8] },
          },
        })
        expect(res.status, `WGSL -> ${target} failed: ${res.error}`).toBe("success")
        const expected = target === "unity" ? 'Shader "Custom/E2EFromWgsl"' : expectedSnippets[target]
        expect((res.data as any).code as string).toContain(expected)
      }
    })
  })
})
