import { describe, it, expect, afterEach, vi } from "vitest"
import {
  compactMessagesForBudget,
  dispatchAICallWithTools,
  extractShaderCode,
  getModelCapabilities,
} from "../providers"
import type { AISettings, AIToolDefinition, ChatMessage } from "../types"

const SAMPLE_TOOLS: AIToolDefinition[] = [
  {
    name: "read_shader",
    description: "Read current shader stage",
    category: "read",
    parameters: {
      type: "object",
      properties: {
        stage: { type: "string", enum: ["render", "vertex", "compute"] },
      },
      required: ["stage"],
      additionalProperties: false,
    },
  },
  {
    name: "patch_shader",
    description: "Patch shader source",
    category: "reversible_write",
    parameters: {
      type: "object",
      properties: {
        stage: { type: "string" },
        edits: {
          type: "array",
          items: {
            type: "object",
            properties: {
              search: { type: "string" },
              replace: { type: "string" },
            },
            required: ["search", "replace"],
          },
        },
      },
      required: ["stage", "edits"],
    },
  },
]

const baseSettings: AISettings = {
  activeProvider: "openai",
  apiKeys: {
    gemini: "gem-key",
    anthropic: "ant-key",
    openai: "oai-key",
    custom: "cust-key",
  },
  endpoints: {
    ollama: "http://localhost:11434",
    lmstudio: "http://localhost:1234",
    custom: "https://openrouter.ai/api/v1",
  },
  models: {
    gemini: "gemini-2.5-flash",
    anthropic: "claude-3-7-sonnet-20250219",
    openai: "gpt-4o",
    ollama: "qwen2.5-coder:7b",
    lmstudio: "local-model",
    custom: "openai/gpt-4o",
  },
  maxAutoFixRetries: 3,
  visualCritique: true,
  rememberKeys: false,
}

describe("AI Providers - Shader Code Extraction", () => {
  it("extracts WGSL block correctly from markdown", () => {
    const raw = `Here is your iridescent shader:
\`\`\`wgsl
@vertex fn vertex_main() -> VertexOutput {
  return VertexOutput();
}
@fragment fn fragment_main() -> @location(0) vec4f {
  return vec4f(1.0, 0.5, 0.2, 1.0);
}
\`\`\`
Hope you like it!`

    const extracted = extractShaderCode(raw, "webgpu")
    expect(extracted).toContain("@fragment fn fragment_main")
    expect(extracted).not.toContain("Here is your iridescent shader")
    expect(extracted).not.toContain("```")
  })

  it("extracts GLSL block correctly from markdown", () => {
    const raw = `\`\`\`glsl
#version 300 es
precision highp float;
out vec4 fragColor;
void main() {
  fragColor = vec4(0.0, 1.0, 0.0, 1.0);
}
\`\`\``

    const extracted = extractShaderCode(raw, "webgl2")
    expect(extracted).toContain("#version 300 es")
    expect(extracted).toContain("out vec4 fragColor;")
  })

  it("extracts generic code block when contains shader keywords", () => {
    const raw = `\`\`\`
void main() {
  vec4 color = vec4(1.0);
}
\`\`\``

    const extracted = extractShaderCode(raw, "webgl2")
    expect(extracted).toContain("void main()")
  })

  it("handles raw shader text without code fences gracefully", () => {
    const raw = `void main() {
  fragColor = vec4(0.5);
}`
    const extracted = extractShaderCode(raw, "webgl2")
    expect(extracted).toBe(raw)
  })
})

describe("getModelCapabilities", () => {
  it("accurately classifies vision, tools, and reasoning temperature rules across providers", () => {
    expect(getModelCapabilities("gemini", "gemini-2.5-flash")).toMatchObject({
      supportsTools: true,
      supportsVision: true,
      disallowsTemperature: false,
    })
    expect(getModelCapabilities("anthropic", "claude-3-7-sonnet-20250219")).toMatchObject({
      supportsTools: true,
      supportsVision: true,
      supportsReasoningEffort: true,
      disallowsTemperature: false,
    })
    expect(getModelCapabilities("openai", "gpt-4o")).toMatchObject({
      supportsTools: true,
      supportsVision: true,
      disallowsTemperature: false,
    })
    expect(getModelCapabilities("openai", "gpt-4.1")).toMatchObject({
      supportsTools: true,
      supportsVision: true,
      contextWindowHint: 1_000_000,
    })
    expect(getModelCapabilities("openai", "gpt-5")).toMatchObject({
      supportsTools: true,
      supportsVision: true,
      disallowsTemperature: true,
      supportsReasoningEffort: true,
    })
    expect(getModelCapabilities("openai", "o3")).toMatchObject({
      supportsTools: true,
      supportsVision: true,
      disallowsTemperature: true,
    })
    expect(getModelCapabilities("openai", "o3-mini")).toMatchObject({
      supportsTools: true,
      supportsVision: false,
      disallowsTemperature: true,
    })
    expect(getModelCapabilities("ollama", "qwen2.5-coder:7b")).toMatchObject({
      supportsTools: true,
      supportsVision: false,
    })
    expect(getModelCapabilities("custom", "llama-3.3-70b-versatile")).toMatchObject({
      supportsTools: true,
      supportsVision: false,
    })
    expect(getModelCapabilities("ollama", "llama3.1:8b")).toMatchObject({
      supportsTools: true,
      supportsVision: false,
    })
    expect(getModelCapabilities("ollama", "mistral:7b")).toMatchObject({
      supportsTools: true,
      supportsVision: false,
    })
    expect(getModelCapabilities("ollama", "llama3.2-vision")).toMatchObject({
      supportsTools: true,
      supportsVision: true,
    })
    expect(getModelCapabilities("ollama", "llava:7b")).toMatchObject({
      supportsTools: false,
      supportsVision: true,
    })
    expect(getModelCapabilities("ollama", "codellama:7b")).toMatchObject({
      supportsTools: false,
      supportsVision: false,
    })
  })
})

describe("compactMessagesForBudget", () => {
  it("preserves system prompt and latest user/tool turns while keeping tool call pairs intact", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "SYSTEM_PROMPT" },
      { role: "user", content: "old user prompt " + "x".repeat(200) },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "tc_old", name: "read_shader", arguments: { stage: "render" } }],
      },
      { role: "tool", toolCallId: "tc_old", toolName: "read_shader", content: "old shader " + "y".repeat(200) },
      { role: "assistant", content: "old answer " + "z".repeat(200) },
      { role: "user", content: "latest user request" },
      {
        role: "assistant",
        content: "",
        toolCalls: [{ id: "tc_new", name: "read_shader", arguments: { stage: "render" } }],
      },
      { role: "tool", toolCallId: "tc_new", toolName: "read_shader", content: "latest shader" },
    ]

    const compacted = compactMessagesForBudget(messages, 260)
    expect(compacted[0]).toEqual({ role: "system", content: "SYSTEM_PROMPT" })
    expect(compacted.some((m) => m.content.includes("old user prompt"))).toBe(false)
    expect(compacted.some((m) => m.toolCallId === "tc_old")).toBe(false)
    expect(compacted.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"])
    expect(compacted[compacted.length - 1].toolCallId).toBe("tc_new")
  })
})

describe("dispatchAICallWithTools", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("OpenAI: omits temperature for reasoning models (o1/o3/o4/gpt-5) and parses streaming delta.tool_calls", async () => {
    const sse = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder()
        controller.enqueue(
          enc.encode(
            'data: {"choices":[{"delta":{"content":"Checking "}}]}\n\n' +
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_shader","arguments":"{\\"stage\\""}}]}}]}\n\n' +
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":\\"render\\"}"}}]}}]}\n\n' +
              "data: [DONE]\n\n"
          )
        )
        controller.close()
      },
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }))
    vi.stubGlobal("fetch", fetchMock)

    const chunks: string[] = []
    const toolDeltas: Array<{ id: string; name: string }> = []
    const res = await dispatchAICallWithTools({
      provider: "openai",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "check shader" },
      ],
      tools: SAMPLE_TOOLS,
      settings: { ...baseSettings, models: { ...baseSettings.models, openai: "gpt-5" } },
      onChunk: (c) => chunks.push(c),
      onToolCallDelta: (d) => toolDeltas.push(d),
    })

    const sentBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(sentBody.temperature).toBeUndefined()
    expect(sentBody.tools).toHaveLength(2)
    expect(chunks.join("")).toBe("Checking ")
    expect(toolDeltas[0]).toEqual({ id: "call_1", name: "read_shader" })
    expect(res.usedNativeTools).toBe(true)
    expect(res.toolCalls).toEqual([{ id: "call_1", name: "read_shader", arguments: { stage: "render" } }])
    expect(res.rawMessage.toolCalls).toEqual(res.toolCalls)
  })

  it("OpenAI-compatible: includes temperature for gpt-4o and formats tool responses", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "Done", tool_calls: [] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    )
    vi.stubGlobal("fetch", fetchMock)

    const res = await dispatchAICallWithTools({
      provider: "openai",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_shader", arguments: { stage: "render" } }] },
        { role: "tool", toolCallId: "c1", toolName: "read_shader", content: "fn main() {}" },
      ],
      tools: SAMPLE_TOOLS,
      settings: baseSettings,
    })

    const sentBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(sentBody.temperature).toBe(0.7)
    expect(sentBody.messages[2]).toEqual({ role: "tool", tool_call_id: "c1", content: "fn main() {}" })
    expect(res.text).toBe("Done")
  })

  it("Anthropic: merges consecutive same-role messages, infers image MIME, and parses streaming tool_use blocks", async () => {
    const sse = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder()
        controller.enqueue(
          enc.encode(
            'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n' +
              'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Inspecting"}}\n\n' +
              'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_1","name":"patch_shader","input":{}}}\n\n' +
              'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"stage\\":\\"render\\""}}\n\n' +
              'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":",\\"edits\\":[{\\"search\\":\\"a\\",\\"replace\\":\\"b\\"}]}"}}\n\n' +
              "data: [DONE]\n\n"
          )
        )
        controller.close()
      },
    })
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } }))
    vi.stubGlobal("fetch", fetchMock)

    const res = await dispatchAICallWithTools({
      provider: "anthropic",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "first user", imageBase64: "data:image/jpeg;base64,/9j/AA==" },
        { role: "user", content: "follow-up user", imageBase64: "data:image/webp;base64,UklGRg==" },
        { role: "assistant", content: "", toolCalls: [{ id: "toolu_0", name: "read_shader", arguments: { stage: "render" } }] },
        { role: "tool", toolCallId: "toolu_0", toolName: "read_shader", content: "ok" },
        { role: "user", content: "now patch" },
      ],
      tools: SAMPLE_TOOLS,
      settings: baseSettings,
      onChunk: () => {},
    })

    const sentBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(sentBody.tools[0].input_schema).toBeDefined()
    // Consecutive user turns merged (2 -> 1), assistant, tool+user merged (2 -> 1) => 3 messages total
    expect(sentBody.messages).toHaveLength(3)
    expect(sentBody.messages[0].role).toBe("user")
    expect(sentBody.messages[0].content).toEqual([
      { type: "text", text: "first user" },
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "/9j/AA==" } },
      { type: "text", text: "follow-up user" },
      { type: "image", source: { type: "base64", media_type: "image/webp", data: "UklGRg==" } },
    ])
    expect(sentBody.messages[2].content).toEqual([
      { type: "tool_result", tool_use_id: "toolu_0", content: "ok" },
      { type: "text", text: "now patch" },
    ])
    expect(res.text).toBe("Inspecting")
    expect(res.toolCalls).toEqual([
      {
        id: "toolu_1",
        name: "patch_shader",
        arguments: { stage: "render", edits: [{ search: "a", replace: "b" }] },
      },
    ])
  })

  it("Gemini: filters thought parts, preserves thoughtSignature in providerMeta, and formats functionResponse", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: "secret thinking", thought: true },
                    { text: "Reading shader. " },
                    {
                      functionCall: { name: "read_shader", args: { stage: "render" } },
                      thoughtSignature: "SIG_GEMINI_1",
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "All good" }] } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    vi.stubGlobal("fetch", fetchMock)

    const turn1 = await dispatchAICallWithTools({
      provider: "gemini",
      messages: [{ role: "user", content: "inspect" }],
      tools: SAMPLE_TOOLS,
      settings: baseSettings,
    })

    expect(turn1.text).toBe("Reading shader. ")
    expect(turn1.rawMessage.providerMeta?.thoughtSignature).toBe("SIG_GEMINI_1")
    expect(turn1.toolCalls[0].providerMeta?.thoughtSignature).toBe("SIG_GEMINI_1")

    const body1 = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body1.tools[0].functionDeclarations[0].parameters.additionalProperties).toBeUndefined()

    const turn2 = await dispatchAICallWithTools({
      provider: "gemini",
      messages: [
        { role: "user", content: "inspect" },
        turn1.rawMessage,
        {
          role: "tool",
          toolCallId: turn1.toolCalls[0].id,
          toolName: "read_shader",
          content: JSON.stringify({ source: "fn main() {}" }),
        },
      ],
      tools: SAMPLE_TOOLS,
      settings: baseSettings,
    })

    const body2 = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(body2.contents[1]).toEqual({
      role: "model",
      parts: [
        { text: "Reading shader. " },
        {
          functionCall: { name: "read_shader", args: { stage: "render" } },
          thoughtSignature: "SIG_GEMINI_1",
        },
      ],
    })
    expect(body2.contents[2]).toEqual({
      role: "user",
      parts: [
        {
          functionResponse: {
            name: "read_shader",
            response: { source: "fn main() {}" },
          },
        },
      ],
    })
    expect(turn2.text).toBe("All good")
  })

  it("Ollama/custom fallback: retries without native tools on HTTP 400 and parses <tool_call> JSON", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { message: "registry.ollama.ai/library/llama3:8b does not support tools" } }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    'Sure, patching now.\n<tool_call>{"tool":"patch_shader","arguments":{"stage":"render","edits":[{"search":"fn a() {","replace":"fn b() {"}]}}</tool_call>',
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
    vi.stubGlobal("fetch", fetchMock)

    const res = await dispatchAICallWithTools({
      provider: "ollama",
      messages: [{ role: "user", content: "patch shader" }],
      tools: SAMPLE_TOOLS,
      settings: baseSettings,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const retryBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(retryBody.tools).toBeUndefined()
    expect(res.usedNativeTools).toBe(false)
    expect(res.text).toBe("Sure, patching now.")
    expect(res.toolCalls).toEqual([
      {
        id: "fallback_call_0",
        name: "patch_shader",
        arguments: { stage: "render", edits: [{ search: "fn a() {", replace: "fn b() {" }] },
      },
    ])
  })

  it("Ollama/custom fallback: parses inline structured JSON tool calls even on HTTP 200", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: '{"tool": "read_shader", "arguments": {"stage": "compute"}}',
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    )
    vi.stubGlobal("fetch", fetchMock)

    const res = await dispatchAICallWithTools({
      provider: "custom",
      messages: [{ role: "user", content: "read compute" }],
      tools: SAMPLE_TOOLS,
      settings: baseSettings,
    })

    expect(res.usedNativeTools).toBe(false)
    expect(res.text).toBe("")
    expect(res.toolCalls).toEqual([
      { id: "fallback_call_0", name: "read_shader", arguments: { stage: "compute" } },
    ])
  })
})
