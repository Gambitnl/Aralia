import { describe, it } from 'vitest';
import { buildAnatomicalContract, resolveBodyParameters } from '../character/anatomicalContract';
import { buildCharacterBody } from '../character/bodyGeometry';

// Probe: verifies scalp hair geometry is emitted per race/sex and reports
// vertex counts in the cranial region for eyeball diffing.
describe('zzProbeHair', () => {
  it('reports hairStyle defaults and cranial vertex counts', () => {
    const cases: Array<[string, 'male' | 'female']> = [
      ['human', 'male'],
      ['human', 'female'],
      ['elf', 'female'],
      ['dwarf', 'male'],
      ['halfling', 'female'],
      ['warforged', 'male'],
      ['minotaur', 'male'],
      ['tabaxi', 'female'],
      ['tiefling', 'male'],
      ['aarakocra', 'male'],
    ];
    for (const [race, sex] of cases) {
      const { params } = resolveBodyParameters(race, sex, {}, `hair-${race}-${sex}`);
      const contract = buildAnatomicalContract(race, sex, {}, `hair-${race}-${sex}`);
      const body = buildCharacterBody(contract, { hairHex: '#cc4422' });
      const pos = body.bodyMesh.geometry.getAttribute('position');
      const col = body.bodyMesh.geometry.getAttribute('color');
      const headY = contract.jointMap['head'].worldPos[1];
      const topY = contract.landmarks.cranialVertex[1];
      let hairVerts = 0;
      let hairLike = 0;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        if (y > headY - 0.02) {
          hairVerts++;
          const r = col.getX(i), g = col.getY(i), b = col.getZ(i);
          // #cc4422 -> r dominant
          if (r > 0.45 && r > g * 1.8 && r > b * 1.8) hairLike++;
        }
      }
      // Delta vs bald override isolates exactly the hair vertex count.
      const bald = buildCharacterBody(
        buildAnatomicalContract(race, sex, { hairStyle: 0 }, `hair-${race}-${sex}`),
        { hairHex: '#cc4422' },
      );
      const hairDelta = pos.count - bald.bodyMesh.geometry.getAttribute('position').count;
      console.log(
        `${race}/${sex} hairStyle=${params.hairStyle.toFixed(2)} verts=${pos.count} hairDelta=${hairDelta} hairColored=${hairLike}`,
      );
    }
  });
});
