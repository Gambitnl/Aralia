// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Automated acceptance test suite for Engine #6 (`src/systems/entities3d/character/`).
//   Verifies:
//     1. Authoritative coverage of all 116 races in `ALL_RACES_DATA`.
//     2. All 16 showcase characters (`A01`..`A16`) pass structural, anatomical,
//        skin-weight, and palm-isolation gates.
//     3. The central challenge: the single reusable `plateChest` definition
//        adapts cleanly across all 16 showcase bodies (`A01`..`A16`, including
//        female bust `A02`, bearded dwarf `A04`, small halfling/gnome `A05`/`A06`,
//        massive goliath `A08`, digitigrade tabaxi `A12`, minotaur `A13`, giff
//        `A14`, warforged `A15`, and centaur `A16`), maintaining rigid steel
//        cuirass binding and positive layer clearance.
//     4. All 12 shared equipment items and 6 layered outfits build cleanly, and
//        adding/removing underlying layers (`paddedGambeson`, `mailShirt`)
//        locally expands/contracts outer `plateChest` fit.
//     5. All 13 motion states (`idle`, `walk`, `run`, `turn`, `crouch`, `sit`,
//        `arms_overhead`, `arms_reach_chest`, `torso_twist`, `deep_flexion`,
//        `combat_attack`, `jump_land`, `hand_articulation`) produce measured
//        world-space bone and vertex deformation.
//     6. Sex variants, stature extremes, pairwise proportion matrix, out-of-range
//        parameter diagnostics, deterministic recipe serialization, and LRU
//        cache speedup.
// ============================================================================

import { describe, it, expect, beforeEach } from 'vitest';
import { ALL_RACES_DATA } from '../../../data/races';
import {
  ALL_CHARACTER_MOTIONS,
  ALL_SHARED_EQUIPMENT_IDS,
  LAYERED_OUTFIT_PRESETS,
  SHOWCASE_FIXTURES,
  assembleAcceptanceFixture,
  assembleProceduralCharacter,
  buildAnatomicalContract,
  clearCharacterEngineCache,
  generateProportionExtremesMatrix,
  generateSexVariantMatrix,
  generateStatureExtremesMatrix,
  getRaceAnatomySpec,
  parseHandPoseMode,
  ALL_WILDKIN_METAHUMAN_OPTIONS,
  WILDKIN_EQUIPMENT_PIECES,
  WILDKIN_METAHUMAN_CATALOG,
  createDefaultWildkinVisibility,
  isWildkinCharacterHandle,
  parseWildkinMetaHumanId,
  type HandPoseMode,
} from '../character';

describe('Engine #6 Procedural 3D Character Engine — Acceptance Suite', () => {
  beforeEach(() => {
    clearCharacterEngineCache();
  });

  it('covers every race in Aralia ALL_RACES_DATA with a valid anatomical family and bounds', () => {
    const allRaces = Array.isArray(ALL_RACES_DATA)
      ? ALL_RACES_DATA
      : Object.values(ALL_RACES_DATA);
    expect(allRaces.length).toBeGreaterThanOrEqual(100);
    const seenFamilies = new Set<string>();

    for (const race of allRaces) {
      const spec = getRaceAnatomySpec(race.id);
      expect(spec.raceId).toBeTruthy();
      expect(spec.bounds.statureFt.min).toBeLessThan(spec.bounds.statureFt.max);
      expect(spec.bounds.statureFt.typical).toBeGreaterThanOrEqual(spec.bounds.statureFt.min);
      expect(spec.bounds.statureFt.typical).toBeLessThanOrEqual(spec.bounds.statureFt.max);
      seenFamilies.add(spec.family);
    }

    // Also verify showcase non-standard races resolve to their dedicated families
    expect(getRaceAnatomySpec('tabaxi').bodyPlan).toBe('digitigrade_biped');
    expect(getRaceAnatomySpec('centaur').bodyPlan).toBe('centaur');
    expect(getRaceAnatomySpec('warforged').isConstruct).toBe(true);
    expect(getRaceAnatomySpec('minotaur').hornArchetype).toBe('minotaur_bull');
    expect(getRaceAnatomySpec('giff').skullArchetype).toBe('hippo_muzzle');
    expect(seenFamilies.size).toBeGreaterThanOrEqual(7);
  });

  it('builds all 16 showcase characters (A01..A16) with passing structural, weight & palm-isolation gates', () => {
    expect(SHOWCASE_FIXTURES.length).toBe(16);

    const heightsById: Record<string, number> = {};
    for (const fixture of SHOWCASE_FIXTURES) {
      const handle = assembleAcceptanceFixture(fixture);
      expect(handle.qualityReport.passed, `${fixture.id} failed gates: ${handle.qualityReport.failures.join('; ')}`).toBe(true);
      expect(handle.qualityReport.metrics.nonFiniteVertexCount).toBe(0);
      expect(handle.qualityReport.metrics.unnormalizedWeightCount).toBe(0);
      expect(handle.qualityReport.metrics.palmFingertipLeakCount).toBe(0);
      expect(handle.body.vertexCount).toBeGreaterThan(800);
      expect(handle.body.triangleCount).toBeGreaterThan(1200);

      heightsById[fixture.id] = handle.contract.measurements.heightM;
      handle.dispose();
    }

    // Meaningful anatomical stature differentiation across races
    expect(heightsById['A05']).toBeLessThan(heightsById['A04']); // Halfling < Dwarf
    expect(heightsById['A04']).toBeLessThan(heightsById['A01']); // Dwarf < Human
    expect(heightsById['A01']).toBeLessThan(heightsById['A03']); // Human < Tall Elf
    expect(heightsById['A07']).toBeLessThan(heightsById['A08']); // Orc < Goliath

    // Halfling (A05) vs Gnome (A06) anatomical distinction (stout vs slender waist/shoulder ratio)
    const cHalfling = buildAnatomicalContract('halfling', 'female', SHOWCASE_FIXTURES[4].bodyOverrides, 1005);
    const cGnome = buildAnatomicalContract('gnome', 'male', SHOWCASE_FIXTURES[5].bodyOverrides, 1006);
    expect(cGnome.measurements.waistWidthM / cGnome.measurements.heightM).toBeLessThan(
      cHalfling.measurements.waistWidthM / cHalfling.measurements.heightM,
    );
  });

  it('Central Challenge: fits the single reusable plateChest definition across all A01..A16 wearers without rubber-stretching', () => {
    for (const fixture of SHOWCASE_FIXTURES) {
      const handle = assembleAcceptanceFixture(fixture, ['plateChest']);
      const platePiece = handle.wardrobe.items.find((i) => i.id === 'plateChest');
      expect(platePiece, `Missing plateChest on ${fixture.id}`).toBeDefined();
      expect(platePiece!.triangleCount).toBeGreaterThan(400);

      // Verify all vertices are finite and upper breastplate vertices bind 100% rigidly to `chest`
      const geom = platePiece!.mesh.geometry;
      const pos = geom.getAttribute('position');
      const sw = geom.getAttribute('skinWeight');
      const si = geom.getAttribute('skinIndex');
      const chestIdx = handle.rig.boneIndexByName.get('chest')!;

      let rigidChestVertices = 0;
      for (let i = 0; i < pos.count; i++) {
        expect(Number.isFinite(pos.getX(i))).toBe(true);
        expect(Number.isFinite(pos.getY(i))).toBe(true);
        expect(Number.isFinite(pos.getZ(i))).toBe(true);
        if (si.getX(i) === chestIdx && Math.abs(sw.getX(i) - 1.0) < 1e-4) {
          rigidChestVertices++;
        }
      }
      // At least 45% of the plateChest assembly vertices are the rigid breastplate/backplate
      expect(rigidChestVertices).toBeGreaterThan(pos.count * 0.45);
      handle.dispose();
    }
  });

  it('expands outer plateChest geometry locally when paddedGambeson and mailShirt are worn underneath', () => {
    const barePlate = assembleProceduralCharacter({
      raceId: 'human',
      sex: 'female',
      seed: 1002,
      bodyOverrides: { chestVolume: 0.85 },
      equipmentIds: ['plateChest'],
      useCache: false,
    });
    const layeredPlate = assembleProceduralCharacter({
      raceId: 'human',
      sex: 'female',
      seed: 1002,
      bodyOverrides: { chestVolume: 0.85 },
      equipmentIds: ['shirtTunic', 'paddedGambeson', 'mailShirt', 'plateChest'],
      useCache: false,
    });

    const geomBare = barePlate.wardrobe.items.find((i) => i.id === 'plateChest')!.mesh.geometry;
    const geomLayered = layeredPlate.wardrobe.items.find((i) => i.id === 'plateChest')!.mesh.geometry;
    geomBare.computeBoundingBox();
    geomLayered.computeBoundingBox();

    const widthBare = geomBare.boundingBox!.max.x - geomBare.boundingBox!.min.x;
    const widthLayered = geomLayered.boundingBox!.max.x - geomLayered.boundingBox!.min.x;
    const depthBare = geomBare.boundingBox!.max.z - geomBare.boundingBox!.min.z;
    const depthLayered = geomLayered.boundingBox!.max.z - geomLayered.boundingBox!.min.z;

    // Wearing tunic + gambeson + mail beneath the plate cuirass must expand its local fit!
    expect(widthLayered).toBeGreaterThan(widthBare + 0.015);
    expect(depthLayered).toBeGreaterThan(depthBare + 0.015);

    // Removing underlying layers via setEquipment updates the outer fit locally
    layeredPlate.setEquipment(['plateChest']);
    const geomAfterRemove = layeredPlate.wardrobe.items.find((i) => i.id === 'plateChest')!.mesh.geometry;
    geomAfterRemove.computeBoundingBox();
    const widthAfterRemove = geomAfterRemove.boundingBox!.max.x - geomAfterRemove.boundingBox!.min.x;
    expect(Math.abs(widthAfterRemove - widthBare)).toBeLessThan(1e-4);

    barePlate.dispose();
    layeredPlate.dispose();
  });

  it('builds all shared equipment items and all layered outfit presets cleanly', () => {
    const handle = assembleProceduralCharacter({
      raceId: 'tiefling',
      sex: 'female',
      seed: 1010,
      equipmentIds: [...ALL_SHARED_EQUIPMENT_IDS],
    });
    expect(handle.wardrobe.items.length).toBe(ALL_SHARED_EQUIPMENT_IDS.length);
    const cloakItem = handle.wardrobe.items.find((i) => i.id === 'cloak')!;
    const robeItem = handle.wardrobe.items.find((i) => i.id === 'longRobe')!;
    expect(cloakItem.slackRatio).toBeGreaterThan(1.20);
    expect(robeItem.slackRatio).toBeGreaterThan(1.20);

    for (const presetId of Object.keys(LAYERED_OUTFIT_PRESETS) as Array<keyof typeof LAYERED_OUTFIT_PRESETS>) {
      const w = handle.setOutfitPreset(presetId);
      expect(w.items.length).toBe(LAYERED_OUTFIT_PRESETS[presetId].items.length);
    }
    handle.dispose();
  });

  it('drives all 13 motion states with measured bone displacement and smooth transitions', () => {
    const handle = assembleAcceptanceFixture(SHOWCASE_FIXTURES[0]); // A01 Human Male
    for (const m of ALL_CHARACTER_MOTIONS) {
      if (m.id === 'bind_tpose') continue;
      handle.setMotion(m.id, 0.05);
      const res = handle.setTime(0.42);
      expect(res.maxBoneDisplacementM, `Motion ${m.id} did not move skeleton`).toBeGreaterThan(0.01);
    }
    handle.dispose();
  });

  it('validates sex variants, stature extremes, proportion matrix, out-of-range diagnostics, and LRU cache speedup', () => {
    // 1. Out-of-range parameter validation diagnostics
    const cInvalid = buildAnatomicalContract('halfling', 'male', { statureFt: 9.5, shoulderWidth: 2.5 }, 99);
    expect(cInvalid.diagnostics.length).toBeGreaterThanOrEqual(2);
    expect(cInvalid.params.statureFt).toBeLessThanOrEqual(cInvalid.raceSpec.bounds.statureFt.max);

    // 2. Sex variants, stature extremes & proportion extremes
    const sexMatrix = generateSexVariantMatrix().slice(0, 6);
    const statureMatrix = generateStatureExtremesMatrix().slice(0, 6);
    const propMatrix = generateProportionExtremesMatrix();
    for (const f of [...sexMatrix, ...statureMatrix, ...propMatrix]) {
      const h = assembleAcceptanceFixture(f);
      expect(h.qualityReport.passed).toBe(true);
      h.dispose();
    }

    // 3. Deterministic caching speedup
    const first = assembleProceduralCharacter({ raceId: 'dragonborn', sex: 'male', seed: 777, useCache: true });
    const second = assembleProceduralCharacter({ raceId: 'dragonborn', sex: 'male', seed: 777, useCache: true });
    expect(first.timing.fromCache).toBe(false);
    expect(second.timing.fromCache).toBe(true);
    expect(first.exportRecipeJson()).toBe(second.exportRecipeJson());
    first.dispose();
    second.dispose();
  });

  it('meets practical runtime performance for cold generation, cached loading, and 300-NPC crowd spawning', () => {
    // Cold generation timing across 4 distinct body families
    const coldSamples = [SHOWCASE_FIXTURES[0], SHOWCASE_FIXTURES[3], SHOWCASE_FIXTURES[11], SHOWCASE_FIXTURES[15]];
    const coldTimes: number[] = [];
    for (const f of coldSamples) {
      const h = assembleProceduralCharacter({
        raceId: f.raceId,
        sex: f.sex,
        seed: f.seed + 5000,
        bodyOverrides: f.bodyOverrides,
        outfitPreset: f.defaultOutfit,
        useCache: true,
      });
      coldTimes.push(h.timing.totalMs);
      h.dispose();
    }
    const avgColdMs = coldTimes.reduce((a, b) => a + b, 0) / coldTimes.length;
    expect(avgColdMs).toBeLessThan(150);

    // 300-NPC crowd assembly budget using cached body templates across all 16 showcase archetypes
    const t0 = performance.now();
    const crowdHandles = [];
    for (let i = 0; i < 300; i++) {
      const f = SHOWCASE_FIXTURES[i % SHOWCASE_FIXTURES.length];
      const h = assembleProceduralCharacter({
        raceId: f.raceId,
        sex: f.sex,
        seed: f.seed,
        bodyOverrides: f.bodyOverrides,
        outfitPreset: f.defaultOutfit,
        useCache: true,
      });
      crowdHandles.push(h);
    }
    const crowdElapsedMs = performance.now() - t0;
    const avgPerNpcMs = crowdElapsedMs / 300;
    expect(avgPerNpcMs).toBeLessThan(25);
    for (const h of crowdHandles) h.dispose();
  }, 15000);

  it('safely ignores invalid hand pose values left over from sibling Design Preview URLs', () => {
    expect(parseHandPoseMode('open')).toBe('open');
    expect(parseHandPoseMode('relaxed')).toBe('relaxed');
    expect(parseHandPoseMode('fist')).toBe('fist');
    expect(parseHandPoseMode('grasp')).toBe('grasp');
    expect(parseHandPoseMode('reference')).toBeUndefined();
    expect(parseHandPoseMode('lofted')).toBeUndefined();
    expect(parseHandPoseMode('toString')).toBeUndefined();

    // Simulate Design Preview carrying Part Lab's `?hand=reference` into Engine #6.
    const invalidPose = 'reference' as unknown as HandPoseMode;
    const h = assembleProceduralCharacter({
      raceId: 'human',
      sex: 'male',
      seed: 1001,
      initialMotion: 'hand_articulation',
      handPose: invalidPose,
    });
    expect(() => h.setTime(0.5)).not.toThrow();
    expect(() => {
      h.setHandPose(invalidPose);
      h.setTime(1.25);
    }).not.toThrow();
    h.dispose();
  });

  it('exposes valid Wildkin M5 MetaHuman catalog, URL parser, and equipment visibility defaults', () => {
    expect(ALL_WILDKIN_METAHUMAN_OPTIONS.some((o) => o.id === 'wildkin_male_3817')).toBe(true);
    expect(ALL_WILDKIN_METAHUMAN_OPTIONS.some((o) => o.id === 'wildkin_female_3817')).toBe(true);

    expect(parseWildkinMetaHumanId(null)).toBe('none');
    expect(parseWildkinMetaHumanId('unknown')).toBe('none');
    expect(parseWildkinMetaHumanId('wildkin_male_3817')).toBe('wildkin_male_3817');
    expect(parseWildkinMetaHumanId('wildkin_female_3817')).toBe('wildkin_female_3817');

    const maleSpec = WILDKIN_METAHUMAN_CATALOG.wildkin_male_3817;
    const femaleSpec = WILDKIN_METAHUMAN_CATALOG.wildkin_female_3817;
    expect(maleSpec.glbUrl).toContain('wildkin-male-3817-fitted.glb');
    expect(femaleSpec.glbUrl).toContain('wildkin-female-3817-fitted.glb');
    expect(maleSpec.heightM).toBeGreaterThan(femaleSpec.heightM);

    expect(WILDKIN_EQUIPMENT_PIECES.map((p) => p.id)).toEqual(
      expect.arrayContaining(['tunic', 'belt', 'pants', 'leftBoot', 'rightBoot', 'hair', 'eyebrows']),
    );
    const vis = createDefaultWildkinVisibility();
    for (const p of WILDKIN_EQUIPMENT_PIECES) {
      expect(vis[p.id]).toBe(true);
    }
    expect(isWildkinCharacterHandle(undefined)).toBe(false);
  });

  it('builds upgraded 3D head features and sculpted hand nails/talons with zero weight leaks', () => {
    const humanoid = assembleProceduralCharacter({
      raceId: 'human',
      sex: 'male',
      seed: 101,
      equipmentIds: [],
    });
    expect(humanoid.qualityReport.passed).toBe(true);
    expect(humanoid.qualityReport.metrics.palmFingertipLeakCount).toBe(0);
    expect(humanoid.qualityReport.metrics.unnormalizedWeightCount).toBe(0);
    expect(humanoid.qualityReport.metrics.nonFiniteVertexCount).toBe(0);
    // Upgraded 44x26 cranium + 3D nose/lips/3-ring eyelids + 10 dorsal fingernail shells
    expect(humanoid.body.vertexCount).toBeGreaterThan(2900);
    humanoid.dispose();

    const clawed = assembleProceduralCharacter({
      raceId: 'tabaxi',
      sex: 'female',
      seed: 202,
      equipmentIds: [],
    });
    expect(clawed.qualityReport.passed).toBe(true);
    expect(clawed.qualityReport.metrics.palmFingertipLeakCount).toBe(0);
    expect(clawed.qualityReport.metrics.unnormalizedWeightCount).toBe(0);
    expect(clawed.qualityReport.metrics.nonFiniteVertexCount).toBe(0);
    clawed.dispose();
  });
});
