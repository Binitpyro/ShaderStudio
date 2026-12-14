---
name: shader-parity
description: Verify a transpiler/exporter change in crates/shaderstudio_wasm across Godot, Unity HLSL, Shadertoy and WGSL targets, end to end through the rebuilt WASM
disable-model-invocation: true
---

Run these steps in order. At the first failure, stop and report it with its output.

1. Rust: `cargo test --manifest-path crates/shaderstudio_wasm/Cargo.toml`. This covers `tests/parity_challenge.rs` and `tests/adversarial_mesh.rs`. If it overflows the stack, set `RUST_MIN_STACK=67108864` the way CI does.
2. Rebuild the WASM that the app and Vitest load: `npm run build:all` (wasm-pack into `src/wasm/pkg`). If you skip this, you're testing the old transpiler.
3. Test the JS side through the new WASM:
   `npx vitest run tests/regression/wasm-engine.test.ts tests/regression/export-transpilers.test.ts tests/regression/exporters-golden.test.ts tests/regression/exporters-coverage.test.ts tests/regression/exporters-wgsl-naga.test.ts`
   If only goldens fail and the change was intentional, hand off to `/update-goldens` instead of editing fixtures.
4. Live check, only if the app is running (`get_bridge_status` on the `shader-studio` MCP succeeds): load a template with `list_templates` / `load_template`, call `transpile_shader` for each target, and use `capture_viewport` before and after to confirm the preview still renders. If the bridge is down, say this step was skipped.
5. Report what passed and what was skipped, and for each target any output difference worth a human look.
