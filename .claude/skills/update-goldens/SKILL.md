---
name: update-goldens
description: Regenerate the exporter golden fixtures in tests/regression/__golden__ after an intentional exporter/transpiler change, then summarize the diff for review
disable-model-invocation: true
---

The guard hook blocks hand edits to `tests/regression/__golden__/`. This skill is the only sanctioned way to change them.

1. If `crates/shaderstudio_wasm` changed since `src/wasm/pkg` was built, rebuild first (`npm run build:all`). Otherwise the goldens capture the old transpiler.
2. Regenerate:
   - PowerShell: `$env:UPDATE_GOLDEN=1; npx vitest run tests/regression/exporters-golden.test.ts; Remove-Item Env:UPDATE_GOLDEN`
   - Bash: `UPDATE_GOLDEN=1 npx vitest run tests/regression/exporters-golden.test.ts`
3. Run the test again without `UPDATE_GOLDEN` and confirm it passes.
4. Run `git diff --stat tests/regression/__golden__` and `git status tests/regression/__golden__`. New fixtures show up as untracked.
5. Report per target (Godot `.gdshader`, Unity `.shader`, Shadertoy `.glsl`, R3F `.tsx`, glTF, HTML): which fixtures changed and what changed, quoting a few representative diff lines. Flag anything that looks unintended, such as lost uniforms, renamed entry points, or changed precision or qualifiers.
6. Stop there. Don't commit: the user reviews the fixture diff.
