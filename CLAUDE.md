# ShaderStudio

Shader editor: React 19 + Vite + TypeScript, Three.js / WebGL2 / WebGPU backends, Rust WASM transpiler, Tauri 2 desktop shell.

## Orientation
- `graphify-out/GRAPH_REPORT.md` (and `graph.json`) is a knowledge graph of the repo. Read it before broad searches. It can be stale; check the date folder in `graphify-out/`.
- `.agents/` is old multi-agent orchestration output (gitignored). Ignore it.

## Generated files: don't hand-edit (the guard hook blocks these)
- `src/wasm/pkg/` is wasm-pack output from `crates/shaderstudio_wasm`, committed to git. After Rust changes, rebuild with `npm run build:all`. Until then the app and Vitest run the old transpiler.
- `src-tauri/gen/`, lock files, `dist/`, `coverage/`, `graphify-out/`.
- `tests/regression/__golden__/` changes only through `UPDATE_GOLDEN=1` (`/update-goldens`).

## Render backends
- `webgl2.ts`, `webgpu.ts` and `threejs.ts` in `src/adapters/` all implement `RenderAdapter` (`src/adapters/types.ts`). A change to one usually needs the other two, plus the matching `tests/regression/adapter-*` and `fidelity-*` tests.
- Shaders in `src/shaders/` come in WGSL and GLSL pairs. Keep uniform names and layout in sync.

## Checks
- `npm run typecheck`, `npm test` (Vitest, happy-dom), `cargo test --manifest-path crates/shaderstudio_wasm/Cargo.toml`, `cargo test --manifest-path src-tauri/Cargo.toml`. Rust tests may need `RUST_MIN_STACK=67108864`.
- `/ci-local` runs the CI quality job. `/shader-parity` checks transpiler changes end to end.
- The `shader-studio` MCP (`scripts/mcp-server.js`) drives the running app through the bridge (`npm run bridge`). It's only usable while the app is open.
