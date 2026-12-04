// @vitest-environment node
/** Geometry fixtures exercise edits, not construction or inhabited admission. */
import { describe, expect, it, vi } from 'vitest';
import type { GroundWorld } from '../../worldforge/bridge/groundChunkLoader';
import { Material, VoxelVolume } from '../../worldforge/terrain/voxelVolume';
import { metersToHeight, WORLD3D_CONFIG } from '../config';
import { createDeckSupportQueryFromMesh } from '../deckGeometry';
import { groundStructuralBoxClear } from '../groundBuildingMotion';
import { surveyExcavatedWorldEdits, surveyCellarConstructionWorldEdits, type ExcavatedWorldEditInput } from '../excavatedWorldConflicts';
import type { LinedCellarCandidate } from '../linedCellarVolume';
import type { CellarFoundationCandidate } from '../cellarFoundationMaterials';

function fixture(openSurface = false): ExcavatedWorldEditInput {
  const volume = new VoxelVolume(8, 8);
  for (let y = 0; y < 4; y++) for (let z = 0; z < 8; z++) for (let x = 0; x < 8; x++) volume.set(x, y, z, Material.Granite);
  const original = { volume, originM: [0, 0, 0] as const, cellM: 1, cellHM: 1, sourceKey: 'cliff:fixture', revision: 'epoch:1' };
  const copy = VoxelVolume.fromSnapshot(volume.snapshot());
  copy.set(3, openSurface ? 3 : 2, 3, Material.Air);
  const candidate = { kind: 'excavated-cavity-candidate-v1' as const, volume: copy, originM: original.originM, cellM: 1,
    sourceKey: original.sourceKey, sourceRevision: original.revision,
    candidateKey: JSON.stringify({ source: [original.sourceKey, original.revision], origin: original.originM, step: 1 }),
    changedCells: 1, removedByMaterial: { [Material.Granite]: 1 }, removedVolumeM3: 1,
    approach: { outsideFootM: [1, 4, 1] as const, insideFootM: [1, 4, 2] as const }, chamberRoutes: [],
    materialSurvey: { kind: 'excavated-material-survey-v1' as const, sourceKey: original.sourceKey, revision: original.revision,
      voxelVisits: 1, uniqueVoxels: 1, rockVoxels: { [Material.Granite]: 1 } } };
  const ground = { cols: 9, rows: 9, heights: new Array(81).fill(metersToHeight(4)), extentMetersX: 8, extentMetersZ: 8,
    buildings: [], props: [], roads: [], features: [], hiddenSites: [], dungeonEntrances: [] } as unknown as GroundWorld;
  return { original, candidate, world: { ground, sourceKey: original.sourceKey, revision: original.revision,
    surfaces: { supportReadyAt: () => true, surfaceHeightsAt: () => [], intersectsBody: () => false } } };
}
function addBuilding(input: ExcavatedWorldEditInput, baseY = -2) {
  input.world.ground.buildings.push({ id: 'existing-private-home', xM: 3.5, zM: 3.5,
    cornersM: [{ x: 3, z: 3 }, { x: 4, z: 3 }, { x: 4, z: 4 }, { x: 3, z: 4 }],
    parts: [{ x: 0, z: 0, w: 1, d: 1, h: .1, baseY, colorHex: '#cccccc', walkSurface: 'floor' }],
  } as GroundWorld['buildings'][number]);
}

function constructionFixture() {
  const input = fixture();
  const excavation: LinedCellarCandidate = { ...input.candidate, kind: 'lined-cellar-excavation-v1',
    buildingId: 'prospective-cellar', blueprintSignature: 'fixture-blueprint', constructionKey: 'fixture-parts' };
  const volume = VoxelVolume.fromSnapshot(excavation.volume.snapshot()); volume.set(3, 2, 3, Material.StoneMasonry);
  const candidate: CellarFoundationCandidate = { ...excavation, kind: 'cellar-foundation-materials-v1', volume,
    candidateKey: JSON.stringify({ ...JSON.parse(excavation.candidateKey), recipe: 'cellar-foundation-materials-v1' }),
    constructionMaterials: { placedByMaterial: { [Material.StoneMasonry]: 1 }, placedVolumeM3: 1, contactColumns: 1, floorTopM: 4 } };
  return { ...input, excavation, candidate };
}

describe('separate source-owned construction additions', () => {
  it('surveys removal first and mineral addition separately, preserving the ordinary removal-only guard', () => {
    const f = constructionFixture(), before = f.original.volume.snapshot(), cut = f.excavation.volume.snapshot();
    expect(surveyCellarConstructionWorldEdits(f)).toMatchObject({ ok: true, removedCells: 1, addedCells: 1, groundBinding: 'owner-contract' });
    expect(surveyExcavatedWorldEdits(f)).toEqual({ ok: false, reason: 'not-removal-only' });
    expect(f.original.volume.snapshot()).toEqual(before); expect(f.excavation.volume.snapshot()).toEqual(cut);
  });
  it('never skips an existing structure at the removal stage', () => {
    const f = constructionFixture(); addBuilding(f);
    expect(surveyCellarConstructionWorldEdits(f)).toMatchObject({ ok: false, stage: 'removal', failure: { reason: 'structural-contact' } });
  });
  it('checks added cells against actual structures even where the removal did not touch them', () => {
    const f = constructionFixture();
    f.world.ground.buildings.push({ id: 'other-floor', xM: 5.5, zM: 5.5,
      cornersM: [{ x: 5, z: 5 }, { x: 6, z: 5 }, { x: 6, z: 6 }, { x: 5, z: 6 }],
      parts: [{ x: 0, z: 0, w: 1, d: 1, h: .1, baseY: 2, colorHex: '#ccc', walkSurface: 'floor' }] } as GroundWorld['buildings'][number]);
    f.candidate.volume.set(5, 6, 5, Material.PackedGravel); f.candidate.constructionMaterials.floorTopM = 7;
    expect(surveyCellarConstructionWorldEdits(f)).toMatchObject({ ok: false, stage: 'addition', failure: { reason: 'structural-contact' } });
  });
  it('refuses changed source bindings, non-mineral edits, extra excavation and occupancy above the declared floor', () => {
    const stale = constructionFixture(); stale.candidate.constructionKey = 'other-parts';
    expect(surveyCellarConstructionWorldEdits(stale)).toMatchObject({ ok: false, stage: 'addition', failure: { reason: 'source-mismatch' } });
    for (const bad of ['water', 'extra-cut', 'above-floor']) {
      const f = constructionFixture();
      if (bad === 'water') f.candidate.volume.set(3, 2, 3, Material.Water);
      if (bad === 'extra-cut') f.candidate.volume.set(4, 1, 4, Material.Air);
      if (bad === 'above-floor') f.candidate.constructionMaterials.floorTopM = 2.5;
      expect(surveyCellarConstructionWorldEdits(f)).toMatchObject({ ok: false, stage: 'addition', failure: { reason: 'not-construction-addition' } });
    }
  });
});
describe('source-owned excavation edit conflicts', () => {
  it('retains inclusive boundary anchors while bounding distant-anchor work', () => {
    const distant=fixture(true);
    distant.world.ground.hiddenSites=Array.from({length:5000},(_,i)=>({id:'far-'+i,xM:100+i,zM:100})) as GroundWorld['hiddenSites'];
    expect(surveyExcavatedWorldEdits({...distant,maxWork:100_000}).ok).toBe(true);
    distant.world.ground.hiddenSites.push({id:'on-corner',xM:4,zM:4} as GroundWorld['hiddenSites'][number]);
    expect(surveyExcavatedWorldEdits({...distant,maxWork:100_000}))
      .toEqual({ok:false,reason:'surface-reservation',sourceId:'on-corner'});
  });
  it('preserves source bytes and permits a buried cut below an unchanged road surface', () => {
    const input = fixture(), original = input.original.volume.snapshot(), candidate = input.candidate.volume.snapshot();
    input.world.ground.roads.push({ points: [{ x: 0, z: 3.5 }, { x: 8, z: 3.5 }], widthM: 1 });
    expect(surveyExcavatedWorldEdits(input)).toMatchObject({ ok: true, removedCells: 1, openedColumns: 0 });
    expect(input.original.volume.snapshot()).toEqual(original);
    expect(input.candidate.volume.snapshot()).toEqual(candidate);
    const opened = fixture(true); opened.world.ground.roads = input.world.ground.roads;
    expect(surveyExcavatedWorldEdits(opened)).toEqual({ ok: false, reason: 'surface-reservation', sourceId: 'road:0' });
  });
  it('does not apply walking step tolerance to a thin basement slab or require footing to query a void', () => {
    const input = fixture(); addBuilding(input);
    expect(surveyExcavatedWorldEdits(input)).toEqual({ ok: false, reason: 'structural-contact' });
    const f = { minXM: -.5, maxXM: .5, minZM: -.5, maxZM: .5, yawRad: 0 };
    expect(groundStructuralBoxClear(input.world.ground, { xM: 3.5, yM: 2, zM: 3.5 }, .05, f)).toBe(false);
    expect(groundStructuralBoxClear(input.world.ground, { xM: 3.5, yM: 2.1, zM: 3.5 }, .5, f)).toBe(true);
    expect(groundStructuralBoxClear(input.world.ground, { xM: 5.5, yM: -20, zM: 3.5 }, 1, f)).toBe(true);
    expect(groundStructuralBoxClear(input.world.ground, { xM: 3.5, yM: 1, zM: 3.5 }, 1, f)).toBe(true);
  });
  it('preserves an overhead deck and rejects an actual pier using the original mesh query', () => {
    const input = fixture();
    const deck = createDeckSupportQueryFromMesh({ positions: new Float32Array([0, 7, 0, 8, 7, 0, 0, 7, 8, 8, 7, 8]),
      indices: new Uint32Array([0, 2, 1, 1, 2, 3]), slabTopIndices: new Uint32Array([0, 2, 1, 1, 2, 3]) });
    input.world.surfaces.intersectsBody = deck.intersectsBody;
    expect(surveyExcavatedWorldEdits(input).ok).toBe(true);
    const pier = createDeckSupportQueryFromMesh({ positions: new Float32Array([3.5, 0, 3, 3.5, 7, 3, 3.5, 0, 4]), indices: new Uint32Array([0, 1, 2]) });
    input.world.surfaces.intersectsBody = pier.intersectsBody;
    expect(surveyExcavatedWorldEdits(input)).toEqual({ ok: false, reason: 'structural-contact' });
    input.world.surfaces.supportReadyAt = (x) => x !== 4;
    expect(surveyExcavatedWorldEdits(input)).toEqual({ ok: false, reason: 'unmounted-geometry' });
  });
  it('protects private footprints, real prop edges and original site anchors at a surface opening', () => {
    const home = fixture(true); addBuilding(home, 0);
    expect(surveyExcavatedWorldEdits(home)).toEqual({ ok: false, reason: 'surface-reservation', sourceId: 'existing-private-home' });
    const prop = fixture(true);
    prop.world.ground.props.push({ defId: 'crate', xM: 4.1, zM: 3.5, rotationRad: Math.PI / 4,
      variation: { scale: 1, variant: 0 }, renderRecipe: 'props-v1', renderScale: 1 });
    expect(surveyExcavatedWorldEdits(prop)).toMatchObject({ ok: false, reason: 'surface-reservation' });
    const site = fixture(true);
    site.world.ground.hiddenSites.push({ id: 'retained-site', xM: 3.2, zM: 3.2 } as GroundWorld['hiddenSites'][number]);
    expect(surveyExcavatedWorldEdits(site)).toEqual({ ok: false, reason: 'surface-reservation', sourceId: 'retained-site' });
  });
  it('refuses stale frames, source epochs, additions and budgets before unbounded reads', () => {
    const input = fixture(), read = vi.spyOn(input.original.volume, 'get');
    expect(surveyExcavatedWorldEdits({ ...input, maxWork: 1 })).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(read).not.toHaveBeenCalled();
    input.world.revision = 'epoch:2';
    expect(surveyExcavatedWorldEdits(input)).toEqual({ ok: false, reason: 'source-mismatch' });
    input.world.revision = 'epoch:1'; input.candidate.originM = [1, 0, 0];
    expect(surveyExcavatedWorldEdits(input)).toEqual({ ok: false, reason: 'source-mismatch' });
    const changed = fixture(); changed.candidate.volume.set(0, 7, 0, Material.Granite);
    expect(surveyExcavatedWorldEdits(changed)).toEqual({ ok: false, reason: 'not-removal-only' });
  });
  it('retains wall footing and refuses oversized source routes before copying their vertices', () => {
    const wall = fixture(true);
    wall.world.ground.walls = [{ points: [{ x: 0, z: 3.5 }, { x: 8, z: 3.5 }], widthM: .4 }];
    expect(surveyExcavatedWorldEdits(wall)).toEqual({ ok: false, reason: 'surface-reservation', sourceId: 'wall:0' });
    const large = fixture(true), points = new Array(10_000);
    Object.defineProperty(points, 0, { get: () => { throw new Error('Route copied before budget'); } });
    large.world.ground.roads.push({ points, widthM: 1 });
    expect(surveyExcavatedWorldEdits({ ...large, maxWork: 1024 })).toEqual({ ok: false, reason: 'budget-exceeded' });
  });
  it('requires every interior chunk of a large edited voxel, beyond the five center/corner probes', () => {
    const input = fixture(), step = WORLD3D_CONFIG.CHUNK_WORLD_SIZE * 3;
    input.original.cellM = step; input.original.cellHM = step; input.candidate.cellM = step;
    input.candidate.candidateKey = JSON.stringify({ source: [input.original.sourceKey, input.original.revision], origin: input.original.originM, step });
    input.world.surfaces.supportReadyAt = (x, z) => !(Math.floor(x / WORLD3D_CONFIG.CHUNK_WORLD_SIZE) === 10 && Math.floor(z / WORLD3D_CONFIG.CHUNK_WORLD_SIZE) === 9);
    expect(surveyExcavatedWorldEdits(input)).toEqual({ ok: false, reason: 'unmounted-geometry' });
    input.world.surfaces.supportReadyAt = () => true;
    expect(surveyExcavatedWorldEdits(input).ok).toBe(true);
  });
});
