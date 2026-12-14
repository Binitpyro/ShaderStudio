import { create } from "zustand"
import { persist } from "zustand/middleware"
import {
  deleteSecretNative,
  hasSecretNative,
  isTauri,
  keychainKeyMarker,
  parseKeychainMarker,
  setSecretNative,
  type SecretProvider,
} from "@/desktop/tauriBridge"
import type { AIProvider, AISettings } from "./types"

export const PROVIDER_MODEL_SUGGESTIONS: Record<AIProvider, readonly string[]> = {
  gemini: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
  anthropic: ["claude-3-7-sonnet-20250219", "claude-sonnet-4-20250514", "claude-3-5-haiku-20241022"],
  openai: ["gpt-4o", "gpt-4.1", "o3-mini", "gpt-5"],
  ollama: ["qwen2.5-coder:7b", "qwen2.5-coder:14b", "llama3.2-vision:11b", "deepseek-coder:6.7b"],
  lmstudio: ["local-model", "qwen2.5-coder-7b-instruct", "deepseek-coder-v2-lite-instruct"],
  custom: ["default", "anthropic/claude-3.5-sonnet", "llama-3.3-70b-versatile", "openai/gpt-4o"],
}

const KEYCHAIN_PROVIDERS: readonly SecretProvider[] = ["gemini", "anthropic", "openai", "custom"]

let hydrationEpoch = 0
const dirtyProviders = new Set<SecretProvider>()
let pendingKeychainMigrations: Array<[SecretProvider, string]> = []

/**
 * Under Tauri, marks which providers have a key in the OS keychain. The store holds only a marker
 * (`keychainKeyMarker`), never the key: the Rust HTTP proxy adds it to requests.
 * Never persists secrets back into `localStorage`.
 */
export async function hydrateAISecretsFromKeychain(): Promise<void> {
  if (!isTauri()) return
  const epoch = ++hydrationEpoch
  dirtyProviders.clear()

  if (pendingKeychainMigrations.length > 0) {
    const toMigrate = pendingKeychainMigrations
    pendingKeychainMigrations = []
    await Promise.all(
      toMigrate.map(([provider, value]) => setSecretNative(provider, value).catch(() => {}))
    )
  }

  const entries = await Promise.all(
    KEYCHAIN_PROVIDERS.map(async (provider) => {
      try {
        const stored = await hasSecretNative(provider)
        return [provider, stored ? keychainKeyMarker(provider) : null] as const
      } catch {
        return [provider, null] as const
      }
    })
  )

  if (epoch !== hydrationEpoch) return

  useAISettingsStore.setState((state) => {
    let changed = false
    const nextKeys = { ...state.apiKeys }
    for (const [provider, value] of entries) {
      if (dirtyProviders.has(provider)) continue
      if (typeof value === "string" && value.length > 0 && nextKeys[provider] !== value) {
        nextKeys[provider] = value
        changed = true
      }
    }
    return changed ? { apiKeys: nextKeys } : {}
  })
}

interface AISettingsState extends AISettings {
  /** One-time, in-memory only: legacy plaintext keys were found in storage and dropped. */
  keysMigrationNotice: boolean
  dismissKeysMigrationNotice: () => void
  setActiveProvider: (provider: AIProvider) => void
  setApiKey: (provider: keyof AISettings["apiKeys"], key: string) => void
  setEndpoint: (provider: keyof AISettings["endpoints"], endpoint: string) => void
  setModel: (provider: keyof AISettings["models"], model: string) => void
  setMaxAutoFixRetries: (retries: number) => void
  setVisualCritique: (enabled: boolean) => void
  setRememberKeys: (remember: boolean) => void
  setSystemPromptPreset: (preset: string | undefined) => void
  resetToDefaults: () => void
}

const DEFAULT_SETTINGS: AISettings = {
  activeProvider: "gemini",
  apiKeys: {
    gemini: "",
    anthropic: "",
    openai: "",
    custom: "",
  },
  endpoints: {
    ollama: "http://localhost:11434",
    lmstudio: "http://localhost:1234",
    custom: "http://localhost:8080/v1",
  },
  models: {
    gemini: "gemini-2.5-flash",
    anthropic: "claude-3-7-sonnet-20250219",
    openai: "gpt-4o",
    ollama: "qwen2.5-coder:7b",
    lmstudio: "local-model",
    custom: "default",
  },
  maxAutoFixRetries: 3,
  visualCritique: true,
  rememberKeys: false,
}

export const useAISettingsStore = create<AISettingsState>()(
  persist(
    (set) => ({
      ...DEFAULT_SETTINGS,
      keysMigrationNotice: false,
      dismissKeysMigrationNotice: () => set({ keysMigrationNotice: false }),

      setActiveProvider: (provider) => set({ activeProvider: provider }),

      setApiKey: (provider, key) => {
        if (parseKeychainMarker(key)) return // a marker is not a key; never write it to the keychain
        dirtyProviders.add(provider)
        set((state) => ({
          apiKeys: { ...state.apiKeys, [provider]: key },
        }))
        if (isTauri()) {
          const op = key.length > 0 ? setSecretNative(provider, key) : deleteSecretNative(provider)
          void op.catch(() => {})
        }
      },

      setEndpoint: (provider, endpoint) =>
        set((state) => ({
          endpoints: { ...state.endpoints, [provider]: endpoint },
        })),

      setModel: (provider, model) =>
        set((state) => ({
          models: { ...state.models, [provider]: model },
        })),

      setMaxAutoFixRetries: (retries) => set({ maxAutoFixRetries: Math.max(0, Math.min(5, retries)) }),

      setVisualCritique: (enabled) => set({ visualCritique: enabled }),

      setRememberKeys: (remember) => {
        set({ rememberKeys: remember })
        if (isTauri() && !remember) {
          for (const provider of KEYCHAIN_PROVIDERS) {
            dirtyProviders.add(provider)
            void deleteSecretNative(provider).catch(() => {})
          }
        }
      },

      setSystemPromptPreset: (preset) => set({ systemPromptPreset: preset }),

      resetToDefaults: () => {
        hydrationEpoch++
        dirtyProviders.clear()
        pendingKeychainMigrations = []
        set(DEFAULT_SETTINGS)
      },
    }),
    {
      name: "shader-studio-ai-settings",
      // In Tauri desktop builds, API keys NEVER touch localStorage (they live in the OS keychain).
      // In browser builds, API keys only touch localStorage when opted in ("Remember keys on this device").
      partialize: (s) => {
        const { apiKeys, keysMigrationNotice: _notice, dismissKeysMigrationNotice: _dismiss, ...rest } = s
        if (isTauri()) {
          return rest
        }
        return s.rememberKeys ? { ...rest, apiKeys } : rest
      },
      // Drop legacy plaintext keys and migrate opted-in Tauri keys to the OS keychain.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AISettingsState>
        const { apiKeys, models, endpoints, ...rest } = p
        const hadLegacyKeys = !p.rememberKeys && !!apiKeys && Object.values(apiKeys).some((k) => typeof k === "string" && k !== "")

        if (isTauri() && p.rememberKeys && apiKeys) {
          const migrations: Array<[SecretProvider, string]> = []
          for (const provider of KEYCHAIN_PROVIDERS) {
            const val = apiKeys[provider]
            if (typeof val === "string" && val.length > 0) {
              migrations.push([provider, val])
            }
          }
          pendingKeychainMigrations = migrations
        } else {
          pendingKeychainMigrations = []
        }

        return {
          ...current,
          ...rest,
          models: { ...current.models, ...(models ?? {}) },
          endpoints: { ...current.endpoints, ...(endpoints ?? {}) },
          keysMigrationNotice: hadLegacyKeys,
          ...(p.rememberKeys && apiKeys ? { apiKeys: { ...current.apiKeys, ...apiKeys } } : {}),
        }
      },
      onRehydrateStorage: () => () => {
        if (typeof localStorage !== "undefined") queueMicrotask(() => useAISettingsStore.setState({}))
        if (isTauri()) {
          void hydrateAISecretsFromKeychain()
        }
      },
    }
  )
)
