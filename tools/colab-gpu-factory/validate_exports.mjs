/**
 * ============================================================================
 * ARALIA COLAB GPU FACTORY — EXPORT ARTIFACT VALIDATOR
 * ============================================================================
 *
 * WHAT THIS SCRIPT DOES:
 * Validates exported artifacts produced by the three Colab GPU Factory tracks
 * before they are committed or loaded into Aralia's Vite runtime:
 *   - `--track motionbricks --input <baked_pack.json>`
 *   - `--track dialogue     --input <colab_llm_manifest.json>`
 *   - `--track cloth        --input <tiny_nedo_v3_w32.manifest.json>`
 *   - `--self-test`         Validates Aralia's shipped `public/models/cloth/`
 *                           Tiny-NeDO v3 binary + manifest plus synthetic
 *                           fixtures for Tracks 1 and 2.
 *
 * WHY IT EXISTS:
 * Catching binary offset drift, missing fields, NaN weights, or bad Ollama
 * task categories on the command line prevents broken Colab exports from ever
 * reaching World3D rendering or Ollama dialogue routing.
 * ============================================================================
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

export const BAKED_MOTION_BRICKS_SCHEMA = 'motionbricks-baked-pack-v1';
export const COLAB_OLLAMA_MANIFEST_SCHEMA = 'aralia-colab-llm-manifest-v1';
export const TINY_NEDO_V3_FORMAT = 'tiny-nedo-v3-3level-vcycle';
export const TINY_NEDO_V3_TOTAL_FLOATS = 13384;

export const ALLOWED_TASK_CATEGORIES = new Set(['dialogue', 'prose', 'judgment', 'utility']);

export const TINY_NEDO_V3_SPEC = {
  w1: { offset: 0, length: 384, shape: [12, 32] },
  b1: { offset: 384, length: 32, shape: [32] },
  w2: { offset: 416, length: 1024, shape: [32, 32] },
  b2: { offset: 1440, length: 32, shape: [32] },
  gamma1: { offset: 1472, length: 32, shape: [32] },
  beta1: { offset: 1504, length: 32, shape: [32] },
  proj_w: { offset: 1536, length: 1024, shape: [32, 32] },
  proj_b: { offset: 2560, length: 32, shape: [32] },
  w3: { offset: 2592, length: 2048, shape: [32, 64] },
  b3: { offset: 4640, length: 64, shape: [64] },
  w4: { offset: 4704, length: 2048, shape: [64, 32] },
  b4: { offset: 6752, length: 32, shape: [32] },
  d1_w: { offset: 6784, length: 1024, shape: [32, 32] },
  d1_b: { offset: 7808, length: 32, shape: [32] },
  d2_w: { offset: 7840, length: 128, shape: [32, 4] },
  d2_b: { offset: 7968, length: 4, shape: [4] },
  s1_w: { offset: 7972, length: 1024, shape: [32, 32] },
  s1_b: { offset: 8996, length: 32, shape: [32] },
  s2_w: { offset: 9028, length: 128, shape: [32, 4] },
  s2_b: { offset: 9156, length: 4, shape: [4] },
  wc1_w: { offset: 9160, length: 1024, shape: [32, 32] },
  wc1_b: { offset: 10184, length: 32, shape: [32] },
  wc2_w: { offset: 10216, length: 1024, shape: [32, 32] },
  wc2_b: { offset: 11240, length: 32, shape: [32] },
  ws1_w: { offset: 11272, length: 1024, shape: [32, 32] },
  ws1_b: { offset: 12296, length: 32, shape: [32] },
  ws2_w: { offset: 12328, length: 1024, shape: [32, 32] },
  ws2_b: { offset: 13352, length: 32, shape: [32] },
};

function fail(message) {
  throw new Error(message);
}

/** Validates Track 1 baked SOMA motion clip pack JSON. */
export function validateMotionBricksPack(pack) {
  if (!pack || typeof pack !== 'object') fail('MotionBricks pack must be a JSON object.');
  if (pack.schemaVersion !== BAKED_MOTION_BRICKS_SCHEMA) {
    fail(`Invalid schemaVersion "${pack.schemaVersion}"; expected "${BAKED_MOTION_BRICKS_SCHEMA}".`);
  }
  if (!Array.isArray(pack.clips) || pack.clips.length === 0) {
    fail('MotionBricks pack must contain a non-empty clips array.');
  }
  for (const clip of pack.clips) {
    if (!clip || typeof clip !== 'object') fail('Every clip must be an object.');
    if (typeof clip.id !== 'string' || !clip.id.trim()) fail('Clip missing non-empty id.');
    if (clip.kind !== 'locomotion' && clip.kind !== 'action') {
      fail(`Clip "${clip.id}" has invalid kind "${clip.kind}".`);
    }
    if (typeof clip.sampleRate !== 'number' || clip.sampleRate <= 0) {
      fail(`Clip "${clip.id}" must have positive sampleRate.`);
    }
    if (!Array.isArray(clip.frames) || clip.frames.length === 0) {
      fail(`Clip "${clip.id}" must have non-empty frames.`);
    }
    for (let f = 0; f < clip.frames.length; f += 1) {
      const frame = clip.frames[f];
      if (!Array.isArray(frame) || frame.length === 0) {
        fail(`Clip "${clip.id}" frame ${f} must be a non-empty SOMA joint array.`);
      }
      for (let j = 0; j < frame.length; j += 1) {
        const joint = frame[j];
        if (!Array.isArray(joint) || joint.length !== 7 || !joint.every(Number.isFinite)) {
          fail(`Clip "${clip.id}" frame ${f} joint ${j} must be 7 finite numbers.`);
        }
      }
    }
  }
  return { clipCount: pack.clips.length };
}

/** Validates Track 2 Colab LLM GGUF & eval manifest JSON. */
export function validateDialogueManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') fail('Dialogue manifest must be an object.');
  if (manifest.schemaVersion !== COLAB_OLLAMA_MANIFEST_SCHEMA) {
    fail(
      `Invalid schemaVersion "${manifest.schemaVersion}"; expected "${COLAB_OLLAMA_MANIFEST_SCHEMA}".`,
    );
  }
  if (!Array.isArray(manifest.models) || manifest.models.length === 0) {
    fail('Dialogue manifest must contain at least one model entry.');
  }
  for (const entry of manifest.models) {
    if (!entry || typeof entry !== 'object') fail('Model entry must be an object.');
    if (typeof entry.ollamaTag !== 'string' || !entry.ollamaTag.trim()) {
      fail('Model entry missing ollamaTag.');
    }
    if (!ALLOWED_TASK_CATEGORIES.has(entry.category)) {
      fail(`Model "${entry.ollamaTag}" has unsupported category "${entry.category}".`);
    }
    if (!Array.isArray(entry.taskTypes) || entry.taskTypes.length === 0) {
      fail(`Model "${entry.ollamaTag}" must list at least one TaskType.`);
    }
    if (!entry.params || !Number.isFinite(entry.params.temperature) || !Number.isFinite(entry.params.numCtx)) {
      fail(`Model "${entry.ollamaTag}" missing valid sampling params.`);
    }
  }
  return { modelCount: manifest.models.length };
}

/** Validates Track 3 Tiny-NeDO v3 manifest + matching `.f32.bin` buffer. */
export function validateClothManifestAndBinary(manifest, binBuffer) {
  if (!manifest || typeof manifest !== 'object') fail('Cloth manifest must be an object.');
  if (manifest.format !== TINY_NEDO_V3_FORMAT) {
    fail(`Invalid format "${manifest.format}"; expected "${TINY_NEDO_V3_FORMAT}".`);
  }
  if (manifest.width !== 32 || manifest.mlp_mult !== 2 || manifest.depth !== 1) {
    fail('Cloth manifest dimensions must be width=32, mlp_mult=2, depth=1.');
  }
  if (manifest.total_elements !== TINY_NEDO_V3_TOTAL_FLOATS) {
    fail(`Expected total_elements=${TINY_NEDO_V3_TOTAL_FLOATS}, got ${manifest.total_elements}.`);
  }
  if (!manifest.tensors || typeof manifest.tensors !== 'object') {
    fail('Cloth manifest missing tensors map.');
  }
  for (const [name, expected] of Object.entries(TINY_NEDO_V3_SPEC)) {
    const actual = manifest.tensors[name];
    if (!actual) fail(`Missing tensor "${name}" in cloth manifest.`);
    if (actual.offset !== expected.offset || actual.length !== expected.length) {
      fail(`Tensor "${name}" offset/length mismatch: expected ${expected.offset}+${expected.length}.`);
    }
    if (JSON.stringify(actual.shape) !== JSON.stringify(expected.shape)) {
      fail(`Tensor "${name}" shape mismatch: expected ${JSON.stringify(expected.shape)}.`);
    }
  }

  const expectedBytes = TINY_NEDO_V3_TOTAL_FLOATS * 4;
  if (binBuffer.byteLength !== expectedBytes) {
    fail(`Binary weight file must be ${expectedBytes} bytes, got ${binBuffer.byteLength}.`);
  }
  const view = new Float32Array(
    binBuffer.buffer,
    binBuffer.byteOffset,
    TINY_NEDO_V3_TOTAL_FLOATS,
  );
  for (let i = 0; i < view.length; i += 1) {
    if (!Number.isFinite(view[i])) {
      fail(`Non-finite float32 weight detected at index ${i}.`);
    }
  }
  return { tensorCount: Object.keys(TINY_NEDO_V3_SPEC).length, totalFloats: view.length };
}

function runSelfTest() {
  // 1. Validate the real shipped Tiny-NeDO v3 weights in public/models/cloth/
  const manifestPath = path.join(REPO_ROOT, 'public/models/cloth/tiny_nedo_v3_w32.manifest.json');
  const binPath = path.join(REPO_ROOT, 'public/models/cloth/tiny_nedo_v3_w32.f32.bin');
  const clothManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const clothBin = fs.readFileSync(binPath);
  const clothResult = validateClothManifestAndBinary(clothManifest, clothBin);

  // 2. Validate synthetic Track 1 fixture
  const syntheticFrame = Array.from({ length: 77 }, () => [0, 1, 0, 0, 0, 0, 1]);
  const mbResult = validateMotionBricksPack({
    schemaVersion: BAKED_MOTION_BRICKS_SCHEMA,
    generatedBy: 'colab-self-test',
    clips: [
      {
        id: 'walk_cruise_1_5',
        kind: 'locomotion',
        mode: 'walk',
        speedMps: 1.5,
        sampleRate: 30,
        loopSeamless: true,
        frames: [syntheticFrame, syntheticFrame],
      },
    ],
  });

  // 3. Validate synthetic Track 2 fixture
  const llmResult = validateDialogueManifest({
    schemaVersion: COLAB_OLLAMA_MANIFEST_SCHEMA,
    generatedAt: '2026-12-15T00:00:00Z',
    models: [
      {
        ollamaTag: 'aralia-dialogue-q4:latest',
        baseModel: 'Qwen/Qwen2.5-7B-Instruct',
        quantization: 'Q4_K_M',
        category: 'dialogue',
        taskTypes: ['npc_dialogue', 'companion_banter'],
        params: {
          temperature: 0.4,
          topP: 0.9,
          repeatPenalty: 1.08,
          numCtx: 4096,
          numPredict: 120,
        },
        evalMetrics: { jsonCompliance: 0.98, averageLatencyMs: 240 },
      },
    ],
  });

  console.log(
    JSON.stringify({
      ok: true,
      selfTest: {
        cloth: clothResult,
        motionbricks: mbResult,
        dialogue: llmResult,
      },
    }),
  );
}

function parseCliArgs(argv) {
  const args = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--self-test') {
      args.set('selfTest', 'true');
    } else if (token.startsWith('--') && i + 1 < argv.length) {
      args.set(token.slice(2), argv[i + 1]);
      i += 1;
    }
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = parseCliArgs(process.argv.slice(2));
  try {
    if (args.has('selfTest')) {
      runSelfTest();
      process.exit(0);
    }
    const track = args.get('track');
    const inputPath = args.get('input');
    if (!track || !inputPath) {
      console.error('Usage: validate_exports.mjs --self-test | --track <motionbricks|dialogue|cloth> --input <path>');
      process.exit(2);
    }
    const resolvedInput = path.resolve(process.cwd(), inputPath);
    const parsed = JSON.parse(fs.readFileSync(resolvedInput, 'utf8'));
    if (track === 'motionbricks') {
      console.log(JSON.stringify({ ok: true, track, ...validateMotionBricksPack(parsed) }));
    } else if (track === 'dialogue') {
      console.log(JSON.stringify({ ok: true, track, ...validateDialogueManifest(parsed) }));
    } else if (track === 'cloth') {
      const binPath = path.join(path.dirname(resolvedInput), 'tiny_nedo_v3_w32.f32.bin');
      const binBuffer = fs.readFileSync(binPath);
      console.log(JSON.stringify({ ok: true, track, ...validateClothManifestAndBinary(parsed, binBuffer) }));
    } else {
      throw new Error(`Unknown track "${track}".`);
    }
  } catch (err) {
    console.error(`[validate_exports] ERROR: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
