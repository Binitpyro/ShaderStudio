import type { Node, Edge } from "@xyflow/react"
import type { RenderSettings } from "@/adapters/types"
import type { BackendType, EditorTab, EnvironmentSettings, UniformValue } from "@/stores/projectStore"
import type { GraphNodeData } from "@/core/graphCompiler"

export type AIProvider = "gemini" | "anthropic" | "openai" | "ollama" | "lmstudio" | "custom"

export interface AISettings {
  activeProvider: AIProvider
  apiKeys: {
    gemini?: string
    anthropic?: string
    openai?: string
    custom?: string
  }
  endpoints: {
    ollama: string
    lmstudio: string
    custom: string
  }
  models: {
    gemini: string
    anthropic: string
    openai: string
    ollama: string
    lmstudio: string
    custom: string
  }
  maxAutoFixRetries: number
  visualCritique: boolean
  /** Persist API keys to localStorage on this device. Off by default: keys then live in memory only. */
  rememberKeys: boolean
  systemPromptPreset?: string
}

export interface AIToolPropertySchema {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object"
  description?: string
  enum?: string[]
  items?: AIToolPropertySchema
  properties?: Record<string, AIToolPropertySchema>
  required?: string[]
  default?: unknown
  additionalProperties?: boolean | AIToolPropertySchema
}

export type AIToolCategory = "read" | "reversible_write" | "destructive"

export interface AIToolDefinition {
  name: string
  description: string
  category: AIToolCategory
  parameters: {
    type: "object"
    properties: Record<string, AIToolPropertySchema>
    required?: string[]
    additionalProperties?: boolean
  }
}

export interface AIToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  providerMeta?: Record<string, unknown>
}

export interface AIToolExecutionResult {
  toolCallId: string
  name: string
  status: "success" | "error" | "denied" | "reverted"
  summary: string
  data?: unknown
  error?: string
  screenshotBase64?: string | null
  checkpointId?: string
  durationMs?: number
}

export interface ModelCapabilities {
  supportsTools: boolean
  supportsVision: boolean
  supportsReasoningEffort?: boolean
  disallowsTemperature?: boolean
  contextWindowHint: number
}

export interface WorkspaceCheckpoint {
  id: string
  createdAt: number
  label: string
  activeBackend: BackendType
  activeEditorTab: EditorTab
  shaderSource: string
  wgslSource?: string
  glslSource?: string
  vertexShaderSource: string
  computeShaderSource: string
  uniformValues: Record<string, UniformValue>
  graphNodes: Node<GraphNodeData>[]
  graphEdges: Edge[]
  environmentSettings: EnvironmentSettings
  renderSettings: RenderSettings
}

export interface PendingToolApproval {
  id: string
  toolCall: AIToolCall
  reason: string
  affectedTargets: string[]
}

export interface AIConversationTurn {
  id: string
  role: "user" | "assistant"
  content: string
  timestamp: number
  imageBase64?: string | null
  toolCalls?: AIToolCall[]
  toolResults?: AIToolExecutionResult[]
  checkpointId?: string
  status?: "pending" | "running" | "streaming" | "complete" | "success" | "error" | "aborted" | "pending_approval"
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool"
  content: string
  imageBase64?: string | null
  toolCalls?: AIToolCall[]
  toolCallId?: string
  toolName?: string
  providerMeta?: Record<string, unknown>
}

export interface IterationStep {
  stepNumber: number
  type: "generate" | "compile_check" | "auto_fix" | "visual_critique" | "complete"
  status: "pending" | "running" | "success" | "warning" | "error"
  description: string
  codeSnippet?: string
  screenshotBase64?: string | null
  errorMessages?: string[]
  critiqueNotes?: string
  durationMs?: number
}

export interface ActivityLogEntry {
  id: string
  timestamp: number
  type: "system" | "prompt" | "llm_stream" | "response" | "compile" | "autofix" | "critique" | "error" | "info"
  title: string
  details?: string
  codeSnippet?: string
  screenshotBase64?: string | null
  errorMessages?: string[]
  durationMs?: number
}

export interface GenerationSession {
  id: string
  userPrompt: string
  backend: "webgpu" | "webgl2" | "threejs"
  provider: AIProvider
  model: string
  startedAt: number
  completedAt?: number
  finalShaderCode?: string
  finalScreenshotBase64?: string | null
  steps: IterationStep[]
  transcript: ActivityLogEntry[]
  streamingContent?: string
  status: "idle" | "running" | "success" | "error"
  errorMessage?: string
  turns?: AIConversationTurn[]
  checkpoints?: WorkspaceCheckpoint[]
  pendingApproval?: PendingToolApproval | null
  aborted?: boolean
  toolResults?: AIToolExecutionResult[]
}
