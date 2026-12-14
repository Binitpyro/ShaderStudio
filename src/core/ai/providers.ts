import type {
  AIProvider,
  AISettings,
  AIToolCall,
  AIToolDefinition,
  AIToolPropertySchema,
  ChatMessage,
  ModelCapabilities,
} from "./types"
import { getBridgeApiHeaders } from "@/bridge/wsBridgeClient"
import { isTauri, nativeHttpFetch, nativeHttpStreamFetch, parseKeychainMarker, type SecretProvider } from "@/desktop/tauriBridge"

const BRIDGE_PROXY_URL = "http://localhost:8642/api/ai/proxy"
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"])
const DEFAULT_REQUEST_TIMEOUT_MS = 90_000
const MAX_TRANSIENT_RETRIES = 2
const BASE_RETRY_DELAY_MS = 250
const MAX_RETRY_DELAY_MS = 60_000
const RETRYABLE_STATUSES = new Set([429, 502, 503])

export interface SafeFetchOptions extends RequestInit {
  stream?: boolean
  timeoutMs?: number
}

export interface DispatchAICallWithToolsOptions {
  provider: AIProvider
  messages: ChatMessage[]
  tools: AIToolDefinition[]
  settings: AISettings
  signal?: AbortSignal
  onChunk?: (chunk: string) => void
  onToolCallDelta?: (partial: { id: string; name: string }) => void
}

export interface DispatchAICallWithToolsResult {
  text: string
  toolCalls: AIToolCall[]
  rawMessage: ChatMessage
  usedNativeTools: boolean
}

function isLocalHostUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase()
    return LOCAL_HOSTNAMES.has(hostname)
  } catch {
    return false
  }
}

function isOpenRouterUrl(rawUrl: string): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase()
    return hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai")
  } catch {
    return false
  }
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const headersRecord: Record<string, string> = {}
  if (!headers) return headersRecord
  if (headers instanceof Headers) {
    headers.forEach((v, k) => {
      headersRecord[k] = v
    })
  } else if (Array.isArray(headers)) {
    headers.forEach(([k, v]) => {
      headersRecord[k] = v
    })
  } else {
    Object.assign(headersRecord, headers)
  }
  return headersRecord
}

function toAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === "AbortError") {
    return reason
  }
  const msg = typeof reason === "string" && reason ? reason : "The operation was aborted."
  if (typeof DOMException !== "undefined") {
    return new DOMException(msg, "AbortError")
  }
  const err = new Error(msg)
  err.name = "AbortError"
  return err
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")
}

function tryParseJson<T>(raw: string): T | null {
  if (!raw || !raw.trim()) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val)
}

function createCombinedAbortSignal(
  callerSignal?: AbortSignal,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
): { signal: AbortSignal; cleanup: () => void } {
  if (callerSignal?.aborted) {
    throw toAbortError(callerSignal.reason)
  }

  const hasTimeoutApi = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
  const hasAnyApi = typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function"

  if (hasTimeoutApi && (!callerSignal || hasAnyApi)) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal
    return { signal, cleanup: () => {} }
  }

  const controller = new AbortController()
  const onCallerAbort = () => controller.abort(toAbortError(callerSignal?.reason))
  if (callerSignal) {
    callerSignal.addEventListener("abort", onCallerAbort, { once: true })
  }
  const timer = setTimeout(() => {
    const timeoutErr =
      typeof DOMException !== "undefined"
        ? new DOMException("Request timed out", "TimeoutError")
        : Object.assign(new Error("Request timed out"), { name: "TimeoutError" })
    controller.abort(timeoutErr)
  }, timeoutMs)

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      callerSignal?.removeEventListener("abort", onCallerAbort)
    },
  }
}

function parseRetryAfterMs(headerValue: string | null | undefined): number | null {
  if (!headerValue) return null
  const trimmed = headerValue.trim()
  if (!trimmed) return null
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const secs = Number(trimmed)
    if (!Number.isFinite(secs)) return null
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, Math.round(secs * 1000)))
  }
  const targetMs = Date.parse(trimmed)
  if (!Number.isNaN(targetMs)) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.max(0, targetMs - Date.now()))
  }
  return null
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(toAbortError(signal.reason))
  }
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(toAbortError(signal?.reason))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

function shouldUseNativeStreaming(
  url: string,
  options: SafeFetchOptions,
  headersRecord: Record<string, string>
): boolean {
  if (options.stream === true) return true
  if (options.stream === false) return false
  for (const [k, v] of Object.entries(headersRecord)) {
    if (k.toLowerCase() === "accept" && v.toLowerCase().includes("text/event-stream")) {
      return true
    }
  }
  if (url.includes("alt=sse")) return true
  if (typeof options.body === "string") {
    const parsed = tryParseJson<{ stream?: unknown }>(options.body)
    if (parsed?.stream === true) return true
  }
  return false
}

async function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) throw toAbortError(signal.reason)
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(toAbortError(signal.reason))
    signal.addEventListener("abort", onAbort, { once: true })
    promise.then(
      (val) => {
        signal.removeEventListener("abort", onAbort)
        resolve(val)
      },
      (err) => {
        signal.removeEventListener("abort", onAbort)
        reject(err)
      }
    )
  })
}

async function executeSingleFetch(
  url: string,
  fetchInit: RequestInit,
  headersRecord: Record<string, string>,
  isStreaming: boolean,
  allowProxy: boolean,
  signal: AbortSignal
): Promise<Response> {
  if (isTauri()) {
    // A keychain marker in an auth header means "Rust, add this provider's key": drop the header
    // and let the proxy inject the real key, which never enters the webview.
    const headers: Record<string, string> = {}
    let authProvider: SecretProvider | undefined
    for (const [name, value] of Object.entries(headersRecord)) {
      const marked = parseKeychainMarker(value)
      if (marked) authProvider = marked
      else headers[name] = value
    }
    const nativeReq = {
      url,
      method: fetchInit.method || "GET",
      headers,
      body: typeof fetchInit.body === "string" ? fetchInit.body : undefined,
      ...(authProvider ? { authProvider } : {}),
    }
    if (isStreaming) {
      return await nativeHttpStreamFetch(nativeReq, signal)
    }
    return await raceWithAbort(nativeHttpFetch(nativeReq), signal)
  }

  try {
    return await fetch(url, fetchInit)
  } catch (err) {
    if (signal.aborted) {
      throw toAbortError(signal.reason)
    }
    if (isAbortError(err)) {
      throw err
    }
    if (allowProxy && isLocalHostUrl(url)) {
      let refusal: string | undefined
      try {
        const proxyResp = await fetch(BRIDGE_PROXY_URL, {
          method: "POST",
          headers: getBridgeApiHeaders(),
          signal,
          body: JSON.stringify({
            targetUrl: url,
            method: fetchInit.method || "GET",
            headers: headersRecord,
            body:
              fetchInit.body === undefined
                ? undefined
                : typeof fetchInit.body === "string"
                  ? fetchInit.body
                  : JSON.stringify(fetchInit.body),
          }),
        })
        if (proxyResp.ok) return proxyResp
        // The bridge answered but refused (e.g. a blocked local port): its message says how to fix it.
        refusal = ((await proxyResp.json().catch(() => null)) as { error?: string } | null)?.error
      } catch {
        /* bridge not running or unreachable: rethrow the original network error */
      }
      if (refusal) throw new Error(refusal)
    }
    throw err
  }
}

/**
 * Executes a fetch with:
 * 1. Native desktop HTTP via Tauri (streaming via Channel when SSE is requested, non-streaming otherwise).
 * 2. Automatic CORS bridge fallback for local endpoints (Ollama, LM Studio) when running in browser mode.
 * 3. Exponential backoff retries (respecting Retry-After) on transient 429/502/503 responses and 90s timeout.
 */
export async function safeFetch(
  url: string,
  options: SafeFetchOptions = {},
  allowProxy = true
): Promise<Response> {
  const { stream: _stream, timeoutMs, signal: callerSignal, ...restInit } = options
  const { signal: effectiveSignal, cleanup } = createCombinedAbortSignal(
    callerSignal ?? undefined,
    timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  )
  const headersRecord = normalizeHeaders(options.headers)
  const isStreaming = shouldUseNativeStreaming(url, options, headersRecord)
  const fetchInit: RequestInit = {
    ...restInit,
    signal: effectiveSignal,
  }

  try {
    for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
      if (effectiveSignal.aborted) {
        throw toAbortError(effectiveSignal.reason)
      }

      const res = await executeSingleFetch(
        url,
        fetchInit,
        headersRecord,
        isStreaming,
        allowProxy,
        effectiveSignal
      )

      const isTransient = RETRYABLE_STATUSES.has(res.status)
      if (!isTransient || attempt >= MAX_TRANSIENT_RETRIES || effectiveSignal.aborted || res.bodyUsed) {
        return res
      }

      const retryAfterMs = parseRetryAfterMs(res.headers?.get?.("retry-after"))
      const delayMs =
        retryAfterMs !== null
          ? retryAfterMs
          : Math.min(8_000, BASE_RETRY_DELAY_MS * Math.pow(2, attempt))

      try {
        await res.body?.cancel?.()
      } catch {
        /* ignore cancel errors on retryable response */
      }

      await sleepWithAbort(delayMs, effectiveSignal)
    }

    // Unreachable, satisfies TypeScript control flow
    throw new Error("Exhausted retries")
  } finally {
    cleanup()
  }
}

/**
 * Extracts shader code block from LLM response text.
 */
export function extractShaderCode(rawText: string, backend: "webgpu" | "webgl2" | "threejs"): string {
  if (!rawText) return ""

  // Priority 1: Match specific backend language blocks
  const wgslRegex = /```(?:wgsl)\s*\n([\s\S]*?)```/i
  const glslRegex = /```(?:glsl|frag|vert)\s*\n([\s\S]*?)```/i
  const genericCodeRegex = /```(?:c|cpp|hlsl|shader)?\s*\n([\s\S]*?)```/i

  if (backend === "webgpu") {
    const wgslMatch = rawText.match(wgslRegex)
    if (wgslMatch && wgslMatch[1].trim()) return wgslMatch[1].trim()
  } else {
    const glslMatch = rawText.match(glslRegex)
    if (glslMatch && glslMatch[1].trim()) return glslMatch[1].trim()
  }

  // Priority 2: Generic code fence with shader signatures
  const genericMatch = rawText.match(genericCodeRegex)
  if (genericMatch && genericMatch[1].trim()) {
    const code = genericMatch[1].trim()
    if (
      code.includes("fn ") ||
      code.includes("void main") ||
      code.includes("@fragment") ||
      code.includes("@vertex") ||
      code.includes("vec4")
    ) {
      return code
    }
  }

  // Priority 3: Fallback if model returned raw code without markdown backticks
  if (
    rawText.includes("@fragment") ||
    rawText.includes("void main()") ||
    rawText.includes("precision mediump float;")
  ) {
    return rawText.trim()
  }

  return rawText.trim()
}

function normalizeBaseModelName(model: string): string {
  const lower = (model || "").toLowerCase().trim()
  return lower.split("/").pop() ?? lower
}

function isOpenAIReasoningNoTempModel(model: string): boolean {
  const base = normalizeBaseModelName(model)
  return /^(o1|o3|o4)(?:$|-|\.)|^gpt-5(?:$|-|\.)/.test(base)
}

function inferModelCapabilitiesFromName(baseModel: string, defaultContext: number): ModelCapabilities {
  // Cloud families (also matched when routed via OpenRouter / custom endpoints)
  if (baseModel.startsWith("gemini-")) {
    const supportsReasoning = baseModel.includes("2.5") || baseModel.includes("3")
    return {
      supportsTools: true,
      supportsVision: true,
      supportsReasoningEffort: supportsReasoning,
      disallowsTemperature: false,
      contextWindowHint: baseModel.includes("1.5-pro") ? 2_000_000 : 1_000_000,
    }
  }

  if (baseModel.startsWith("claude-")) {
    const isLegacyClaude = baseModel.startsWith("claude-2") || baseModel.startsWith("claude-instant")
    const supportsReasoning =
      baseModel.includes("3-7") ||
      baseModel.includes("3.7") ||
      baseModel.includes("claude-4") ||
      baseModel.includes("sonnet-4") ||
      baseModel.includes("opus-4") ||
      baseModel.includes("haiku-4")
    return {
      supportsTools: !isLegacyClaude,
      supportsVision: !isLegacyClaude,
      supportsReasoningEffort: supportsReasoning,
      disallowsTemperature: false,
      contextWindowHint: 200_000,
    }
  }

  if (/^(gpt-|o1|o3|o4)/.test(baseModel)) {
    const isReasoning = isOpenAIReasoningNoTempModel(baseModel)
    const isO1PreviewOrMini = baseModel.startsWith("o1-mini") || baseModel.startsWith("o1-preview")
    const isO3Mini = baseModel.startsWith("o3-mini")
    const isPlainGpt4 = /^gpt-4(?:$|-\d)/.test(baseModel) && !baseModel.includes("vision") && !baseModel.includes("turbo")
    const isGpt35 = baseModel.startsWith("gpt-3.5")
    const supportsVision =
      !isO1PreviewOrMini &&
      !isO3Mini &&
      !isPlainGpt4 &&
      !isGpt35 &&
      (baseModel.startsWith("gpt-4o") ||
        baseModel.startsWith("gpt-4.1") ||
        baseModel.startsWith("gpt-4.5") ||
        baseModel.startsWith("gpt-5") ||
        baseModel.startsWith("gpt-4-turbo") ||
        baseModel.startsWith("gpt-4-vision") ||
        baseModel === "o1" ||
        baseModel.startsWith("o1-pro") ||
        baseModel.startsWith("o3") ||
        baseModel.startsWith("o4"))

    let contextWindowHint = 128_000
    if (baseModel.startsWith("gpt-4.1")) contextWindowHint = 1_000_000
    else if (baseModel.startsWith("gpt-5")) contextWindowHint = 400_000
    else if (isReasoning) contextWindowHint = 200_000
    else if (isGpt35) contextWindowHint = 16_385
    else if (isPlainGpt4) contextWindowHint = 8_192

    return {
      supportsTools: !isO1PreviewOrMini,
      supportsVision,
      supportsReasoningEffort: isReasoning,
      disallowsTemperature: isReasoning,
      contextWindowHint,
    }
  }

  // Open-weights / local / Groq / OpenRouter models
  const hasVision =
    baseModel.includes("llava") ||
    baseModel.includes("moondream") ||
    baseModel.includes("minicpm-v") ||
    baseModel.includes("internvl") ||
    baseModel.includes("cogvlm") ||
    baseModel.includes("pixtral") ||
    baseModel.includes("-vl") ||
    baseModel.includes("_vl") ||
    baseModel.includes("vision") ||
    baseModel.startsWith("qvq") ||
    baseModel.startsWith("llama4") ||
    baseModel.startsWith("llama-4") ||
    baseModel.startsWith("gemma3") ||
    baseModel.startsWith("gemma-3")

  const isExplicitlyNoTools =
    baseModel.startsWith("codellama") ||
    baseModel.startsWith("llama2") ||
    baseModel.startsWith("llama-2") ||
    /^llama3(?:$|:|-8b|-70b)/.test(baseModel) ||
    baseModel.startsWith("phi3") ||
    baseModel.startsWith("phi-3") ||
    baseModel.startsWith("starcoder") ||
    baseModel.startsWith("tinyllama") ||
    baseModel.startsWith("llava") ||
    baseModel.startsWith("bakllava") ||
    baseModel.startsWith("moondream") ||
    baseModel.startsWith("deepseek-r1") ||
    baseModel.startsWith("gemma2") ||
    baseModel.startsWith("gemma-2") ||
    baseModel === "local-model" ||
    baseModel === "default" ||
    baseModel === ""

  const supportsTools =
    !isExplicitlyNoTools &&
    (baseModel.startsWith("qwen2.5") ||
      baseModel.startsWith("qwen3") ||
      baseModel.startsWith("qwq") ||
      baseModel.startsWith("llama3.1") ||
      baseModel.startsWith("llama-3.1") ||
      baseModel.startsWith("llama3.2") ||
      baseModel.startsWith("llama-3.2") ||
      baseModel.startsWith("llama3.3") ||
      baseModel.startsWith("llama-3.3") ||
      baseModel.startsWith("llama4") ||
      baseModel.startsWith("llama-4") ||
      baseModel.startsWith("mistral") ||
      baseModel.startsWith("mixtral") ||
      baseModel.startsWith("ministral") ||
      baseModel.startsWith("devstral") ||
      baseModel.startsWith("codestral") ||
      baseModel.startsWith("command-r") ||
      baseModel.startsWith("hermes") ||
      baseModel.startsWith("firefunction") ||
      baseModel.startsWith("granite3") ||
      baseModel.startsWith("deepseek-v3") ||
      baseModel.startsWith("deepseek-chat") ||
      baseModel.startsWith("gemma3") ||
      baseModel.startsWith("gemma-3") ||
      baseModel.startsWith("phi4") ||
      baseModel.startsWith("phi-4") ||
      baseModel.startsWith("gpt-oss"))

  const contextWindowHint =
    baseModel.includes("llama-3.3") ||
    baseModel.includes("llama3.3") ||
    baseModel.includes("llama-3.1") ||
    baseModel.includes("llama3.1") ||
    baseModel.includes("qwen2.5") ||
    baseModel.includes("qwen3") ||
    baseModel.includes("mistral-large")
      ? Math.max(defaultContext, 128_000)
      : defaultContext

  return {
    supportsTools,
    supportsVision: hasVision,
    supportsReasoningEffort: baseModel.includes("r1") || baseModel.includes("qwq") || baseModel.includes("qwen3"),
    disallowsTemperature: false,
    contextWindowHint,
  }
}

/**
 * Returns capability hints (tool calling, vision, reasoning behavior, context window) for a provider/model pair.
 */
export function getModelCapabilities(provider: AIProvider, model: string): ModelCapabilities {
  const base = normalizeBaseModelName(model)

  switch (provider) {
    case "gemini":
      return inferModelCapabilitiesFromName(base || "gemini-2.5-flash", 1_000_000)
    case "anthropic":
      return inferModelCapabilitiesFromName(base || "claude-3-7-sonnet-20250219", 200_000)
    case "openai":
      return inferModelCapabilitiesFromName(base || "gpt-4o", 128_000)
    case "ollama":
      return inferModelCapabilitiesFromName(base || "qwen2.5-coder:7b", 32_768)
    case "lmstudio":
      return inferModelCapabilitiesFromName(base || "local-model", 32_768)
    case "custom":
      return inferModelCapabilitiesFromName(base || "default", 128_000)
    default:
      return {
        supportsTools: false,
        supportsVision: false,
        disallowsTemperature: false,
        contextWindowHint: 32_768,
      }
  }
}

function estimateMessageChars(msg: ChatMessage, includeImages = false): number {
  let total = (msg.content || "").length + (msg.toolName?.length ?? 0)
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    total += JSON.stringify(msg.toolCalls).length
  }
  if (includeImages && msg.imageBase64) {
    total += Math.min(msg.imageBase64.length, 4000)
  }
  return total
}

/**
 * Compacts chat messages to fit within a character budget while preserving:
 * - All system messages
 * - The latest user turn and all trailing assistant/tool turns
 * - Atomic assistant(toolCalls) + tool(results) turn groups (never creating orphaned tool messages)
 */
export function compactMessagesForBudget(messages: ChatMessage[], maxChars = 60_000): ChatMessage[] {
  if (messages.length === 0) return []
  const budget = Math.max(1, maxChars)
  const totalChars = messages.reduce((sum, m) => sum + estimateMessageChars(m), 0)
  if (totalChars <= budget) return messages

  const systemMessages = messages.filter((m) => m.role === "system")
  const nonSystem = messages.filter((m) => m.role !== "system")
  if (nonSystem.length === 0) return systemMessages

  // Group non-system messages into atomic turn units so tool calls stay paired with their tool results
  const groups: ChatMessage[][] = []
  let i = 0
  while (i < nonSystem.length) {
    const msg = nonSystem[i]
    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const group: ChatMessage[] = [msg]
      let j = i + 1
      while (j < nonSystem.length && nonSystem[j].role === "tool") {
        group.push(nonSystem[j])
        j++
      }
      groups.push(group)
      i = j
    } else if (msg.role === "tool") {
      if (groups.length > 0) {
        groups[groups.length - 1].push(msg)
      } else {
        groups.push([msg])
      }
      i++
    } else {
      groups.push([msg])
      i++
    }
  }

  const systemChars = systemMessages.reduce((sum, m) => sum + estimateMessageChars(m), 0)
  const groupChars = (g: ChatMessage[]) => g.reduce((sum, m) => sum + estimateMessageChars(m), 0)

  // Always preserve at least from the last user message onward (falling back to the last group)
  let mandatoryStart = groups.length - 1
  for (let idx = groups.length - 1; idx >= 0; idx--) {
    if (groups[idx].some((m) => m.role === "user")) {
      mandatoryStart = idx
      break
    }
  }

  const selectedGroups: ChatMessage[][] = []
  let usedChars = systemChars

  for (let idx = groups.length - 1; idx >= mandatoryStart; idx--) {
    selectedGroups.unshift(groups[idx])
    usedChars += groupChars(groups[idx])
  }

  for (let idx = mandatoryStart - 1; idx >= 0; idx--) {
    const cost = groupChars(groups[idx])
    if (usedChars + cost > budget) break
    selectedGroups.unshift(groups[idx])
    usedChars += cost
  }

  let compacted = selectedGroups.flat().map((m, idx, arr) => {
    // Drop stale screenshots from earlier turns when compacting
    if (m.imageBase64 && idx < arr.length - 2) {
      const { imageBase64: _dropped, ...rest } = m
      return rest
    }
    return m
  })

  // If the current active loop alone exceeds budget, trim oversized older tool payloads first
  if (systemChars + compacted.reduce((s, m) => s + estimateMessageChars(m), 0) > budget) {
    const lastIdx = compacted.length - 1
    compacted = compacted.map((m, idx) => {
      if (idx >= lastIdx - 1 || m.role !== "tool" || m.content.length <= 800) {
        return m
      }
      return {
        ...m,
        content: `${m.content.slice(0, 350)}\n...[truncated ${m.content.length - 550} chars]...\n${m.content.slice(-200)}`,
      }
    })
  }

  return [...systemMessages, ...compacted]
}

/**
 * Reads lines from an SSE stream or text body while capturing the complete raw text
 * so non-SSE JSON fallback/errors never need a second read of `res.body`.
 */
async function readSSELines(
  res: Response,
  onLine: (line: string) => void,
  signal?: AbortSignal
): Promise<string> {
  if (signal?.aborted) {
    throw toAbortError(signal.reason)
  }

  if (!res.body || typeof res.body.getReader !== "function") {
    const text = typeof res.text === "function" ? await raceWithAbort(res.text(), signal) : ""
    if (signal?.aborted) throw toAbortError(signal.reason)
    for (const line of text.split("\n")) {
      onLine(line)
    }
    return text
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let rawText = ""
  let buffer = ""

  let rejectAbort: ((err: Error) => void) | null = null
  const abortPromise = signal
    ? new Promise<never>((_resolve, reject) => {
        rejectAbort = reject
      })
    : null

  const onAbort = () => {
    const abortErr = toAbortError(signal?.reason)
    reader.cancel(abortErr).catch(() => {})
    rejectAbort?.(abortErr)
  }
  signal?.addEventListener("abort", onAbort, { once: true })

  try {
    while (true) {
      if (signal?.aborted) {
        throw toAbortError(signal.reason)
      }
      const { done, value } = abortPromise
        ? await Promise.race([reader.read(), abortPromise])
        : await reader.read()
      if (done) break
      const chunkText = decoder.decode(value, { stream: true })
      rawText += chunkText
      buffer += chunkText
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        onLine(line)
      }
    }

    if (signal?.aborted) {
      throw toAbortError(signal.reason)
    }
    const tail = decoder.decode()
    if (tail) {
      rawText += tail
      buffer += tail
    }
    if (buffer.trim()) {
      onLine(buffer)
    }
    return rawText
  } finally {
    signal?.removeEventListener("abort", onAbort)
    try {
      reader.releaseLock()
    } catch {
      /* ignore if already released */
    }
  }
}

async function readStreamOrJson<T>(
  res: Response,
  onLine: (line: string) => void,
  signal?: AbortSignal
): Promise<{ kind: "stream"; rawText: string } | { kind: "json"; json: T }> {
  if (signal?.aborted) throw toAbortError(signal.reason)
  const contentType = res.headers?.get?.("content-type")?.toLowerCase() ?? ""
  if (contentType.includes("application/json")) {
    return { kind: "json", json: (await raceWithAbort(res.json(), signal)) as T }
  }
  if (!res.body && typeof res.text !== "function" && typeof res.json === "function") {
    return { kind: "json", json: (await raceWithAbort(res.json(), signal)) as T }
  }
  const rawText = await readSSELines(res, onLine, signal)
  return { kind: "stream", rawText }
}

function parseImageDataUrl(raw: string): { mimeType: string; data: string } {
  const match = raw.match(/^data:(image\/[a-z0-9.+-]+);base64,(.*)$/i)
  if (match) {
    let mimeType = match[1].toLowerCase()
    if (mimeType === "image/jpg") mimeType = "image/jpeg"
    return { mimeType, data: match[2] }
  }
  return {
    mimeType: "image/png",
    data: raw.replace(/^data:[^;]+;base64,/i, ""),
  }
}

function tryParseToolArgs(rawArgs: unknown): Record<string, unknown> {
  if (isPlainObject(rawArgs)) return rawArgs
  if (typeof rawArgs !== "string") return {}
  const trimmed = rawArgs.trim()
  if (!trimmed) return {}
  const parsed = tryParseJson<unknown>(trimmed)
  if (isPlainObject(parsed)) return parsed
  return {}
}

function extractBalancedJsonSegments(text: string): Array<{ start: number; end: number; raw: string }> {
  const segments: Array<{ start: number; end: number; raw: string }> = []
  let i = 0
  while (i < text.length) {
    const opener = text[i]
    if (opener !== "{" && opener !== "[") {
      i++
      continue
    }
    const closer = opener === "{" ? "}" : "]"
    let depth = 0
    let inString = false
    let escaped = false
    let j = i
    for (; j < text.length; j++) {
      const ch = text[j]
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === "\\") {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
        continue
      }
      if (ch === '"') {
        inString = true
      } else if (ch === opener) {
        depth++
      } else if (ch === closer) {
        depth--
        if (depth === 0) {
          segments.push({ start: i, end: j + 1, raw: text.slice(i, j + 1) })
          i = j + 1
          break
        }
      }
    }
    if (depth !== 0) {
      i++
    }
  }
  return segments
}

function normalizeParsedToolCandidate(
  candidate: unknown,
  allowedNames: Set<string>,
  idx: number
): AIToolCall | null {
  if (!isPlainObject(candidate)) return null
  const rawName =
    typeof candidate.tool === "string"
      ? candidate.tool
      : typeof candidate.name === "string"
        ? candidate.name
        : isPlainObject(candidate.function) && typeof candidate.function.name === "string"
          ? candidate.function.name
          : null
  if (!rawName || !allowedNames.has(rawName)) return null

  const rawArgs =
    candidate.arguments !== undefined
      ? candidate.arguments
      : candidate.args !== undefined
        ? candidate.args
        : isPlainObject(candidate.function)
          ? candidate.function.arguments
          : undefined

  return {
    id: typeof candidate.id === "string" && candidate.id ? candidate.id : `fallback_call_${idx}`,
    name: rawName,
    arguments: tryParseToolArgs(rawArgs),
  }
}

/**
 * Parses prompt-based tool call blocks (<tool_call>...</tool_call> or JSON {"tool": ..., "arguments": ...})
 * for local models that lack native tool-calling support.
 */
function parsePromptToolCalls(
  rawText: string,
  tools: AIToolDefinition[]
): { text: string; toolCalls: AIToolCall[] } {
  if (!rawText || tools.length === 0) return { text: rawText, toolCalls: [] }
  const allowedNames = new Set(tools.map((t) => t.name))
  const toolCalls: AIToolCall[] = []
  let stripped = rawText

  const collectFromJsonString = (jsonStr: string): boolean => {
    const parsed = tryParseJson<unknown>(jsonStr.trim())
    if (!parsed) return false
    const items = Array.isArray(parsed) ? parsed : [parsed]
    let matchedAny = false
    for (const item of items) {
      const call = normalizeParsedToolCandidate(item, allowedNames, toolCalls.length)
      if (call) {
        toolCalls.push(call)
        matchedAny = true
      }
    }
    return matchedAny
  }

  // Pass 1: Explicit <tool_call>...</tool_call> tags
  stripped = stripped.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (full, inner: string) => {
    const parsedDirect = collectFromJsonString(inner)
    if (parsedDirect) return ""
    let matchedInner = false
    for (const seg of extractBalancedJsonSegments(inner)) {
      if (collectFromJsonString(seg.raw)) matchedInner = true
    }
    return matchedInner ? "" : full
  })

  if (toolCalls.length > 0) {
    return { text: stripped.trim(), toolCalls }
  }

  // Pass 2: Fenced code blocks containing tool JSON
  stripped = stripped.replace(/```(?:json|tool_call)?\s*\n([\s\S]*?)```/gi, (full, inner: string) => {
    return collectFromJsonString(inner) ? "" : full
  })

  if (toolCalls.length > 0) {
    return { text: stripped.trim(), toolCalls }
  }

  // Pass 3: Bare JSON objects / arrays in response text
  const segments = extractBalancedJsonSegments(stripped)
  const spansToRemove: Array<{ start: number; end: number }> = []
  for (const seg of segments) {
    if (collectFromJsonString(seg.raw)) {
      spansToRemove.push({ start: seg.start, end: seg.end })
    }
  }
  if (spansToRemove.length > 0) {
    let rebuilt = ""
    let cursor = 0
    for (const span of spansToRemove) {
      rebuilt += stripped.slice(cursor, span.start)
      cursor = span.end
    }
    rebuilt += stripped.slice(cursor)
    stripped = rebuilt
  }

  return { text: stripped.trim(), toolCalls }
}

function buildToolPromptInstruction(tools: AIToolDefinition[]): string {
  const specs = tools.map((t) => ({
    tool: t.name,
    description: t.description,
    parameters: t.parameters,
  }))
  return (
    "You have access to the following tools. To call a tool, respond with one or more XML blocks in the exact format:\n" +
    '<tool_call>{"tool": "<tool_name>", "arguments": {<args>}}</tool_call>\n' +
    `Available tools:\n${JSON.stringify(specs)}`
  )
}

function injectPromptToolsIntoMessages(messages: ChatMessage[], tools: AIToolDefinition[]): ChatMessage[] {
  const instruction = buildToolPromptInstruction(tools)
  const converted: ChatMessage[] = []
  let appendedInstruction = false

  for (const m of messages) {
    if (m.role === "system") {
      if (!appendedInstruction) {
        appendedInstruction = true
        converted.push({ role: "system", content: `${m.content}\n\n${instruction}` })
      } else {
        converted.push(m)
      }
      continue
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      const callText = m.toolCalls
        .map((tc) => `<tool_call>${JSON.stringify({ tool: tc.name, arguments: tc.arguments })}</tool_call>`)
        .join("\n")
      const content = m.content ? `${m.content}\n${callText}` : callText
      converted.push({ role: "assistant", content })
      continue
    }
    if (m.role === "tool") {
      converted.push({
        role: "user",
        content: `[Tool Result: ${m.toolName || m.toolCallId || "tool"}]\n${m.content}`,
      })
      continue
    }
    converted.push(m)
  }

  if (!appendedInstruction) {
    converted.unshift({ role: "system", content: instruction })
  }
  return converted
}

// ============================================================================
// Google Gemini
// ============================================================================

function sanitizeGeminiSchema(schema: AIToolPropertySchema | AIToolDefinition["parameters"]): Record<string, unknown> {
  const out: Record<string, unknown> = { type: schema.type }
  if ("description" in schema && schema.description) out.description = schema.description
  if ("enum" in schema && Array.isArray(schema.enum)) out.enum = schema.enum
  if ("items" in schema && schema.items) {
    out.items = sanitizeGeminiSchema(schema.items)
  }
  if ("properties" in schema && schema.properties) {
    const props: Record<string, unknown> = {}
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      props[key] = sanitizeGeminiSchema(propSchema)
    }
    out.properties = props
  }
  if ("required" in schema && Array.isArray(schema.required) && schema.required.length > 0) {
    out.required = schema.required
  }
  return out
}

function parseToolResponseForGemini(rawContent: string): Record<string, unknown> {
  const parsed = tryParseJson<unknown>(rawContent)
  if (isPlainObject(parsed)) return parsed
  if (parsed !== null) return { result: parsed }
  return { result: rawContent }
}

function extractGeminiResponseParts(
  json: any,
  callCounter: { next: number }
): {
  text: string
  toolCalls: AIToolCall[]
  thoughtSignatures: Array<string | undefined>
  apiError?: string
} {
  const apiError = typeof json?.error?.message === "string" ? json.error.message : undefined
  const parts = json?.candidates?.[0]?.content?.parts
  if (!Array.isArray(parts)) {
    return { text: "", toolCalls: [], thoughtSignatures: [], apiError }
  }

  let text = ""
  const toolCalls: AIToolCall[] = []
  const thoughtSignatures: Array<string | undefined> = []

  for (const part of parts) {
    if (!part || part.thought === true) continue
    if (typeof part.text === "string") {
      text += part.text
    }
    if (part.functionCall && typeof part.functionCall.name === "string") {
      const thoughtSignature =
        typeof part.thoughtSignature === "string" ? part.thoughtSignature : undefined
      const callIdx = callCounter.next++
      const call: AIToolCall = {
        id: `gemini_call_${callIdx}_${part.functionCall.name}`,
        name: part.functionCall.name,
        arguments: isPlainObject(part.functionCall.args) ? part.functionCall.args : {},
        ...(thoughtSignature ? { providerMeta: { thoughtSignature } } : {}),
      }
      toolCalls.push(call)
      thoughtSignatures.push(thoughtSignature)
    }
  }

  return { text, toolCalls, thoughtSignatures, apiError }
}

function buildGeminiContents(messages: ChatMessage[]): Array<{ role: "user" | "model"; parts: any[] }> {
  const contents: Array<{ role: "user" | "model"; parts: any[] }> = []

  for (const m of messages) {
    if (m.role === "system") continue

    let role: "user" | "model" = "user"
    const parts: any[] = []

    if (m.role === "tool") {
      role = "user"
      parts.push({
        functionResponse: {
          name: m.toolName || m.toolCallId || "tool",
          response: parseToolResponseForGemini(m.content),
        },
      })
    } else if (m.role === "assistant") {
      role = "model"
      if (m.content) {
        parts.push({ text: m.content })
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        const msgSigs = Array.isArray(m.providerMeta?.thoughtSignatures)
          ? (m.providerMeta.thoughtSignatures as Array<string | undefined>)
          : undefined
        m.toolCalls.forEach((tc, idx) => {
          const sig =
            typeof tc.providerMeta?.thoughtSignature === "string"
              ? tc.providerMeta.thoughtSignature
              : msgSigs?.[idx] ??
                (idx === 0 && typeof m.providerMeta?.thoughtSignature === "string"
                  ? m.providerMeta.thoughtSignature
                  : undefined)
          const part: Record<string, unknown> = {
            functionCall: {
              name: tc.name,
              args: tc.arguments ?? {},
            },
          }
          if (sig) {
            part.thoughtSignature = sig
          }
          parts.push(part)
        })
      }
      if (parts.length === 0) {
        parts.push({ text: "" })
      }
    } else {
      role = "user"
      if (m.content || !m.imageBase64) {
        parts.push({ text: m.content })
      }
      if (m.imageBase64) {
        const { mimeType, data } = parseImageDataUrl(m.imageBase64)
        parts.push({
          inlineData: {
            mimeType,
            data,
          },
        })
      }
    }

    const prev = contents[contents.length - 1]
    if (prev && prev.role === role) {
      prev.parts.push(...parts)
    } else {
      contents.push({ role, parts })
    }
  }

  return contents
}

async function callGeminiWithTools(
  messages: ChatMessage[],
  tools: AIToolDefinition[],
  apiKey: string,
  model = "gemini-2.5-flash",
  onChunk?: (chunk: string) => void,
  onToolCallDelta?: (partial: { id: string; name: string }) => void,
  signal?: AbortSignal
): Promise<DispatchAICallWithToolsResult> {
  if (!apiKey) throw new Error("Gemini API key is required. Add it in AI Copilot Settings.")

  const endpoint = onChunk ? "streamGenerateContent?alt=sse" : "generateContent"
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${endpoint}`

  const systemMessages = messages.filter((m) => m.role === "system").map((m) => m.content).filter(Boolean)
  const body: Record<string, unknown> = {
    contents: buildGeminiContents(messages),
  }
  if (systemMessages.length > 0) {
    body.systemInstruction = { parts: [{ text: systemMessages.join("\n\n") }] }
  }
  if (tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: sanitizeGeminiSchema(t.parameters),
        })),
      },
    ]
  }

  const res = await safeFetch(
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
        ...(onChunk ? { Accept: "text/event-stream" } : {}),
      },
      body: JSON.stringify(body),
      signal,
      stream: Boolean(onChunk),
    },
    false
  )

  if (!res.ok) {
    const errText = await raceWithAbort(res.text(), signal)
    throw new Error(`Gemini API error (${res.status}): ${errText}`)
  }

  const callCounter = { next: 0 }
  const finalize = (
    text: string,
    toolCalls: AIToolCall[],
    thoughtSignatures: Array<string | undefined>,
    apiError?: string
  ): DispatchAICallWithToolsResult => {
    if (!text && toolCalls.length === 0) {
      if (apiError) throw new Error(`Gemini API error: ${apiError}`)
      throw new Error("Gemini returned an empty response.")
    }
    const firstSig = thoughtSignatures.find((s) => typeof s === "string")
    const hasAnySig = thoughtSignatures.some((s) => typeof s === "string")
    const providerMeta = hasAnySig
      ? {
          ...(firstSig ? { thoughtSignature: firstSig } : {}),
          thoughtSignatures,
        }
      : undefined
    const rawMessage: ChatMessage = {
      role: "assistant",
      content: text,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      ...(providerMeta ? { providerMeta } : {}),
    }
    return {
      text,
      toolCalls,
      rawMessage,
      usedNativeTools: tools.length > 0,
    }
  }

  if (!onChunk) {
    const json = await raceWithAbort(res.json(), signal)
    const { text, toolCalls, thoughtSignatures, apiError } = extractGeminiResponseParts(json, callCounter)
    for (const tc of toolCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return finalize(text, toolCalls, thoughtSignatures, apiError)
  }

  let accumulatedText = ""
  const accumulatedCalls: AIToolCall[] = []
  const accumulatedSigs: Array<string | undefined> = []
  let sseError: string | undefined

  const outcome = await readStreamOrJson<any>(
    res,
    (line) => {
      const trimmed = line.trim()
      if (trimmed === "data: [DONE]" || !trimmed.startsWith("data: ")) return
      const json = tryParseJson<any>(trimmed.slice(6))
      if (!json) return
      const extracted = extractGeminiResponseParts(json, callCounter)
      if (extracted.apiError) sseError = extracted.apiError
      if (extracted.text) {
        accumulatedText += extracted.text
        onChunk(extracted.text)
      }
      if (extracted.toolCalls.length > 0) {
        accumulatedCalls.push(...extracted.toolCalls)
        accumulatedSigs.push(...extracted.thoughtSignatures)
        for (const tc of extracted.toolCalls) {
          onToolCallDelta?.({ id: tc.id, name: tc.name })
        }
      }
    },
    signal
  )

  if (outcome.kind === "json") {
    const extracted = extractGeminiResponseParts(outcome.json, callCounter)
    if (extracted.text) onChunk(extracted.text)
    for (const tc of extracted.toolCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return finalize(extracted.text, extracted.toolCalls, extracted.thoughtSignatures, extracted.apiError)
  }

  if (accumulatedText || accumulatedCalls.length > 0) {
    return finalize(accumulatedText, accumulatedCalls, accumulatedSigs, sseError)
  }
  if (sseError) throw new Error(`Gemini API error: ${sseError}`)

  const parsedFallback = tryParseJson<any>(outcome.rawText)
  if (parsedFallback) {
    const extracted = extractGeminiResponseParts(parsedFallback, callCounter)
    if (extracted.text) onChunk(extracted.text)
    for (const tc of extracted.toolCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return finalize(extracted.text, extracted.toolCalls, extracted.thoughtSignatures, extracted.apiError)
  }

  throw new Error("Gemini returned an empty response.")
}

// ============================================================================
// Anthropic Claude
// ============================================================================

function buildAnthropicMessages(messages: ChatMessage[]): Array<{ role: "user" | "assistant"; content: any[] }> {
  const formatted: Array<{ role: "user" | "assistant"; content: any[] }> = []

  for (const m of messages) {
    if (m.role === "system") continue

    let role: "user" | "assistant" = "user"
    const content: any[] = []

    if (m.role === "tool") {
      role = "user"
      content.push({
        type: "tool_result",
        tool_use_id: m.toolCallId || "",
        content: m.content,
      })
    } else if (m.role === "assistant") {
      role = "assistant"
      if (m.content) {
        content.push({ type: "text", text: m.content })
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        for (const tc of m.toolCalls) {
          content.push({
            type: "tool_use",
            id: tc.id,
            name: tc.name,
            input: tc.arguments ?? {},
          })
        }
      }
      if (content.length === 0) {
        content.push({ type: "text", text: "" })
      }
    } else {
      role = "user"
      if (m.content || !m.imageBase64) {
        content.push({ type: "text", text: m.content })
      }
      if (m.imageBase64) {
        const { mimeType, data } = parseImageDataUrl(m.imageBase64)
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: mimeType,
            data,
          },
        })
      }
    }

    const prev = formatted[formatted.length - 1]
    if (prev && prev.role === role) {
      prev.content.push(...content)
    } else {
      formatted.push({ role, content })
    }
  }

  return formatted
}

function extractAnthropicResponse(json: any): {
  text: string
  toolCalls: AIToolCall[]
  apiError?: string
} {
  const apiError = typeof json?.error?.message === "string" ? json.error.message : undefined
  if (!Array.isArray(json?.content)) {
    return { text: "", toolCalls: [], apiError }
  }

  let text = ""
  const toolCalls: AIToolCall[] = []

  for (let i = 0; i < json.content.length; i++) {
    const block = json.content[i]
    if (!block) continue
    if (block.type === "text" && typeof block.text === "string") {
      text += block.text
    } else if (block.type === "tool_use" && typeof block.name === "string") {
      toolCalls.push({
        id: typeof block.id === "string" && block.id ? block.id : `toolu_${i}`,
        name: block.name,
        arguments: isPlainObject(block.input) ? block.input : {},
      })
    }
  }

  return { text, toolCalls, apiError }
}

async function callAnthropicWithTools(
  messages: ChatMessage[],
  tools: AIToolDefinition[],
  apiKey: string,
  model = "claude-3-7-sonnet-20250219",
  onChunk?: (chunk: string) => void,
  onToolCallDelta?: (partial: { id: string; name: string }) => void,
  signal?: AbortSignal
): Promise<DispatchAICallWithToolsResult> {
  if (!apiKey) throw new Error("Anthropic API key is required. Add it in AI Copilot Settings.")

  const url = "https://api.anthropic.com/v1/messages"
  const systemParts = messages.filter((m) => m.role === "system").map((m) => m.content).filter(Boolean)

  const body: Record<string, unknown> = {
    model,
    max_tokens: 4096,
    messages: buildAnthropicMessages(messages),
    ...(onChunk ? { stream: true } : {}),
  }
  if (systemParts.length > 0) {
    body.system = systemParts.join("\n\n")
  }
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }))
  }

  const res = await safeFetch(
    url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
        ...(onChunk ? { Accept: "text/event-stream" } : {}),
      },
      body: JSON.stringify(body),
      signal,
      stream: Boolean(onChunk),
    },
    false
  )

  if (!res.ok) {
    const errText = await raceWithAbort(res.text(), signal)
    throw new Error(`Anthropic API error (${res.status}): ${errText}`)
  }

  const finalize = (text: string, toolCalls: AIToolCall[], apiError?: string): DispatchAICallWithToolsResult => {
    if (!text && toolCalls.length === 0) {
      if (apiError) throw new Error(`Anthropic API error: ${apiError}`)
      throw new Error("Anthropic returned an empty response.")
    }
    return {
      text,
      toolCalls,
      rawMessage: {
        role: "assistant",
        content: text,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
      },
      usedNativeTools: tools.length > 0,
    }
  }

  if (!onChunk) {
    const json = await raceWithAbort(res.json(), signal)
    const { text, toolCalls, apiError } = extractAnthropicResponse(json)
    for (const tc of toolCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return finalize(text, toolCalls, apiError)
  }

  let accumulatedText = ""
  let sseError: string | undefined
  const toolBlocks = new Map<
    number,
    { id: string; name: string; inputJson: string; initialInput?: unknown }
  >()

  const outcome = await readStreamOrJson<any>(
    res,
    (line) => {
      const trimmed = line.trim()
      if (trimmed === "data: [DONE]" || !trimmed.startsWith("data: ")) return
      const json = tryParseJson<any>(trimmed.slice(6))
      if (!json) return

      if (json.type === "error" && typeof json.error?.message === "string") {
        sseError = json.error.message
        return
      }

      if (json.type === "content_block_start" && json.content_block) {
        const idx = typeof json.index === "number" ? json.index : toolBlocks.size
        const cb = json.content_block
        if (cb.type === "tool_use" && typeof cb.name === "string") {
          const id = typeof cb.id === "string" && cb.id ? cb.id : `toolu_${idx}`
          toolBlocks.set(idx, {
            id,
            name: cb.name,
            inputJson: "",
            initialInput: cb.input,
          })
          onToolCallDelta?.({ id, name: cb.name })
        } else if (cb.type === "text" && typeof cb.text === "string" && cb.text) {
          accumulatedText += cb.text
          onChunk(cb.text)
        }
        return
      }

      if (json.type === "content_block_delta" && json.delta) {
        const idx = typeof json.index === "number" ? json.index : 0
        if (json.delta.type === "text_delta" && typeof json.delta.text === "string") {
          accumulatedText += json.delta.text
          onChunk(json.delta.text)
        } else if (
          json.delta.type === "input_json_delta" &&
          typeof json.delta.partial_json === "string"
        ) {
          const block = toolBlocks.get(idx)
          if (block) {
            block.inputJson += json.delta.partial_json
          }
        }
      }
    },
    signal
  )

  if (outcome.kind === "json") {
    const { text, toolCalls, apiError } = extractAnthropicResponse(outcome.json)
    if (text) onChunk(text)
    for (const tc of toolCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return finalize(text, toolCalls, apiError)
  }

  const toolCalls: AIToolCall[] = Array.from(toolBlocks.entries())
    .sort(([a], [b]) => a - b)
    .map(([, block]) => ({
      id: block.id,
      name: block.name,
      arguments: block.inputJson.trim()
        ? tryParseToolArgs(block.inputJson)
        : isPlainObject(block.initialInput)
          ? block.initialInput
          : {},
    }))

  if (accumulatedText || toolCalls.length > 0) {
    return finalize(accumulatedText, toolCalls, sseError)
  }
  if (sseError) throw new Error(`Anthropic API error: ${sseError}`)

  const parsedFallback = tryParseJson<any>(outcome.rawText)
  if (parsedFallback) {
    const { text, toolCalls: fbCalls, apiError } = extractAnthropicResponse(parsedFallback)
    if (text) onChunk(text)
    for (const tc of fbCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return finalize(text, fbCalls, apiError)
  }

  throw new Error("Anthropic returned an empty response.")
}

// ============================================================================
// OpenAI & OpenAI-Compatible (OpenRouter, Groq, Ollama, LM Studio, Custom)
// ============================================================================

/**
 * Normalizes an OpenAI-compatible endpoint URL:
 * - Ensures a scheme (http:// for local/IP, https:// for domains)
 * - Strips trailing slashes on pathname while preserving query parameters
 * - Appends /v1/chat/completions or /chat/completions if missing
 */
export function normalizeEndpointUrl(rawUrl: string): string {
  let endpoint = (rawUrl || "").trim()
  if (!endpoint) return ""

  if (!/^https?:\/\//i.test(endpoint)) {
    if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\d+\.\d+\.\d+\.\d+)(:\d+)?([/?#]|$)/i.test(endpoint)) {
      endpoint = `http://${endpoint}`
    } else {
      endpoint = `https://${endpoint}`
    }
  }

  try {
    const parsed = new URL(endpoint)
    let pathname = parsed.pathname.replace(/\/+$/, "")
    if (!pathname.endsWith("/chat/completions")) {
      pathname = pathname.endsWith("/v1")
        ? `${pathname}/chat/completions`
        : `${pathname}/v1/chat/completions`
    }
    parsed.pathname = pathname
    return parsed.toString()
  } catch {
    endpoint = endpoint.replace(/\/+$/, "")
    if (!endpoint.endsWith("/chat/completions")) {
      endpoint = endpoint.endsWith("/v1")
        ? `${endpoint}/chat/completions`
        : `${endpoint}/v1/chat/completions`
    }
    return endpoint
  }
}

function buildOpenAIMessages(messages: ChatMessage[]): Array<Record<string, unknown>> {
  return messages.map((m) => {
    if (m.role === "tool") {
      return {
        role: "tool",
        tool_call_id: m.toolCallId || "",
        content: m.content,
      }
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: m.content || "",
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          },
        })),
      }
    }
    if (m.imageBase64) {
      const { mimeType, data } = parseImageDataUrl(m.imageBase64)
      const imageUrl = m.imageBase64.startsWith("data:")
        ? m.imageBase64
        : `data:${mimeType};base64,${data}`
      return {
        role: m.role,
        content: [
          { type: "text", text: m.content },
          {
            type: "image_url",
            image_url: { url: imageUrl },
          },
        ],
      }
    }
    return {
      role: m.role,
      content: m.content,
    }
  })
}

function extractOpenAIResponse(json: any): {
  text: string
  toolCalls: AIToolCall[]
  apiError?: string
} {
  const message = json?.choices?.[0]?.message
  const content = typeof message?.content === "string" ? message.content : ""
  const rawCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : []
  const toolCalls: AIToolCall[] = rawCalls
    .filter((tc: any) => tc && typeof tc.function?.name === "string")
    .map((tc: any, idx: number) => ({
      id: typeof tc.id === "string" && tc.id ? tc.id : `call_${idx}_${tc.function.name}`,
      name: tc.function.name,
      arguments: tryParseToolArgs(tc.function.arguments),
    }))
  const apiError = json?.error?.message || json?.message
  return {
    text: content,
    toolCalls,
    apiError: typeof apiError === "string" ? apiError : undefined,
  }
}

function isUnsupportedToolsError(status: number, errorDetail: string): boolean {
  if (status !== 400 && status !== 422) return false
  return /does not support tools|tools? (?:is |are )?not supported|unsupported.*tool|unknown field.*tools|invalid.*tools/i.test(
    errorDetail
  )
}

async function performOpenAIRequest(
  endpoint: string,
  headers: Record<string, string>,
  messages: ChatMessage[],
  tools: AIToolDefinition[],
  model: string,
  onChunk?: (chunk: string) => void,
  onToolCallDelta?: (partial: { id: string; name: string }) => void,
  signal?: AbortSignal
): Promise<{
  ok: true
  text: string
  toolCalls: AIToolCall[]
  apiError?: string
} | {
  ok: false
  status: number
  errorDetail: string
}> {
  const omitTemperature = isOpenAIReasoningNoTempModel(model)
  const payload: Record<string, unknown> = {
    model: model || "default",
    messages: buildOpenAIMessages(messages),
    ...(omitTemperature ? {} : { temperature: 0.7 }),
    ...(onChunk ? { stream: true } : {}),
    ...(tools.length > 0
      ? {
          tools: tools.map((t) => ({
            type: "function",
            function: {
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            },
          })),
        }
      : {}),
  }

  let res: Response
  try {
    res = await safeFetch(
      endpoint,
      {
        method: "POST",
        headers: {
          ...headers,
          ...(onChunk ? { Accept: "text/event-stream" } : {}),
        },
        body: JSON.stringify(payload),
        signal,
        stream: Boolean(onChunk),
      },
      true
    )
  } catch (err) {
    if (err instanceof Error && !isAbortError(err)) {
      const msg = err.message || ""
      const isNetworkError = err.name === "TypeError" || msg.toLowerCase().includes("failed to fetch")
      if (isNetworkError) {
        if (isLocalHostUrl(endpoint)) {
          throw new Error(
            `Unable to connect to local AI endpoint at "${endpoint}" (Failed to fetch). ` +
              `Please ensure your local model server (e.g. Ollama, LM Studio, vLLM, llama.cpp) is running on this port, and that CORS is enabled.`
          )
        }
        throw new Error(
          `Unable to connect to custom AI endpoint at "${endpoint}" (Failed to fetch). ` +
            `Please verify the URL, internet connection, and ensure the endpoint allows cross-origin (CORS) browser requests.`
        )
      }
    }
    throw err
  }

  if (!res.ok) {
    const errText = await raceWithAbort(res.text(), signal)
    let errorDetail = errText
    const parsed = tryParseJson<any>(errText)
    if (parsed?.error?.message) {
      errorDetail = parsed.error.message
    } else if (parsed?.message) {
      errorDetail = parsed.message
    }
    return { ok: false, status: res.status, errorDetail }
  }

  if (!onChunk) {
    const json = await raceWithAbort(res.json(), signal)
    const extracted = extractOpenAIResponse(json)
    for (const tc of extracted.toolCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return { ok: true, ...extracted }
  }

  let accumulatedText = ""
  let sseError: string | undefined
  const toolDeltaMap = new Map<number, { id: string; name: string; argsRaw: string }>()

  const outcome = await readStreamOrJson<any>(
    res,
    (line) => {
      const trimmed = line.trim()
      if (trimmed === "data: [DONE]" || !trimmed.startsWith("data: ")) return
      const json = tryParseJson<any>(trimmed.slice(6))
      if (!json) return
      const errMsg = json.error?.message || (!json.choices ? json.message : undefined)
      if (typeof errMsg === "string" && errMsg) sseError = errMsg

      const delta = json?.choices?.[0]?.delta
      if (!delta) return

      if (typeof delta.content === "string" && delta.content) {
        accumulatedText += delta.content
        onChunk(delta.content)
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tcDelta of delta.tool_calls) {
          if (!tcDelta) continue
          const idx = typeof tcDelta.index === "number" ? tcDelta.index : 0
          let entry = toolDeltaMap.get(idx)
          if (!entry) {
            entry = { id: "", name: "", argsRaw: "" }
            toolDeltaMap.set(idx, entry)
          }
          if (typeof tcDelta.id === "string" && tcDelta.id) {
            entry.id = tcDelta.id
          }
          if (typeof tcDelta.function?.name === "string" && tcDelta.function.name) {
            entry.name += tcDelta.function.name
          }
          if (typeof tcDelta.function?.arguments === "string") {
            entry.argsRaw += tcDelta.function.arguments
          } else if (isPlainObject(tcDelta.function?.arguments)) {
            entry.argsRaw = JSON.stringify(tcDelta.function.arguments)
          }
          if (entry.name) {
            onToolCallDelta?.({ id: entry.id || `call_${idx}`, name: entry.name })
          }
        }
      }
    },
    signal
  )

  if (outcome.kind === "json") {
    const extracted = extractOpenAIResponse(outcome.json)
    if (extracted.text) onChunk(extracted.text)
    for (const tc of extracted.toolCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return { ok: true, ...extracted }
  }

  const streamedCalls: AIToolCall[] = Array.from(toolDeltaMap.entries())
    .sort(([a], [b]) => a - b)
    .filter(([, entry]) => entry.name.length > 0)
    .map(([idx, entry]) => ({
      id: entry.id || `call_${idx}_${entry.name}`,
      name: entry.name,
      arguments: tryParseToolArgs(entry.argsRaw),
    }))

  if (accumulatedText || streamedCalls.length > 0) {
    return { ok: true, text: accumulatedText, toolCalls: streamedCalls, apiError: sseError }
  }

  const parsedFallback = tryParseJson<any>(outcome.rawText)
  if (parsedFallback) {
    const extracted = extractOpenAIResponse(parsedFallback)
    if (extracted.text) onChunk(extracted.text)
    for (const tc of extracted.toolCalls) {
      onToolCallDelta?.({ id: tc.id, name: tc.name })
    }
    return { ok: true, ...extracted }
  }

  return { ok: true, text: "", toolCalls: [], apiError: sseError }
}

async function callOpenAICompatibleWithTools(
  provider: AIProvider,
  messages: ChatMessage[],
  tools: AIToolDefinition[],
  baseUrl: string,
  apiKey: string,
  model: string,
  onChunk?: (chunk: string) => void,
  onToolCallDelta?: (partial: { id: string; name: string }) => void,
  signal?: AbortSignal
): Promise<DispatchAICallWithToolsResult> {
  const endpoint = normalizeEndpointUrl(baseUrl)
  if (!endpoint) {
    throw new Error("Custom endpoint URL is required. Please set it in AI Copilot Settings.")
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" }
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`
  if (isOpenRouterUrl(endpoint)) {
    headers["HTTP-Referer"] = "https://shaderstudio.dev"
    headers["X-Title"] = "ShaderStudio"
  }

  const allowPromptFallback =
    tools.length > 0 && (provider === "ollama" || provider === "lmstudio" || provider === "custom")

  const primary = await performOpenAIRequest(
    endpoint,
    headers,
    messages,
    tools,
    model,
    onChunk,
    onToolCallDelta,
    signal
  )

  if (!primary.ok) {
    if (allowPromptFallback && isUnsupportedToolsError(primary.status, primary.errorDetail)) {
      const fallbackMessages = injectPromptToolsIntoMessages(messages, tools)
      const fallback = await performOpenAIRequest(
        endpoint,
        headers,
        fallbackMessages,
        [],
        model,
        onChunk,
        undefined,
        signal
      )
      if (!fallback.ok) {
        throw new Error(`Endpoint error (${fallback.status} at ${endpoint}): ${fallback.errorDetail}`)
      }
      if (!fallback.text) {
        if (fallback.apiError) throw new Error(`Model error: ${fallback.apiError}`)
        throw new Error("Model returned an empty response.")
      }
      const parsed = parsePromptToolCalls(fallback.text, tools)
      for (const tc of parsed.toolCalls) {
        onToolCallDelta?.({ id: tc.id, name: tc.name })
      }
      return {
        text: parsed.text,
        toolCalls: parsed.toolCalls,
        rawMessage: {
          role: "assistant",
          content: parsed.text,
          ...(parsed.toolCalls.length > 0 ? { toolCalls: parsed.toolCalls } : {}),
        },
        usedNativeTools: false,
      }
    }
    throw new Error(`Endpoint error (${primary.status} at ${endpoint}): ${primary.errorDetail}`)
  }

  if (!primary.text && primary.toolCalls.length === 0) {
    if (primary.apiError) throw new Error(`Model error: ${primary.apiError}`)
    throw new Error("Model returned an empty response.")
  }

  // If the endpoint returned 200 with no native tool calls, check for structured <tool_call> / JSON fallback
  if (allowPromptFallback && primary.toolCalls.length === 0 && primary.text) {
    const parsed = parsePromptToolCalls(primary.text, tools)
    if (parsed.toolCalls.length > 0) {
      for (const tc of parsed.toolCalls) {
        onToolCallDelta?.({ id: tc.id, name: tc.name })
      }
      return {
        text: parsed.text,
        toolCalls: parsed.toolCalls,
        rawMessage: {
          role: "assistant",
          content: parsed.text,
          toolCalls: parsed.toolCalls,
        },
        usedNativeTools: false,
      }
    }
  }

  return {
    text: primary.text,
    toolCalls: primary.toolCalls,
    rawMessage: {
      role: "assistant",
      content: primary.text,
      ...(primary.toolCalls.length > 0 ? { toolCalls: primary.toolCalls } : {}),
    },
    usedNativeTools: tools.length > 0,
  }
}

/**
 * Universal tool-capable dispatcher for all AI providers, with streaming deltas,
 * AbortSignal propagation, and local JSON/XML tool-call fallback.
 */
export async function dispatchAICallWithTools(
  options: DispatchAICallWithToolsOptions
): Promise<DispatchAICallWithToolsResult> {
  const { provider, messages, tools, settings, signal, onChunk, onToolCallDelta } = options

  switch (provider) {
    case "gemini":
      return callGeminiWithTools(
        messages,
        tools,
        settings.apiKeys.gemini || "",
        settings.models.gemini,
        onChunk,
        onToolCallDelta,
        signal
      )

    case "anthropic":
      return callAnthropicWithTools(
        messages,
        tools,
        settings.apiKeys.anthropic || "",
        settings.models.anthropic,
        onChunk,
        onToolCallDelta,
        signal
      )

    case "openai":
      return callOpenAICompatibleWithTools(
        provider,
        messages,
        tools,
        "https://api.openai.com/v1",
        settings.apiKeys.openai || "",
        settings.models.openai,
        onChunk,
        onToolCallDelta,
        signal
      )

    case "ollama":
      return callOpenAICompatibleWithTools(
        provider,
        messages,
        tools,
        settings.endpoints.ollama || "http://localhost:11434",
        "ollama",
        settings.models.ollama || "qwen2.5-coder:7b",
        onChunk,
        onToolCallDelta,
        signal
      )

    case "lmstudio":
      return callOpenAICompatibleWithTools(
        provider,
        messages,
        tools,
        settings.endpoints.lmstudio || "http://localhost:1234",
        "lm-studio",
        settings.models.lmstudio || "local-model",
        onChunk,
        onToolCallDelta,
        signal
      )

    case "custom":
      return callOpenAICompatibleWithTools(
        provider,
        messages,
        tools,
        settings.endpoints.custom || "http://localhost:8080/v1",
        settings.apiKeys.custom || "",
        settings.models.custom || "default",
        onChunk,
        onToolCallDelta,
        signal
      )

    default:
      throw new Error(`Unsupported AI provider: ${provider}`)
  }
}

/**
 * Universal dispatcher for plain text/multimodal AI calls (backward-compatible wrapper).
 */
export async function dispatchAICall(
  provider: AIProvider,
  messages: ChatMessage[],
  settings: AISettings,
  onChunk?: (chunk: string) => void,
  signal?: AbortSignal
): Promise<string> {
  const result = await dispatchAICallWithTools({
    provider,
    messages,
    tools: [],
    settings,
    signal,
    onChunk,
  })
  return result.text
}
