import { describe, it } from 'vitest';
import { buildAnatomicalContract } from '../character/anatomicalContract';
import { buildCharacterBody } from '../character/bodyGeometry';

// Probe: confirms brow tuft vertices land in the expected band above each eye.
describe('zzProbeBrows', () => {
  it('counts hair-colored vertices in the brow band', () => {
    for (const [race, sex] of [
      ['human', 'male'],
      ['warforged', 'male'],
    ] as const) {
      const contract = buildAnatomicalContract(race, sex, {}, `brow-${race}-${sex}`);
      const body = buildCharacterBody(contract, { hairHex: '#cc4422' });
      const pos = body.bodyMesh.geometry.getAttribute('position');
      const col = body.bodyMesh.geometry.getAttribute('color');
      const headY = contract.jointMap['head'].worldPos[1];
      const headH = contract.landmarks.cranialVertex[1] - headY;
      const yLo = headY + headH * 0.45;
      const yHi = headY + headH * 0.68;
      let browBand = 0;
      let hairTotal = 0;
      for (let i = 0; i < pos.count; i++) {
        const r = col.getX(i), g = col.getY(i), b = col.getZ(i);
        // Tight hair-dye signature: red-dominant, low green/blue. Resolved skin
        // tones can be ruddy but keep higher blue than dyed hair.
        if (!(r > 0.5 && g < 0.32 && b < 0.17 && r > g * 2.2)) continue;
        hairTotal++;
        const y = pos.getY(i);
        if (y > yLo && y < yHi) browBand++;
      }
      console.log(
        `${race}/${sex} headH=${headH.toFixed(3)} hairColored=${hairTotal} browBand=${browBand} (expect ~148 for organic, 0 for construct)`,
      );
    }
  });
});
