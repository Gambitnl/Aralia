"""Make biome loops from a local, approved MOSS model snapshot.

This script never downloads a model. Install dependencies and approve all
downloads first. Each output keeps its prompt, model revision, and seam checks.
Listening is still required; seam measurements do not prove sound quality.
"""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re

# The Windows GPU path must not start Triton compilation.
os.environ.setdefault("TORCHDYNAMO_DISABLE", "1")
os.environ.setdefault("HF_HUB_OFFLINE", "1")

MODEL_ID = "OpenMOSS-Team/MOSS-SoundEffect-v2.0"
PROMPTS = {
    "forest": "Temperate forest ambience, gentle wind in leaves, distant birdsong, soft leaf rustle.",
    "plains": "Open grassland ambience, soft steady breeze through long grass, sparse distant small birds.",
    "wetland": "Wetland ambience, soft reeds in the breeze, distant frogs, gentle water ripples, quiet insects.",
    "jungle": "Tropical jungle ambience, dense soft insects, distant tropical birds, gentle canopy rustle.",
    "coastal": "Quiet natural coast ambience, steady gentle surf, light sea breeze, sparse distant seabirds.",
    "desert": "Remote sandy desert ambience, soft dry wind moving fine sand, quiet open air.",
    "mountain": "Remote mountain ambience, steady cool wind over rocky slopes, sparse distant birds.",
    "tundra": "Open frozen tundra ambience, low cold wind, soft dry snow drift, quiet and sparse.",
    "volcanic": "Distant volcanic terrain ambience, low steady natural rumble, soft wind and faint geothermal hiss.",
    "blight": "Desolate natural wasteland ambience, hollow low wind, occasional dry dead branch rustle.",
    "cave": "Quiet deep cave ambience, faint air movement, sparse distant water drips, soft natural cavern resonance.",
}
PROMPT_SUFFIX = " Continuous calm background ambience. No music, no speech, no voices, no footsteps."


def make_loop(samples, sample_rate, overlap_seconds=3.0, target_rms_db=-23.0):
    """Join tail to head inside the clip, then rotate to a continuous wrap.

    Cutting the tail alone would leave a new jump at the wrap. This order keeps
    the original head-to-middle transition at the output boundary instead.
    """
    import numpy as np

    samples = np.asarray(samples, dtype=np.float64)
    if samples.ndim == 1:
        samples = samples[:, None]
    overlap = round(sample_rate * overlap_seconds)
    if overlap < 2 or len(samples) <= 2 * overlap or not np.isfinite(samples).all():
        raise ValueError("Audio must be finite and longer than two overlap sections")
    angle = np.linspace(0, np.pi / 2, overlap)[:, None]
    joined = samples[-overlap:] * np.cos(angle) + samples[:overlap] * np.sin(angle)
    loop = np.concatenate((samples[overlap:-overlap], joined))
    loop -= np.mean(loop, axis=0, keepdims=True)
    rms = float(np.sqrt(np.mean(loop ** 2)))
    if rms < 1e-8:
        raise ValueError("Generated audio is silent")
    gain = 10 ** (target_rms_db / 20) / rms
    # Reject clipping instead of changing the loudness target for one biome.
    if float(np.max(np.abs(loop))) * gain >= 0.98:
        raise ValueError("RMS target would clip; review or regenerate this clip")
    return (loop * gain).astype(np.float32)


def seam_metrics(samples, sample_rate):
    """Report the decoded wrap; these values require a listening review."""
    import numpy as np

    mono = np.mean(samples, axis=1) if samples.ndim == 2 else samples
    count = round(sample_rate * 0.05)
    head, tail = mono[:count], mono[-count:]
    rms = lambda x: float(np.sqrt(np.mean(x.astype(np.float64) ** 2)))
    a = np.abs(np.fft.rfft(head * np.hanning(count)))
    b = np.abs(np.fft.rfft(tail * np.hanning(count)))
    denominator = float(np.linalg.norm(a) * np.linalg.norm(b))
    return {
        "head50msRms": rms(head), "tail50msRms": rms(tail),
        "spectrumCosineSimilarity": float(np.dot(a, b) / denominator) if denominator else 0,
        "wrapStep": float(abs(mono[-1] - mono[0])),
        "adjacentStepRms": rms(np.diff(mono)),
        "rmsDb": float(20 * np.log10(max(rms(mono), 1e-12))),
        "peak": float(np.max(np.abs(mono))),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", required=True, type=Path)
    parser.add_argument("--revision", required=True, help="Exact Hugging Face model commit")
    parser.add_argument("--code-revision", required=True, help="Exact MOSS source commit")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--family", choices=list(PROMPTS), action="append")
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--seed", type=int, default=71000)
    parser.add_argument("--steps", type=int, default=100)
    args = parser.parse_args()
    if not args.model_dir.is_dir():
        parser.error("--model-dir must be a local model snapshot; downloads are separate")
    for revision in (args.revision, args.code_revision):
        if not re.fullmatch(r"[0-9a-f]{40}", revision):
            parser.error("Each revision must be a full 40-character commit hash")

    import numpy as np
    import soundfile as sf
    import torch
    from moss_soundeffect_v2 import MossSoundEffectPipeline

    dtype = torch.float16 if args.device.startswith("cuda") else torch.float32
    pipe = MossSoundEffectPipeline.from_pretrained(str(args.model_dir), torch_dtype=dtype, device=args.device)
    args.output.mkdir(parents=True, exist_ok=True)
    manifest_path = args.output / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {"loops": {}}
    for index, (family, description) in enumerate(PROMPTS.items()):
        if args.family and family not in args.family:
            continue
        path = args.output / f"{family}.ogg"
        if path.exists():
            raise FileExistsError(f"Refuse to replace an existing loop: {path}")
        prompt, seed = description + PROMPT_SUFFIX, args.seed + index
        # The public wrapper forces bfloat16. Turing GPUs need float16, so call
        # the same engine with the same duration suffix under float16 autocast.
        with torch.inference_mode(), torch.autocast("cuda", dtype=dtype, enabled=args.device.startswith("cuda")):
            tensor = pipe.engine(
                prompt=f"{prompt} duration: 30.0s", negative_prompt="", seed=seed,
                cfg_scale=4.0, sigma_shift=5.0, num_inference_steps=args.steps,
                num_samples=pipe.sample_rate * 30, num_channels=1,
            )
        samples = tensor[0].detach().float().cpu().numpy().T
        loop = make_loop(samples, pipe.sample_rate)
        sf.write(str(path), loop, pipe.sample_rate, format="OGG", subtype="VORBIS")
        decoded, rate = sf.read(str(path), always_2d=True, dtype="float32")
        manifest["loops"][family] = {
            "family": family, "file": path.name, "model": MODEL_ID,
            "modelRevision": args.revision, "codeRevision": args.code_revision,
            "modelLicense": "Apache-2.0", "prompt": prompt,
            "seed": seed, "steps": args.steps, "cfgScale": 4.0, "sigmaShift": 5.0,
            "generatedSeconds": 30, "seconds": len(decoded) / rate, "sampleRate": rate,
            "overlapSeconds": 3, "targetRmsDb": -23, "encoder": "libsndfile OGG Vorbis default quality",
            "dtype": str(dtype), "bytes": path.stat().st_size,
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "generatedAt": datetime.now(timezone.utc).isoformat(),
            "seam": seam_metrics(decoded, rate), "listeningReview": "pending",
        }
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(manifest["loops"][family]), flush=True)
        del tensor
        if torch.cuda.is_available():
            torch.cuda.empty_cache()


if __name__ == "__main__":
    main()
