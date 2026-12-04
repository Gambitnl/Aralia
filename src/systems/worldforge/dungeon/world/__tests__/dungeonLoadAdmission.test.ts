/** Source admission refuses before session publication and never changes the candidate campaign. */
import {describe,expect,it,vi} from 'vitest';
import {generateDungeon} from '../../generateDungeon';
import {canonicalDungeonId} from '../dungeonIdentity';
import {captureDungeonSource} from '../dungeonSource';
import {enterDungeonExpedition,recordDungeonProgress,retreatDungeonExpedition} from '../dungeonLifecycle';
import {buildDungeonLevelStack} from '../dungeonLevels';
import {dungeonLoadSourceError} from '../dungeonLoadAdmission';

vi.mock('../../../bridge/legacySubmapBridge',()=>({getBridgeAtlas:()=>{throw Error('No atlas fallback')},getBurgNamer:()=>{throw Error('No atlas fallback')}}));
const seedPath='wf:42/cell:751/dungeon:m28',identity={seedPath,dungeonId:canonicalDungeonId(seedPath)};
const plan=generateDungeon({seed:42,seedPath,params:{theme:'crypt',roomCount:8}});
const source=captureDungeonSource(identity,42,[plan,plan,plan]);
const levels=buildDungeonLevelStack(identity,plan,42,source);
const position={depth:0,playerCell:levels[0].entryCell,entranceKind:'ruin-door' as const,
 returnContext:{worldSeed:42,cellId:751,tileX:751,tileY:0,xM:10,zM:20}};
const record=recordDungeonProgress(enterDungeonExpedition(identity,undefined,source),{activeVisit:position,
 exploredCellKeysByLevel:{'level:0':[`${position.playerCell.x},${position.playerCell.y}`]}});
const state={worldSeed:42,dungeonExpeditions:{[identity.dungeonId]:record},dungeonCombatReturn:null};

describe('dungeon load source admission',()=>{
 it('accepts retained source/footing without an atlas read or mutation',()=>{
  const before=JSON.stringify(state);expect(dungeonLoadSourceError(state)).toBeNull();expect(JSON.stringify(state)).toBe(before);
 });
 it('refuses incompatible remembered geography and full-world aliases without modifying either',()=>{
  const changed={...state,dungeonExpeditions:{[identity.dungeonId]:recordDungeonProgress(record,{exploredCellKeysByLevel:{'level:0':['99999,99999']}})}};
  const before=JSON.stringify(changed);expect(dungeonLoadSourceError(changed)).toContain('saved map no longer matches');expect(JSON.stringify(changed)).toBe(before);
  expect(dungeonLoadSourceError({...state,worldSeed:42+2**32})).toContain('could not be verified');
 });
 it('does not bind a source to a retreated legacy record',()=>{
  const legacy=retreatDungeonExpedition(enterDungeonExpedition(identity));
  const candidate={...state,dungeonExpeditions:{[identity.dungeonId]:legacy}},before=JSON.stringify(candidate);
  expect(dungeonLoadSourceError(candidate)).toBeNull();expect(JSON.stringify(candidate)).toBe(before);expect(legacy).not.toHaveProperty('source');
 });
 it('refuses unavailable active legacy source instead of adopting a fallback',()=>{
  const legacy={...record,source:undefined};expect(dungeonLoadSourceError({...state,dungeonExpeditions:{[identity.dungeonId]:legacy}})).toContain('could not be verified');
 });
 it('checks the accepted combat landing without consuming the return receipt',()=>{
  const combat={rootIdentity:identity,depth:0,playerCell:{x:-1,y:0},entranceKind:position.entranceKind,
   returnContext:position.returnContext} as NonNullable<Parameters<typeof dungeonLoadSourceError>[0]['dungeonCombatReturn']>;
  const candidate={...state,dungeonCombatReturn:combat},before=JSON.stringify(candidate);
  expect(dungeonLoadSourceError(candidate)).toContain('saved map no longer matches');expect(JSON.stringify(candidate)).toBe(before);
 });
});
