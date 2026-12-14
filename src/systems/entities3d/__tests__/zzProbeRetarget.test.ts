import { describe, it } from 'vitest';
import { somaFramesToEngine6PoseSamples } from '../character/motionBricks/somaRetarget';
import { buildAnatomicalContract } from '../character/anatomicalContract';
import * as fs from 'node:fs';

const SOMA_FRAMES = 'G:/AraliaScratch/.agent/scratch/soma-run-frames.json';

describe('zzProbeRetarget', () => {
  // Probe data lives in local scratch; skip cleanly on machines without it.
  it.skipIf(!fs.existsSync(SOMA_FRAMES))('reports euler magnitudes for real SOMA run frames', () => {
    const data = JSON.parse(fs.readFileSync(SOMA_FRAMES, 'utf8'));
    const contract = buildAnatomicalContract('human', 'male');
    const frames = data.frames;
    const samples = somaFramesToEngine6PoseSamples(contract, frames);
    const maxE: Record<string, number> = {};
    let maxAny = 0;
    let maxBone = '';
    for (const s of samples) {
      for (const [bone, r] of Object.entries(s.rotations)) {
        const m = Math.max(Math.abs(r.rx), Math.abs(r.ry), Math.abs(r.rz));
        if ((maxE[bone] ?? 0) < m) maxE[bone] = m;
        if (m > maxAny) { maxAny = m; maxBone = bone; }
      }
    }
    const entries = Object.entries(maxE).sort((a, b) => b[1] - a[1]);
    console.log('SAMPLES', samples.length);
    console.log('TOP', JSON.stringify(entries.slice(0, 15)));
    console.log('MAXANY', maxBone, maxAny.toFixed(3));
    console.log('HIPOFF', JSON.stringify(samples[0].hipPositionOffset), JSON.stringify(samples[samples.length - 1].hipPositionOffset));
  });
});
