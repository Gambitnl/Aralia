/**
 * ============================================================================
 * COLAB GPU FACTORY — TINY-NEDO V3 NEURAL CLOTH WEIGHT LOADER
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * Validates and loads Colab-trained Tiny-NeDO v3 (`width=32, mlp_mult=2,
 * depth=1`) `.manifest.json` + `.f32.bin` pairs before handing them to
 * Aralia's `parseTinyNedoV3Weights()` runtime solver.
 *
 * WHY IT EXISTS:
 * Training 3-level V-cycle neural cloth optimizers happens externally on Colab
 * GPUs. Any subtle tensor reordering, width change, or NaN export would corrupt
 * cloth simulation silently. Checking all 28 tensor offsets/lengths/shapes
 * and every float32 value up front guarantees drop-in binary compatibility with
 * `public/models/cloth/tiny_nedo_v3_w32.manifest.json` and `tinyNedoV3Solver.ts`.
 *
 * HOW IT CONNECTS:
 * - Reuses `TINY_NEDO_V3_TOTAL_FLOATS`, `TINY_NEDO_V3_WIDTH`, and
 *   `parseTinyNedoV3Weights` from `./tinyNedoV3Solver`.
 * - Tested by `__tests__/colabClothWeightLoader.test.ts` against the real
 *   shipped binary in `public/models/cloth/`.
 * ============================================================================
 */

import {
  TINY_NEDO_V3_INITIAL_SCALE,
  TINY_NEDO_V3_NORM_EPS,
  TINY_NEDO_V3_TOTAL_FLOATS,
  TINY_NEDO_V3_WIDTH,
  parseTinyNedoV3Weights,
  type TinyNedoV3Weights,
} from './tinyNedoV3Solver';

// ============================================================================
// Canonical Tensor Specification (28 tensors = 13,384 float32 weights)
// ============================================================================

export const COLAB_TINY_NEDO_V3_FORMAT = 'tiny-nedo-v3-3level-vcycle';
export const COLAB_TINY_NEDO_V3_BYTES = TINY_NEDO_V3_TOTAL_FLOATS * 4;

export interface ColabClothTensorEntry {
  offset: number;
  length: number;
  shape: number[];
}

export interface ColabTinyNedoV3Manifest {
  format: typeof COLAB_TINY_NEDO_V3_FORMAT;
  width: number;
  mlp_mult: number;
  depth: number;
  initial_scale?: number;
  norm_eps?: number;
  tensors: Record<string, ColabClothTensorEntry>;
  total_elements: number;
  f32_bytes?: number;
}

const EXPECTED_TENSOR_SPEC: Readonly<
  Record<
    keyof Omit<TinyNedoV3Weights, 'raw'>,
    { offset: number; length: number; shape: readonly number[] }
  >
> = {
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

// ============================================================================
// Validation & Binary Parsing
// ============================================================================

/**
 * Verifies that a parsed JSON manifest exported by Colab matches Aralia's
 * Tiny-NeDO v3 3-level V-cycle architecture and all 28 tensor offsets/shapes.
 */
export function validateColabClothManifest(input: unknown): ColabTinyNedoV3Manifest {
  if (!input || typeof input !== 'object') {
    throw new Error('colabClothWeightLoader: manifest must be an object');
  }
  const obj = input as Record<string, unknown>;

  if (obj.format !== COLAB_TINY_NEDO_V3_FORMAT) {
    throw new Error(
      `colabClothWeightLoader: unsupported format "${String(obj.format)}" (expected "${COLAB_TINY_NEDO_V3_FORMAT}")`,
    );
  }
  if (obj.width !== TINY_NEDO_V3_WIDTH || obj.mlp_mult !== 2 || obj.depth !== 1) {
    throw new Error(
      `colabClothWeightLoader: expected width=${TINY_NEDO_V3_WIDTH}, mlp_mult=2, depth=1`,
    );
  }
  if (obj.total_elements !== TINY_NEDO_V3_TOTAL_FLOATS) {
    throw new Error(
      `colabClothWeightLoader: expected total_elements=${TINY_NEDO_V3_TOTAL_FLOATS}, got ${String(obj.total_elements)}`,
    );
  }
  if (obj.f32_bytes !== undefined && obj.f32_bytes !== COLAB_TINY_NEDO_V3_BYTES) {
    throw new Error(
      `colabClothWeightLoader: expected f32_bytes=${COLAB_TINY_NEDO_V3_BYTES}, got ${String(obj.f32_bytes)}`,
    );
  }
  if (!obj.tensors || typeof obj.tensors !== 'object') {
    throw new Error('colabClothWeightLoader: manifest missing tensors map');
  }

  const tensors = obj.tensors as Record<string, unknown>;
  const validatedTensors: Record<string, ColabClothTensorEntry> = {};

  for (const [name, expected] of Object.entries(EXPECTED_TENSOR_SPEC)) {
    const rawEntry = tensors[name];
    if (!rawEntry || typeof rawEntry !== 'object') {
      throw new Error(`colabClothWeightLoader: missing tensor "${name}"`);
    }
    const entry = rawEntry as Record<string, unknown>;
    if (entry.offset !== expected.offset || entry.length !== expected.length) {
      throw new Error(
        `colabClothWeightLoader: tensor "${name}" offset/length mismatch (expected ${expected.offset}+${expected.length})`,
      );
    }
    if (
      !Array.isArray(entry.shape) ||
      entry.shape.length !== expected.shape.length ||
      entry.shape.some((dim, i) => dim !== expected.shape[i])
    ) {
      throw new Error(
        `colabClothWeightLoader: tensor "${name}" shape mismatch (expected ${JSON.stringify(expected.shape)})`,
      );
    }
    validatedTensors[name] = {
      offset: entry.offset as number,
      length: entry.length as number,
      shape: [...(entry.shape as number[])],
    };
  }

  return {
    format: COLAB_TINY_NEDO_V3_FORMAT,
    width: TINY_NEDO_V3_WIDTH,
    mlp_mult: 2,
    depth: 1,
    initial_scale:
      typeof obj.initial_scale === 'number' ? obj.initial_scale : TINY_NEDO_V3_INITIAL_SCALE,
    norm_eps: typeof obj.norm_eps === 'number' ? obj.norm_eps : TINY_NEDO_V3_NORM_EPS,
    tensors: validatedTensors,
    total_elements: TINY_NEDO_V3_TOTAL_FLOATS,
    f32_bytes: COLAB_TINY_NEDO_V3_BYTES,
  };
}

/**
 * Validates both the manifest metadata and the raw float32 weight buffer,
 * rejecting mismatched byte lengths or non-finite values before returning typed
 * slices from `parseTinyNedoV3Weights()`.
 */
export function loadColabTinyNedoV3Weights(
  manifestInput: unknown,
  binaryBuffer: ArrayBuffer | ArrayBufferView,
): TinyNedoV3Weights {
  validateColabClothManifest(manifestInput);

  if (binaryBuffer.byteLength !== COLAB_TINY_NEDO_V3_BYTES) {
    throw new Error(
      `colabClothWeightLoader: expected exact binary length ${COLAB_TINY_NEDO_V3_BYTES} bytes, got ${binaryBuffer.byteLength}`,
    );
  }

  const parsed = parseTinyNedoV3Weights(binaryBuffer);
  for (let i = 0; i < parsed.raw.length; i += 1) {
    if (!Number.isFinite(parsed.raw[i])) {
      throw new Error(`colabClothWeightLoader: non-finite float32 weight at index ${i}`);
    }
  }
  return parsed;
}
