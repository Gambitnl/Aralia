/** Counter introductions use live bodies, not scheduled stand-ins. These
 * fixtures cover discovery; ordinary resident and merchant tests own physical
 * reach and transaction permission. Native service remains a separate gate. */
import { describe, expect, it } from 'vitest';
import { counterKeeperReader } from '../counterKeeperContact';
import type { ResidentPick, ReadResidentPick } from '../groundResidentInteraction';
import type { TownBuildingVisit } from '../../../systems/worldforge/town/townBuildingVisit';

function fixture() {
  const member = {name: 'Aldric Thornwick', role: 'head', age: 34, ageBand: 'adult', race: 'Goliath', occupation: 'shopkeeper'};
  const visit = {plot: {id: 31}, isBusiness: true, household: {homeId: 'b50', members: [member]},
    occupancy: {stationsByHour: Array.from({length: 24}, (_, hour) => hour >= 8 && hour < 18 && hour !== 12
      ? [{memberIndex: 0, where: 'home', activity: 'work'}] : [])}} as unknown as TownBuildingVisit;
  const life = {villagers: {113: {occupantId: 113, name: member.name, householdMemberId: 'b50:head',
    homePlotId: 50, bornDay: -12409, race: 'Goliath'}}, shops: {31: {keeperId: 113, sinceDay: -1094}}};
  const pick: ResidentPick = {siteId: 'wf-plot-511-31', memberId: 'b50:head', activity: 'work',
    pose: {xM: 10, zM: 20, yM: 3}, transform: {groupX: 10, groupZ: 20, surfaceY: 3, rotationY: 0, doorZSign: -1}};
  const time = new Date('0351-01-01T09:00:00Z');
  const read: ReadResidentPick = () => pick;
  const readers = new Set<ReadResidentPick>([read]);
  const check = () => counterKeeperReader(visit, 511, life as never, time, readers);
  return {member, visit, life, pick, time, read, readers, check};
}

describe('a reached counter introduces its existing keeper', () => {
  it('returns the same live picker and leaves household, life and appearance unchanged', () => {
    const f = fixture(), before = JSON.stringify([f.visit, f.life, f.pick]);
    expect(f.check()).toEqual({reader: f.read});
    expect(JSON.stringify([f.visit, f.life, f.pick])).toBe(before);
    f.pick.pose.xM = 12;
    const result = f.check();
    expect('reader' in result && result.reader()?.pose.xM).toBe(12);
  });
  it('keeps the actual lunch closure and never substitutes another resident', () => {
    const f = fixture(); f.time.setUTCHours(12);
    expect(f.check()).toMatchObject({error: expect.stringContaining('off duty')});
    f.time.setUTCHours(13); f.readers.clear();
    f.readers.add(() => ({...f.pick, memberId: 'b50:spouse'}));
    expect(f.check()).toMatchObject({error: expect.stringContaining('not at this counter')});
  });
  it('refuses the scheduled keeper until their actual body is working indoors at this site', () => {
    const f = fixture();
    f.pick.streetOwned = true;
    expect(f.check()).toMatchObject({error: expect.stringContaining('after they arrive')});
    delete f.pick.streetOwned; f.pick.siteId = 'wf-plot-511-50';
    expect(f.check()).toHaveProperty('error');
    f.pick.siteId = 'wf-plot-511-31'; f.pick.activity = 'meal';
    expect(f.check()).toHaveProperty('error');
  });
  it('refuses duplicate live appearances even when only one is at the counter', () => {
    const f = fixture();
    f.readers.add(() => ({...f.pick, siteId: 'wf-plot-511-50', streetOwned: true}));
    expect(f.check()).toMatchObject({error: expect.stringContaining('location could not be verified')});
  });
  it('keeps equal household keys in a different streamed town distinct', () => {
    const f = fixture();
    f.readers.add(() => ({...f.pick, siteId: 'wf-plot-512-31'}));
    expect(f.check()).toEqual({reader: f.read});
    f.readers.delete(f.read);
    expect(f.check()).toMatchObject({error: expect.stringContaining('not at this counter')});
  });
  it('refuses an unresolved stable keeper key instead of joining by a familiar name', () => {
    const f = fixture(); Object.assign(f.life.villagers[113], {householdMemberId: undefined});
    expect(f.check()).toMatchObject({error: expect.stringContaining('identity could not be verified')});
  });
  it('ignores hidden/unmounted placeholders and responds to actual reader cleanup', () => {
    const f = fixture(); f.readers.add(() => null);
    expect(f.check()).toEqual({reader: f.read});
    f.readers.delete(f.read);
    expect(f.check()).toMatchObject({error: expect.stringContaining('not at this counter')});
  });
  it('preserves closure, retirement and non-business boundaries', () => {
    const retired = fixture(); retired.member.occupation = 'retired shopkeeper';
    // Retired source occupancy has no staffed stations; no new schedule is invented.
    retired.visit.occupancy!.stationsByHour = Array.from({length: 24}, () => []);
    expect(retired.check()).toHaveProperty('error');
    const closed = fixture(); Object.assign(closed.life.shops[31], {keeperId: null, closedDay: -1});
    expect(closed.check()).toMatchObject({error: expect.stringContaining('closed')});
    const privateCounter = fixture(); privateCounter.visit.isBusiness = false;
    expect(privateCounter.check()).toMatchObject({error: expect.stringContaining('not a trading business')});
  });
});
