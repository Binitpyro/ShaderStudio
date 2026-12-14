import { describe, it, expect } from "vitest"
import { shouldShowWelcome, WELCOME_SEEN_KEY } from "@/components/WelcomeScreen"

const storage = (seen: boolean) => ({ getItem: (k: string) => (seen && k === WELCOME_SEEN_KEY ? "1" : null) })

describe("shouldShowWelcome", () => {
  it("shows on first launch only", () => {
    expect(shouldShowWelcome(storage(false), "")).toBe(true)
    expect(shouldShowWelcome(storage(true), "")).toBe(false)
  })

  it("never covers a shared project", () => {
    expect(shouldShowWelcome(storage(false), "#s=abc")).toBe(false)
  })

  it("stays hidden when storage is unavailable", () => {
    expect(shouldShowWelcome({ getItem: () => { throw new Error("denied") } }, "")).toBe(false)
  })
})
