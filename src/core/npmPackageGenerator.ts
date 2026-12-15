import { createZipArchive, type ZipFileInput } from "@/utils/zipBuilder"
import type { ParsedUniform, UniformValue } from "@/stores/projectStore"
import { buildThreeVertexShader, prepareThreeFragment, threeUniformEntries } from "./r3fExporter"

export interface NpmPackageOptions {
  version?: string
  description?: string
  author?: string
  license?: string
  threeVersion?: string
  /** Extra uniforms to initialise on the material (u_time / u_resolution are always present). */
  uniforms?: ParsedUniform[]
  uniformValues?: Record<string, UniformValue>
}

export interface NpmPackageResult {
  packageJson: Record<string, any>
  indexTs: string
  readmeMd: string
  tsconfigJson: Record<string, any>
}

/**
 * Generates scaffolding for an npm-publishable material package.
 */
export function generateNpmPackage(
  packageName: string,
  shaderSource: string,
  options?: NpmPackageOptions
): NpmPackageResult {
  const version = options?.version || "1.0.0"
  const description = options?.description || "Compiled ShaderStudio material package"
  const license = options?.license || "MIT"
  const peerThree = options?.threeVersion || ">=0.150.0"

  const packageJson = {
    name: packageName,
    version,
    description,
    main: "dist/index.js",
    module: "dist/index.mjs",
    types: "dist/index.d.ts",
    scripts: {
      build: "tsc",
    },
    peerDependencies: {
      three: peerThree,
    },
    author: options?.author || "ShaderStudio",
    license,
  }

  // three.js wants no `#version` line / `out vec4` (it adds its own); the vertex shader must feed the fragment's varyings.
  const fragment = prepareThreeFragment(shaderSource)
  const vertex = buildThreeVertexShader(fragment)
  const extraUniforms = threeUniformEntries(options?.uniforms, options?.uniformValues)
    .map(([k, v]) => `\n      ${k}: { value: ${v} },`)
    .join("")

  const indexTs = `
import * as THREE from 'three';

export const shaderSource = ${JSON.stringify(fragment)};

export const defaultVertexShader = ${JSON.stringify(vertex)};

export interface MaterialUniforms {
  u_time: THREE.IUniform<number>;
  u_resolution: THREE.IUniform<THREE.Vector2>;
  [uniform: string]: THREE.IUniform<any>;
}

export function createMaterial(renderer?: THREE.WebGLRenderer | null): THREE.ShaderMaterial {
  const resolution = new THREE.Vector2(1920, 1080);
  if (renderer && typeof renderer.getSize === 'function') {
    renderer.getSize(resolution);
  }
  return new THREE.ShaderMaterial({
    vertexShader: defaultVertexShader,
    fragmentShader: shaderSource,
    uniforms: {
      u_time: { value: 0 },
      u_resolution: { value: resolution },${extraUniforms}
    },
  });
}
`.trim()

  const readmeMd = `# ${packageName}

${description}

Generated with [ShaderStudio](https://github.com/Binitpyro/ShaderStudio).

## Installation

\`\`\`bash
npm install ${packageName} three
\`\`\`

## Usage

\`\`\`typescript
import * as THREE from 'three';
import { shaderSource, createMaterial } from '${packageName}';

const material = createMaterial();
console.log('Shader material created:', material);
\`\`\`

## License
${license}
`.trim()

  const tsconfigJson = {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "node",
      declaration: true,
      declarationMap: true,
      sourceMap: true,
      outDir: "./dist",
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
    },
    include: ["src/**/*"],
  }

  return { packageJson, indexTs, readmeMd, tsconfigJson }
}

/**
 * Creates a ready-to-distribute ZIP archive containing all package files.
 */
export function createNpmPackageZip(
  packageName: string,
  shaderSource: string,
  options?: NpmPackageOptions
): Uint8Array {
  const pkg = generateNpmPackage(packageName, shaderSource, options)
  const encoder = new TextEncoder()

  const files: ZipFileInput[] = [
    {
      name: "package.json",
      data: encoder.encode(JSON.stringify(pkg.packageJson, null, 2)),
    },
    {
      name: "README.md",
      data: encoder.encode(pkg.readmeMd),
    },
    {
      name: "tsconfig.json",
      data: encoder.encode(JSON.stringify(pkg.tsconfigJson, null, 2)),
    },
    {
      name: "src/index.ts",
      data: encoder.encode(pkg.indexTs),
    },
  ]

  return createZipArchive(files)
}
