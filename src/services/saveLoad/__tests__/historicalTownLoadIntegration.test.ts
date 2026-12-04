/** Real storage/load boundary with the heavy preflight mocked. This proves
 * refusal never publishes or rewrites a slot and a qualified selection persists
 * only through ordinary saving. Native/rendered adoption remains separate. */
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {installBrowserLocksFixture} from './browserLocksFixture';
import {ensurePlaySession,releasePlaySession} from '../playSession';
import {refreshSaveSlotIndex} from '../saveSlotIndex';
import {saveGame,loadGame} from '../saveLoadCore';
import {setIndexedDbAvailable} from '../saveLoadHelpers';
import {loadHistoricalTownSource} from '../loadHistoricalTownSource';
import {createMockGameState,createMockPlayerCharacter} from '../../../utils/core/factories';
import type {ObservedBuildingSource} from '../../../systems/worldforge/interior/buildingSource';
import {GamePhase} from '../../../types';

vi.mock('../loadHistoricalTownSource',()=>({loadHistoricalTownSource:vi.fn()}));
vi.mock('../saveStorageInit',()=>({waitForStorageInitialization:vi.fn().mockResolvedValue(undefined)}));
const key='aralia_rpg_slot_historical_load_fixture';
function fixture(){
 return createMockGameState({worldSeed:77,worldforgeTerrainRevision:2,currentLocationId:'cell_9',party:[createMockPlayerCharacter({id:'hero'})],
  playerCell:{cellId:9,localeCoords:null},playerGroundPos:{tileX:9,tileY:0,xM:20,zM:30,yM:2},
  townSim:{8:{burgId:8,layoutRevision:undefined,villagers:{},chronicle:{burgId:8,events:[],nextEventId:1},
   lastSimDay:1,nextVillagerId:1,buildingSources:{1:{cellId:9} as ObservedBuildingSource}}}});
}
beforeEach(async()=>{
 releasePlaySession();localStorage.clear();sessionStorage.clear();installBrowserLocksFixture();
 setIndexedDbAvailable(false);refreshSaveSlotIndex();await ensurePlaySession();vi.mocked(loadHistoricalTownSource).mockReset();
});
afterEach(()=>releasePlaySession());
describe('saved-town preflight in ordinary loadGame',()=>{
 it('qualifies missing founder keys in a known source and persists them only through a new ordinary Chronicle',async()=>{
  const state=fixture();state.townSim[8].layoutRevision=1;
  state.townSim[8].villagers[1]={occupantId:1,name:'Mara',race:'Human',bornDay:-9000,
   homePlotId:1,parentIds:[],childIds:[],wealth:20};
  expect((await saveGame(state,key)).success).toBe(true);const before=localStorage.getItem(key);
  vi.mocked(loadHistoricalTownSource).mockImplementation(async loaded=>({
   state:{...loaded,townSim:{...loaded.townSim,8:{...loaded.townSim[8],villagers:{
    ...loaded.townSim[8].villagers,1:{...loaded.townSim[8].villagers[1],householdMemberId:'b1:head'},
   }}}},result:{status:'qualified',burgId:8,revision:1,terrainRevision:2,observations:1,founders:1,surfaceY:2,
    founderHouseholdLinks:[{occupantId:1,memberId:'b1:head',name:'Mara'}]},
  }));
  const loaded=await loadGame(key);expect(loaded.success).toBe(true);
  if(!loaded.success||!('data' in loaded)||!loaded.data)throw Error('Expected loaded state');
  expect(loaded.data.townSim[8].villagers[1]).toEqual({...state.townSim[8].villagers[1],householdMemberId:'b1:head'});
  expect(loaded.data.playerGroundPos).toEqual(state.playerGroundPos);expect(localStorage.getItem(key)).toBe(before);
  const resavedKey=key+'_linked';expect((await saveGame(loaded.data,resavedKey)).success).toBe(true);
  const reloaded=await loadGame(resavedKey);expect(reloaded.success).toBe(true);
  if(!reloaded.success||!('data' in reloaded)||!reloaded.data)throw Error('Expected reload');
  expect(reloaded.data.townSim[8].villagers[1].householdMemberId).toBe('b1:head');
  expect(localStorage.getItem(key)).toBe(before);expect(vi.mocked(loadHistoricalTownSource)).toHaveBeenCalledTimes(1);
 });
 it('returns a useful refusal without publishing loaded data or changing the stored save',async()=>{
  expect((await saveGame(fixture(),key)).success).toBe(true);const before=localStorage.getItem(key);
  vi.mocked(loadHistoricalTownSource).mockImplementation(async state=>({state,
   result:{status:'unresolved',message:'The original paid room cannot be qualified.'}}));
  const notify=vi.fn(),result=await loadGame(key,notify);
  expect(result).toMatchObject({success:false,message:'The original paid room cannot be qualified.'});
  expect(result).not.toHaveProperty('data');expect(localStorage.getItem(key)).toBe(before);
  expect(notify).toHaveBeenCalledWith({type:'warning',message:result.message});
 });
 it.each([1,3,4] as const)('selects qualified source %i in loaded data, then preserves it through an ordinary resave/reload',async terrainRevision=>{
  const old=fixture();delete old.worldforgeTerrainRevision;
  expect((await saveGame(old,key)).success).toBe(true);const before=localStorage.getItem(key);
  vi.mocked(loadHistoricalTownSource).mockImplementation(async state=>({
   state:{...state,worldforgeTerrainRevision:terrainRevision,townSim:{...state.townSim,8:{...state.townSim[8],layoutRevision:1}}},
   result:{status:'qualified',burgId:8,revision:1,terrainRevision,observations:1,founders:1,surfaceY:2}}));
  const result=await loadGame(key);expect(result.success).toBe(true);
  if(!result.success||!('data' in result)||!result.data)throw new Error('Expected loaded state');
  expect(result.data.townSim[8].layoutRevision).toBe(1);expect(result.data.playerGroundPos).toEqual(fixture().playerGroundPos);
  expect(localStorage.getItem(key)).toBe(before);
  const resavedKey=key+'_resaved';
  expect((await saveGame(result.data,resavedKey)).success).toBe(true);const reloaded=await loadGame(resavedKey);
  expect(reloaded.success).toBe(true);if(!reloaded.success||!('data' in reloaded)||!reloaded.data)throw new Error('Expected reload');
  expect(reloaded.data.townSim[8].layoutRevision).toBe(1);
  expect(reloaded.data.worldforgeTerrainRevision).toBe(terrainRevision);
  expect(vi.mocked(loadHistoricalTownSource)).toHaveBeenCalledTimes(1);
 });
 it('reports a failed worker separately from corrupt save data and leaves storage intact',async()=>{
  expect((await saveGame(fixture(),key)).success).toBe(true);const before=localStorage.getItem(key);
  vi.mocked(loadHistoricalTownSource).mockRejectedValue(new Error('worker unavailable'));
  const result=await loadGame(key);
  expect(result.success).toBe(false);expect(result.message).toContain('check could not finish');
  expect(result.message).not.toMatch(/corrupt/i);expect(localStorage.getItem(key)).toBe(before);
 });
 it('does not invoke a heavy source check for a known saved layout',async()=>{
  const state=fixture();state.townSim[8].layoutRevision=2;
  expect((await saveGame(state,key)).success).toBe(true);expect((await loadGame(key)).success).toBe(true);
  expect(vi.mocked(loadHistoricalTownSource)).not.toHaveBeenCalled();
 });
 it('preserves a finished campaign without requiring admission into a playable ground scene',async()=>{
  const state=fixture();state.phase=GamePhase.GAME_OVER;
  expect((await saveGame(state,key)).success).toBe(true);const result=await loadGame(key);
  expect(result.success).toBe(true);
  if(!result.success||!('data' in result)||!result.data)throw new Error('Expected terminal save');
  expect(result.data.phase).toBe(GamePhase.GAME_OVER);
  expect(vi.mocked(loadHistoricalTownSource)).not.toHaveBeenCalled();
 });
 it('refuses a future terrain identity before mounting or modifying storage',async()=>{
  const state=fixture();Object.assign(state,{worldforgeTerrainRevision:99});
  expect((await saveGame(state,key)).success).toBe(true);const before=localStorage.getItem(key);
  const result=await loadGame(key);
  expect(result.success).toBe(false);
  expect(vi.mocked(loadHistoricalTownSource)).not.toHaveBeenCalled();
  expect(localStorage.getItem(key)).toBe(before);
 });
});
