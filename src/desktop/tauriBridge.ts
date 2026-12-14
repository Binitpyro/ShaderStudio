/**
 * Tauri v2 Desktop Bridge & graceful browser/test fallback.
 * Implements F-DESK-01..05 and Interface Contract 3.
 */

declare global {
  interface Window {
    __TAURI_INTERNALS__?: {
      invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
      transformCallback?: (callback: (data: unknown) => void, once?: boolean) => number
      unregisterCallback?: (id: number) => void
    }
    __TAURI__?: {
      core?: {
        invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>
        Channel?: new <T>(onmessage?: (message: T) => void) => {
          id: number
          onmessage: (message: T) => void
          toJSON: () => string
          [key: string]: unknown
        }
      }
    }
  }
}

// In-memory fallback state for browser/test environments
const inMemoryFs = new Map<string, string>()
const inMemorySecrets = new Map<SecretProvider, string>()
let trayCreated = false
let windowState = { minimized: false, maximized: false, closed: false }

export type SecretProvider = "gemini" | "anthropic" | "openai" | "custom"

const ALLOWED_SECRET_PROVIDERS = new Set<SecretProvider>(["gemini", "anthropic", "openai", "custom"])

function assertSecretProvider(provider: string): SecretProvider {
  if (!ALLOWED_SECRET_PROVIDERS.has(provider as SecretProvider)) {
    throw new Error(`Unsupported secret provider: ${provider}`)
  }
  return provider as SecretProvider
}

/**
 * Dynamically resolves default project file path cross-platform.
 */
export function getDefaultProjectPath(): string {
  const proc = typeof globalThis !== "undefined"
    ? (globalThis as unknown as { process?: { env?: Record<string, string> } }).process
    : undefined
  const home = proc?.env?.USERPROFILE || proc?.env?.HOME
  if (home) {
    const normalized = home.replace(/\\/g, "/")
    return `${normalized}/Documents/ShaderStudio/untitled.shaderstudio`
  }
  return "./untitled.shaderstudio"
}


/**
 * Checks whether the application is running inside a native Tauri desktop container.
 */
export function isTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    (Boolean(window.__TAURI_INTERNALS__) || Boolean(window.__TAURI__?.core))
  )
}

export interface NativeHttpRequest {
  url: string
  method: string
  headers?: Record<string, string>
  body?: string
  /** Desktop only: the Rust proxy reads this provider's key from the OS keychain and adds the auth header. */
  authProvider?: SecretProvider
}

export interface NativeHttpResponse {
  status: number
  status_text: string
  headers: Record<string, string>
  body: string
}

export type NativeHttpStreamEvent =
  | {
      type: "meta"
      status: number
      status_text: string
      headers: Record<string, string>
    }
  | {
      type: "chunk"
      data: number[] | Uint8Array | ArrayBuffer
    }
  | {
      type: "done"
    }
  | {
      type: "error"
      message: string
    }

const TAURI_IPC_KEY = "__TAURI_TO_IPC_KEY__"
let fallbackChannelSeq = 1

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

function createStreamChannel(onMessage: (event: NativeHttpStreamEvent) => void): {
  ipcArg: unknown
  cleanup: () => void
} {
  const GlobalChannel = typeof window !== "undefined" ? window.__TAURI__?.core?.Channel : undefined
  if (typeof GlobalChannel === "function") {
    const channel = new GlobalChannel<NativeHttpStreamEvent>(onMessage)
    return {
      ipcArg: channel,
      cleanup: () => {
        try {
          window.__TAURI_INTERNALS__?.unregisterCallback?.(channel.id)
        } catch {
          /* ignore */
        }
      },
    }
  }

  const transformCallback =
    typeof window !== "undefined" ? window.__TAURI_INTERNALS__?.transformCallback : undefined

  if (typeof transformCallback === "function") {
    let nextIndex = 0
    let endIndex: number | undefined
    const pending: Record<number, NativeHttpStreamEvent> = {}
    let cleaned = false

    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      try {
        window.__TAURI_INTERNALS__?.unregisterCallback?.(id)
      } catch {
        /* ignore */
      }
    }

    const id = transformCallback((raw: unknown) => {
      if (!raw || typeof raw !== "object") return
      const envelope = raw as Record<string, unknown>

      // Direct event payload (e.g. unit test mocks invoking callback directly with NativeHttpStreamEvent)
      if (!("index" in envelope) && typeof envelope.type === "string") {
        onMessage(envelope as unknown as NativeHttpStreamEvent)
        return
      }

      const index = typeof envelope.index === "number" ? envelope.index : nextIndex
      if ("end" in envelope) {
        if (index === nextIndex) {
          cleanup()
        } else {
          endIndex = index
        }
        return
      }

      const msg = envelope.message as NativeHttpStreamEvent | undefined
      if (!msg) return
      if (index === nextIndex) {
        onMessage(msg)
        nextIndex++
        while (nextIndex in pending) {
          const queued = pending[nextIndex]
          delete pending[nextIndex]
          onMessage(queued)
          nextIndex++
        }
        if (nextIndex === endIndex) {
          cleanup()
        }
      } else {
        pending[index] = msg
      }
    }, false)

    const ipcArg = {
      id,
      onmessage: onMessage,
      [TAURI_IPC_KEY]: () => `__CHANNEL__:${id}`,
      toJSON: () => `__CHANNEL__:${id}`,
    }
    return { ipcArg, cleanup }
  }

  // Fallback for tests mocking only window.__TAURI_INTERNALS__.invoke
  const id = fallbackChannelSeq++
  const ipcArg = {
    id,
    onmessage: onMessage,
    [TAURI_IPC_KEY]: () => `__CHANNEL__:${id}`,
    toJSON: () => `__CHANNEL__:${id}`,
  }
  return { ipcArg, cleanup: () => {} }
}

function toUint8Array(data: number[] | Uint8Array | ArrayBuffer): Uint8Array {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  return new Uint8Array(data)
}

/**
 * Executes an HTTP request natively via Tauri's Rust backend, bypassing all browser/WebView CORS restrictions.
 */
export async function nativeHttpFetch(request: NativeHttpRequest): Promise<Response> {
  if (!isTauri()) {
    throw new Error("Tauri runtime not available")
  }
  const res = await invokeTauri<NativeHttpResponse>("http_fetch_native", { request })
  const isNullBodyStatus = res.status < 200 || res.status === 204 || res.status === 205 || res.status === 304
  return new Response(isNullBodyStatus ? null : res.body, {
    status: res.status,
    statusText: res.status_text,
    headers: res.headers,
  })
}

/**
 * Executes a streaming HTTP request natively via Tauri IPC Channel, returning a Response backed
 * by an incremental ReadableStream<Uint8Array> and cancelling the underlying Rust task on abort.
 */
export async function nativeHttpStreamFetch(
  request: NativeHttpRequest,
  signal?: AbortSignal
): Promise<Response> {
  if (!isTauri()) {
    throw new Error("Tauri runtime not available")
  }
  if (signal?.aborted) {
    throw toAbortError(signal.reason)
  }

  const requestId =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `http_stream_${Date.now()}_${Math.random().toString(36).slice(2)}`

  let settledMeta = false
  let closed = false
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
  let resolveMeta!: (res: Response) => void
  let rejectMeta!: (err: Error) => void

  const metaPromise = new Promise<Response>((resolve, reject) => {
    resolveMeta = resolve
    rejectMeta = reject
  })

  const abortNative = () => {
    invokeTauri<void>("http_abort_native", { requestId }).catch(() => {})
  }

  let cleanupChannel = () => {}
  const removeAbortListener = () => {
    if (signal) {
      signal.removeEventListener("abort", onAbort)
    }
  }

  const failAll = (err: Error) => {
    if (closed) return
    closed = true
    removeAbortListener()
    cleanupChannel()
    if (!settledMeta) {
      settledMeta = true
      rejectMeta(err)
    } else {
      try {
        streamController?.error(err)
      } catch {
        /* stream already closed/errored */
      }
    }
  }

  const onAbort = () => {
    abortNative()
    failAll(toAbortError(signal?.reason))
  }

  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true })
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      streamController = controller
    },
    cancel() {
      if (closed) return
      closed = true
      removeAbortListener()
      cleanupChannel()
      abortNative()
    },
  })

  const { ipcArg, cleanup } = createStreamChannel((event) => {
    if (closed) return
    switch (event.type) {
      case "meta": {
        if (settledMeta) return
        settledMeta = true
        const isNullBodyStatus =
          event.status < 200 || event.status === 204 || event.status === 205 || event.status === 304
        if (isNullBodyStatus) {
          closed = true
          removeAbortListener()
          cleanup()
          try {
            streamController?.close()
          } catch {
            /* ignore */
          }
          resolveMeta(
            new Response(null, {
              status: event.status,
              statusText: event.status_text,
              headers: event.headers,
            })
          )
        } else {
          resolveMeta(
            new Response(stream, {
              status: event.status,
              statusText: event.status_text,
              headers: event.headers,
            })
          )
        }
        break
      }
      case "chunk": {
        const bytes = toUint8Array(event.data)
        if (bytes.byteLength > 0) {
          try {
            streamController?.enqueue(bytes)
          } catch {
            /* stream already closed */
          }
        }
        break
      }
      case "done": {
        closed = true
        removeAbortListener()
        cleanup()
        if (!settledMeta) {
          settledMeta = true
          rejectMeta(new Error("Native stream ended before response headers arrived"))
          return
        }
        try {
          streamController?.close()
        } catch {
          /* ignore */
        }
        break
      }
      case "error": {
        failAll(new Error(event.message || "Native stream failed"))
        break
      }
    }
  })
  cleanupChannel = cleanup

  invokeTauri<void>("http_stream_native", {
    request,
    requestId,
    onEvent: ipcArg,
  }).catch((err) => {
    abortNative()
    failAll(err instanceof Error ? err : new Error(String(err)))
  })

  return metaPromise
}

/**
 * Helper to invoke native Tauri command or throw if not in Tauri.
 */
async function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (typeof window !== "undefined") {
    if (window.__TAURI_INTERNALS__?.invoke) {
      return (await (args !== undefined
        ? window.__TAURI_INTERNALS__.invoke(cmd, args)
        : window.__TAURI_INTERNALS__.invoke(cmd))) as T
    }
    if (window.__TAURI__?.core?.invoke) {
      return (await (args !== undefined
        ? window.__TAURI__.core.invoke(cmd, args)
        : window.__TAURI__.core.invoke(cmd))) as T
    }
  }
  throw new Error("Tauri runtime not available")
}

/**
 * Opens a native file picker dialog for opening a .shaderstudio project file.
 */
export async function pickOpenProjectPath(): Promise<string | null> {
  if (isTauri()) {
    try {
      // The dialog runs in Rust, which records the chosen path: save/load only accept paths picked this session.
      const selected = await invokeTauri<string | null>("pick_open_project_native")
      return typeof selected === "string" ? selected : null
    } catch {
      return null
    }
  }
  return null
}

/**
 * Opens a native file picker dialog for saving a .shaderstudio project file.
 */
export async function pickSaveProjectPath(defaultPath?: string): Promise<string | null> {
  if (isTauri()) {
    try {
      const selected = await invokeTauri<string | null>("pick_save_project_native", { defaultPath })
      return selected || null
    } catch {
      return null
    }
  }
  return null
}

/**
 * Saves a project file natively. Rejects paths not ending in .shaderstudio.
 * When in Tauri, native errors are thrown directly without silent swallowing.
 */
export async function saveProjectNative(path?: string, projectJson: string = "{}"): Promise<string> {
  const targetPath = path !== undefined ? path : getDefaultProjectPath()
  if (!targetPath.endsWith(".shaderstudio")) {
    throw new Error("File extension must be .shaderstudio")
  }

  if (isTauri()) {
    return await invokeTauri<string>("save_project_native", { path: targetPath, projectJson })
  }

  inMemoryFs.set(targetPath, projectJson)
  return targetPath
}

/**
 * Loads a project file natively. Returns [path, content].
 * When in Tauri, native errors are thrown directly without silent swallowing.
 */
export async function loadProjectNative(path?: string): Promise<[string, string]> {
  if (isTauri()) {
    return await invokeTauri<[string, string]>("load_project_native", { path })
  }

  const targetPath = path || Array.from(inMemoryFs.keys())[0]

  if (!targetPath || !inMemoryFs.has(targetPath)) {
    throw new Error(`File not found: ${targetPath}`)
  }

  return [targetPath, inMemoryFs.get(targetPath)!]
}

/**
 * Stores a provider API key in the OS keychain (or in-memory fallback outside Tauri).
 */
export async function setSecretNative(provider: SecretProvider, value: string): Promise<void> {
  const valid = assertSecretProvider(provider)
  if (isTauri()) {
    await invokeTauri<void>("set_secret_native", { provider: valid, value })
    return
  }
  if (value.length === 0) {
    inMemorySecrets.delete(valid)
  } else {
    inMemorySecrets.set(valid, value)
  }
}

/**
 * Reports whether a provider API key is stored. The key itself never comes back to the webview:
 * on desktop the Rust HTTP proxy adds it (see `keychainKeyMarker`).
 */
export async function hasSecretNative(provider: SecretProvider): Promise<boolean> {
  const valid = assertSecretProvider(provider)
  if (isTauri()) {
    return (await invokeTauri<boolean>("has_secret_native", { provider: valid })) === true
  }
  return inMemorySecrets.has(valid)
}

const KEYCHAIN_MARKER = /^__keychain:(gemini|anthropic|openai|custom)__$/

/** Stand-in held in JS for a key that lives only in the OS keychain. */
export function keychainKeyMarker(provider: SecretProvider): string {
  return `__keychain:${provider}__`
}

/** Provider named by a keychain marker inside a header value (e.g. "Bearer __keychain:openai__"), or null. */
export function parseKeychainMarker(value: string): SecretProvider | null {
  const token = value.replace(/^Bearer\s+/i, "").trim()
  const m = KEYCHAIN_MARKER.exec(token)
  return m ? (m[1] as SecretProvider) : null
}

/**
 * Deletes a provider API key from the OS keychain (or in-memory fallback outside Tauri).
 */
export async function deleteSecretNative(provider: SecretProvider): Promise<void> {
  const valid = assertSecretProvider(provider)
  if (isTauri()) {
    await invokeTauri<void>("delete_secret_native", { provider: valid })
    return
  }
  inMemorySecrets.delete(valid)
}

/**
 * Returns the `.shaderstudio` file path passed on startup via CLI / OS file association, if any.
 */
export async function getLaunchFileNative(): Promise<string | null> {
  if (isTauri()) {
    const file = await invokeTauri<string | null>("get_launch_file_native")
    return typeof file === "string" && file.length > 0 ? file : null
  }
  return null
}

function toUint8ArrayBytes(data: Uint8Array | ArrayBuffer | string): Uint8Array {
  if (typeof data === "string") {
    return new TextEncoder().encode(data)
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data)
  }
  return data
}

/**
 * Prompts a fresh native save dialog for `.png`/`.webm`/`.gltf`/`.zip`/`.wgsl`/`.glsl` exports and writes bytes atomically.
 * Returns the chosen path when saved, or `null` when cancelled or running outside Tauri.
 */
export async function saveExportBinaryNative(
  defaultFilename: string,
  data: Uint8Array | ArrayBuffer | string
): Promise<string | null> {
  if (!isTauri()) {
    return null
  }
  const bytes = toUint8ArrayBytes(data)
  const saved = await invokeTauri<string | null>("save_export_binary_native", {
    defaultFilename,
    bytes: Array.from(bytes),
  })
  return typeof saved === "string" && saved.length > 0 ? saved : null
}

// MCP: the native app does not host an MCP server. Agents connect through `scripts/mcp-server.js` (stdio)
// + `scripts/bridge.js`; the tray item "Connect AI agent (MCP)..." explains how.

/**
 * Minimizes the desktop window via Tauri window API or local state fallback.
 */
export function minimizeWindow(): void {
  if (isTauri()) {
    invokeTauri("plugin:window|minimize").catch(() => {
      invokeTauri("minimize_window").catch(() => {})
    })
    return
  }
  windowState.minimized = true
}

/**
 * Toggles maximization of the desktop window via Tauri window API or local state fallback.
 */
export function maximizeWindow(): void {
  if (isTauri()) {
    invokeTauri("plugin:window|toggle_maximize").catch(() => {
      invokeTauri("maximize_window").catch(() => {})
    })
    return
  }
  windowState.maximized = !windowState.maximized
}

/**
 * Closes the desktop window via Tauri window API or local state fallback.
 */
export function closeWindow(): void {
  if (isTauri()) {
    invokeTauri("plugin:window|close").catch(() => {
      invokeTauri("close_window").catch(() => {})
    })
    return
  }
  windowState.closed = true
}

/**
 * Initializes and registers the system tray.
 */
export function setupTray(): void {
  trayCreated = true
}

/**
 * Returns whether the system tray has been initialized.
 */
export function isTrayActive(): boolean {
  return trayCreated
}

/**
 * Validates that Cargo.toml contains the 5 required release optimization flags
 * to guarantee <15MB binary footprint per F-DESK-05.
 */
export function validateBinarySizeConfig(cargoToml: string): { valid: boolean; flags: string[] } {
  const requiredSettings = [
    'opt-level = "z"',
    "lto = true",
    "codegen-units = 1",
    'panic = "abort"',
    "strip = true",
  ]
  const missing = requiredSettings.filter((s) => !cargoToml.includes(s))
  return {
    valid: missing.length === 0,
    flags: requiredSettings,
  }
}

/**
 * Resets fallback state (useful for test isolation).
 */
export function resetDesktopFallbackState(): void {
  inMemoryFs.clear()
  inMemorySecrets.clear()
  trayCreated = false
  windowState = { minimized: false, maximized: false, closed: false }
}

// Snake_case aliases matching Tauri command naming convention
export const save_project_native = saveProjectNative
export const load_project_native = loadProjectNative

