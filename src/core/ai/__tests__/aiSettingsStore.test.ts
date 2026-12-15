// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { hydrateAISecretsFromKeychain, useAISettingsStore } from "../aiSettingsStore"

const STORAGE_KEY = "shader-studio-ai-settings"

describe("AI Settings Store", () => {
  const g = globalThis as any
  let originalWindow: any

  beforeEach(() => {
    originalWindow = g.window
    useAISettingsStore.getState().resetToDefaults()
    if (typeof localStorage !== "undefined") {
      localStorage.clear()
    }
  })

  afterEach(() => {
    useAISettingsStore.getState().resetToDefaults()
    if (typeof localStorage !== "undefined") {
      localStorage.clear()
    }
    g.window = originalWindow
    vi.restoreAllMocks()
  })

  it("initializes with default providers and endpoints", () => {
    const state = useAISettingsStore.getState()
    expect(state.endpoints.ollama).toBe("http://localhost:11434")
    expect(state.endpoints.lmstudio).toBe("http://localhost:1234")
    expect(state.models.ollama).toBe("qwen2.5-coder:7b")
    expect(state.models.lmstudio).toBe("local-model")
  })

  it("updates provider and local endpoints", () => {
    const store = useAISettingsStore.getState()
    store.setActiveProvider("ollama")
    store.setEndpoint("ollama", "http://192.168.1.100:11434")
    store.setModel("ollama", "deepseek-coder:6.7b")

    const updated = useAISettingsStore.getState()
    expect(updated.activeProvider).toBe("ollama")
    expect(updated.endpoints.ollama).toBe("http://192.168.1.100:11434")
    expect(updated.models.ollama).toBe("deepseek-coder:6.7b")
  })

  it("clamps auto-fix retries within valid bounds", () => {
    const store = useAISettingsStore.getState()
    store.setMaxAutoFixRetries(10)
    expect(useAISettingsStore.getState().maxAutoFixRetries).toBe(5)

    store.setMaxAutoFixRetries(-2)
    expect(useAISettingsStore.getState().maxAutoFixRetries).toBe(0)
  })

  it("stores and hydrates API keys via OS keychain in Tauri and never persists them to localStorage", async () => {
    const keychain = new Map<string, string>([["anthropic", "sk-ant-from-keychain"]])
    const invoke = vi.fn(async (cmd: string, args: any) => {
      if (cmd === "set_secret_native") {
        if (args.value) keychain.set(args.provider, args.value)
        else keychain.delete(args.provider)
        return undefined
      }
      if (cmd === "has_secret_native") {
        return keychain.has(args.provider)
      }
      if (cmd === "delete_secret_native") {
        keychain.delete(args.provider)
        return undefined
      }
      return null
    })
    g.window = { __TAURI_INTERNALS__: { invoke } }

    const store = useAISettingsStore.getState()
    store.setRememberKeys(true)
    store.setApiKey("gemini", "AIza-desktop-secret")
    await new Promise((r) => setTimeout(r, 10))

    expect(invoke).toHaveBeenCalledWith("set_secret_native", {
      provider: "gemini",
      value: "AIza-desktop-secret",
    })
    expect(keychain.get("gemini")).toBe("AIza-desktop-secret")
    const raw = localStorage.getItem(STORAGE_KEY) ?? ""
    expect(raw).not.toContain("AIza-desktop-secret")
    expect(JSON.parse(raw).state?.apiKeys).toBeUndefined()

    await hydrateAISecretsFromKeychain()
    // Only a marker reaches JS; the Rust proxy adds the real key to requests.
    expect(useAISettingsStore.getState().apiKeys.anthropic).toBe("__keychain:anthropic__")
    expect(JSON.stringify(useAISettingsStore.getState())).not.toContain("sk-ant-from-keychain")
    expect(invoke).not.toHaveBeenCalledWith("get_secret_native", expect.anything())

    store.setApiKey("gemini", "")
    await new Promise((r) => setTimeout(r, 10))
    expect(invoke).toHaveBeenCalledWith("delete_secret_native", { provider: "gemini" })
    expect(keychain.has("gemini")).toBe(false)

    store.setRememberKeys(false)
    await new Promise((r) => setTimeout(r, 10))
    expect(keychain.has("anthropic")).toBe(false)
  })
})
