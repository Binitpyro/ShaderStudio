import type { AIToolExecutionResult } from "@/core/ai/types"

export interface BridgeFileMessage {
  type: "file"
  path: string
  content: string
}

export interface BridgeListMessage {
  type: "list"
  files: string[]
}

export interface AgentExecuteMessage {
  type: "agent:execute"
  id: string
  source: string
  backend?: "webgpu" | "webgl2" | "threejs"
  uniforms?: Record<string, any>
  captureSnapshot?: boolean
  snapshotOptions?: { width?: number; height?: number }
  dryRun?: boolean
}

export interface AgentCaptureMessage {
  type: "agent:capture"
  id: string
  snapshotOptions?: { width?: number; height?: number }
}

export interface AgentDiagnosticsMessage {
  type: "agent:diagnostics"
  id: string
}

/** First message from the bridge when the client sent ?nonce=: HMAC-SHA256(token, nonce) in hex. */
export interface BridgeHelloMessage {
  type: "hello"
  proof: string
}

/**
 * Sent by the client after it verified the hello proof. The token travels only in this message, never in the WebSocket
 * URL; the server drops (4401) any other first message and any socket that has not authenticated within 5 s.
 */
export interface BridgeAuthMessage {
  type: "auth"
  token: string
}

const isRecord = (msg: unknown): msg is Record<string, unknown> =>
  typeof msg === "object" && msg !== null && !Array.isArray(msg)

const isValidSnapshotOptions = (opts: unknown): boolean => {
  if (opts === undefined) return true
  if (!isRecord(opts)) return false
  if (opts.width !== undefined && (typeof opts.width !== "number" || !Number.isFinite(opts.width))) return false
  if (opts.height !== undefined && (typeof opts.height !== "number" || !Number.isFinite(opts.height))) return false
  return true
}

export function isBridgeHelloMessage(msg: unknown): msg is BridgeHelloMessage {
  return isRecord(msg) && msg.type === "hello" && typeof msg.proof === "string"
}

/** HMAC-SHA256(token, nonce) as hex via WebCrypto. Mirrors computeHandshakeProof in scripts/bridge.js. */
export async function computeBridgeProof(token: string, nonce: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey("raw", enc.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(nonce)))
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("")
}

export async function verifyBridgeProof(token: string, nonce: string, proof: string): Promise<boolean> {
  const expected = await computeBridgeProof(token, nonce)
  if (proof.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ proof.charCodeAt(i)
  return diff === 0
}

export interface DiagnosticError {
  line: number | null
  column: number | null
  message: string
}

export interface AgentFeedbackMessage {
  type: "agent:feedback"
  id: string
  /** "unverified": the adapter never reported a compile result in time, so neither success nor failure is known. */
  status: "success" | "error" | "unverified"
  backend: string
  errors: DiagnosticError[]
  screenshotBase64?: string | null
  perf?: { fps: number; frameTimeMs: number }
  activeUniforms?: string[]
  executionTimeMs?: number
}

export interface AgentToolRequestMessage {
  type: "agent:tool_request"
  id: string
  name: string
  arguments?: Record<string, unknown>
}

export interface AgentToolResultMessage {
  type: "agent:tool_result"
  id: string
  result: AIToolExecutionResult
}

export type BridgeMessage =
  | BridgeHelloMessage
  | BridgeAuthMessage
  | BridgeFileMessage
  | BridgeListMessage
  | AgentExecuteMessage
  | AgentCaptureMessage
  | AgentDiagnosticsMessage
  | AgentFeedbackMessage
  | AgentToolRequestMessage
  | AgentToolResultMessage

export function isBridgeFileMessage(msg: unknown): msg is BridgeFileMessage {
  return (
    isRecord(msg) &&
    msg.type === "file" &&
    typeof msg.path === "string" &&
    typeof msg.content === "string"
  )
}

export function isBridgeListMessage(msg: unknown): msg is BridgeListMessage {
  return (
    isRecord(msg) &&
    msg.type === "list" &&
    Array.isArray(msg.files) &&
    msg.files.every((f) => typeof f === "string")
  )
}

export function isAgentExecuteMessage(msg: unknown): msg is AgentExecuteMessage {
  if (!isRecord(msg) || msg.type !== "agent:execute") return false
  if (typeof msg.id !== "string" || typeof msg.source !== "string") return false
  if (
    msg.backend !== undefined &&
    msg.backend !== "webgpu" &&
    msg.backend !== "webgl2" &&
    msg.backend !== "threejs"
  ) {
    return false
  }
  if (msg.uniforms !== undefined && !isRecord(msg.uniforms)) return false
  if (msg.captureSnapshot !== undefined && typeof msg.captureSnapshot !== "boolean") return false
  if (msg.dryRun !== undefined && typeof msg.dryRun !== "boolean") return false
  if (!isValidSnapshotOptions(msg.snapshotOptions)) return false
  return true
}

export function isAgentCaptureMessage(msg: unknown): msg is AgentCaptureMessage {
  return (
    isRecord(msg) &&
    msg.type === "agent:capture" &&
    typeof msg.id === "string" &&
    isValidSnapshotOptions(msg.snapshotOptions)
  )
}

export function isAgentDiagnosticsMessage(msg: unknown): msg is AgentDiagnosticsMessage {
  return (
    isRecord(msg) &&
    msg.type === "agent:diagnostics" &&
    typeof msg.id === "string"
  )
}

export function isAgentFeedbackMessage(msg: unknown): msg is AgentFeedbackMessage {
  return (
    isRecord(msg) &&
    msg.type === "agent:feedback" &&
    typeof msg.id === "string" &&
    (msg.status === "success" || msg.status === "error" || msg.status === "unverified") &&
    (msg.backend === undefined || typeof msg.backend === "string") &&
    (msg.errors === undefined || Array.isArray(msg.errors))
  )
}

export function isAgentToolRequestMessage(msg: unknown): msg is AgentToolRequestMessage {
  return (
    isRecord(msg) &&
    msg.type === "agent:tool_request" &&
    typeof msg.id === "string" &&
    typeof msg.name === "string" &&
    (msg.arguments === undefined || isRecord(msg.arguments))
  )
}

export function isAgentToolResultMessage(msg: unknown): msg is AgentToolResultMessage {
  if (!isRecord(msg) || msg.type !== "agent:tool_result" || typeof msg.id !== "string") return false
  if (!isRecord(msg.result)) return false
  const r = msg.result
  return (
    typeof r.toolCallId === "string" &&
    typeof r.name === "string" &&
    (r.status === "success" || r.status === "error" || r.status === "denied" || r.status === "reverted") &&
    typeof r.summary === "string"
  )
}
