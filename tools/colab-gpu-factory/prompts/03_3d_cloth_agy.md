# Antigravity CLI (`agy`) Prompt — Track 3: 3D Prop/Wearable Glb Baking & Tiny-NeDO v3 Neural Cloth (Colab L4 / A100)

Paste this prompt into Google Colab's Antigravity CLI (`Ctrl+Shift+P -> Antigravity CLI`, or Terminal -> `agy`):

```text
Inspect /content/03_3d_assets_and_nedo_cloth_factory.ipynb on this Colab L4/A100 GPU runtime.
We want two Colab GPU deliverables ready for Aralia's World3D and Tiny-NeDO v3 cloth pipelines:

Workflow A — 3D Props & Equipment Baking:
1. Run GPU mesh generation/retopology on prop prompts (lanterns, market crates, tavern stools, Wildkin pauldrons).
2. Decimate each mesh to Aralia LOD0/LOD1 triangle budgets (< 2,500 tris for props, < 4,000 tris for equipable gear), validate normals/UV0, and export binary `.glb` with embedded compressed textures.

Workflow B — Tiny-NeDO v3 (13,384-param 3-level V-cycle) Cloth Retraining:
1. Train the PyTorch 3-level V-cycle Tiny-NeDO v3 cloth optimizer (`width=32, mlp_mult=2, depth=1`) on cloak/cape/skirt wind & stride rollouts.
2. Export little-endian float32 weights in the exact 28-tensor layout (`13384` floats = `53536` bytes: `w1..ws2_b`) to `tiny_nedo_v3_w32.f32.bin` and write `tiny_nedo_v3_w32.manifest.json` with `format: "tiny-nedo-v3-3level-vcycle"`.
3. Verify zero NaN/Inf weights, exact byte offsets, and validation parity with `src/systems/entities3d/three/cloth/tinyNedoV3Solver.ts`.
```
