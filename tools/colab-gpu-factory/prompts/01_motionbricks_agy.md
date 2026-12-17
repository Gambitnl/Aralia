# Antigravity CLI (`agy`) Prompt — Track 1: MotionBricks Offline Clip Factory (Colab L4 / A100)

Paste this prompt into Google Colab's Antigravity CLI (`Ctrl+Shift+P -> Antigravity CLI`, or Terminal -> `agy`):

```text
Inspect /content/drive/MyDrive/aralia-colab-factory/motionbricks or the local notebook 01_motionbricks_clip_factory.ipynb.
We are running on a Colab Pro GPU (L4/A100) to batch-generate and polish 77-joint SOMA locomotion & action clips for Aralia World3D.

Tasks:
1. Check `nvidia-smi` and verify PyTorch CUDA availability.
2. Run batch MotionBricks generation across:
   - walk (speeds: 1.1, 1.5, 1.9 m/s)
   - run (speeds: 2.8, 3.6, 4.4 m/s)
   - sprint (speeds: 5.0, 5.8 m/s)
   - crouch (speeds: 0.9, 1.2 m/s)
   - actions: idle_natural, casual_look_around, laugh, sit_chair_idle
3. Apply loop-seam blending across the first and last 4 frames, verify every pose frame has 77 joints x 7 finite floats `[x,y,z,qx,qy,qz,qw]`, normalize quaternion norms, and clamp ground contact anomalies.
4. Export `/content/drive/MyDrive/aralia-colab-factory/exports/aralia_motionbricks_baked_pack.json` using schemaVersion `motionbricks-baked-pack-v1`.
5. Print a compact summary table (clip id, kind, mode/action, speedMps, frameCount, seamErrorDeg) and confirm the file passes Aralia's validator contract.
```
