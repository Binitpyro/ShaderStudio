import { useProjectStore, compileQueue } from "@/stores/projectStore"
import { useRenderSettingsStore } from "@/stores/renderSettingsStore"
import { getActiveAdapter, resetCachedAdapterUniforms } from "@/adapters/activeAdapter"
import { renderCoordinator } from "@/core/renderCoordinator"
import type { WorkspaceCheckpoint } from "../types"

const MAX_CHECKPOINTS = 30

interface ExtraSnapshotState {
  wgslSource: string
  glslSource: string
  activeShaderPath: string | null
  hasUnsavedChanges: boolean
  graphUniforms: ReturnType<typeof useProjectStore.getState>["graphUniforms"]
  audioBindings: ReturnType<typeof useProjectStore.getState>["audioBindings"]
  renderQueue: ReturnType<typeof useProjectStore.getState>["renderQueue"]
  lastCompileError: string | null
}

function deepClone<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value)
    } catch {
      /* fallback below */
    }
  }
  return JSON.parse(JSON.stringify(value)) as T
}

class CheckpointManager {
  private checkpoints: WorkspaceCheckpoint[] = []
  private extras = new Map<string, ExtraSnapshotState>()
  private aiEditLockDepth = 0

  public isAiEditLocked(): boolean {
    return this.aiEditLockDepth > 0
  }

  public async withAiEditLock<T>(fn: () => Promise<T> | T): Promise<T> {
    this.aiEditLockDepth++
    try {
      return await fn()
    } finally {
      this.aiEditLockDepth = Math.max(0, this.aiEditLockDepth - 1)
    }
  }

  public capture(label: string): WorkspaceCheckpoint {
    const project = useProjectStore.getState()
    const render = useRenderSettingsStore.getState()
    const id = "cp_" + crypto.randomUUID()

    const checkpoint: WorkspaceCheckpoint = {
      id,
      createdAt: Date.now(),
      label,
      activeBackend: project.activeBackend,
      activeEditorTab: project.activeEditorTab,
      shaderSource: project.shaderSource,
      wgslSource: project.wgslSource,
      glslSource: project.glslSource,
      vertexShaderSource: project.vertexShaderSource,
      computeShaderSource: project.computeShaderSource,
      uniformValues: deepClone(project.uniformValues),
      graphNodes: deepClone(project._graphNodes),
      graphEdges: deepClone(project._graphEdges),
      environmentSettings: deepClone(project.environmentSettings),
      renderSettings: deepClone(render.settings),
    }

    this.extras.set(id, {
      wgslSource: project.wgslSource,
      glslSource: project.glslSource,
      activeShaderPath: project.activeShaderPath,
      hasUnsavedChanges: project.hasUnsavedChanges,
      graphUniforms: deepClone(project.graphUniforms),
      audioBindings: deepClone(project.audioBindings),
      renderQueue: project.renderQueue ? deepClone(project.renderQueue) : null,
      lastCompileError: project.lastCompileError,
    })

    this.checkpoints.push(checkpoint)
    while (this.checkpoints.length > MAX_CHECKPOINTS) {
      const evicted = this.checkpoints.shift()
      if (evicted) this.extras.delete(evicted.id)
    }

    return checkpoint
  }

  public list(): WorkspaceCheckpoint[] {
    return [...this.checkpoints]
  }

  public get(id: string): WorkspaceCheckpoint | undefined {
    return this.checkpoints.find((c) => c.id === id)
  }

  public clear(): void {
    this.checkpoints = []
    this.extras.clear()
  }

  public revert(id: string): WorkspaceCheckpoint | null {
    const idx = this.checkpoints.findIndex((c) => c.id === id)
    if (idx === -1) return null

    const cp = this.checkpoints[idx]
    const extra = this.extras.get(id)

    const current = useProjectStore.getState()
    const wgslSource =
      cp.wgslSource ??
      extra?.wgslSource ??
      (cp.activeBackend === "webgpu" ? cp.shaderSource : current.wgslSource)
    const glslSource =
      cp.glslSource ??
      extra?.glslSource ??
      (cp.activeBackend !== "webgpu" ? cp.shaderSource : current.glslSource)
    const derivedShaderSource =
      cp.activeBackend === "webgpu" ? wgslSource : glslSource

    const restoredNodes = deepClone(cp.graphNodes)
    const restoredEdges = deepClone(cp.graphEdges)
    const restoredUniforms = deepClone(cp.uniformValues)
    const restoredEnv = deepClone(cp.environmentSettings)
    const restoredRender = deepClone(cp.renderSettings)
    const restoredQueue =
      extra?.renderQueue !== undefined
        ? deepClone(extra.renderQueue)
        : compileQueue(restoredNodes, restoredEdges)

    resetCachedAdapterUniforms()

    useProjectStore.setState((state) => ({
      activeBackend: cp.activeBackend,
      activeEditorTab: cp.activeEditorTab,
      wgslSource,
      glslSource,
      shaderSource: derivedShaderSource,
      vertexShaderSource: cp.vertexShaderSource,
      computeShaderSource: cp.computeShaderSource,
      uniformValues: restoredUniforms,
      _graphNodes: restoredNodes,
      _graphEdges: restoredEdges,
      renderQueue: restoredQueue,
      environmentSettings: restoredEnv,
      ...(extra
        ? {
            activeShaderPath: extra.activeShaderPath,
            hasUnsavedChanges: extra.hasUnsavedChanges,
            graphUniforms: deepClone(extra.graphUniforms),
            audioBindings: deepClone(extra.audioBindings),
            lastCompileError: extra.lastCompileError,
          }
        : {
            lastCompileError: null,
          }),
      recompileTrigger: state.recompileTrigger + 1,
    }))

    useRenderSettingsStore.setState({ settings: restoredRender })

    const adapter = getActiveAdapter()
    if (adapter && adapter.backendType === cp.activeBackend) {
      adapter.setRenderQueue(restoredQueue)
      adapter.updateEnvironment?.(restoredEnv)
      adapter.applyRenderSettings?.(restoredRender)
      for (const [name, val] of Object.entries(restoredUniforms)) {
        adapter.updateUniform(name, val)
      }
      if ((adapter as unknown as { initialized?: boolean }).initialized !== false) {
        adapter.recompileShader(derivedShaderSource)
      }
    }

    renderCoordinator.requestRender()
    return cp
  }
}

export const checkpointManager = new CheckpointManager()

export function isAiEditLocked(): boolean {
  return checkpointManager.isAiEditLocked()
}

export function withAiEditLock<T>(fn: () => Promise<T> | T): Promise<T> {
  return checkpointManager.withAiEditLock(fn)
}
