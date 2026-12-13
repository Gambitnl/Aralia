import { describe, it } from 'vitest';
import * as THREE from 'three';
import { buildAnatomicalContract } from '../character/anatomicalContract';
import { buildCharacterBody } from '../character/bodyGeometry';

// Probe: dentition adds ~250 ivory verts on organic faces, zero on constructs
// and avian (beaked) skulls.
function countIvory(race: string, sex: Parameters<typeof buildAnatomicalContract>[1], seed: string): number {
  const contract = buildAnatomicalContract(race, sex, {}, seed);
  const body = buildCharacterBody(contract, {});
  const col = body.bodyMesh.geometry.getAttribute('color');
  const ivory = new THREE.Color('#f0e7d2');
  // tintColor multiplies; tip verts use mul 1.02 -> clamp near ivory. Compare
  // against the two extreme tints used (gumShade..1.02 range).
  let n = 0;
  for (let i = 0; i < col.count; i++) {
    const r = col.getX(i), g = col.getY(i), b = col.getZ(i);
    const nearIvory =
      Math.abs(r - ivory.r) < 0.05 && Math.abs(g - ivory.g) < 0.05 && Math.abs(b - ivory.b) < 0.05;
    const warmPale = r > 0.75 && g > 0.68 && b > 0.5 && r >= g && g >= b;
    if (nearIvory || warmPale) n++;
  }
  return n;
}

describe('zzProbeTeeth', () => {
  it('reports ivory/dental vert counts per race', () => {
    for (const [race, sex] of [
      ['human', 'male'],
      ['tabaxi', 'male'],
      ['kenku', 'male'],
      ['warforged', 'male'],
      ['elf', 'female'],
    ] as const) {
      console.log(`${race}/${sex}: dental-ish verts=${countIvory(race, sex, `teeth-${race}`)}`);
    }
  });
});
