/**
 * @file appearance.test.ts — the race appearance customizer's guarantees:
 * every race offers a valid option set, every offered build resolves to a
 * registered part, chosen fields land on the blueprint, unset fields keep
 * the seeded look, and the character seam carries the look.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { ALL_RACES_DATA } from '../../../data/races';
import { generateEntityBlueprint } from '../generateEntityBlueprint';
import { recipeFromCharacter } from '../recipeFromCharacter';
import { registerAllParts } from '../parts';
import { getPart } from '../registry';
import {
  appearanceOptionsForRace,
  defaultStylesForRace,
  formatHeightFt,
  randomAppearance,
  HAIR_PART_BY_STYLE,
  BEARD_PART_BY_STYLE,
  HORN_PART_BY_STYLE,
} from '../appearance';
import type { EntityAppearance } from '../types';
import type { PlayerCharacter } from '../../../types/character';

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('entities3d race appearance customizer', () => {
  beforeAll(() => {
    registerAllParts();
  });

  it('offers a valid option set for EVERY race id', () => {
    const raceIds = Object.keys(ALL_RACES_DATA);
    expect(raceIds.length).toBeGreaterThan(100);
    for (const raceId of raceIds) {
      const o = appearanceOptionsForRace(raceId);
      expect(o.skinTones.length, `${raceId} skin`).toBeGreaterThan(0);
      expect(o.eyeTones.length, `${raceId} eyes`).toBeGreaterThan(0);
      expect(o.heightRangeFt[0]).toBeLessThan(o.heightRangeFt[1]);
      expect(o.bulkRange[0]).toBeLessThan(o.bulkRange[1]);
      // hair fields come as a set: tones, styles and beards together or none
      expect(o.hairStyles.length > 0).toBe(o.hairTones.length > 0);
      expect(o.beards.length > 0).toBe(o.hairTones.length > 0);
      for (const hex of [...o.skinTones, ...o.eyeTones, ...o.hairTones]) {
        expect(hex, `${raceId} swatch ${hex}`).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  it('every offered build names a registered part', () => {
    for (const id of [...Object.values(HAIR_PART_BY_STYLE), ...Object.values(BEARD_PART_BY_STYLE), ...Object.values(HORN_PART_BY_STYLE)]) {
      expect(() => getPart(id), id).not.toThrow();
    }
  });

  it('a random look for EVERY race builds a blueprint whose parts all resolve', () => {
    const rng = seeded(7);
    for (const raceId of Object.keys(ALL_RACES_DATA)) {
      const options = appearanceOptionsForRace(raceId);
      const look = randomAppearance(options, rng);
      const bp = generateEntityBlueprint({ kind: 'humanoid', raceId, classId: 'fighter', seed: `look:${raceId}`, appearance: look });
      for (const part of bp.parts) {
        expect(() => getPart(part.partId), `${raceId} part ${part.partId}`).not.toThrow();
      }
      expect(bp.palette.skinHex).toBe(look.skinHex);
      expect(bp.palette.eyeHex).toBe(look.eyeHex);
      if (options.hairTones.length > 0) {
        expect(bp.palette.hairHex).toBe(look.hairHex);
      }
    }
  });

  it('height and build land at the ends of the species band', () => {
    const base = { kind: 'humanoid', raceId: 'human', classId: 'wizard', seed: 'band' } as const;
    const [lo, hi] = appearanceOptionsForRace('human').heightRangeFt;
    expect(generateEntityBlueprint({ ...base, appearance: { height: 0 } }).frame.heightFt).toBeCloseTo(lo, 6);
    expect(generateEntityBlueprint({ ...base, appearance: { height: 1 } }).frame.heightFt).toBeCloseTo(hi, 6);
    const [blo, bhi] = appearanceOptionsForRace('human').bulkRange;
    expect(generateEntityBlueprint({ ...base, appearance: { build: 0 } }).frame.bulk).toBeCloseTo(blo, 6);
    expect(generateEntityBlueprint({ ...base, appearance: { build: 1 } }).frame.bulk).toBeCloseTo(bhi, 6);
    // out-of-band values clamp, they never leave the species
    expect(generateEntityBlueprint({ ...base, appearance: { height: 4 } }).frame.heightFt).toBeCloseTo(hi, 6);
  });

  it('an unset field keeps the seeded value; an empty look is today\'s body', () => {
    const base = { kind: 'humanoid', raceId: 'wood_elf', classId: 'ranger', seed: 'keep-seed' } as const;
    const plain = generateEntityBlueprint(base);
    const empty = generateEntityBlueprint({ ...base, appearance: {} });
    expect(empty).toEqual(plain);
    const skinOnly = generateEntityBlueprint({ ...base, appearance: { skinHex: '#123456' } });
    expect(skinOnly.palette.skinHex).toBe('#123456');
    expect(skinOnly.palette.eyeHex).toBe(plain.palette.eyeHex);
    expect(skinOnly.palette.hairHex).toBe(plain.palette.hairHex);
    expect(skinOnly.frame).toEqual(plain.frame);
  });

  it('is deterministic with a look', () => {
    const recipe = { kind: 'humanoid', raceId: 'hill_dwarf', classId: 'cleric', seed: 'd', appearance: { hairStyle: 'long', beard: 'full', height: 0.3 } } as const;
    expect(generateEntityBlueprint(recipe)).toEqual(generateEntityBlueprint(recipe));
  });

  it('swaps horns, beards and hair as parts', () => {
    const tiefling = generateEntityBlueprint({ kind: 'humanoid', raceId: 'infernal_tiefling', classId: 'warlock', seed: 't', appearance: { horns: 'ram', hairStyle: 'mohawk', hairHex: '#2e1a3a' } });
    expect(tiefling.parts.some((p) => p.partId === 'hornsRam')).toBe(true);
    expect(tiefling.parts.some((p) => p.partId === 'hornsCurved')).toBe(false);
    const hair = tiefling.parts.find((p) => p.partId === 'hairMohawk');
    expect(hair?.params?.colorHex).toBe('#2e1a3a');

    const dwarf = generateEntityBlueprint({ kind: 'humanoid', raceId: 'hill_dwarf', classId: 'fighter', seed: 'd', appearance: { beard: 'none' } });
    expect(dwarf.parts.some((p) => p.partId === 'beardMesh')).toBe(false);
    const dwarfShort = generateEntityBlueprint({ kind: 'humanoid', raceId: 'hill_dwarf', classId: 'fighter', seed: 'd', appearance: { beard: 'short' } });
    expect(dwarfShort.parts.filter((p) => p.partId === 'beardField')).toHaveLength(1);
    expect(dwarfShort.parts.some((p) => p.partId === 'beardMesh')).toBe(false);

    const bald = generateEntityBlueprint({ kind: 'humanoid', raceId: 'human', classId: 'fighter', seed: 'h', appearance: { hairStyle: 'bald' } });
    expect(bald.parts.some((p) => p.partId.startsWith('hair'))).toBe(false);
  });

  it('a hairless species ignores hair fields and offers none', () => {
    const options = appearanceOptionsForRace('red_dragonborn');
    expect(options.hairStyles).toHaveLength(0);
    expect(options.beards).toHaveLength(0);
    const bp = generateEntityBlueprint({ kind: 'humanoid', raceId: 'red_dragonborn', classId: 'paladin', seed: 'r', appearance: { hairStyle: 'long', beard: 'full', hairHex: '#000000' } });
    expect(bp.parts.some((p) => p.partId.startsWith('hair') || p.partId.startsWith('beard'))).toBe(false);
    expect(bp.palette.hairHex).toBeUndefined();
  });

  it('species defaults name what the profile renders today', () => {
    expect(defaultStylesForRace('hill_dwarf')).toEqual({ hairStyle: 'bald', beard: 'full' });
    expect(defaultStylesForRace('human')).toEqual({ hairStyle: 'bald', beard: 'none' });
    expect(defaultStylesForRace('infernal_tiefling')).toMatchObject({ horns: 'curved' });
    expect(defaultStylesForRace('red_dragonborn')).toEqual({});
  });

  it('rejects a malformed color instead of guessing', () => {
    expect(() => generateEntityBlueprint({ kind: 'humanoid', raceId: 'human', classId: 'fighter', seed: 'x', appearance: { skinHex: 'red' } })).toThrow(/skinHex/);
  });

  it('carries the look from the character sheet into the recipe', () => {
    const look: EntityAppearance = { skinHex: '#c68642', hairStyle: 'ponytail', height: 0.8 };
    const pc = {
      id: 'pc-1',
      name: 'Mara',
      race: { id: 'human' },
      class: { id: 'rogue' },
      equippedItems: {},
      appearance: look,
    } as unknown as PlayerCharacter;
    const recipe = recipeFromCharacter(pc);
    expect(recipe.kind === 'humanoid' && recipe.appearance).toEqual(look);
    const noLook = recipeFromCharacter({ ...pc, appearance: undefined } as PlayerCharacter);
    expect(noLook.kind === 'humanoid' && 'appearance' in noLook).toBe(false);
  });

  it('formats height as feet and inches', () => {
    expect(formatHeightFt(5.92)).toBe('5\'11"');
    expect(formatHeightFt(4)).toBe('4\'0"');
  });
});
