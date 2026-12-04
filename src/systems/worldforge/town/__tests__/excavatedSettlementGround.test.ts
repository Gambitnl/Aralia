/** Material surveys must find small voids and water, not invent solid mountains. */
import { describe, expect, it, vi } from 'vitest';
import { metersFromFeet } from '../../units';
import { Material, VoxelVolume } from '../../terrain/voxelVolume';
import { fillBubbleFromGround, groundSource } from '../../terrain/groundVolumeFromWorld';
import { proposeExcavatedSettlement } from '../excavatedSettlement';
import { surveyExcavatedSettlement, type ExcavatedGroundSurveyInput } from '../excavatedSettlementGround';

function fixture(material = Material.Granite): ExcavatedGroundSurveyInput {
  const result = proposeExcavatedSettlement({
    seedPath: 'wf:42/burg:7', siteSourceKey: 'retained-mountain:7',
    rockEnvelope: { x: 0, y: 0, width: 80, height: 80, bottomElevationFt: -20, topElevationFt: 30 },
    floorElevationFt: 0, passageWidthFt: 5, passageHeightFt: 10, rockMarginFt: 5,
    buildings: [{ buildingId: 3, identityKey: 'home:existing', widthFt: 10, depthFt: 10, clearHeightFt: 10 }],
  });
  if (!result.ok) throw new Error(result.reason);
  const volume = new VoxelVolume(32, 32);
  for (let y = 0; y < 32; y++) for (let z = 0; z < 32; z++) for (let x = 0; x < 32; x++) volume.set(x, y, z, material);
  return { proposal: result.proposal, planOriginM: [0, 0, 0], ground: {
    volume, sourceKey: 'retained-mountain:7', revision: 'volume-epoch:9',
    originM: [-20, -20, -20].map(metersFromFeet) as [number, number, number],
    cellM: metersFromFeet(5), cellHM: metersFromFeet(2),
  } };
}

describe('excavated settlement ground survey', () => {
  it.each([Material.Limestone, Material.Sandstone, Material.Granite])('reads every touched voxel of existing rock %s without writing it', material => {
    const input = fixture(material);
    const before = input.ground.volume.snapshot();
    const read = vi.spyOn(input.ground.volume, 'get');
    const result = surveyExcavatedSettlement(input);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.survey.sourceKey).toBe(input.proposal.siteSourceKey);
    expect(result.survey.revision).toBe('volume-epoch:9');
    expect(result.survey.voxelVisits).toBeGreaterThan(result.survey.uniqueVoxels);
    expect(result.survey.uniqueVoxels).toBe(read.mock.calls.length);
    expect(result.survey.rockVoxels[material]).toBe(result.survey.uniqueVoxels);
    expect(input.ground.volume.snapshot()).toEqual(before);
  });

  it.each([Material.Air, Material.Water, Material.Sand, Material.Topsoil, Material.Ice, Material.TestPan])('refuses material %s even inside a large candidate envelope', material => {
    const input = fixture(material);
    expect(surveyExcavatedSettlement(input)).toMatchObject({ ok: false, reason: 'unsuitable-material', material });
  });

  it('finds one hidden water voxel inside the roof margin', () => {
    const input = fixture();
    const chamber = input.proposal.spaces.find(s => s.kind === 'chamber')!;
    const x = Math.floor((metersFromFeet(chamber.bounds.x + 1) - input.ground.originM[0]) / input.ground.cellM);
    const z = Math.floor((metersFromFeet(chamber.bounds.y + 1) - input.ground.originM[2]) / input.ground.cellM);
    // This is above the empty room height but inside its five-foot roof shell.
    const y = Math.floor((metersFromFeet(13) - input.ground.originM[1]) / input.ground.cellHM);
    input.ground.volume.set(x, y, z, Material.Water);
    expect(surveyExcavatedSettlement(input)).toEqual({ ok: false, reason: 'unsuitable-material', cell: [x, y, z], material: Material.Water });
  });

  it('includes fractional boundary slivers instead of sampling voxel centers', () => {
    const input = fixture();
    input.proposal.spaces = [{ id: 'room', kind: 'chamber', bounds: { x: 0.1, y: 0.1, width: 5, height: 5 }, floorElevationFt: 0, clearHeightFt: 5 }];
    // The expanded room reaches just past x=10ft into voxel6, although its
    // center at12.5ft is outside. A center-only survey would miss this void.
    input.ground.volume.set(6, 10, 5, Material.Air);
    expect(surveyExcavatedSettlement(input)).toMatchObject({ ok: false, reason: 'unsuitable-material', cell: [6, 10, 5] });
  });

  it('does not borrow a different mountain source or read beyond the retained volume', () => {
    const input = fixture();
    const read = vi.spyOn(input.ground.volume, 'get');
    input.ground.sourceKey = 'some-other-mountain';
    expect(surveyExcavatedSettlement(input)).toEqual({ ok: false, reason: 'source-mismatch' });
    input.ground.sourceKey = input.proposal.siteSourceKey;
    input.planOriginM = [1000, 0, 0];
    expect(surveyExcavatedSettlement(input)).toEqual({ ok: false, reason: 'outside-volume' });
    expect(read).not.toHaveBeenCalled();
  });

  it('refuses an over-budget survey before reading, without reducing coverage', () => {
    const input = fixture();
    const read = vi.spyOn(input.ground.volume, 'get');
    input.maxVoxelVisits = 1;
    expect(surveyExcavatedSettlement(input)).toEqual({ ok: false, reason: 'budget-exceeded' });
    expect(read).not.toHaveBeenCalled();
  });

  it('uses explicit world origin and separate vertical cell size', () => {
    const input = fixture();
    const expected = surveyExcavatedSettlement(input);
    const offset = [123, -40, 567] as const;
    input.planOriginM = offset;
    input.ground.originM = input.ground.originM.map((v, axis) => v + offset[axis]) as [number, number, number];
    expect(surveyExcavatedSettlement(input)).toEqual(expected);
  });

  it('surveys the existing layered ground fill and refuses a proposal breaking through its surface', () => {
    const input = fixture();
    const fill = fillBubbleFromGround(groundSource(() => 0), metersFromFeet(40), metersFromFeet(10),
      metersFromFeet(100), metersFromFeet(5), undefined,
      { heightM: metersFromFeet(100), cellHM: metersFromFeet(2) });
    input.ground = { ...fill, sourceKey: input.proposal.siteSourceKey, revision: 'layered-ground:1' };
    input.planOriginM = [0, metersFromFeet(-30), 0];
    expect(surveyExcavatedSettlement(input).ok).toBe(true);
    input.planOriginM = [0, metersFromFeet(-3), 0];
    expect(surveyExcavatedSettlement(input)).toMatchObject({ ok: false, reason: 'unsuitable-material' });
  });

  it('does not reuse a successful survey after the same volume changes', () => {
    const input = fixture();
    expect(surveyExcavatedSettlement(input).ok).toBe(true);
    input.ground.volume.set(12, 10, 5, Material.Air);
    input.ground.revision = 'volume-epoch:10';
    expect(surveyExcavatedSettlement(input)).toMatchObject({ ok: false, reason: 'unsuitable-material' });
  });

  it('refuses malformed geometry and absent source revisions', () => {
    const input = fixture();
    input.proposal.spaces[0].clearHeightFt = NaN;
    expect(surveyExcavatedSettlement(input)).toEqual({ ok: false, reason: 'invalid-input' });
    input.proposal.spaces[0].clearHeightFt = 10;
    input.ground.revision = '';
    expect(surveyExcavatedSettlement(input)).toEqual({ ok: false, reason: 'invalid-input' });
  });
});
