# Aralia Colab GPU Factory Kit

Offloads heavy neural animation, LLM LoRA fine-tuning, and 3D/neural-cloth asset baking to **Google Colab Pro / Pro+ (NVIDIA L4 24 GB / A100 40–80 GB)**, orchestrated directly from Colab using **Antigravity CLI (`agy`)**.

Rather than keeping heavyweight training stacks inside Aralia's client Vite runtime, each Colab track exports a compact, versioned artifact that lands into a strict TypeScript loader in `src/` and is checked locally by `validate_exports.mjs`.

## Quick Start in Google Colab

1. Open one of the notebooks in `tools/colab-gpu-factory/notebooks/` inside Google Colab and select an **L4** or **A100** GPU runtime (`Runtime -> Change runtime type`).
2. Mount Google Drive in Cell 1 so checkpoints and exported packs persist across sessions (`MyDrive/aralia-colab-factory/`).
3. Open Antigravity CLI inside Colab (`Ctrl+Shift+P -> Antigravity CLI`, or Terminal -> `agy`) and paste the matching prompt from `tools/colab-gpu-factory/prompts/` if you want `agy` to tune hyperparameters, run batch sweeps, or summarize eval metrics interactively.
4. Download the exported folder from Google Drive into a local staging path and run the validator before integrating:

```bash
node tools/colab-gpu-factory/validate_exports.mjs --self-test
node tools/colab-gpu-factory/validate_exports.mjs --track motionbricks --input path/to/baked_pack.json
node tools/colab-gpu-factory/validate_exports.mjs --track dialogue --input path/to/aralia_llm_manifest.json
node tools/colab-gpu-factory/validate_exports.mjs --track cloth --input public/models/cloth/tiny_nedo_v3_w32.manifest.json
```

## Tracks & Runtime Integration

| Track | Notebook | `agy` Prompt | Output Format | Aralia Runtime Loader & Drop-In Target |
|---|---|---|---|---|
| **1. MotionBricks Offline Clip Factory** | `notebooks/01_motionbricks_clip_factory.ipynb` | `prompts/01_motionbricks_agy.md` | `motionbricks-baked-pack-v1` JSON (`30 Hz`, 77-joint SOMA frames + loop seams) | `src/systems/entities3d/character/motionBricks/bakedClipLibrary.ts` (+ optional `bakedLibrary` hook in `worldLocomotionDriver.ts`) |
| **2. Conversational AI LoRA & GGUF** | `notebooks/02_conversational_ai_lora_and_eval.ipynb` | `prompts/02_conversational_ai_agy.md` | `Q4_K_M` / `Q8_0` GGUF + Ollama `Modelfile` + `aralia-colab-llm-manifest-v1` JSON | `src/services/ollama/colabModelManifest.ts` (aligned with `src/services/ollama/taskProfiles.ts`) |
| **3. 3D Generative Assets & Tiny-NeDO v3 Cloth** | `notebooks/03_3d_assets_and_nedo_cloth_factory.ipynb` | `prompts/03_3d_cloth_agy.md` | GLB props/LODs + `tiny_nedo_v3_w32.f32.bin` (53,536 bytes) & `.manifest.json` | `src/systems/entities3d/three/cloth/colabClothWeightLoader.ts` -> `public/models/cloth/` |

## GPU Sizing Notes (Colab Pro / Pro+)

- **NVIDIA L4 (24 GB VRAM):** Ideal for Track 1 batch MotionBricks sweeps, Track 2 7B–8B QLoRA (`bf16` + 4-bit NF4 base), and Track 3 Tiny-NeDO v3 cloth training (~13.4k params runs at thousands of epochs/min) plus single-asset 3D generation.
- **NVIDIA A100 (40–80 GB VRAM):** Best for large Track 2 14B–32B fine-tunes with long context evals and Track 3 high-throughput multi-seed 3D prop + texture baking batches.
