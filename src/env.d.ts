/// <reference types="vite/client" />

// Monaco Editor 0.57 exports map: `./*.js` → `./esm/vs/*.js`.
// The mapped subpaths lack type declarations, so we provide ambient modules.
declare module "monaco-editor/editor/editor.api.js" {
  export * from "monaco-editor"
}
declare module "monaco-editor/editor/editor.main.js" {}
declare module "monaco-editor/languages/definitions/wgsl/register.js" {}
declare module "monaco-editor/editor/editor.worker.js?worker" {
  const WorkerFactory: new () => Worker
  export default WorkerFactory
}
