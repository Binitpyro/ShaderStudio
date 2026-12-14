---
name: ci-local
description: Run the CI "quality" job locally in the same order as .github/workflows/ci.yml before pushing
disable-model-invocation: true
---

This mirrors the `quality` job in `.github/workflows/ci.yml`. Run each step in order. On a failure, stop and report the step and its output. Run long steps in the background.

1. `npm run typecheck`
2. `npm test`
3. `cargo test --manifest-path crates/shaderstudio_wasm/Cargo.toml` (with `RUST_MIN_STACK=67108864`)
4. `cargo test --manifest-path src-tauri/Cargo.toml` (same environment variable)
5. `npm run build`
6. Bundle budget: the total size of `dist/` must be under 15 MB (15728640 bytes). In PowerShell: `(Get-ChildItem dist -Recurse -File | Measure-Object Length -Sum).Sum`

Not covered: the `tauri-build` matrix (Windows, Linux and macOS desktop builds). Say so in the report. If `.github/workflows/ci.yml` has changed since this skill was written, follow the workflow, not this list.
