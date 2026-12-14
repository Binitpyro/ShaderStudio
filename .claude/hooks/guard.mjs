#!/usr/bin/env node
// Claude Code / Codex hook. Exit 2 = message goes back to the agent.
//   block     (PreToolUse)  refuses edits to generated, lock and golden-fixture files
//   typecheck (PostToolUse) runs tsc or cargo check for the edited file's project
//   stale     (Stop)        flags Rust sources newer than the committed wasm-pack output
import { spawnSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"

const input = JSON.parse(readFileSync(0, "utf8") || "{}")
const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()
const mode = process.argv[2]

function fail(msg, out) {
  const lines = out.trim().split("\n")
  console.error(`${msg}\n${lines.slice(0, 40).join("\n")}${lines.length > 40 ? `\n…${lines.length - 40} more` : ""}`)
  process.exit(2)
}

if (mode === "stale") {
  if (input.stop_hook_active) process.exit(0) // already reminded once this stop; don't loop
  const wasm = join(root, "src/wasm/pkg/shaderstudio_wasm_bg.wasm")
  const crate = join(root, "crates/shaderstudio_wasm")
  if (!existsSync(wasm) || !existsSync(crate)) process.exit(0)
  // ponytail: mtime compare, so a git checkout touching .rs files also trips it; cheap and errs toward rebuilding
  const sources = readdirSync(join(crate, "src"), { recursive: true })
    .filter((f) => String(f).endsWith(".rs"))
    .map((f) => join(crate, "src", String(f)))
    .concat(join(crate, "Cargo.toml"))
  const newest = Math.max(...sources.map((f) => statSync(f).mtimeMs))
  if (newest > statSync(wasm).mtimeMs) {
    console.error(
      "crates/shaderstudio_wasm sources are newer than src/wasm/pkg (wasm-pack output). The app and Vitest still run the old transpiler. " +
        "Rebuild with `npm run build:all` (or `wasm-pack build crates/shaderstudio_wasm --target web --out-dir ../../src/wasm/pkg`) before reporting results, or say the WASM was not rebuilt.",
    )
    process.exit(2)
  }
  process.exit(0)
}

const file = input.tool_input?.file_path || input.tool_input?.notebook_path
if (!file) process.exit(0)
const rel = relative(root, resolve(root, file)).replaceAll("\\", "/")

if (mode === "block") {
  const generated = [/^src-tauri\/gen\//, /(^|\/)package-lock\.json$/, /(^|\/)Cargo\.lock$/, /^(dist|coverage|graphify-out)\//, /^src\/wasm\/pkg\//]
  if (generated.some((re) => re.test(rel))) {
    console.error(`${rel} is generated (npm/cargo/tauri/wasm-pack/build output). Change its source or rerun the tool instead of editing it.`)
    process.exit(2)
  }
  if (/^tests\/regression\/__golden__\//.test(rel)) {
    console.error(`${rel} is a golden fixture. Regenerate with UPDATE_GOLDEN=1 (see the update-goldens skill) and review the diff; don't hand-edit it.`)
    process.exit(2)
  }
  process.exit(0)
}

if (mode === "typecheck") {
  const project = /^src\/.*\.tsx?$/.test(rel) ? "tsconfig.app.json" : rel === "vite.config.ts" ? "tsconfig.node.json" : null
  if (project) {
    const tsc = resolve(root, "node_modules/typescript/bin/tsc")
    const r = spawnSync(process.execPath, [tsc, "-p", project, "--noEmit", "--pretty", "false"], { cwd: root, encoding: "utf8" })
    if (r.status !== 0) fail(`tsc -p ${project} failed after editing ${rel}:`, `${r.stdout}${r.stderr}`)
  }
  const manifest = !rel.endsWith(".rs") ? null
    : rel.startsWith("crates/shaderstudio_wasm/") ? "crates/shaderstudio_wasm/Cargo.toml"
    : rel.startsWith("src-tauri/") ? "src-tauri/Cargo.toml" : null
  if (manifest) {
    const r = spawnSync("cargo", ["check", "--manifest-path", manifest, "--all-targets", "--message-format", "short", "-q"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, RUST_MIN_STACK: process.env.RUST_MIN_STACK || "67108864" },
    })
    if (r.error) process.exit(0) // cargo not on PATH: skip rather than block every edit
    if (r.status !== 0) fail(`cargo check (${manifest}) failed after editing ${rel}:`, `${r.stdout}${r.stderr}`)
  }
}
