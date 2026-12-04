/** A wider opening must never become an excuse to replace a saved household,
 * chest, room or door. These checks exercise frozen-source tampering and copy
 * isolation; route clearance and world-source admission remain separate gates.
 */
import {describe, expect, it} from 'vitest';
import {generateBuilding} from '../generateBuilding';
import {rootSeedPath} from '../../seedPath';
import {proposeBuildingEntrance} from '../buildingEntrance';
import {buildingPlanSignature} from '../buildingSource';
import {freezeBuildingEntranceRevision, validateBuildingEntranceRevision} from '../buildingEntranceRevision';

const position = {tileX: 4529, tileY: 0, xM: 468.7, yM: 9.8, zM: 458.75};
function fixture() {
  const before = generateBuilding({buildingId: 7, type: 'shop', seedPath: rootSeedPath(42),
    maxWidthFt: 30, maxDepthFt: 30, ensemble: {blockKey: 'fixture', kind: 'detached',
      partyWallLeft: false, partyWallRight: false, eaveStoreys: 2, lotProfile: 'full-envelope',
      ensembleSignature: 'rectangular-opening-fixture'},
    style: {cultureType: 'River', climate: 'temperate', wealth: 'common', ageBand: 'aged'}});
  const floor = before.floors.find(f => f.level === 0)!;
  const result = proposeBuildingEntrance(before, {level: 0, doorIndex: floor.doors.findIndex(d => d.isEntry),
    storeyHeightFt: 10, bodies: [{id: 'measured-visitor', heightM: 1.967,
      footprint: {minXM: -.534, maxXM: .534, minZM: -.922, maxZM: .518}}]});
  if (!result.ok) throw new Error(result.reason);
  const revision = freezeBuildingEntranceRevision(before, result.proposal, '0351-01-01T09:37:21.000Z', position);
  return {before, proposal: result.proposal, revision};
}

describe('frozen entrance revision', () => {
  it('survives JSON storage without regenerating or changing the observed plan', () => {
    const {before, revision} = fixture(), original = JSON.stringify(before);
    expect(() => validateBuildingEntranceRevision(before, JSON.parse(JSON.stringify(revision)))).not.toThrow();
    expect(revision.entrance.widthFt).toBe(4.5);
    expect(revision.sourceSignature).toBe(buildingPlanSignature(before));
    expect(JSON.stringify(before)).toBe(original);
  });

  it('owns copies independent of both the preview and admission position', () => {
    const {before, proposal, revision} = fixture();
    proposal.plan.widthFt += 5; proposal.entrance.widthFt = 5;
    expect(() => validateBuildingEntranceRevision(before, revision)).not.toThrow();
    expect(revision.position).not.toBe(position);
    expect(revision.entrance.widthFt).toBe(4.5);
  });

  it('rejects other plan changes even when the altered plan is resigned', () => {
    for (const change of ['shell', 'door', 'room', 'furniture'] as const) {
      const {before, revision} = fixture(), floor = revision.plan.floors.find(f => f.level === 0)!;
      if (change === 'shell') revision.plan.widthFt += 5;
      if (change === 'door') floor.doors[revision.entrance.doorIndex].x += .5;
      if (change === 'room') floor.rooms[0].purpose = 'bedroom';
      if (change === 'furniture') floor.furnishings[0].x += .5;
      revision.planSignature = buildingPlanSignature(revision.plan);
      expect(() => validateBuildingEntranceRevision(before, revision), change).toThrow(/original building and door/);
    }
  });

  it('refuses a different foundation, stale signature and a door index alias', () => {
    const {before, revision} = fixture();
    const changed = structuredClone(before); changed.widthFt += 5;
    expect(() => validateBuildingEntranceRevision(changed, revision)).toThrow();
    const stale = structuredClone(revision); stale.planSignature = revision.sourceSignature;
    expect(() => validateBuildingEntranceRevision(before, stale)).toThrow();
    revision.entrance.doorIndex += 1;
    expect(() => validateBuildingEntranceRevision(before, revision)).toThrow();
  });

  it('rejects shrinking, excessive or fractional bays and malformed admission facts', () => {
    for (const width of [3, 5.5, 4.4, NaN]) {
      const {before, revision} = fixture(); revision.entrance.widthFt = width;
      expect(() => validateBuildingEntranceRevision(before, revision)).toThrow();
    }
    const {before, revision} = fixture(); revision.position.yM = Infinity;
    expect(() => validateBuildingEntranceRevision(before, revision)).toThrow();
    revision.position.yM = 9.8; revision.admittedAt = 'not a date';
    expect(() => validateBuildingEntranceRevision(before, revision)).toThrow();
  });
});
