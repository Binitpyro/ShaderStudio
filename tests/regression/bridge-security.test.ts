import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import { WebSocket } from "ws"
import { join, resolve } from "path"
import { tmpdir } from "os"
import { spawnSync } from "child_process"
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "fs"
import {
  isAllowedOrigin,
  isSafePath,
  isTokenValid,
  extractToken,
  isAllowedAiUrl,
  createBridgeServer,
  computeHandshakeProof,
} from "../../scripts/bridge.js"
import { verifyBridgeProof } from "@/bridge/bridgeProtocol"
import {
  getBridgeToken,
  setBridgeToken,
  getBridgeApiHeaders,
  getBridgeHttpUrl,
} from "@/bridge/wsBridgeClient"
import { dispatchAICall, normalizeEndpointUrl, safeFetch } from "@/core/ai/providers"
import { useAISettingsStore } from "@/core/ai/aiSettingsStore"

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef"
const SHADER = "@fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }"

const wsClose = (url: string, opts?: ConstructorParameters<typeof WebSocket>[1]) =>
  new Promise<number>((done) => {
    const ws = new WebSocket(url, opts)
    ws.on("close", (c) => done(c))
    ws.on("error", () => {})
  })

const wsOpens = (url: string, opts?: ConstructorParameters<typeof WebSocket>[1]) =>
  new Promise<boolean>((done) => {
    const ws = new WebSocket(url, opts)
    ws.on("open", () => {
      ws.close()
      done(true)
    })
    ws.on("close", () => done(false))
    ws.on("error", () => done(false))
  })

const wsUpgradeStatus = (url: string, origin: string) =>
  new Promise<number | null>((done) => {
    const ws = new WebSocket(url, { headers: { Origin: origin } })
    ws.on("open", () => {
      ws.close()
      done(null)
    })
    ws.on("error", (err: Error) => {
      const m = err.message.match(/(\d{3})/)
      done(m ? parseInt(m[1], 10) : null)
    })
  })

async function waitUntil(cond: () => boolean, timeoutMs = 3000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting for condition")
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe("Local bridge RPC security (scripts/bridge.js)", () => {
  let base: string
  let root: string
  let bridge: ReturnType<typeof createBridgeServer>
  let baseUrl: string
  let wsUrl: string
  let symlinkCreated = false

  const auth = { Authorization: `Bearer ${SECRET}` }
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "ss-bridge-"))
    root = join(base, "root")
    const outside = join(base, "outside")
    mkdirSync(root)
    mkdirSync(outside)
    writeFileSync(join(root, "sample.wgsl"), SHADER)
    writeFileSync(join(outside, "secret.txt"), "TOP_SECRET_CONTENT_DO_NOT_LEAK")
    try {
      symlinkSync(join(outside, "secret.txt"), join(root, "symlink_escape.txt"), "file")
      symlinkCreated = true
    } catch {
      symlinkCreated = false // needs privileges on Windows
    }
    bridge = createBridgeServer({ port: 0, token: SECRET, directory: root, quiet: true })
    const port = await bridge.listen(0)
    baseUrl = `http://127.0.0.1:${port}`
    wsUrl = `ws://127.0.0.1:${port}`
  })

  afterAll(async () => {
    await bridge?.close()
    rmSync(base, { recursive: true, force: true })
    setBridgeToken(null)
  })

  describe("CORS origin validation", () => {
    it("allows Vite dev/preview and Tauri origins, but not arbitrary local ports", () => {
      for (const o of [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
      ]) {
        expect(isAllowedOrigin(o), o).toBe(true)
      }
      for (const o of ["http://localhost:3000", "http://127.0.0.1:8080", "https://localhost:8443", "http://localhost", "http://127.0.0.1", "http://localhost:8642"]) {
        expect(isAllowedOrigin(o), o).toBe(false)
      }
    })

    it("SHADER_STUDIO_ALLOWED_ORIGINS adds explicit comma-separated origins", () => {
      expect(isAllowedOrigin("http://localhost:3000")).toBe(false)
      process.env.SHADER_STUDIO_ALLOWED_ORIGINS = "http://localhost:3000, http://localhost:9000"
      try {
        expect(isAllowedOrigin("http://localhost:3000")).toBe(true)
        expect(isAllowedOrigin("http://localhost:9000")).toBe(true)
        expect(isAllowedOrigin("http://localhost:3001")).toBe(false)
      } finally {
        delete process.env.SHADER_STUDIO_ALLOWED_ORIGINS
      }
    })

    it("honours extraOrigins and SHADER_STUDIO_ALLOWED_ORIGIN", () => {
      expect(isAllowedOrigin("https://studio.example.com")).toBe(false)
      expect(isAllowedOrigin("https://studio.example.com", ["https://studio.example.com"])).toBe(true)
      process.env.SHADER_STUDIO_ALLOWED_ORIGIN = "https://env.example.com"
      try {
        expect(isAllowedOrigin("https://env.example.com")).toBe(true)
      } finally {
        delete process.env.SHADER_STUDIO_ALLOWED_ORIGIN
      }
    })

    const hostile = [
      "null",
      "",
      "https://evil-attacker.com",
      "http://localhost.evil.com",
      "https://localhost.evil.com",
      "http://evil.com/localhost",
      "http://127.0.0.1.attacker.com",
      "http://127.0.0.1:5173.attacker.com",
      "http://attacker.com:5173",
      "http://localhost@attacker.com",
      "http://attacker.com#localhost",
      "http://attacker.com?localhost",
      "ftp://localhost:5173",
      "file://localhost:5173",
      "ws://localhost:5173",
      "wss://localhost:5173",
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "http://0.0.0.0:5173",
      "http://[::1]:5173",
      "http://2130706433:5173",
      "http://0177.0.0.1:5173",
      "http://localhost:5173/",
      "http://localhost:5173/api",
    ]

    it("rejects spoofed, malformed, and non-http origins (and non-string input)", () => {
      for (const o of hostile) expect(isAllowedOrigin(o), o).toBe(false)
      expect(isAllowedOrigin(null as unknown as string)).toBe(false)
      expect(isAllowedOrigin(undefined as unknown as string)).toBe(false)
    })

    it("answers 403 on OPTIONS / GET / POST for every hostile origin, without CORS headers", async () => {
      for (const origin of hostile.filter((o) => o)) {
        for (const [method, path] of [
          ["OPTIONS", "/api/agent/execute"],
          ["GET", "/api/status"],
          ["POST", "/api/agent/execute"],
        ] as const) {
          const res = await fetch(`${baseUrl}${path}`, {
            method,
            headers: { Origin: origin, ...auth, "Content-Type": "application/json" },
            body: method === "POST" ? JSON.stringify({ source: "x" }) : undefined,
          })
          expect(res.status, `${method} ${origin}`).toBe(403)
          expect(await res.json()).toEqual({ error: "Forbidden: CORS origin not allowed" })
          expect(res.headers.get("access-control-allow-origin")).toBeNull()
        }
      }
    })

    it("answers 204 with reflected CORS headers for an allowed-origin preflight", async () => {
      const res = await fetch(`${baseUrl}/api/agent/execute`, {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:5173",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Content-Type, Authorization, X-Bridge-Token",
        },
      })
      expect(res.status).toBe(204)
      expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:5173")
      expect(res.headers.get("vary")).toBe("Origin")
      expect(res.headers.get("access-control-allow-headers")).toContain("Authorization")
      expect(res.headers.get("access-control-allow-headers")).toContain("X-Bridge-Token")
      expect(res.headers.get("access-control-allow-methods")).toContain("POST")
    })

    it("lets originless (CLI/MCP) requests through without CORS headers", async () => {
      const res = await fetch(`${baseUrl}/api/status`, { headers: auth })
      expect(res.status).toBe(200)
      expect(res.headers.get("access-control-allow-origin")).toBeNull()
      expect(await res.json()).toMatchObject({ status: "online", browserClients: 0, agentClients: 0 })
    })
  })

  describe("path traversal sanitisation", () => {
    it("isSafePath accepts normalised in-root paths", () => {
      for (const p of ["sample.wgsl", "./sample.wgsl", "sub/file.glsl", "sub/nested/../file.glsl", "a/../sample.wgsl"]) {
        expect(isSafePath(p, root), p).toBe(true)
      }
    })

    const malicious = [
      "../package.json",
      "..\\package.json",
      "../../etc/passwd",
      "..\\..\\..\\Windows\\win.ini",
      "nested/../../package.json",
      "nested\\..\\..\\package.json",
      "./../../package.json",
      ".\\..\\..\\package.json",
      "..//..//package.json",
      "..\\\\..\\\\package.json",
      "../..",
      "sub/../../outside.txt",
      "../../../../../../../../../../../windows/system.ini",
      "src/..\\../outside.txt",
      "a/../../b/../../c/../../etc/passwd",
      "sample.wgsl\0.png",
      "sample.wgsl\0/../../package.json",
      "\0/etc/passwd",
      "sub/\0/file.wgsl",
      "C:\\Windows\\System32\\drivers\\etc\\hosts",
      "C:/Windows/win.ini",
      "D:\\unauthorized.txt",
      "/etc/passwd",
      "\\\\127.0.0.1\\c$\\Windows\\win.ini",
      "../outside/secret.txt",
      "..\\outside\\secret.txt",
      "../../nonexistent_outside_file_98765.txt",
    ]

    it("isSafePath rejects traversal, null-byte and absolute-path escapes", () => {
      for (const p of malicious) expect(isSafePath(p, root), JSON.stringify(p)).toBe(false)
      expect(isSafePath("", root)).toBe(false)
      expect(isSafePath(null as unknown as string, root)).toBe(false)
      expect(isSafePath(undefined as unknown as string, root)).toBe(false)
      expect(isSafePath("sample.wgsl", "")).toBe(false)
    })

    it("GET /api/file answers 403 for every escape, without leaking filesystem paths", async () => {
      for (const p of malicious) {
        const res = await fetch(`${baseUrl}/api/file?path=${encodeURIComponent(p)}`, { headers: auth })
        expect(res.status, JSON.stringify(p)).toBe(403)
        const body = await res.json()
        expect(body).toEqual({ error: "Forbidden: path escapes root boundary" })
        const raw = JSON.stringify(body)
        expect(raw).not.toContain(root)
        expect(raw).not.toContain("C:\\")
      }
    })

    it("decodes raw percent-encoded traversal before checking (and never serves 200)", async () => {
      for (const enc of [
        "%2e%2e/package.json",
        "%2e%2e%2fpackage.json",
        "%2e%2e%5cpackage.json",
        "..%2fpackage.json",
        "..%5cpackage.json",
        "%2e%2e/%2e%2e/package.json",
        "..%2f..%2fpackage.json",
      ]) {
        const res = await fetch(`${baseUrl}/api/file?path=${enc}`, { headers: auth })
        expect(res.status, enc).toBe(403)
        expect(await res.json()).toEqual({ error: "Forbidden: path escapes root boundary" })
      }
      // double-encoded decodes to a literal "%2e%2e" name inside root -> missing, never package.json
      const res = await fetch(`${baseUrl}/api/file?path=%252e%252e/package.json`, { headers: auth })
      expect(res.status).not.toBe(200)
      expect(await res.text()).not.toContain("shader-studio")
    })

    it("blocks symlink breakout when a symlink can be created", async () => {
      if (!symlinkCreated) return
      expect(isSafePath("symlink_escape.txt", root)).toBe(false)
      const res = await fetch(`${baseUrl}/api/file?path=symlink_escape.txt`, { headers: auth })
      expect(res.status).toBe(403)
      expect(JSON.stringify(await res.json())).not.toContain("TOP_SECRET_CONTENT_DO_NOT_LEAK")
    })

    it("serves in-root files, 404s missing ones, and 400s a missing path param", async () => {
      const ok = await fetch(`${baseUrl}/api/file?path=sample.wgsl`, { headers: auth })
      expect(ok.status).toBe(200)
      expect(await ok.text()).toContain("@fragment fn main()")
      expect((await fetch(`${baseUrl}/api/file?path=missing.wgsl`, { headers: auth })).status).toBe(404)
      expect((await fetch(`${baseUrl}/api/file`, { headers: auth })).status).toBe(400)
    })

    it("serves only shader source extensions, even for in-root files (no directory => cwd root)", async () => {
      writeFileSync(join(root, ".env"), "API_KEY=do-not-leak")
      writeFileSync(join(root, "notes.txt"), "plain")
      for (const p of [".env", "notes.txt", "sample.wgsl.bak"]) {
        const res = await fetch(`${baseUrl}/api/file?path=${encodeURIComponent(p)}`, { headers: auth })
        expect(res.status, p).toBe(403)
        expect(await res.text()).not.toContain("do-not-leak")
      }
      // The no-directory bridge (root = cwd) is the case that mattered: package.json exists there.
      const open = createBridgeServer({ port: 0, token: SECRET, quiet: true })
      const port = await open.listen(0)
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/file?path=package.json`, { headers: auth })
        expect(res.status).toBe(403)
        expect(await res.text()).not.toContain("shader-studio")
      } finally {
        await open.close()
      }
    })

    it("rejects an agent execute payload with an out-of-bounds path", async () => {
      const res = await post("/api/agent/execute", { source: "fn main() {}", path: "../../secret.ts" }, auth)
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: "Forbidden: path escapes root boundary" })
    })
  })

  describe("token generation and validation", () => {
    it("generates a 48-char hex token by default and honours an explicit one", () => {
      const eph = createBridgeServer({ port: 0, quiet: true })
      expect(eph.token).toMatch(/^[0-9a-f]{48}$/i)
      expect(createBridgeServer({ port: 0, token: "custom-secret", quiet: true }).token).toBe("custom-secret")
    })

    it("listen() rejects (instead of exiting the process) when the port is taken", async () => {
      const taken = createBridgeServer({ port: 0, token: SECRET, quiet: true })
      const port = await taken.listen(0)
      try {
        await expect(createBridgeServer({ port, token: SECRET, quiet: true }).listen(port)).rejects.toMatchObject({ code: "EADDRINUSE" })
      } finally {
        await taken.close()
      }
    })

    it("isTokenValid accepts only the exact token and never throws on odd input", () => {
      expect(isTokenValid(SECRET, SECRET)).toBe(true)
      for (const bad of [
        "",
        " ",
        "a",
        SECRET.slice(0, 47),
        SECRET + "x",
        SECRET.repeat(2),
        "x".repeat(10000),
        "x" + SECRET.slice(1),
        SECRET.slice(0, -1) + "0",
        SECRET.slice(0, 10) + "\0" + SECRET.slice(11),
        "\u{1F525}".repeat(12),
        null,
        undefined,
        12345,
        {},
        [],
        true,
      ]) {
        expect(isTokenValid(bad as unknown as string, SECRET)).toBe(false)
      }
      expect(isTokenValid(SECRET, null as unknown as string)).toBe(false)
      expect(isTokenValid(SECRET, "")).toBe(false)
      const emoji = "\u{1F525}".repeat(12)
      expect(isTokenValid(emoji, emoji)).toBe(true)
    })

    it("compares mismatches in comparable time regardless of mismatch position", () => {
      const first = "a" + SECRET.slice(1)
      const last = SECRET.slice(0, -1) + "a"
      for (let i = 0; i < 1000; i++) {
        isTokenValid(first, SECRET)
        isTokenValid(last, SECRET)
      }
      // best-of-7 per candidate so a scheduler hiccup on a loaded machine does not skew the ratio
      const time = (t: string) =>
        Math.min(
          ...Array.from({ length: 7 }, () => {
            const s0 = performance.now()
            for (let i = 0; i < 5000; i++) isTokenValid(t, SECRET)
            return performance.now() - s0
          })
        )
      const a = time(first)
      const b = time(last)
      expect(Math.max(a, b) / Math.min(a, b)).toBeLessThan(3.5)
    })

    it("extractToken reads Bearer, raw Authorization, X-Bridge-Token and ?token=", () => {
      expect(extractToken({ headers: { authorization: "Bearer my-token-123" } } as never, null)).toBe("my-token-123")
      expect(extractToken({ headers: { authorization: `Bearer   ${SECRET}  ` } } as never, null)).toBe(SECRET)
      expect(extractToken({ headers: { authorization: "raw-token-456" } } as never, null)).toBe("raw-token-456")
      expect(extractToken({ headers: { "x-bridge-token": "custom-bridge-token" } } as never, null)).toBe("custom-bridge-token")
      expect(extractToken({} as never, new URL("http://localhost:8642/x?token=query-token"))).toBe("query-token")
      expect(extractToken({ headers: {} } as never, new URL("http://localhost:8642"))).toBeNull()
    })
  })

  describe("mandatory auth on HTTP endpoints", () => {
    const protectedEndpoints = ["/api/agent/execute", "/api/agent/capture", "/api/ai/proxy"]
    const tampered = SECRET.slice(0, -1) + (SECRET.endsWith("f") ? "e" : "f")
    const isFile = (ep: string) => ep.startsWith("/api/file")
    const call = (ep: string, headers: Record<string, string>, suffix = "") =>
      fetch(`${baseUrl}${ep}${suffix}`, {
        method: isFile(ep) ? "GET" : "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: isFile(ep) ? undefined : JSON.stringify({ source: "void main(){}" }),
      })

    it("answers 401 for missing/empty credentials on every protected endpoint", async () => {
      for (const ep of [...protectedEndpoints, "/api/file?path=sample.wgsl"]) {
        for (const [headers, suffix] of [
          [{}, ""],
          [{ Authorization: "" }, ""],
          [{}, ep.includes("?") ? "&token=" : "?token="],
        ] as const) {
          const res = await call(ep, headers, suffix)
          expect(res.status, `${ep}${suffix}`).toBe(401)
          expect(await res.json()).toEqual({ error: "Unauthorized: missing authentication token" })
        }
      }
    })

    it("answers 403 for wrong, tampered, wrong-length and wrong-scheme tokens", async () => {
      for (const ep of [...protectedEndpoints, "/api/file?path=sample.wgsl"]) {
        for (const a of [
          "Bearer invalid-token-xyz",
          `Bearer ${tampered}`,
          "Bearer short_token",
          `Bearer ${SECRET}_extra_characters_123456`,
          "Bearer",
          "Basic dXNlcjpwYXNz",
        ]) {
          const res = await call(ep, { Authorization: a })
          expect(res.status, `${ep} ${a}`).toBe(403)
          expect(await res.json()).toEqual({ error: "Forbidden: invalid authentication token" })
        }
      }
      const res = await call("/api/agent/execute", { Authorization: "Bearer " })
      expect([401, 403]).toContain(res.status)
    })

    it("enforces auth before method routing (GET on protected POST endpoints)", async () => {
      for (const ep of protectedEndpoints) {
        expect((await fetch(`${baseUrl}${ep}`)).status).toBe(401)
        expect((await fetch(`${baseUrl}${ep}`, { headers: { Authorization: "Bearer bad" } })).status).toBe(403)
      }
    })

    it("accepts a valid token via Bearer header or X-Bridge-Token (then 503: no browser attached)", async () => {
      for (const h of [auth, { "X-Bridge-Token": SECRET }]) {
        const res = await post("/api/agent/execute", { source: "fn main() {}" }, h)
        expect(res.status).toBe(503)
        expect((await res.json()).error).toContain("No Shader Studio client connected")
      }
      expect((await post("/api/agent/capture", {}, auth)).status).toBe(503)
    })

    it("survives 100 concurrent brute-force guesses and stays healthy", async () => {
      const results = await Promise.all(
        Array.from({ length: 100 }, () =>
          post("/api/agent/execute", { source: "test" }, { Authorization: `Bearer guess_${Math.random().toString(36).padEnd(48, "0")}` })
        )
      )
      for (const r of results) expect(r.status).toBe(403)
      expect((await (await fetch(`${baseUrl}/api/status`, { headers: auth })).json()).status).toBe("online")
    })

    it("requires the token for /api/status (it leaks the watched path) while /api/health stays minimal and public", async () => {
      expect((await fetch(`${baseUrl}/api/status`)).status).toBe(401)
      expect((await fetch(`${baseUrl}/api/status`, { headers: { Authorization: "Bearer nope" } })).status).toBe(403)
      const ok = await (await fetch(`${baseUrl}/api/status`, { headers: auth })).json()
      expect(ok.watchedDirectory).toBe(root)
      const health = await fetch(`${baseUrl}/api/health`)
      expect(health.status).toBe(200)
      expect(await health.json()).toEqual({ ok: true })
    })

    it("404s unknown endpoints", async () => {
      const res = await fetch(`${baseUrl}/api/nope`)
      expect(res.status).toBe(404)
      expect(await res.json()).toEqual({ error: "Endpoint not found" })
    })

    it("returns 400 for malformed JSON and for a missing source field", async () => {
      const bad = await post("/api/agent/execute", "{ malformed json...", auth)
      expect(bad.status).toBe(400)
      expect((await bad.json()).error).toMatch(/Invalid JSON/i)
      const missing = await post("/api/agent/execute", {}, auth)
      expect(missing.status).toBe(400)
      expect((await missing.json()).error).toMatch(/source/)
    })

    it("returns 413 for payloads over 5MB", async () => {
      let status: number | null = null
      let failure: any = null
      try {
        status = (await post("/api/agent/execute", JSON.stringify({ source: "x".repeat(5 * 1024 * 1024 + 10) }), auth)).status
      } catch (err) {
        failure = err
      }
      // the server destroys the socket after replying, so the client sees either the 413 or a reset
      if (failure) {
        const code = failure?.cause?.code ?? failure?.code
        expect(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET"]).toContain(code)
      } else {
        expect(status).toBe(413)
      }
    })
  })

  describe("SSRF protection on the AI proxy", () => {
    it("isAllowedAiUrl allows only whitelisted providers (https) and localhost (http)", () => {
      for (const u of [
        "https://api.anthropic.com/v1/messages",
        "https://generativelanguage.googleapis.com/v1beta/models",
        "https://api.openai.com/v1/chat/completions",
        "https://openrouter.ai/api/v1/chat/completions",
        "http://localhost:11434/api/generate",
        "http://127.0.0.1:1234/v1/chat/completions",
      ]) {
        expect(isAllowedAiUrl(u), u).toBe(true)
      }
      for (const u of [
        "http://169.254.169.254/latest/meta-data/",
        "https://169.254.169.254/secret",
        "http://192.168.1.1/admin",
        "http://10.0.0.1/router",
        "https://evil-attacker.com/steal-keys",
        "ftp://api.openai.com",
        "file:///etc/passwd",
        "gopher://localhost:6379",
        "javascript:alert(1)",
        "not-a-url",
        "",
      ]) {
        expect(isAllowedAiUrl(u), u).toBe(false)
      }
    })

    it("pins local targets to Ollama 11434, LM Studio 1234 and the default custom 8080; other local ports need SHADER_STUDIO_PROXY_LOCAL_PORTS", () => {
      for (const u of ["http://localhost:6379/", "http://127.0.0.1:8642/api/status", "http://localhost/", "http://localhost:9090/v1", "http://localhost:11435/"]) {
        expect(isAllowedAiUrl(u), u).toBe(false)
      }
      for (const u of ["http://localhost:11434/api/chat", "http://127.0.0.1:1234/v1", "http://localhost:8080/v1"]) {
        expect(isAllowedAiUrl(u), u).toBe(true)
      }
      expect(isAllowedAiUrl("http://user:pw@localhost:11434/")).toBe(false)
      process.env.SHADER_STUDIO_PROXY_LOCAL_PORTS = "9090, 9091"
      try {
        expect(isAllowedAiUrl("http://localhost:9090/v1")).toBe(true)
        expect(isAllowedAiUrl("http://127.0.0.1:9091/x")).toBe(true)
        expect(isAllowedAiUrl("http://localhost:6379/")).toBe(false)
      } finally {
        delete process.env.SHADER_STUDIO_PROXY_LOCAL_PORTS
      }
    })

    it("does not follow redirects from an allowed local target (redirect: manual)", async () => {
      const { createServer } = await import("http")
      let hits = 0
      const internal = createServer((_q, r) => { hits++; r.end("INTERNAL-SECRET") }).listen(0, "127.0.0.1")
      await new Promise((r) => internal.once("listening", r))
      const internalPort = (internal.address() as { port: number }).port
      const redirector = createServer((_q, r) => { r.writeHead(302, { Location: `http://127.0.0.1:${internalPort}/` }); r.end() }).listen(0, "127.0.0.1")
      await new Promise((r) => redirector.once("listening", r))
      const redirPort = (redirector.address() as { port: number }).port
      process.env.SHADER_STUDIO_PROXY_LOCAL_PORTS = String(redirPort)
      try {
        const res = await post("/api/ai/proxy", { targetUrl: `http://127.0.0.1:${redirPort}/`, body: {} }, auth)
        expect(await res.text()).not.toContain("INTERNAL-SECRET")
        expect(hits).toBe(0)
      } finally {
        delete process.env.SHADER_STUDIO_PROXY_LOCAL_PORTS
        redirector.close()
        internal.close()
      }
    })

    it("blocks disallowed targets with 403 even with a valid token, and 400s a missing targetUrl", async () => {
      for (const targetUrl of ["http://169.254.169.254/latest/meta-data/", "https://internal-secret-service.local/keys"]) {
        const res = await post("/api/ai/proxy", { targetUrl }, auth)
        expect(res.status).toBe(403)
        expect((await res.json()).error).toMatch(/not in the allowed AI provider list/i)
      }
      expect((await post("/api/ai/proxy", {}, auth)).status).toBe(400)
    })

    it("tells the user how to unblock a refused local port", async () => {
      const res = await post("/api/ai/proxy", { targetUrl: "http://localhost:5000/v1/chat/completions" }, auth)
      expect(res.status).toBe(403)
      expect((await res.json()).error).toBe(
        "The bridge blocks local port 5000. Restart it with SHADER_STUDIO_PROXY_LOCAL_PORTS=5000, or enable CORS on that server."
      )
    })
  })

  describe("WebSocket upgrade auth and agent RPC relay", () => {
    it("closes with 4401 for missing, empty, wrong, short or bad-header tokens", async () => {
      expect(await wsClose(wsUrl)).toBe(4401)
      expect(await wsClose(`${wsUrl}?token=`)).toBe(4401)
      expect(await wsClose(`${wsUrl}?token=incorrect-token-string`)).toBe(4401)
      expect(await wsClose(`${wsUrl}?token=${SECRET.slice(0, 10)}`)).toBe(4401)
      expect(await wsClose(wsUrl, { headers: { Authorization: "Bearer wrong_bearer_token" } })).toBe(4401)
    })

    it("closes 30 concurrent unauthorized attempts with 4401", async () => {
      const codes = await Promise.all(Array.from({ length: 30 }, (_, i) => wsClose(`${wsUrl}?token=unauth_${i}`)))
      expect(codes.every((c) => c === 4401)).toBe(true)
    })

    it("accepts a valid token via query or Authorization header, with an allowed Origin", async () => {
      expect(await wsOpens(`${wsUrl}?token=${SECRET}`)).toBe(true)
      expect(await wsOpens(wsUrl, { headers: auth })).toBe(true)
      expect(await wsOpens(`${wsUrl}?token=${SECRET}`, { headers: { Origin: "http://localhost:5173" } })).toBe(true)
    })

    it("rejects hostile Origins on upgrade with HTTP 403", async () => {
      for (const o of ["https://evil-attacker.com", "null", "http://localhost.evil.com"]) {
        expect(await wsUpgradeStatus(`${wsUrl}?token=${SECRET}`, o), o).toBe(403)
      }
    })

    it("sends a browser client the file list, relays agent:execute, and resolves the HTTP call from feedback", async () => {
      const browser = new WebSocket(`${wsUrl}?token=${SECRET}`)
      const received: Record<string, unknown>[] = []
      browser.on("message", (raw) => {
        const msg = JSON.parse(raw.toString())
        received.push(msg)
        if (msg.type === "agent:execute") {
          browser.send(JSON.stringify({ type: "agent:feedback", id: msg.id, status: "success", backend: msg.backend, errors: [] }))
        }
        if (msg.type === "agent:capture") {
          browser.send(JSON.stringify({ type: "agent:feedback", id: msg.id, status: "success", screenshotBase64: "data:image/png;base64,AA==" }))
        }
      })
      await new Promise((r) => browser.once("open", r))
      await waitUntil(() => received.some((m) => m.type === "list"))
      expect(received.find((m) => m.type === "list")).toMatchObject({ files: [expect.stringContaining("sample.wgsl")] })

      const exec = await post("/api/agent/execute", { source: "fn main() {}", backend: "webgpu" }, auth)
      expect(exec.status).toBe(200)
      expect(await exec.json()).toMatchObject({ type: "agent:feedback", status: "success", backend: "webgpu" })
      expect(received.find((m) => m.type === "agent:execute")).toMatchObject({ source: "fn main() {}", captureSnapshot: true })

      const cap = await post("/api/agent/capture", { snapshotOptions: { width: 8 } }, auth)
      expect(cap.status).toBe(200)
      expect((await cap.json()).screenshotBase64).toContain("data:image/png")

      browser.close()
      await waitUntil(() => bridge.browserClients.size === 0)
    })

    it("answers a ?nonce= handshake with an HMAC proof of the token, first", async () => {
      const ws = new WebSocket(`${wsUrl}?token=${SECRET}&nonce=abc123`)
      const first = await new Promise<Record<string, unknown>>((done) => ws.once("message", (raw) => done(JSON.parse(raw.toString()))))
      ws.close()
      expect(first).toEqual({ type: "hello", proof: computeHandshakeProof(SECRET, "abc123") })
      expect(await verifyBridgeProof(SECRET, "abc123", first.proof as string)).toBe(true)
      expect(await verifyBridgeProof("some-other-token", "abc123", first.proof as string)).toBe(false)
      expect(await verifyBridgeProof(SECRET, "different-nonce", first.proof as string)).toBe(false)
    })

    it("authenticates a nonce-only socket by an in-band auth message after the hello proof", async () => {
      const ws = new WebSocket(`${wsUrl}?nonce=n1`)
      const received: Record<string, unknown>[] = []
      ws.on("message", (raw) => received.push(JSON.parse(raw.toString())))
      await new Promise((r) => ws.once("open", r))
      await waitUntil(() => received.some((m) => m.type === "hello"))
      expect(bridge.browserClients.size).toBe(0) // not registered, no list/file pushed yet
      expect(received.some((m) => m.type === "list")).toBe(false)
      ws.send(JSON.stringify({ type: "auth", token: SECRET }))
      await waitUntil(() => received.some((m) => m.type === "list"))
      expect(bridge.browserClients.size).toBe(1)
      ws.close()
      await waitUntil(() => bridge.browserClients.size === 0)
    })

    it("closes 4401 on a wrong in-band token and on any non-auth first message", async () => {
      for (const first of [JSON.stringify({ type: "auth", token: "wrong" }), JSON.stringify({ type: "agent:execute", id: "x", source: "s" }), "not json"]) {
        const ws = new WebSocket(`${wsUrl}?nonce=n2`)
        const code = new Promise<number>((done) => ws.on("close", (c) => done(c)))
        await new Promise((r) => ws.once("open", r))
        ws.send(first)
        expect(await code, first).toBe(4401)
        expect(bridge.browserClients.size).toBe(0)
      }
    })

    it("closes a nonce-only socket that never authenticates", async () => {
      const quick = createBridgeServer({ port: 0, token: SECRET, quiet: true, authTimeoutMs: 150 })
      const port = await quick.listen(0)
      try {
        expect(await wsClose(`ws://127.0.0.1:${port}?nonce=n3`)).toBe(4401)
      } finally {
        await quick.close()
      }
    })

    it("no token and no nonce is still refused", async () => {
      expect(await wsClose(`${wsUrl}?role=agent`)).toBe(4401)
    })

    it("forwards agent:diagnostics from an agent socket to browser clients", async () => {
      const browser = new WebSocket(`${wsUrl}?token=${SECRET}`)
      const received: Record<string, unknown>[] = []
      browser.on("message", (raw) => received.push(JSON.parse(raw.toString())))
      await new Promise((r) => browser.once("open", r))
      const agent = new WebSocket(`${wsUrl}?token=${SECRET}&role=agent`)
      await new Promise((r) => agent.once("open", r))
      agent.send(JSON.stringify({ type: "agent:diagnostics", id: "diag_1" }))
      await waitUntil(() => received.some((m) => m.type === "agent:diagnostics"))
      expect(received.find((m) => m.type === "agent:diagnostics")).toEqual({ type: "agent:diagnostics", id: "diag_1" })
      agent.close()
      browser.close()
      await waitUntil(() => bridge.browserClients.size === 0)
    })

    it("answers pending HTTP calls with 503 when the browser client disconnects mid-request", async () => {
      const browser = new WebSocket(`${wsUrl}?token=${SECRET}`)
      browser.on("message", (raw) => {
        if (JSON.parse(raw.toString()).type === "agent:execute") browser.close()
      })
      await new Promise((r) => browser.once("open", r))
      const res = await post("/api/agent/execute", { source: "fn main() {}" }, auth)
      expect(res.status).toBe(503)
      expect((await res.json()).error).toMatch(/disconnected/)
    })
  })

  describe("client integration (wsBridgeClient)", () => {
    it("stores the token and builds auth headers only when one is set", () => {
      setBridgeToken(null)
      expect(getBridgeToken()).toBeNull()
      const bare = getBridgeApiHeaders()
      expect(bare["Content-Type"]).toBe("application/json")
      expect(bare["Authorization"]).toBeUndefined()
      expect(bare["X-Bridge-Token"]).toBeUndefined()

      setBridgeToken("active-auth-token-12345")
      expect(getBridgeToken()).toBe("active-auth-token-12345")
      const headers = getBridgeApiHeaders({ "X-Custom-Header": "TestValue" })
      expect(headers["Authorization"]).toBe("Bearer active-auth-token-12345")
      expect(headers["X-Bridge-Token"]).toBe("active-auth-token-12345")
      expect(headers["X-Custom-Header"]).toBe("TestValue")
    })

    it("getBridgeHttpUrl normalises the leading slash", () => {
      expect(getBridgeHttpUrl("/api/agent/execute")).toBe("http://localhost:8642/api/agent/execute")
      expect(getBridgeHttpUrl("api/status")).toBe("http://localhost:8642/api/status")
    })
  })

  describe("Phase 0A bridge hardening & AI proxy streaming", () => {
    it("rejects non-string payload.source on /api/agent/execute with 400", async () => {
      for (const bad of [{ source: 123 }, { source: { code: "fn main(){}" } }, { source: ["a"] }]) {
        const res = await post("/api/agent/execute", bad, auth)
        expect(res.status).toBe(400)
        expect((await res.json()).error).toMatch(/source/)
      }
    })

    it("returns 400 on malformed Host header / request URL instead of crashing", async () => {
      const net = await import("net")
      const port = Number(new URL(baseUrl).port)
      const status = await new Promise<number>((done, fail) => {
        const sock = net.createConnection(port, "127.0.0.1", () => {
          sock.write("GET /api/health HTTP/1.1\r\nHost: invalid host:bad\r\nConnection: close\r\n\r\n")
        })
        let raw = ""
        sock.on("data", (d) => { raw += d.toString("utf8") })
        sock.on("end", () => {
          const m = raw.match(/^HTTP\/1\.1 (\d{3})/)
          done(m ? parseInt(m[1], 10) : 0)
        })
        sock.on("error", fail)
      })
      expect(status).toBe(400)
    })

    it("forwards GET method, normalizes headers, preserves Content-Type, and streams SSE chunks", async () => {
      const { createServer } = await import("http")
      let seenMethod = ""
      let seenAuthHeader = ""
      const mockUpstream = createServer((req, res) => {
        seenMethod = req.method || ""
        seenAuthHeader = String(req.headers["x-custom-key"] || "")
        if (req.url === "/api/tags") {
          res.writeHead(200, { "Content-Type": "application/json" })
          res.end(JSON.stringify({ models: [{ name: "llama3" }] }))
          return
        }
        if (req.url === "/v1/chat/completions") {
          res.writeHead(200, { "Content-Type": "text/event-stream" })
          res.write('data: {"choices":[{"delta":{"content":"hello "}}]}\n\n')
          setTimeout(() => {
            res.write('data: {"choices":[{"delta":{"content":"world"}}]}\n\n')
            res.write("data: [DONE]\n\n")
            res.end()
          }, 25)
          return
        }
        res.writeHead(404)
        res.end()
      }).listen(0, "127.0.0.1")
      await new Promise((r) => mockUpstream.once("listening", r))
      const upstreamPort = (mockUpstream.address() as { port: number }).port
      process.env.SHADER_STUDIO_PROXY_LOCAL_PORTS = String(upstreamPort)
      try {
        const getRes = await post(
          "/api/ai/proxy",
          {
            targetUrl: `http://127.0.0.1:${upstreamPort}/api/tags`,
            method: "GET",
            headers: [["X-Custom-Key", "abc123"]],
          },
          auth
        )
        expect(getRes.status).toBe(200)
        expect(seenMethod).toBe("GET")
        expect(seenAuthHeader).toBe("abc123")
        expect(await getRes.json()).toEqual({ models: [{ name: "llama3" }] })

        const badMethod = await post(
          "/api/ai/proxy",
          { targetUrl: `http://127.0.0.1:${upstreamPort}/api/tags`, method: "DELETE" },
          auth
        )
        expect(badMethod.status).toBe(400)

        const sseRes = await post(
          "/api/ai/proxy",
          {
            targetUrl: `http://127.0.0.1:${upstreamPort}/v1/chat/completions`,
            method: "POST",
            body: { stream: true },
          },
          auth
        )
        expect(sseRes.status).toBe(200)
        expect(sseRes.headers.get("content-type")).toContain("text/event-stream")
        const sseText = await sseRes.text()
        expect(sseText).toContain("hello ")
        expect(sseText).toContain("world")
      } finally {
        delete process.env.SHADER_STUDIO_PROXY_LOCAL_PORTS
        mockUpstream.close()
      }
    })

    it("lists uppercase shader files (.WGSL/.GLSL) case-insensitively", async () => {
      const upperDir = join(base, "upper-case-shaders")
      mkdirSync(upperDir, { recursive: true })
      writeFileSync(join(upperDir, "UPPER.WGSL"), SHADER)
      writeFileSync(join(upperDir, "README.MD"), "ignore me")
      const upperBridge = createBridgeServer({ port: 0, token: SECRET, directory: upperDir, quiet: true })
      const p = await upperBridge.listen(0)
      try {
        const ws = new WebSocket(`ws://127.0.0.1:${p}?token=${SECRET}`)
        const listMsg = await new Promise<{ files: string[] }>((done) => {
          ws.on("message", (raw) => {
            const m = JSON.parse(raw.toString())
            if (m.type === "list") done(m)
          })
        })
        ws.close()
        expect(listMsg.files).toHaveLength(1)
        expect(listMsg.files[0]).toContain("UPPER.WGSL")
      } finally {
        await upperBridge.close()
      }
    })

    it("CLI rejects invalid --port arguments (NaN or out of range)", () => {
      const script = resolve(process.cwd(), "scripts/bridge.js")
      for (const badArgs of [["--port", "not-a-number"], ["--port", "0"], ["--port", "70000"], ["--port"]]) {
        const res = spawnSync(process.execPath, [script, ...badArgs], {
          env: { ...process.env, NODE_ENV: "production" },
          encoding: "utf8",
          timeout: 5000,
        })
        expect(res.status, badArgs.join(" ")).not.toBe(0)
        expect(res.stderr).toMatch(/Invalid --port/i)
      }
    })
  })

  describe("Phase 0A AI providers hardening", () => {
    it("normalizeEndpointUrl preserves query parameters and handles local/ipv6 hosts", () => {
      expect(normalizeEndpointUrl("https://my.azure.example/openai/deployments/gpt4?api-version=2024-02-01")).toBe(
        "https://my.azure.example/openai/deployments/gpt4/v1/chat/completions?api-version=2024-02-01"
      )
      expect(normalizeEndpointUrl("http://localhost:8080/v1/?key=abc")).toBe(
        "http://localhost:8080/v1/chat/completions?key=abc"
      )
      expect(normalizeEndpointUrl("[::1]:11434")).toBe("http://[::1]:11434/v1/chat/completions")
    })

    it("safeFetch forwards method, normalizes Headers instances, and uses URL hostname for local proxy fallback", async () => {
      setBridgeToken("proxy-tok")
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(new Response(JSON.stringify({ models: [] }), { status: 200, headers: { "Content-Type": "application/json" } }))
      vi.stubGlobal("fetch", fetchMock)
      try {
        const hdrs = new Headers({ "X-Api-Key": "secret-hdr" })
        const r = await safeFetch("http://[::1]:11434/api/tags", { method: "GET", headers: hdrs }, true)
        expect(r.status).toBe(200)
        const proxyBody = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
        expect(proxyBody.method).toBe("GET")
        expect(proxyBody.headers["x-api-key"]).toBe("secret-hdr")

        // Must NOT proxy non-local URL that merely contains "localhost" in path/query
        const netErr = new TypeError("Failed to fetch")
        const nonLocalMock = vi.fn().mockRejectedValueOnce(netErr)
        vi.stubGlobal("fetch", nonLocalMock)
        await expect(safeFetch("https://evil.example.com/localhost/steal", { method: "GET" }, true)).rejects.toThrow("Failed to fetch")
        expect(nonLocalMock).toHaveBeenCalledTimes(1)
      } finally {
        vi.unstubAllGlobals()
        setBridgeToken(null)
      }
    })

    it("Gemini 2.5 thinking responses join all non-thought parts and never double-read SSE streams", async () => {
      const settings = useAISettingsStore.getState()
      const sseStream = new ReadableStream({
        start(controller) {
          const enc = new TextEncoder()
          controller.enqueue(
            enc.encode(
              'data: {"candidates":[{"content":{"parts":[{"text":"internal thought","thought":true},{"text":"partA "},{"text":"partB"}]}}]}\n\n'
            )
          )
          controller.close()
        },
      })
      const fetchStream = vi.fn().mockResolvedValue(new Response(sseStream, { status: 200, headers: { "Content-Type": "text/event-stream" } }))
      vi.stubGlobal("fetch", fetchStream)
      try {
        const chunks: string[] = []
        const result = await dispatchAICall(
          "gemini",
          [{ role: "user", content: "hi" }],
          { ...settings, apiKeys: { ...settings.apiKeys, gemini: "k" } },
          (c) => chunks.push(c)
        )
        expect(result).toBe("partA partB")
        expect(chunks.join("")).toBe("partA partB")

        // Non-SSE JSON fallback when onChunk is active (even without application/json header) must NOT throw Body is unusable
        const nonSseJson = JSON.stringify({
          candidates: [{ content: { parts: [{ text: "thought", thought: true }, { text: "fallback-ok" }] } }],
        })
        const jsonStream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(nonSseJson))
            controller.close()
          },
        })
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(jsonStream, { status: 200 })))
        const fbChunks: string[] = []
        const fallbackRes = await dispatchAICall(
          "gemini",
          [{ role: "user", content: "hi" }],
          { ...settings, apiKeys: { ...settings.apiKeys, gemini: "k" } },
          (c) => fbChunks.push(c)
        )
        expect(fallbackRes).toBe("fallback-ok")
        expect(fbChunks).toEqual(["fallback-ok"])

        // Empty SSE stream with onChunk throws clean empty-response error, NOT Body is unusable
        const emptySse = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"))
            controller.close()
          },
        })
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(emptySse, { status: 200, headers: { "Content-Type": "text/event-stream" } })))
        await expect(
          dispatchAICall(
            "openai",
            [{ role: "user", content: "hi" }],
            { ...settings, apiKeys: { ...settings.apiKeys, openai: "k" } },
            () => {}
          )
        ).rejects.toThrow(/empty response/i)
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })
})
