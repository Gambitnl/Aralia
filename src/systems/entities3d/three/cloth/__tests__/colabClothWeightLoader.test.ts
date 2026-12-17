/**
 * ============================================================================
 * UNIT TESTS FOR COLAB TINY-NEDO V3 CLOTH WEIGHT LOADER
 * ============================================================================
 *
 * WHAT THIS FILE TESTS:
 * - Real shipped `public/models/cloth/tiny_nedo_v3_w32.manifest.json` +
 *   `tiny_nedo_v3_w32.f32.bin` validate cleanly and match `tinyNedoV3Solver.ts`.
 * - Corrupted manifest metadata, wrong binary sizes, and NaN/Infinity float
 *   weights are rejected with clear errors before reaching WebGPU cloth passes.
 * ============================================================================
 */

import * as fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TINY_NEDO_V3_TOTAL_FLOATS } from '../tinyNedoV3Solver';
import {
  COLAB_TINY_NEDO_V3_BYTES,
  loadColabTinyNedoV3Weights,
  validateColabClothManifest,
} from '../colabClothWeightLoader';

const CLOTH_DIR = path.resolve(__dirname, '../../../../../../public/models/cloth');
const REAL_MANIFEST_PATH = path.join(CLOTH_DIR, 'tiny_nedo_v3_w32.manifest.json');
const REAL_BIN_PATH = path.join(CLOTH_DIR, 'tiny_nedo_v3_w32.f32.bin');

describe('colabClothWeightLoader', () => {
  it('validates and loads the shipped tiny_nedo_v3_w32 manifest and f32 binary', () => {
    const manifestJson = JSON.parse(fs.readFileSync(REAL_MANIFEST_PATH, 'utf8'));
    const bin = fs.readFileSync(REAL_BIN_PATH);

    const validated = validateColabClothManifest(manifestJson);
    expect(validated.total_elements).toBe(TINY_NEDO_V3_TOTAL_FLOATS);
    expect(validated.f32_bytes).toBe(COLAB_TINY_NEDO_V3_BYTES);

    const weights = loadColabTinyNedoV3Weights(manifestJson, bin);
    expect(weights.raw.length).toBe(TINY_NEDO_V3_TOTAL_FLOATS);
    expect(weights.w1.length).toBe(384);
    expect(weights.ws2_b.length).toBe(32);
  });

  it('rejects manifest drift, mismatched binary byte lengths, and non-finite weights', () => {
    const manifestJson = JSON.parse(fs.readFileSync(REAL_MANIFEST_PATH, 'utf8')) as Record<
      string,
      unknown
    >;
    const realBin = fs.readFileSync(REAL_BIN_PATH);

    // 1. Corrupt manifest width
    expect(() =>
      validateColabClothManifest({ ...manifestJson, width: 64 }),
    ).toThrow(/width=32/);

    // 2. Corrupt tensor offset
    const badTensors = {
      ...(manifestJson.tensors as Record<string, Record<string, unknown>>),
      w1: { offset: 4, length: 384, shape: [12, 32] },
    };
    expect(() =>
      validateColabClothManifest({ ...manifestJson, tensors: badTensors }),
    ).toThrow(/offset\/length mismatch/);

    // 3. Reject oversized or undersized buffers (must equal exact 53,536 bytes)
    const oversized = new ArrayBuffer(COLAB_TINY_NEDO_V3_BYTES + 4);
    expect(() => loadColabTinyNedoV3Weights(manifestJson, oversized)).toThrow(
      /exact binary length/,
    );

    // 4. Reject NaN weights inside an otherwise exact-size buffer
    const corruptedCopy = new Uint8Array(realBin.byteLength);
    corruptedCopy.set(realBin);
    new Float32Array(corruptedCopy.buffer)[17] = Number.NaN;
    expect(() => loadColabTinyNedoV3Weights(manifestJson, corruptedCopy)).toThrow(
      /non-finite float32 weight at index 17/,
    );
  });
});
