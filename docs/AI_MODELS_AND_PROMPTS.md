# AI Model Integration, Prompt Engineering & Error Auto-Fix Guide

This document describes ShaderStudio's AI Copilot architecture, local and cloud model configuration, tiered prompt design, and context-aware compiler error recovery.

---

## 1. System Architecture Overview

ShaderStudio supports procedural shader generation across three rendering engines:
- **WebGPU (WGSL)**: Modern WebGPU compute & render pipeline utilizing WGSL.
- **WebGL2 (GLSL ES 3.00)**: Fragment shaders with 32-bit floating point precision.
- **Three.js**: Custom `ShaderMaterial` shaders with procedural lighting and geometry normals.

```
                    ┌───────────────────────────────┐
                    │       User Shader Prompt      │
                    └───────────────┬───────────────┘
                                    │
                                    ▼
                    ┌───────────────────────────────┐
                    │    Tiered Prompt Generator    │
                    │       (src/core/ai/prompts)   │
                    │   - Local Tier: Strict Skelet.│
                    │   - Cloud Tier: Creative Arch │
                    └───────────────┬───────────────┘
                                    │
                                    ▼
                    ┌───────────────────────────────┐
                    │    AI Provider Dispatcher     │
                    │  (Ollama/LMStudio/Gemini/etc.)│
                    └───────────────┬───────────────┘
                                    │
                                    ▼
                    ┌───────────────────────────────┐
                    │  GPU Adapter Compilation Test │
                    │     (executeShaderLocally)    │
                    └───────┬───────────────┬───────┘
                            │               │
                  Passes    │               │ Fails (Syntax / Alignment)
                            │               ▼
                            │   ┌───────────────────────────────┐
                            │   │  Context-Aware Diagnostic     │
                            │   │  Extractor (+/- 3 lines)      │
                            │   │  (diagnosticContext.ts)       │
                            │   └───────────────┬───────────────┘
                            │                   │
                            │                   ▼
                            │   ┌───────────────────────────────┐
                            │   │ Auto-Fix Re-prompt Loop       │
                            │   │ (Surgical repair prompt)      │
                            │   └───────────────┬───────────────┘
                            │                   │ (Retries 1..N)
                            │                   ▼
                            │        Re-test on GPU Adapter
                            ▼
                    ┌───────────────────────────────┐
                    │ Multimodal Visual Evaluation  │
                    │ (Screenshot analysis / tweak) │
                    └───────────────┬───────────────┘
                                    │
                                    ▼
                    ┌───────────────────────────────┐
                    │ Shader Studio Live Viewport   │
                    └───────────────────────────────┘
```

---

## 2. Local Models Configuration (Ollama & LM Studio)

Running local models enables offline shader generation with zero cloud costs and 100% data privacy.

### 2.1 Recommended Models by Hardware Tier

| Hardware / VRAM | Recommended Model | Ollama Pull Command | Key Strengths |
|---|---|---|---|
| **<= 8 GB VRAM** | `qwen2.5-coder:7b` | `ollama run qwen2.5-coder:7b` | Fast token rate, highly compliant WGSL/GLSL syntax, low memory. |
| **16 GB+ VRAM** | `qwen2.5-coder:14b` | `ollama run qwen2.5-coder:14b` | Exceptional 3D mathematics, SDF raymarching, and procedural noise. |
| **Alternative** | `deepseek-coder:6.7b`| `ollama run deepseek-coder:6.7b` | Solid baseline for GLSL fragment shaders. |

### 2.2 Ollama Setup
1. Download and install Ollama from [ollama.com](https://ollama.com).
2. Open a terminal and run your desired model:
   ```bash
   ollama run qwen2.5-coder:7b
   ```
3. In ShaderStudio:
   - Open **AI Copilot** (Sparkles icon in toolbar or sidebar).
   - Click the gear icon (**Provider settings**).
   - Set **Provider** to `Ollama (local)`.
   - Endpoint defaults to `http://localhost:11434`.
   - Click **Test connection** to verify connectivity.

### 2.3 LM Studio Setup
1. Launch LM Studio and download a GGUF quantized model (e.g., `qwen2.5-coder-7b-instruct`).
2. Navigate to the **Developer / Local Server** tab in LM Studio.
3. Start the server (default port `1234`).
4. Ensure CORS is enabled in LM Studio settings.
5. In ShaderStudio, set **Provider** to `LM Studio (local)` with endpoint `http://localhost:1234`.

### 2.4 Automatic CORS Dev Bridge
Browsers enforce strict Cross-Origin Resource Sharing (CORS) rules on `fetch` requests originating from web applications. When communicating with localhost endpoints:
- ShaderStudio first attempts a direct `fetch`.
- If a CORS or connection error occurs, ShaderStudio automatically routes the request through its background dev bridge proxy (`http://localhost:8642/api/ai/proxy`).
- The dev bridge safely completes the HTTP call and relays the response back to the UI.

---

## 3. Cloud Models Configuration

Cloud models provide high parameter reasoning, extensive context windows, and multimodal screenshot evaluation.

### 3.1 Supported Cloud Providers
- **Google Gemini**:
  - `gemini-2.5-flash` (Recommended default: lightning fast and supports multimodal visual critique).
  - `gemini-2.5-pro` (Highest quality shader synthesis for complex scenes).
  - Get key: [Google AI Studio](https://aistudio.google.com/app/apikey).
- **Anthropic Claude**:
  - `claude-3-7-sonnet-20250219` (World-class procedural graphics coding).
  - Get key: [Anthropic Console](https://console.anthropic.com/settings/keys).
- **OpenAI**:
  - `gpt-4o` (Multimodal vision + general coding).
  - Get key: [OpenAI Platform](https://platform.openai.com/api-keys).

### 3.2 Security & Key Storage
- By default, API keys are held in **volatile memory only**. If you reload the page, keys are cleared.
- If you check **"Remember keys on this device"**, keys are saved into `localStorage` scoped to your browser origin.

---

## 4. Model-Aware Tiered Prompt Architecture

Smaller local models (7B/14B) fail when given open-ended, ambiguous system prompts because they may hallucinate obsolete WebGPU syntax or miscalculate struct byte offsets. Cloud models produce superior visual results when given creative domain guidance.

### 4.1 Local Model Prompt Strategy
- **Rigid Skeletal Boilerplate**: Provides exact `@vertex` and `@fragment` headers, pre-declared uniform buffer layouts, and main function bodies.
- **Explicit WGSL Rules**:
  - No implicit type casts (e.g. must write `f32(1.0)` or `1.0`, never raw `1` where floats are expected).
  - Explicit uniform buffer alignment rules.
  - Negative constraints to avoid conversational replies.

### 4.2 Cloud Model Prompt Strategy
- **Procedural Graphics Architecture**:
  - Signed Distance Fields (SDFs): Sphere, rounded box, torus, cylinder, smooth union (`opSmoothUnion`).
  - Raymarching loops: Adaptive stepping, hit thresholds, normal estimation via central differences.
  - Lighting: Blinn-Phong specular, Fresnel rim lighting, soft contact shadows.
  - Procedural Noise: Fractal Brownian Motion (FBM), Simplex/Perlin approximations, domain warping.
  - Audio dynamics: Modulating frequencies with `u_audio_bass`, `u_audio_mid`, `u_audio_treble`.

---

## 5. Context-Aware Compiler Error Auto-Fix Loop

When a generated shader fails GPU compilation:
1. ShaderStudio captures the exact line number, column, and diagnostic message from the graphics driver (Naga in WebGPU or OpenGL in WebGL2).
2. `diagnosticContext.ts` isolates the failing line and extracts **3 lines before and after**:
   ```
   --- Context for error at line 18 (Naga: binary operation cannot be applied to types vec3<f32> and f32) ---
    16 |   let dir = normalize(in.pos.xyz);
    17 |   let t = u.u_time;
   >18 |   let col = dir * 0.5 + 0.5;  <-- COMPILER ERROR: Naga: binary operation cannot be applied to types vec3<f32> and f32
    19 |   return vec4f(col, 1.0);
   ```
3. Tailored graphics advice is dynamically attached:
   - *WGSL Naga Alignment*: Reminds the model that `vec3f`/`vec4f` requires 16-byte alignment and total struct size must be a multiple of 16.
   - *WGSL Strict Typing*: Reminds the model that implicit casts between float and integer are forbidden.
   - *GLSL Version/Precision*: Reminds the model that `#version 300 es` must be on line 1, followed by `precision highp float;`.
   - *Deprecated Built-ins*: Replaces `gl_FragColor` with `out vec4 fragColor;`.
4. The auto-fix prompt instructs the model to surgically patch the highlighted error lines while **strictly preserving** all working procedural logic.

---

## 6. Authoritative Uniform Reference

ShaderStudio automatically binds and updates these uniforms every frame:

| Uniform Name | WGSL Type | GLSL Type | Description |
|---|---|---|---|
| `u_mvp` / `mvp` | `mat4x4f` | `mat4` | Model-View-Projection matrix for 3D mesh orbit, pan, and zoom (Three.js uses `projectionMatrix * modelViewMatrix`). |
| `u_time` / `time` | `f32` | `float` | Elapsed animation time in seconds. |
| `u_resolution` / `resolution` | `vec2f` | `vec2` | Canvas dimensions in device pixels (`[width, height]`). |
| `u_color` / `color` | `vec4f` | `vec4` (WebGL2) / `vec3` (Three.js & WebGL2) | Inspector color picker tint (`WebGL2Adapter` inspects the active uniform type and binds `vec4` or `vec3`; Three.js binds `vec3`). |
| `u_camera_pos` / `u_view_matrix` / `u_proj_matrix` | `vec3f` / `mat4x4f` | `vec3` / `mat4` | Active camera position, view matrix, and projection matrix across all three backends. |
| `u_audio_bass` | `f32` | `float` | Bass frequency band energy (20Hz - 250Hz), range 0.0 to 1.0. |
| `u_audio_mid` | `f32` | `float` | Mid frequency band energy (250Hz - 4kHz), range 0.0 to 1.0. |
| `u_audio_treble` | `f32` | `float` | Treble frequency band energy (4kHz - 20kHz), range 0.0 to 1.0. |
| `u_audio_level` | `f32` | `float` | Overall audio loudness / RMS dynamics. |
| `u_audio_beat` | `f32` | `float` | Spike pulse trigger on rhythmic tempo beats. |

### Canonical Three.js Vertex Varyings
Three.js `ShaderMaterial` fragment shaders should read the canonical varyings emitted by `starter.vert` and `ThreeJSAdapter.defaultVertexShader`:
```glsl
in vec3 v_world_pos;
in vec2 v_uv;
in vec3 v_normal;
```

### WGSL Struct Memory Layout Rules
```wgsl
struct Uniforms {
  u_mvp: mat4x4f,       // offset 0,   size 64 (aligns at 16)
  u_time: f32,          // offset 64,  size 4
  u_audio_level: f32,   // offset 68,  size 4
  u_resolution: vec2f,  // offset 72,  size 8  (aligns at 8)
  u_color: vec4f,       // offset 80,  size 16 (aligns at 16)
  u_audio_bass: f32,    // offset 96,  size 4
  u_audio_mid: f32,     // offset 100, size 4
  u_audio_treble: f32,  // offset 104, size 4
  u_audio_beat: f32,    // offset 108, size 4
}; // Total size: 112 bytes (multiple of 16)
@group(0) @binding(0) var<uniform> u: Uniforms;
```
