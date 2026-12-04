/** Contact identity/attendance checks; physical reach itself remains owned and
 * separately tested by groundResidentInteraction. These fixtures are not native
 * counter, stall-route or carrying-capacity acceptance. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { physicalMerchantAccessError, physicalMerchantIdentityError, type PhysicalMerchantContact } from '../physicalMerchantAccess';
import { residentReachError } from '../groundResidentInteraction';
import type { GameState } from '../../../types/state';
import type { ResidentPick } from '../groundResidentInteraction';
vi.mock('../groundResidentInteraction', () => ({residentReachError: vi.fn()}));

function fixture() {
  const member = {name: 'Aldric Thornwick', role: 'head', age: 21, ageBand: 'adult', race: 'Aasimar', occupation: 'shopkeeper'};
  const worker = {id: 112, name: member.name, homePlotId: 50, workPlotId: 31,
    householdMemberId: 'b50:head', ageBand: 'adult', retired: false};
  const ground = {rosters: [{burgId: 511, occupants: [worker]}]};
  const visit = {plot: {id: 31}, isBusiness: true, household: {homeId: 'b50', members: [member]},
    occupancy: {stationsByHour: Array.from({length: 24}, (_, hour) => hour >= 8 && hour < 18
      ? [{memberIndex: 0, where: 'home', activity: 'work'}] : [])}};
  const pick = {siteId: 'wf-plot-511-31', memberId: 'b50:head', activity: 'work',
    pose: {xM: 10, zM: 20, yM: 3}, transform: {groupX: 10, groupZ: 20, surfaceY: 3, rotationY: 0, doorZSign: -1}};
  const npc = {id: 'keeper', name: member.name, businessId: 'shop', worldforgeHousehold: {burgId: 511, memberId: 'b50:head'}};
  const person = {occupantId: 113, name: member.name, householdMemberId: 'b50:head', homePlotId: 50, bornDay: -12409, race: 'Goliath'};
  const business = {id: 'shop', ownerId: 'keeper', ownerType: 'npc', burgId: 511, plotId: 31, locationId: 'cell_1378'};
  const state = {currentLocationId: 'cell_1378', gameTime: new Date('0351-01-01T09:00:00Z'),
    generatedNpcs: {keeper: npc}, worldBusinesses: {shop: business},
    townSim: {511: {villagers: {113: person}, shops: {31: {keeperId: 113, sinceDay: -1094}}}}};
  const contact = {ground, visit, spaceVisit: visit, burgId: 511, memberIndex: 0, npcId: 'keeper', read: () => pick};
  const player = {ground, pose: {xM: 10, zM: 20, yM: 3}, at: 1000};
  const check = (now = 1100) => physicalMerchantAccessError(state as unknown as GameState,
    contact as unknown as PhysicalMerchantContact, ground as never, player as never, now);
  return {member, worker, ground, visit, pick, npc, person, business, state, contact, player, check};
}

describe('physical proprietor admission', () => {
  it('requires the same keeper at their current civic counter after setup',()=>{
    const f=fixture(),sourceId='burg:511:ward:2:stall:0',visitId='today-aldric';
    const grounds=[{wardIndex:2,features:[]}],nowGame=f.state.gameTime.getTime();
    Object.assign(f.state,{worldSeed:123});Object.assign(f.ground,{townPlans:[{burgId:511,plan:{civicGrounds:grounds}}]});
    Object.assign(f.business,{marketVisit:{id:visitId,worldSeed:123,ownerId:'keeper',holderMemberId:'b50:head',sourceId,
      sourceSignature:JSON.stringify([undefined,sourceId,grounds]),phase:'loading',phaseStartedAt:nowGame,closesAt:nowGame+3600000,
      stallPosition:{...f.pick.pose}}});
    Object.assign(f.pick,{streetOwned:true,activity:'market_loading'});
    expect(f.check()).toContain('not serving');
    const market=(f.business as unknown as {marketVisit:{phase:string}}).marketVisit;market.phase='trading';
    Object.assign(f.pick,{activity:'market_trading',marketStall:{sourceId,visitId}});
    expect(f.check()).toBeNull();
    f.pick.pose.xM+=1;expect(f.check()).toContain('not serving');
    f.pick.pose.xM-=1;market.phase='packing';expect(f.check()).toContain('not serving');
  });
  it('can identify the same travelling keeper without opening their unattended shop', () => {
    const f=fixture();Object.assign(f.pick,{streetOwned:true,activity:'market_loading'});
    expect(physicalMerchantIdentityError(f.state as unknown as GameState,f.contact as unknown as PhysicalMerchantContact,f.ground as never)).toBeNull();
    expect(f.check()).toContain('not serving');
    f.worker.retired=true;
    expect(physicalMerchantIdentityError(f.state as unknown as GameState,f.contact as unknown as PhysicalMerchantContact,f.ground as never)).toContain('active adult');
  });
  beforeEach(() => vi.mocked(residentReachError).mockImplementation((_visit, _pick, player) => player ? null : 'Wait until your character arrives.'));
  it('joins saved keeper113 to generated112 through the stable member key without rewriting either', () => {
    const f = fixture(), before = JSON.stringify(f.state);
    expect(f.check()).toBeNull();
    expect(JSON.stringify(f.state)).toBe(before);
    expect(residentReachError).toHaveBeenCalledWith(f.visit, f.pick, f.player.pose,
      expect.objectContaining({ground: f.ground, spaceVisit: f.visit}));
  });
  it('re-reads the body and refuses a walking, home or different-site keeper', () => {
    const f = fixture();
    f.pick.activity = 'out'; expect(f.check()).toContain('not serving');
    f.pick.activity = 'work'; f.pick.siteId = 'wf-plot-511-50'; expect(f.check()).toContain('not serving');
    f.pick.siteId = 'wf-plot-511-31'; (f.pick as ResidentPick).streetOwned = true; expect(f.check()).toContain('not serving');
  });
  it('refuses a changed owner, NPC/member link, saved keeper or ambiguous roster join', () => {
    const owner = fixture(); owner.business.ownerId = 'stranger'; expect(owner.check()).toContain('not serving');
    const identity = fixture(); identity.npc.worldforgeHousehold.memberId = 'b50:spouse'; expect(identity.check()).toContain('not serving');
    const keeper = fixture(); keeper.person.householdMemberId = 'b50:spouse'; expect(keeper.check()).toContain('could not be verified');
    const duplicate = fixture(); duplicate.ground.rosters[0].occupants.push({...duplicate.worker, id: 999});
    expect(duplicate.check()).toContain('could not be verified');
  });
  it('refuses death, recorded closure, childhood and retirement without recruiting family', () => {
    const dead = fixture(); Object.assign(dead.person, {diedDay: 0}); expect(dead.check()).toContain('could not be verified');
    const closed = fixture(); Object.assign(closed.state.townSim[511].shops[31], {keeperId: null}); expect(closed.check()).toContain('could not be verified');
    const child = fixture(); child.person.bornDay = -1000; expect(child.check()).toContain('active adult');
    const retired = fixture(); retired.worker.retired = true; expect(retired.check()).toContain('active adult');
    const source = fixture(); source.member.occupation = 'retired shopkeeper'; expect(source.check()).toContain('active adult');
  });
  it('preserves off-duty refusal and the existing live physical-reach decision', () => {
    const f = fixture(); f.state.gameTime.setUTCHours(19); expect(f.check()).toContain('off duty');
    f.state.gameTime.setUTCHours(9); vi.mocked(residentReachError).mockReturnValue('Move closer to meet this resident.');
    expect(f.check()).toContain('Move closer');
  });
  it('does not use stale or future player observations or a changed town', () => {
    const f = fixture(); expect(f.check(1500)).toContain('Wait'); expect(f.check(999)).toContain('Wait');
    expect(physicalMerchantAccessError(f.state as unknown as GameState, f.contact as unknown as PhysicalMerchantContact,
      {} as never, f.player as never, 1100)).toContain('town view has changed');
  });
});
