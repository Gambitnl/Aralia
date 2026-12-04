/** Ordinary save/load must preserve entered sources and refuse drift before changing Continue. */
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {installBrowserLocksFixture} from './browserLocksFixture';
import {currentPlaySession,ensurePlaySession,releasePlaySession} from '../playSession';
import {setIndexedDbAvailable} from '../saveLoadHelpers';
import {loadGame,saveGame} from '../saveLoadCore';
import {refreshSaveSlotIndex} from '../saveSlotIndex';
import {createMockGameState} from '../../../utils/core/factories';
import {generateDungeon} from '../../../systems/worldforge/dungeon/generateDungeon';
import {canonicalDungeonId} from '../../../systems/worldforge/dungeon/world/dungeonIdentity';
import {captureDungeonSource} from '../../../systems/worldforge/dungeon/world/dungeonSource';
import {enterDungeonExpedition,recordDungeonProgress,retreatDungeonExpedition} from '../../../systems/worldforge/dungeon/world/dungeonLifecycle';

const seedPath='wf:42/cell:751/dungeon:m28',identity={seedPath,dungeonId:canonicalDungeonId(seedPath)};
const plan=generateDungeon({seed:42,seedPath,params:{theme:'crypt',roomCount:8}});
const source=captureDungeonSource(identity,42,[plan,plan,plan]);
const key='aralia_rpg_slot_dungeon_source_fixture';
function fixture(incompatible=false){
 const record=retreatDungeonExpedition(recordDungeonProgress(enterDungeonExpedition(identity,undefined,source),
  incompatible?{exploredCellKeysByLevel:{'level:0':['99999,99999']}}:{}));
 return createMockGameState({worldSeed:42,playerCell:{cellId:751,localeCoords:null},currentLocationId:'cell_751',
  dungeonExpeditions:{[identity.dungeonId]:record}});
}
beforeEach(async()=>{releasePlaySession();localStorage.clear();sessionStorage.clear();installBrowserLocksFixture();
 setIndexedDbAvailable(false);refreshSaveSlotIndex();await ensurePlaySession();});
afterEach(()=>releasePlaySession());
describe('ordinary dungeon source save/load',()=>{
 it('round-trips all entered plans without rewriting the source Chronicle',async()=>{
  const state=fixture();expect((await saveGame(state,key)).success).toBe(true);const before=localStorage.getItem(key);
  const loaded=await loadGame(key);expect(loaded.success,loaded.message).toBe(true);
  expect(loaded.data?.dungeonExpeditions).toEqual(state.dungeonExpeditions);
  expect(localStorage.getItem(key)).toBe(before);
 });
 it('refuses a known-floor mismatch without publishing data, rewriting the slot or adopting Continue',async()=>{
  expect((await saveGame(fixture(true),key)).success).toBe(true);
  const before=localStorage.getItem(key),session=JSON.stringify(currentPlaySession()),notify=vi.fn();
  const loaded=await loadGame(key,notify);expect(loaded).toMatchObject({success:false,message:expect.stringContaining('saved map no longer matches')});
  expect(loaded).not.toHaveProperty('data');expect(localStorage.getItem(key)).toBe(before);
  expect(JSON.stringify(currentPlaySession())).toBe(session);expect(notify).toHaveBeenCalledWith(expect.objectContaining({type:'warning'}));
 });
 it('preserves an unknown source version and gives a useful refusal',async()=>{
  const state=fixture();(state.dungeonExpeditions![identity.dungeonId].source as {version:number}).version=2;
  expect((await saveGame(state,key)).success).toBe(true);const before=localStorage.getItem(key),session=JSON.stringify(currentPlaySession());
  const loaded=await loadGame(key);expect(loaded).toMatchObject({success:false,message:expect.stringContaining('cannot be read by this version')});
  expect(localStorage.getItem(key)).toBe(before);expect(JSON.stringify(currentPlaySession())).toBe(session);
 });
});
