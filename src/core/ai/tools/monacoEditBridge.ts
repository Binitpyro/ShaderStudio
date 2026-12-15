export type ShaderEditStage = "render" | "vertex" | "compute"

export interface MonacoEditorBridge {
  applyShaderEdit: (stage: ShaderEditStage, nextSource: string) => boolean
}

let activeBridge: MonacoEditorBridge | null = null

export function registerMonacoEditorBridge(bridge: MonacoEditorBridge | null): void {
  activeBridge = bridge
}

export function getMonacoEditorBridge(): MonacoEditorBridge | null {
  return activeBridge
}

export function applyMonacoShaderEdit(stage: ShaderEditStage, nextSource: string): boolean {
  if (!activeBridge) return false
  try {
    return activeBridge.applyShaderEdit(stage, nextSource)
  } catch {
    return false
  }
}
