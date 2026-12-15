import type { ProjectData } from "@/stores/projectStore"
import { parseProjectJson, validateProjectImport, MAX_PROJECT_IMPORT_BYTES } from "@/db"

export const PROJECT_FILE_FORMAT = "shaderstudio"
export const PROJECT_FILE_VERSION = 1

export type ProjectFileResult =
  | { ok: true; project: ProjectData; warnings: string[]; fileProjectId?: string }
  | { ok: false; error: string }

/** Wrap a project in the portable envelope. Embedded assets (e.g. data: URLs) stay inline as in ProjectData. */
export function serializeProjectFile(project: ProjectData): string {
  return JSON.stringify(
    { format: PROJECT_FILE_FORMAT, version: PROJECT_FILE_VERSION, savedAt: new Date().toISOString(), project },
    null,
    2
  )
}

/**
 * Parse a .shaderstudio file. Never throws. Accepts the versioned envelope, and (for files written before the
 * envelope existed) a bare ProjectData object. The inner project goes through the normal import validation.
 */
export function parseProjectFile(text: string): ProjectFileResult {
  if (typeof text !== "string" || text.length === 0) return { ok: false, error: "Invalid project file: file is empty" }
  if (text.length > MAX_PROJECT_IMPORT_BYTES) return parseProjectJson(text) as ProjectFileResult // size error
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { ok: false, error: "Invalid project file: not valid JSON" }
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "Invalid project file: expected a JSON object" }
  }
  const env = raw as Record<string, unknown>
  if (!("format" in env)) {
    // Legacy bare ProjectData (no envelope).
    const r = validateProjectImport(raw)
    return r.ok ? { ok: true, project: r.data, warnings: r.warnings, fileProjectId: r.fileProjectId } : r
  }
  if (env.format !== PROJECT_FILE_FORMAT) {
    return { ok: false, error: "This is not a ShaderStudio project file (unexpected format)." }
  }
  if (typeof env.version !== "number" || !Number.isInteger(env.version) || env.version < 1) {
    return { ok: false, error: "Invalid project file: missing or bad version" }
  }
  if (env.version > PROJECT_FILE_VERSION) {
    return { ok: false, error: `This project was made by a newer ShaderStudio (file version ${env.version}). Update the app to open it.` }
  }
  if (typeof env.project !== "object" || env.project === null) {
    return { ok: false, error: "Invalid project file: missing project data" }
  }
  const r = validateProjectImport(env.project)
  return r.ok ? { ok: true, project: r.data, warnings: r.warnings, fileProjectId: r.fileProjectId } : r
}
