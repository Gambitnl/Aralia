/**
 * Unit tests for `ClothClippingDiagnostics`: verifies anatomical zone
 * classification, vertex & quad-center penetration detection, inter-leg
 * wedge detection, rolling 3-second peak tracking, and peak reset.
 */
import { describe, expect, it } from 'vitest';
import {
  ClothClippingDiagnostics,
  classifyCapeRowZone,
  gradeClippingStatus,
  requestClothDiagnosticsReset,
  type ClothDiagAnchorFrame,
} from '../clothClippingDiagnostics';

const UPRIGHT_FRAME: ClothDiagAnchorFrame = {
  anchorX: 0,
  anchorY: 1.25,
  anchorZ: 0,
  rearX: 0,
  rearY: 0,
  rearZ: -1,
  latX: 1,
  latZ: 0,
  upY: 1.0,
};

describe('ClothClippingDiagnostics', () => {
  it('classifies cape rows into shoulder, torso, tunicHem, and legs', () => {
    expect(classifyCapeRowZone(0)).toBe('shoulder');
    expect(classifyCapeRowZone(5)).toBe('shoulder');
    expect(classifyCapeRowZone(6)).toBe('torso');
    expect(classifyCapeRowZone(13)).toBe('torso');
    expect(classifyCapeRowZone(14)).toBe('tunicHem');
    expect(classifyCapeRowZone(21)).toBe('tunicHem');
    expect(classifyCapeRowZone(22)).toBe('legs');
    expect(classifyCapeRowZone(35)).toBe('legs');
  });

  it('grades CLEAN, MINOR, and CLIPPING accurately', () => {
    expect(gradeClippingStatus(0, 0, 0, 0)).toBe('CLEAN');
    expect(gradeClippingStatus(2, 1, 0, 2.5)).toBe('MINOR');
    expect(gradeClippingStatus(0, 0, 1, 0)).toBe('CLIPPING');
    expect(gradeClippingStatus(1, 0, 0, 5.0)).toBe('CLIPPING');
  });

  it('detects surface clips, inter-leg wedging, rolling peaks, and resets', () => {
    const rows = 24;
    const cols = 4;
    const count = rows * cols;
    const pos = new Float32Array(count * 3);
    const pinMask = new Uint8Array(count);

    // Build a clean cape hanging safely behind the character at z = -0.25.
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (r === 0) pinMask[i] = 1;
        pos[i * 3] = (c - 1.5) * 0.08;
        pos[i * 3 + 1] = 1.4 - r * 0.05;
        pos[i * 3 + 2] = -0.25;
      }
    }

    const diag = new ClothClippingDiagnostics('cape', rows, cols, false);
    const cleanSampler = (_x: number, _y: number, _z: number, out4: Float64Array) => {
      out4[0] = 0.02; // 20 mm outside surface
      out4[1] = 0;
      out4[2] = 0;
      out4[3] = -1;
      return true;
    };

    const r1 = diag.scan(pos, pinMask, cleanSampler, UPRIGHT_FRAME, 1000, 0)!;
    expect(r1.status).toBe('CLEAN');
    expect(r1.clippedVerts).toBe(0);
    expect(r1.wedgedVerts).toBe(0);

    // Push a lower-cape vertex (row 20, col 1) forward between the legs (z = 0.01).
    const wedgeIdx = 20 * cols + 1;
    pos[wedgeIdx * 3] = 0.02;
    pos[wedgeIdx * 3 + 1] = 0.45;
    pos[wedgeIdx * 3 + 2] = 0.01;

    // Make a shoulder vertex (row 2, col 0) clip 6 mm inside the body.
    const shoulderIdx = 2 * cols + 0;
    const sx = pos[shoulderIdx * 3];
    const sy = pos[shoulderIdx * 3 + 1];

    const clipSampler = (x: number, y: number, _z: number, out4: Float64Array) => {
      if (Math.abs(x - sx) < 1e-4 && Math.abs(y - sy) < 1e-4) {
        out4[0] = -0.006; // 6 mm penetration
        return true;
      }
      out4[0] = 0.02;
      return true;
    };

    const r2 = diag.scan(pos, pinMask, clipSampler, UPRIGHT_FRAME, 1200, 0)!;
    expect(r2.clippedVerts).toBe(1);
    expect(r2.zones.shoulder).toBeGreaterThanOrEqual(1);
    expect(r2.worstDepthMm).toBeCloseTo(6.0, 2);
    expect(r2.wedgedVerts).toBe(1);
    expect(r2.status).toBe('CLIPPING');

    // Even if the next frame is clean, rolling 3-second peaks still remember the clip!
    pos[wedgeIdx * 3 + 2] = -0.25;
    const r3 = diag.scan(pos, pinMask, cleanSampler, UPRIGHT_FRAME, 1500, 0)!;
    expect(r3.clippedVerts).toBe(0);
    expect(r3.wedgedVerts).toBe(0);
    expect(r3.peakClippedVerts).toBe(1);
    expect(r3.peakWedgedVerts).toBe(1);
    expect(r3.status).toBe('CLIPPING');

    // Requesting a reset clears the peak window cleanly.
    requestClothDiagnosticsReset();
    const r4 = diag.scan(pos, pinMask, cleanSampler, UPRIGHT_FRAME, 1600, 0)!;
    expect(r4.peakClippedVerts).toBe(0);
    expect(r4.peakWedgedVerts).toBe(0);
    expect(r4.status).toBe('CLEAN');

    diag.dispose();
  });
});
