// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { dispatchAICall, safeFetch } from "../providers"
import { useAISettingsStore } from "../aiSettingsStore"
import { setBridgeToken } from "@/bridge/wsBridgeClient"

const STORAGE_KEY = "shader-studio-ai-settings"

describe("Gemini key handling", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("sends the key in the x-goog-api-key header, never in the URL", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }) })
    vi.stubGlobal("fetch", fetchMock)
    const settings = useAISettingsStore.getState()
    await dispatchAICall("gemini", [{ role: "user", content: "hi" }], { ...settings, apiKeys: { gemini: "SECRET-KEY" } })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).not.toContain("SECRET-KEY")
    expect(String(url)).not.toContain("key=")
    expect((init as RequestInit).headers).toMatchObject({ "x-goog-api-key": "SECRET-KEY" })
  })
})

describe("local-endpoint proxy fallback authenticates to the bridge", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setBridgeToken(null)
  })

  it("sends the bridge token with the /api/ai/proxy request", async () => {
    setBridgeToken("proxy-token")
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("CORS"))
      .mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: "hello" } }] }) })
    vi.stubGlobal("fetch", fetchMock)
    const settings = useAISettingsStore.getState()
    await expect(dispatchAICall("ollama", [{ role: "user", content: "hi" }], settings)).resolves.toBe("hello")
    const [url, init] = fetchMock.mock.calls[1]
    expect(String(url)).toContain("/api/ai/proxy")
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer proxy-token" })
  })

  it("surfaces the bridge's refusal message instead of a generic network error", async () => {
    const msg = "The bridge blocks local port 5000. Restart it with SHADER_STUDIO_PROXY_LOCAL_PORTS=5000, or enable CORS on that server."
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: msg }) })
    vi.stubGlobal("fetch", fetchMock)
    const settings = useAISettingsStore.getState()
    await expect(
      dispatchAICall("custom", [{ role: "user", content: "hi" }], { ...settings, endpoints: { ...settings.endpoints, custom: "http://localhost:5000/v1" } })
    ).rejects.toThrow(msg)
  })

  it("still throws the original error when the bridge isn't running", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockRejectedValueOnce(new TypeError("bridge down"))
    vi.stubGlobal("fetch", fetchMock)
    const settings = useAISettingsStore.getState()
    await expect(dispatchAICall("ollama", [{ role: "user", content: "hi" }], settings)).rejects.toThrow("Failed to fetch")
  })
})

describe("API keys are persisted only when the user opts in", () => {
  const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}").state ?? {}
  beforeEach(() => {
    useAISettingsStore.getState().resetToDefaults()
    localStorage.clear()
  })

  it("keeps keys out of localStorage by default", () => {
    const s = useAISettingsStore.getState()
    expect(s.rememberKeys).toBe(false)
    s.setApiKey("anthropic", "sk-ant-secret")
    expect(useAISettingsStore.getState().apiKeys.anthropic).toBe("sk-ant-secret") // still usable in memory
    expect(localStorage.getItem(STORAGE_KEY) ?? "").not.toContain("sk-ant-secret")
    expect(stored().apiKeys).toBeUndefined()
  })

  it("persists keys once 'Remember keys on this device' is on, and removes them when turned off", () => {
    const s = useAISettingsStore.getState()
    s.setRememberKeys(true)
    s.setApiKey("openai", "sk-remembered")
    expect(stored().apiKeys.openai).toBe("sk-remembered")
    useAISettingsStore.getState().setRememberKeys(false)
    expect(localStorage.getItem(STORAGE_KEY) ?? "").not.toContain("sk-remembered")
  })

  it("scrubs plaintext keys left behind by an older version when rehydrating", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: { apiKeys: { gemini: "legacy-plaintext" }, activeProvider: "gemini" }, version: 0 }))
    await useAISettingsStore.persist.rehydrate()
    await new Promise((r) => setTimeout(r, 10))
    expect(useAISettingsStore.getState().apiKeys.gemini).toBe("")
    expect(localStorage.getItem(STORAGE_KEY) ?? "").not.toContain("legacy-plaintext")
  })
})

describe("safeFetch resilience, retries, AbortSignal & Tauri streaming", () => {
  const g = globalThis as any
  let originalTauriInternals: unknown

  beforeEach(() => {
    originalTauriInternals = g.window?.__TAURI_INTERNALS__
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    if (g.window) {
      if (originalTauriInternals === undefined) {
        delete g.window.__TAURI_INTERNALS__
      } else {
        g.window.__TAURI_INTERNALS__ = originalTauriInternals
      }
    }
  })

  it("retries transient 429/502/503 up to 2 times respecting Retry-After, and skips retry on non-transient 400", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(new Response("bad gateway", { status: 503, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    const okRes = await safeFetch("https://api.openai.com/v1/chat/completions", { method: "POST" }, false)
    expect(okRes.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // Exhausted retries (3 attempts total: initial + 2 retries)
    const always502 = vi.fn().mockImplementation(async () => new Response("bad", { status: 502, headers: { "Retry-After": "0" } }))
    vi.stubGlobal("fetch", always502)
    const failRes = await safeFetch("https://api.openai.com/v1/chat/completions", { method: "POST" }, false)
    expect(failRes.status).toBe(502)
    expect(always502).toHaveBeenCalledTimes(3)

    // 400 does not retry
    const badReq = vi.fn().mockResolvedValue(new Response("bad", { status: 400 }))
    vi.stubGlobal("fetch", badReq)
    const res400 = await safeFetch("https://api.openai.com/v1/chat/completions", { method: "POST" }, false)
    expect(res400.status).toBe(400)
    expect(badReq).toHaveBeenCalledTimes(1)
  })

  it("propagates AbortSignal across safeFetch and SSE reader and skips retries/proxy when aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      safeFetch("http://localhost:11434/api/chat", { method: "POST", signal: controller.signal }, true)
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(fetchMock).not.toHaveBeenCalled()

    // Abort mid-stream in dispatchAICall
    const streamController = new AbortController()
    const hangingSse = new ReadableStream({
      start(ctrl) {
        ctrl.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"part1"}}]}\n\n'))
        setTimeout(() => streamController.abort(), 15)
      },
    })
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(hangingSse, { status: 200, headers: { "Content-Type": "text/event-stream" } }))
    )
    const settings = useAISettingsStore.getState()
    const chunks: string[] = []
    await expect(
      dispatchAICall(
        "openai",
        [{ role: "user", content: "hi" }],
        { ...settings, apiKeys: { ...settings.apiKeys, openai: "sk-test" } },
        (c) => chunks.push(c),
        streamController.signal
      )
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(chunks).toEqual(["part1"])
  })

  it("attaches client-side AbortSignal.timeout(90_000) by default", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout")
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }))
    vi.stubGlobal("fetch", fetchMock)

    await safeFetch("https://api.openai.com/v1/models", { method: "GET" }, false)
    expect(timeoutSpy).toHaveBeenCalledWith(90_000)
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal)
  })

  it("swaps a keychain marker for authProvider so the real key is only ever added in Rust", async () => {
    const invoke = vi.fn(async (_cmd: string, _args: any) => ({ status: 200, status_text: "OK", headers: {}, body: "{}" }))
    g.window.__TAURI_INTERNALS__ = { invoke }

    await safeFetch("https://api.openai.com/v1/models", {
      method: "GET",
      headers: { Authorization: "Bearer __keychain:openai__", "X-Title": "ShaderStudio" },
    })

    const req = invoke.mock.calls[0][1].request
    expect(req.authProvider).toBe("openai")
    expect(Object.keys(req.headers).map((k: string) => k.toLowerCase())).not.toContain("authorization")
    expect(JSON.stringify(req)).not.toContain("__keychain")
  })

  it("routes streaming requests through http_stream_native and non-streaming through http_fetch_native when in Tauri", async () => {
    const callbacks = new Map<number, (data: unknown) => void>()
    let nextId = 1
    const invoke = vi.fn(async (cmd: string, args: any) => {
      if (cmd === "http_fetch_native") {
        return { status: 200, status_text: "OK", headers: { "content-type": "application/json" }, body: '{"ok":true}' }
      }
      if (cmd === "http_stream_native") {
        const cbId = Number(String(args.onEvent.toJSON()).split(":")[1])
        const cb = callbacks.get(cbId)!
        queueMicrotask(() => {
          cb({ index: 0, message: { type: "meta", status: 200, status_text: "OK", headers: { "content-type": "text/event-stream" } } })
          cb({ index: 1, message: { type: "chunk", data: Array.from(new TextEncoder().encode("data: hi\n\n")) } })
          cb({ index: 2, message: { type: "done" } })
          cb({ index: 3, end: true })
        })
        return undefined
      }
      return undefined
    })

    g.window.__TAURI_INTERNALS__ = {
      invoke,
      transformCallback: (fn: (data: unknown) => void) => {
        const id = nextId++
        callbacks.set(id, fn)
        return id
      },
      unregisterCallback: (id: number) => {
        callbacks.delete(id)
      },
    }

    const nonStream = await safeFetch("https://api.openai.com/v1/models", { method: "GET" })
    expect(await nonStream.json()).toEqual({ ok: true })
    expect(invoke).toHaveBeenCalledWith("http_fetch_native", expect.anything())

    const streamed = await safeFetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Accept: "text/event-stream" },
      body: JSON.stringify({ stream: true }),
    })
    expect(await streamed.text()).toBe("data: hi\n\n")
    expect(invoke).toHaveBeenCalledWith(
      "http_stream_native",
      expect.objectContaining({ requestId: expect.any(String) })
    )
  })
})
