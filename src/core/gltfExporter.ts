/**
 * glTF 2.0 Material Exporter with support for core pbrMetallicRoughness,
 * KHR_materials_unlit, and ORM channel packing.
 */
import { encodePngRgba } from "./textureBaker"

export interface GltfBakedMapInput {
  dataUrl?: string
  blob?: Blob
  buffer?: Uint8ClampedArray | Uint8Array
  width?: number
  height?: number
}

export interface GltfExportOptions {
  unlit?: boolean
  baseColorFactor?: [number, number, number, number]
  metallicFactor?: number
  roughnessFactor?: number
  bakedMaps?: Record<string, GltfBakedMapInput>
  width?: number
  height?: number
  /**
   * Shader source the material was authored with. glTF has no shader slot, so it travels in `extras.shaderStudio`
   * (readable by importers that want the procedural source) and drives the PBR factors below when not set explicitly.
   */
  shaderSource?: string
  shaderLanguage?: "glsl" | "wgsl"
  uniformValues?: Record<string, { type?: string; value: unknown }>
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined)
const channel = (n: unknown): number => Math.min(1, Math.max(0, num(n) ?? 1))

function bytesToPngDataUrl(png: Uint8Array): string {
  if (typeof btoa === "function") {
    let bin = ""
    for (let i = 0; i < png.length; i += 0x8000) bin += String.fromCharCode(...png.subarray(i, i + 0x8000))
    return `data:image/png;base64,${btoa(bin)}`
  }
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`
}

function resolveMapUri(item: GltfBakedMapInput, fallbackWidth?: number, fallbackHeight?: number): string | undefined {
  if (item.dataUrl) return item.dataUrl
  if (item.buffer) {
    const pixelCount = Math.floor(item.buffer.length / 4)
    const side = Math.round(Math.sqrt(pixelCount))
    const w = item.width ?? fallbackWidth ?? (side * side === pixelCount ? side : pixelCount)
    const h = item.height ?? fallbackHeight ?? (side * side === pixelCount ? side : 1)
    if (w > 0 && h > 0 && w * h * 4 === item.buffer.length) {
      return bytesToPngDataUrl(encodePngRgba(item.buffer, w, h))
    }
  }
  if (item.blob && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    return URL.createObjectURL(item.blob)
  }
  return undefined
}

function toClampedRgba(buf: Uint8ClampedArray | Uint8Array | undefined): Uint8ClampedArray {
  if (!buf) return new Uint8ClampedArray(0)
  return buf instanceof Uint8ClampedArray ? buf : new Uint8ClampedArray(buf)
}

/** PBR factors guessed from conventionally named uniforms (u_color / u_albedo / u_baseColor, u_roughness, u_metallic). */
function factorsFromUniforms(values: NonNullable<GltfExportOptions["uniformValues"]>) {
  const find = (re: RegExp) => Object.entries(values).find(([k]) => re.test(k))?.[1]?.value
  const color = find(/^(u_)?(base_?color|albedo|color)$/i)
  const rough = num(find(/^(u_)?roughness$/i))
  const metal = num(find(/^(u_)?metallic$/i))
  return {
    baseColorFactor: Array.isArray(color) && color.length >= 3 ? ([channel(color[0]), channel(color[1]), channel(color[2]), channel(color[3] ?? 1)] as [number, number, number, number]) : undefined,
    roughnessFactor: rough === undefined ? undefined : Math.min(1, Math.max(0, rough)),
    metallicFactor: metal === undefined ? undefined : Math.min(1, Math.max(0, metal)),
  }
}

export interface GltfMaterialExportResult {
  gltfJson: Record<string, any>
  extensionsUsed: string[]
}

/**
 * Channel-packs separate Ambient Occlusion (AO), Roughness, and Metallic buffers
 * into a single unified glTF ORM texture buffer:
 *   Red   = Ambient Occlusion (AO)
 *   Green = Roughness
 *   Blue  = Metallic
 *   Alpha = 255 (Opaque)
 */
export function packOrmTexture(
  ao: Uint8ClampedArray,
  roughness: Uint8ClampedArray,
  metallic: Uint8ClampedArray,
  width: number,
  height: number
): Uint8ClampedArray {
  const totalPixels = width * height
  const ormBuffer = new Uint8ClampedArray(totalPixels * 4)

  const isAo1Channel = ao.length === totalPixels
  const isRoughness1Channel = roughness.length === totalPixels
  const isMetallic1Channel = metallic.length === totalPixels

  for (let i = 0; i < totalPixels; i++) {
    const destIdx = i * 4

    const aoIdx = isAo1Channel ? i : destIdx
    const roughIdx = isRoughness1Channel ? i : destIdx
    const metalIdx = isMetallic1Channel ? i : destIdx

    // R: Ambient Occlusion
    ormBuffer[destIdx] = ao.length > 0 && ao[aoIdx] !== undefined ? ao[aoIdx] : 255
    // G: Roughness
    ormBuffer[destIdx + 1] = roughness.length > 0 && roughness[roughIdx] !== undefined ? roughness[roughIdx] : 128
    // B: Metallic
    ormBuffer[destIdx + 2] = metallic.length > 0 && metallic[metalIdx] !== undefined ? metallic[metalIdx] : 0
    // A: Full Alpha
    ormBuffer[destIdx + 3] = 255
  }

  return ormBuffer
}

/**
 * Exports a ShaderStudio material as a glTF 2.0 JSON structure.
 */
export function exportGltf2Material(
  materialName: string,
  unlit = false,
  options?: GltfExportOptions
): GltfMaterialExportResult {
  const extensionsUsed: string[] = []
  const guess = options?.uniformValues ? factorsFromUniforms(options.uniformValues) : undefined
  const material: Record<string, any> = {
    name: materialName,
    pbrMetallicRoughness: {
      baseColorFactor: options?.baseColorFactor ?? guess?.baseColorFactor ?? [1, 1, 1, 1],
      metallicFactor: options?.metallicFactor ?? guess?.metallicFactor ?? 0.0,
      roughnessFactor: options?.roughnessFactor ?? guess?.roughnessFactor ?? 0.5,
    },
  }
  if (options?.shaderSource?.trim()) {
    const detectedLanguage =
      options.shaderLanguage ??
      (/@(?:fragment|vertex|compute)\b|\bfn\s+\w+\s*\(|\bvar\s*</.test(options.shaderSource) ? "wgsl" : "glsl")
    material.extras = { shaderStudio: { language: detectedLanguage, fragment: options.shaderSource } }
  }

  if (unlit) {
    extensionsUsed.push("KHR_materials_unlit")
    material.extensions = { KHR_materials_unlit: {} }
  }

  const gltfJson: Record<string, any> = {
    asset: { version: "2.0", generator: "ShaderStudio-glTF-Exporter" },
    ...(extensionsUsed.length > 0 ? { extensionsUsed } : {}),
    materials: [material],
  }

  // If baked texture maps are provided, embed image references (and pack ORM when raw channels are given)
  if (options?.bakedMaps && Object.keys(options.bakedMaps).length > 0) {
    const baked = { ...options.bakedMaps }
    const hasExplicitOrm = Boolean(baked.orm || baked.metallicRoughness)
    const roughBuf = baked.roughness?.buffer
    const metalBuf = baked.metallic?.buffer
    const aoBuf = baked.ao?.buffer ?? baked.occlusion?.buffer

    if (!hasExplicitOrm && (roughBuf || metalBuf)) {
      const refBuf = roughBuf ?? metalBuf ?? aoBuf!
      const pxCount = Math.floor(refBuf.length / 4)
      const side = Math.round(Math.sqrt(pxCount))
      const w = options.width ?? baked.roughness?.width ?? baked.metallic?.width ?? (side * side === pxCount ? side : pxCount)
      const h = options.height ?? baked.roughness?.height ?? baked.metallic?.height ?? (side * side === pxCount ? side : 1)
      if (w > 0 && h > 0) {
        const packed = packOrmTexture(toClampedRgba(aoBuf), toClampedRgba(roughBuf), toClampedRgba(metalBuf), w, h)
        baked.orm = { buffer: packed, width: w, height: h }
      }
    }

    const images: Array<{ uri: string; name: string }> = []
    const textures: Array<{ source: number; sampler: number }> = []

    for (const [mapType, item] of Object.entries(baked)) {
      if ((mapType === "roughness" || mapType === "metallic") && baked.orm) continue
      const uri = resolveMapUri(item, options.width, options.height)
      if (!uri) continue
      const imageIndex = images.length
      images.push({ uri, name: `${materialName}_${mapType}` })
      textures.push({ source: imageIndex, sampler: 0 })

      if (mapType === "albedo" || mapType === "diffuse") {
        material.pbrMetallicRoughness.baseColorTexture = { index: imageIndex }
      } else if (mapType === "normal") {
        material.normalTexture = { index: imageIndex }
      } else if (mapType === "ao" || mapType === "occlusion") {
        material.occlusionTexture = { index: imageIndex }
      } else if (mapType === "orm" || mapType === "metallicRoughness") {
        material.pbrMetallicRoughness.metallicRoughnessTexture = { index: imageIndex }
        if (mapType === "orm" && !material.occlusionTexture) {
          material.occlusionTexture = { index: imageIndex }
        }
      }
    }

    if (images.length > 0) {
      gltfJson.images = images
      gltfJson.textures = textures
      gltfJson.samplers = [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }]
    }
  }

  return { gltfJson, extensionsUsed }
}

/**
 * Bundles the glTF material into a downloadable JSON string.
 */
export function createGltfBundle(
  materialName: string,
  unlit = false,
  options?: GltfExportOptions
): string {
  const result = exportGltf2Material(materialName, unlit, options)
  return JSON.stringify(result.gltfJson, null, 2)
}
