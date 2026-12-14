/**
 * Blender-style Shader Node definitions and socket types.
 * Aligns with Blender's Cycles / EEVEE shader node system.
 */

export type SocketType = "float" | "vec2" | "vector" | "color" | "shader"

export type MathOperation =
  | "add"
  | "subtract"
  | "multiply"
  | "divide"
  | "power"
  | "logarithm"
  | "sqrt"
  | "inverse_sqrt"
  | "absolute"
  | "exponent"
  | "minimum"
  | "maximum"
  | "less_than"
  | "greater_than"
  | "sign"
  | "floor"
  | "ceil"
  | "truncate"
  | "fraction"
  | "modulo"
  | "sine"
  | "cosine"
  | "tangent"
  | "clamp"
  | "smooth_min"
  | "smooth_max"

export type VectorMathOperation =
  | "add"
  | "subtract"
  | "multiply"
  | "divide"
  | "cross_product"
  | "dot_product"
  | "distance"
  | "length"
  | "scale"
  | "normalize"
  | "absolute"
  | "minimum"
  | "maximum"
  | "floor"
  | "ceil"
  | "fraction"
  | "modulo"
  | "sine"
  | "cosine"
  | "reflect"
  | "refract"

export type MixDataType = "float" | "vector" | "color"

export type MixBlendMode =
  | "mix"
  | "darken"
  | "multiply"
  | "lighten"
  | "screen"
  | "color_dodge"
  | "add"
  | "overlay"
  | "soft_light"
  | "linear_light"
  | "difference"
  | "subtract"
  | "divide"

export type MapRangeInterpolation = "linear" | "stepped" | "smoothstep" | "smootherstep"

export interface ColorRampStop {
  id: string
  position: number // 0.0 to 1.0
  color: [number, number, number, number] // RGBA [0..1]
}

export type ColorRampInterpolation = "linear" | "ease" | "constant"

export type NoiseType = "perlin" | "simplex" | "voronoi"

// Node Data Interfaces (stored in React Flow node.data)

export interface ShaderMathNodeData extends Record<string, unknown> {
  type: "shader_math"
  operation: MathOperation
  value1: number
  value2: number
  clamp?: boolean
}

export interface ShaderVectorMathNodeData extends Record<string, unknown> {
  type: "shader_vector_math"
  operation: VectorMathOperation
  vector1: [number, number, number]
  vector2: [number, number, number]
  scale?: number
}

export interface ShaderCombineXyzNodeData extends Record<string, unknown> {
  type: "shader_combine_xyz"
  x: number
  y: number
  z: number
}

export interface ShaderSeparateXyzNodeData extends Record<string, unknown> {
  type: "shader_separate_xyz"
  vector: [number, number, number]
}

export interface ShaderCombineColorNodeData extends Record<string, unknown> {
  type: "shader_combine_color"
  mode: "rgb" | "hsv"
  red: number
  green: number
  blue: number
}

export interface ShaderSeparateColorNodeData extends Record<string, unknown> {
  type: "shader_separate_color"
  mode: "rgb" | "hsv"
  color: [number, number, number, number]
}

export interface ShaderMixNodeData extends Record<string, unknown> {
  type: "shader_mix"
  dataType: MixDataType
  blendMode: MixBlendMode
  factor: number
  clampFactor?: boolean
  // Default values when inputs are not connected
  floatA?: number
  floatB?: number
  vectorA?: [number, number, number]
  vectorB?: [number, number, number]
  colorA?: [number, number, number, number]
  colorB?: [number, number, number, number]
}

export interface ShaderMapRangeNodeData extends Record<string, unknown> {
  type: "shader_map_range"
  interpolation: MapRangeInterpolation
  clamp: boolean
  value: number
  fromMin: number
  fromMax: number
  toMin: number
  toMax: number
  steps?: number
}

export interface ShaderValueNodeData extends Record<string, unknown> {
  type: "shader_value"
  value: number
  label?: string
}

export interface ShaderColorNodeData extends Record<string, unknown> {
  type: "shader_color"
  color: [number, number, number, number] // RGBA
}

export interface ShaderTextureCoordNodeData extends Record<string, unknown> {
  type: "shader_tex_coord"
}

export interface ShaderColorRampNodeData extends Record<string, unknown> {
  type: "shader_color_ramp"
  factor: number
  stops: ColorRampStop[]
  interpolation: ColorRampInterpolation
}

export interface ShaderNoiseNodeData extends Record<string, unknown> {
  type: "shader_noise"
  noiseType: NoiseType
  scale: number
  detail: number
  roughness: number
  distortion: number
}

export interface ShaderPrincipledBsdfNodeData extends Record<string, unknown> {
  type: "shader_principled_bsdf"
  baseColor: [number, number, number, number]
  metallic: number
  roughness: number
  ior: number
  alpha: number
  emissionColor: [number, number, number, number]
  emissionStrength: number
  normal?: [number, number, number]
}

export type ShaderNodeData =
  | ShaderMathNodeData
  | ShaderVectorMathNodeData
  | ShaderCombineXyzNodeData
  | ShaderSeparateXyzNodeData
  | ShaderCombineColorNodeData
  | ShaderSeparateColorNodeData
  | ShaderMixNodeData
  | ShaderMapRangeNodeData
  | ShaderValueNodeData
  | ShaderColorNodeData
  | ShaderTextureCoordNodeData
  | ShaderColorRampNodeData
  | ShaderNoiseNodeData
  | ShaderPrincipledBsdfNodeData
