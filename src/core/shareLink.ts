import type { ProjectData } from "@/stores/projectStore"
import { validateProjectImport, type ProjectImportResult } from "@/db"

/**
 * Share links carry the whole project in the URL fragment (#s=...), deflate-compressed and base64url-encoded.
 * The fragment is never sent to a server, so sharing needs no backend and leaks nothing to the host.
 */
const HASH_PREFIX = "#s="
/** Past this the link is too unwieldy to paste (and some chat apps truncate it). Big embedded assets hit this. */
export const MAX_SHARE_CHARS = 64 * 1024
/** Where desktop builds point share links: the hosted web build (tauri:// URLs mean nothing to the recipient). */
export const WEB_APP_URL = "https://binitpyro.github.io/ShaderStudio/"

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(out).arrayBuffer())
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = ""
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function fromBase64Url(text: string): Uint8Array {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"))
  return Uint8Array.from(bin, (c) => c.charCodeAt(0))
}

export type ShareLinkResult = { ok: true; url: string } | { ok: false; error: string }

/** Build a share URL for the project on top of `baseUrl` (an app URL without a fragment). */
export async function createShareLink(project: ProjectData, baseUrl: string): Promise<ShareLinkResult> {
  // The recipient gets a copy: no library identity (so it never overwrites one of theirs) and no timestamps.
  const { projectId: _id, createdAt: _c, updatedAt: _u, ...content } = project
  const packed = toBase64Url(await pipe(new TextEncoder().encode(JSON.stringify(content)), new CompressionStream("deflate-raw")))
  if (packed.length > MAX_SHARE_CHARS) {
    return {
      ok: false,
      error: `This project is too large for a share link (${Math.ceil(packed.length / 1024)} KB, limit ${MAX_SHARE_CHARS / 1024} KB). Embedded textures or models are the usual cause. Save it as a file instead.`,
    }
  }
  return { ok: true, url: baseUrl.split("#")[0] + HASH_PREFIX + packed }
}

/** Decode a location.hash. Null when the hash isn't a share link; otherwise the normal import validation result. */
export async function readShareHash(hash: string): Promise<ProjectImportResult | null> {
  if (!hash.startsWith(HASH_PREFIX)) return null
  try {
    const json = new TextDecoder().decode(await pipe(fromBase64Url(hash.slice(HASH_PREFIX.length)), new DecompressionStream("deflate-raw")))
    const now = Date.now()
    return validateProjectImport({ ...JSON.parse(json), createdAt: now, updatedAt: now })
  } catch {
    return { ok: false, error: "This share link is damaged or incomplete. Ask for the link again." }
  }
}
