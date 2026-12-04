/**
 * @file crowdBake.test.ts — crowd stand-ins: an entity baked to static
 * walk-cycle keyframe geometries (slice 5 groundwork).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { bakeCrowdArchetype, CROWD_WALK_PHASES } from '../three/crowdBake';
import { generateEntityBlueprint } from '../generateEntityBlueprint';
import { recipeFromOccupant, crowdArchetypeForGroup, peekCrowdArchetype } from '../recipeFromOccupant';
import { createGaitDriver } from '../three/gaits';
import { registerAllParts } from '../parts';
import { heightM } from '../types';
import { Box3, Vector3 } from 'three';

// ============================================================================
// Crowd Baking Tests
// ============================================================================
// Verifies that baking process runs correctly, yields correct geometry shapes,
// and preserves walker animation offsets and caching behavior.
// ============================================================================

describe('bakeCrowdArchetype', () => {
  beforeAll(() => registerAllParts());

  it('bakes one idle + N walk phase geometries with positions, normals, and colors', () => {
    const bp = generateEntityBlueprint(recipeFromOccupant({ id: 42, ageBand: 'adult', race: 'Elf' }));
    const arch = bakeCrowdArchetype(bp);
    expect(arch.geometries.length).toBe(CROWD_WALK_PHASES + 1); // [idle, ...walk]
    for (const g of arch.geometries) {
      expect(g.attributes.position.count).toBeGreaterThan(200);
      expect(g.attributes.normal.count).toBe(g.attributes.position.count);
      expect(g.attributes.color.count).toBe(g.attributes.position.count);
    }
    expect(arch.heightM).toBeCloseTo(heightM(bp.frame), 3);
  });

  it('walk phases differ from each other (legs actually move)', () => {
    const bp = generateEntityBlueprint(recipeFromOccupant({ id: 7, ageBand: 'adult', race: 'Human' }));
    const arch = bakeCrowdArchetype(bp);
    const a = arch.geometries[1].attributes.position;
    const b = arch.geometries[1 + Math.floor(CROWD_WALK_PHASES / 2)].attributes.position;
    let maxDelta = 0;
    const n = Math.min(a.count, b.count);
    for (let i = 0; i < n; i += 7) {
      maxDelta = Math.max(maxDelta, Math.abs(a.getY(i) - b.getY(i)), Math.abs(a.getZ(i) - b.getZ(i)));
    }
    expect(maxDelta).toBeGreaterThan(0.02);
  });

  it('caches archetypes per ancestry group and is deterministic', () => {
    const a = crowdArchetypeForGroup('Dwarf');
    const b = crowdArchetypeForGroup('Dwarf');
    expect(a).toBe(b); // cached
    expect(a.geometries[0].attributes.position.count).toBeGreaterThan(200);
    const elf = crowdArchetypeForGroup('Elf');
    expect(elf).not.toBe(a);
  });

  it('bakes real short steps without scaling the resident or replacing idle with a walking claim', () => {
    const bp = generateEntityBlueprint(recipeFromOccupant({ id: 42, ageBand: 'adult', race: 'Elf' }));
    const before = structuredClone(bp);
    const walking = bakeCrowdArchetype(bp);
    const short = bakeCrowdArchetype(bp, { walkSpeedMps: 0.15 });
    const envelope = (geometries: typeof short.geometries) => {
      const bounds = new Box3();
      for (const geometry of geometries) {
        geometry.computeBoundingBox();
        bounds.union(geometry.boundingBox!);
      }
      return bounds;
    };
    expect(bp).toEqual(before);
    expect(short.heightM).toBe(walking.heightM);
    expect(walking.walkSpeedMps).toBe(1.15);
    expect(short.walkSpeedMps).toBe(.15);
    const driver = createGaitDriver(bp.gait, bp.frame, bp.planSpec,
      {winged: bp.parts.some(p => p.partId.startsWith('wings'))});
    driver.update(0, .2, {position: new Vector3(), heading: new Vector3(0, 0, 1), speed: .15});
    expect(short.cycleHz * .2).toBeCloseTo(driver.gaitPhase, 12);
    expect(short.cycleHz).not.toBe(walking.cycleHz);
    expect(short.geometries[0].attributes.position.array).toEqual(walking.geometries[0].attributes.position.array);
    expect(short.geometries[0].attributes.color.array).toEqual(walking.geometries[0].attributes.color.array);
    const shortBounds = envelope(short.geometries), walkingBounds = envelope(walking.geometries);
    expect(shortBounds.max.z - shortBounds.min.z).toBeLessThan((walkingBounds.max.z - walkingBounds.min.z) * 0.7);
    // A static idle mesh sliding through a doorway is not a short-step gait.
    const a = short.geometries[1].attributes.position, b = short.geometries[5].attributes.position;
    let legMotion = 0;
    for (let i = 0; i < Math.min(a.count, b.count); i++) legMotion = Math.max(legMotion, Math.abs(a.getZ(i) - b.getZ(i)));
    expect(legMotion).toBeGreaterThan(0.005);
    [...walking.geometries, ...short.geometries].forEach(geometry => geometry.dispose());
  });

  it('keeps a short gait cached separately with identical resident anatomy and idle geometry', () => {
    const normal = crowdArchetypeForGroup('Elf');
    expect(peekCrowdArchetype('Elf', .05)).toBeNull();
    const short = crowdArchetypeForGroup('Elf', .05);
    expect(crowdArchetypeForGroup('Elf', .05)).toBe(short);
    expect(peekCrowdArchetype('Elf', .05)).toBe(short);
    expect(crowdArchetypeForGroup('Elf')).toBe(normal);
    expect(short).not.toBe(normal);
    expect(short.walkSpeedMps).toBe(.05);
    expect(short.heightM).toBe(normal.heightM);
    expect(short.geometries[0].attributes.position.array).toEqual(normal.geometries[0].attributes.position.array);
    expect(short.geometries[0].attributes.color.array).toEqual(normal.geometries[0].attributes.color.array);
    expect(() => peekCrowdArchetype('Elf', NaN)).toThrow(RangeError);
    expect(() => crowdArchetypeForGroup('Elf', 0)).toThrow(RangeError);
  });

  it.each([0, -0.1, NaN, Infinity])('refuses an invalid walking speed %s before baking', walkSpeedMps => {
    const bp = generateEntityBlueprint(recipeFromOccupant({ id: 42, ageBand: 'adult', race: 'Elf' }));
    expect(() => bakeCrowdArchetype(bp, { walkSpeedMps })).toThrow(RangeError);
  });
});
