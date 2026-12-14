#!/usr/bin/env node
/**
 * Shader Studio MCP Server (Model Context Protocol)
 * Allows Cursor, Claude Desktop, Antigravity, and Windsurf agents to
 * inspect, edit, compile, visually inspect, and transpile shaders in real-time.
 */
import { createInterface } from "readline"
import { register } from "node:module"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import TEMPLATES_CATALOG from "../src/core/templatesData.json" with { type: "json" }

const joinLines = (v) => (Array.isArray(v) ? v.join("\n") : typeof v === "string" ? v : "")
const templateSource = (t) => joinLines(t.glsl) || joinLines(t.shaderSource) || joinLines(t.wgsl)

const BRIDGE_BASE_URL = process.env.SHADER_STUDIO_URL || "http://localhost:8642"
const BRIDGE_TIMEOUT_MS = 15_000

/**
 * Bridge token: env SHADER_STUDIO_BRIDGE_TOKEN wins; otherwise the file `npm run bridge` writes
 * (~/.shader-studio/bridge-token, override with SHADER_STUDIO_TOKEN_FILE). Re-read per call so a bridge restart is picked up.
 */
function getBridgeToken() {
  if (process.env.SHADER_STUDIO_BRIDGE_TOKEN) return process.env.SHADER_STUDIO_BRIDGE_TOKEN
  try {
    return readFileSync(process.env.SHADER_STUDIO_TOKEN_FILE || join(homedir(), ".shader-studio", "bridge-token"), "utf8").trim() || null
  } catch {
    return null
  }
}

function authHeaders() {
  const token = getBridgeToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

async function bridgeFetch(endpoint, init = {}) {
  const timeoutSignal = AbortSignal.timeout(BRIDGE_TIMEOUT_MS)
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal
  const res = await fetch(`${BRIDGE_BASE_URL}${endpoint}`, { ...init, signal })
  if (!res.ok) {
    const hint = res.status === 401 || res.status === 403 ? " (set SHADER_STUDIO_BRIDGE_TOKEN or run `npm run bridge` so the token file exists)" : ""
    throw new Error(`Bridge returned HTTP ${res.status}: ${await res.text()}${hint}`)
  }
  return res.json()
}

const postJson = (endpoint, data) =>
  bridgeFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json", ...authHeaders() }, body: JSON.stringify(data) })

const getJson = (endpoint) => bridgeFetch(endpoint, { headers: authHeaders() })

let tsLoaderPromise = null
function ensureTsLoader() {
  tsLoaderPromise ??= (async () => {
    const hooks = `
let src
export function initialize(data) { src = data.src }
const EXT = [".ts", ".tsx", "/index.ts", "/index.tsx"]
export async function resolve(spec, ctx, next) {
  try { return await next(spec, ctx) } catch (e) {
    const target = spec.startsWith("@/") ? src + spec.slice(2) : spec.startsWith(".") ? new URL(spec, ctx.parentURL).href : null
    if (target) for (const x of EXT) { try { return await next(target + x, ctx) } catch {} }
    throw e
  }
}`
    const srcUrl = pathToFileURL(join(import.meta.dirname, "..", "src")).href + "/"
    register("data:text/javascript," + encodeURIComponent(hooks), { parentURL: import.meta.url, data: { src: srcUrl } })
  })()
  return tsLoaderPromise
}

let schemasPromise = null
async function loadSchemas() {
  schemasPromise ??= (async () => {
    await ensureTsLoader()
    return import("../src/core/ai/tools/schemas.ts")
  })()
  return schemasPromise
}

let transpilersPromise = null
async function loadTranspilers() {
  transpilersPromise ??= (async () => {
    await ensureTsLoader()
    return import("../src/core/engineTranspiler.ts")
  })()
  return transpilersPromise
}

const GET_BRIDGE_STATUS_TOOL = {
  name: "get_bridge_status",
  description: "Check whether Shader Studio is running and connected in the browser.",
  inputSchema: {
    type: "object",
    properties: {},
  },
}

async function getMcpTools() {
  const { ALL_AI_TOOLS } = await loadSchemas()
  const unified = ALL_AI_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.parameters,
  }))
  return [...unified, GET_BRIDGE_STATUS_TOOL]
}

function formatToolResultAsMcp(result) {
  const content = []
  const ok = result.status === "success"
  const lines = [ok ? result.summary : `❌ ${result.error || result.summary}`]

  if (result.data !== undefined && result.data !== null) {
    if (typeof result.data === "object" && "source" in result.data && typeof result.data.numberedSource === "string") {
      lines.push(`\n${result.data.numberedSource}`)
    } else if (typeof result.data === "object" && "code" in result.data && typeof result.data.code === "string") {
      lines.push(`\n${result.data.code}`)
    } else {
      lines.push(`\n${JSON.stringify(result.data, null, 2)}`)
    }
  }

  content.push({ type: "text", text: lines.join("\n") })

  if (result.screenshotBase64) {
    const cleanBase64 = result.screenshotBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, "")
    content.push({
      type: "image",
      data: cleanBase64,
      mimeType: "image/png",
    })
  }

  return {
    isError: !ok,
    content,
  }
}

async function handleToolCall(name, args = {}) {
  // 1. Bridge status probe
  if (name === "get_bridge_status") {
    try {
      const status = await getJson("/api/status")
      return {
        content: [
          {
            type: "text",
            text: `Shader Studio is online. Browser clients connected: ${status.browserClients}. Watched directory: ${status.watchedDirectory || "None"}.`,
          },
        ],
      }
    } catch (e) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Shader Studio Bridge is offline. Make sure to run 'npm run bridge' and open http://localhost:5173. Error: ${e.message}`,
          },
        ],
      }
    }
  }

  // 2. Offline-capable template catalog listing (works without browser open)
  if (name === "list_templates") {
    const summary = TEMPLATES_CATALOG.map(
      (t) =>
        `- **${t.name}** (\`${t.id}\`): ${t.description} [${t.category}, ${t.geometry}]${templateSource(t) ? "" : " (graph-only SDF template)"}`
    ).join("\n")
    return {
      content: [
        {
          type: "text",
          text: `Available Shader Studio Production Templates:\n\n${summary}\n\nUse load_template with the templateId to load and render any template.`,
        },
      ],
    }
  }

  // 3. Offline-capable shader transpilation (works without browser open)
  if (name === "transpile_shader") {
    try {
      const { normalizeUniformsMap, transpileGlslToWgsl } = await loadSchemas()
      const { transpileToUnityHLSL, transpileToGodotShader, transpileToShadertoy, generateR3FExport } = await loadTranspilers()
      const target = args.target
      const shaderName = args.shaderName || "Custom/GeneratedShader"
      const uniformValues = normalizeUniformsMap(args.uniforms)
      let code = ""

      if (target === "unity") {
        code = transpileToUnityHLSL({ shaderName, shaderSource: args.source, uniformValues })
      } else if (target === "godot") {
        code = transpileToGodotShader({ shaderSource: args.source, uniformValues })
      } else if (target === "shadertoy") {
        code = transpileToShadertoy({ shaderSource: args.source, uniformValues })
      } else if (target === "r3f") {
        code = generateR3FExport(shaderName, { shaderSource: args.source, uniformValues })
      } else if (target === "wgsl") {
        code = transpileGlslToWgsl(args.source, uniformValues)
      } else {
        throw new Error(`Unsupported target: '${target}'. Choose 'unity', 'godot', 'shadertoy', 'wgsl', or 'r3f'.`)
      }

      return {
        content: [
          {
            type: "text",
            text: `// Transpiled to ${String(target).toUpperCase()} via Shader Studio\n\n${code}`,
          },
        ],
      }
    } catch (e) {
      return {
        isError: true,
        content: [{ type: "text", text: `Transpilation failed: ${e.message}` }],
      }
    }
  }

  // 4. Backward-compatible legacy aliases
  if (name === "render_shader") {
    try {
      const result = await postJson("/api/agent/execute", {
        source: args.source,
        backend: args.backend || "webgpu",
        uniforms: args.uniforms,
        captureSnapshot: true,
      })
      const content = []
      if (result.status === "success") {
        content.push({
          type: "text",
          text: `✅ Shader compiled successfully on ${String(result.backend || "webgpu").toUpperCase()} in ${result.executionTimeMs}ms. FPS: ${result.perf?.fps || 60}. Active uniforms: ${(result.activeUniforms || []).join(", ") || "None"}.`,
        })
        if (result.screenshotBase64) {
          const cleanBase64 = result.screenshotBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, "")
          content.push({ type: "image", data: cleanBase64, mimeType: "image/png" })
        }
      } else if (result.status === "unverified") {
        content.push({
          type: "text",
          text: "Compile unverified: the browser adapter did not report a compile result in time. Not treated as success.",
        })
      } else {
        const errorLines = (result.errors || []).map((e) =>
          e.line ? `Line ${e.line}:${e.column || 0}: ${e.message}` : e.message
        )
        content.push({ type: "text", text: `❌ Compilation failed:\n${errorLines.join("\n")}` })
      }
      return { isError: result.status !== "success", content }
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: `Execution failed: ${e.message}` }] }
    }
  }

  if (name === "get_viewport_snapshot") {
    try {
      const result = await postJson("/api/agent/capture", {
        snapshotOptions: { width: args.width, height: args.height },
      })
      const content = []
      if (result.screenshotBase64) {
        const cleanBase64 = result.screenshotBase64.replace(/^data:image\/[a-zA-Z+]+;base64,/, "")
        content.push({ type: "image", data: cleanBase64, mimeType: "image/png" })
      } else {
        content.push({ type: "text", text: "No canvas frame available." })
      }
      return { content }
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: `Capture failed: ${e.message}` }] }
    }
  }

  // 5. All unified tools route through /api/agent/tool
  const { getToolDefinition, validateToolArgs } = await loadSchemas()
  const def = getToolDefinition(name)
  if (!def) {
    const err = new Error(`Unknown tool: ${name}`)
    err.rpcCode = -32602
    throw err
  }

  if (name === "load_template") {
    const tmpl = TEMPLATES_CATALOG.find((t) => t.id === args.templateId)
    if (!tmpl) {
      return {
        isError: true,
        content: [{ type: "text", text: `Template not found: '${args.templateId}'. Call list_templates to see valid IDs.` }],
      }
    }
  }

  const validation = validateToolArgs(name, args)
  if (!validation.valid) {
    return {
      isError: true,
      content: [{ type: "text", text: `Invalid arguments for ${name}: ${validation.errors.join("; ")}` }],
    }
  }

  try {
    const result = await postJson("/api/agent/tool", { name, arguments: validation.normalizedArgs || args })
    if (name === "load_template" && result.status !== "success") {
      return {
        isError: true,
        content: [{ type: "text", text: `❌ Failed to load template '${args.templateId}': ${result.error || result.summary}` }],
      }
    }
    return formatToolResultAsMcp(result)
  } catch (e) {
    return {
      isError: true,
      content: [{ type: "text", text: `${name} failed: ${e.message}` }],
    }
  }
}

// JSON-RPC 2.0 stdio transport
const rl = createInterface({ input: process.stdin, terminal: false })

rl.on("line", async (line) => {
  if (!line.trim()) return
  let id
  const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\n")
  try {
    const req = JSON.parse(line)
    id = req.id
    const { method, params } = req

    if (method === "initialize") {
      send({
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "shader-studio-mcp", version: "1.1.0" },
        },
      })
      return
    }

    if (method === "notifications/initialized") {
      return
    }

    if (method === "ping") {
      send({ id, result: {} })
      return
    }

    if (method === "tools/list") {
      const tools = await getMcpTools()
      send({ id, result: { tools } })
      return
    }

    if (method === "tools/call") {
      const toolResult = await handleToolCall(params?.name, params?.arguments || {})
      send({ id, result: toolResult })
      return
    }

    if (id !== undefined) {
      send({ id, error: { code: -32601, message: `Method not found: ${method}` } })
    }
  } catch (err) {
    process.stderr.write(`Error processing line: ${err.message}\n`)
    const parseFailure = err instanceof SyntaxError
    if (id !== undefined || parseFailure) {
      send({ id: id ?? null, error: { code: err.rpcCode ?? (parseFailure ? -32700 : -32603), message: err.message } })
    }
  }
})
