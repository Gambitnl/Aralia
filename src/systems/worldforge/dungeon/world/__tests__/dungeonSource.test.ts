/** Retained geometry must survive recipe changes without manufacturing progress or rewards. */
import {describe,expect,it,vi} from 'vitest';
import {generateDungeon} from '../../generateDungeon';
import {canonicalDungeonId} from '../dungeonIdentity';
import {captureDungeonSource,readDungeonSource,validateDungeonSource} from '../dungeonSource';
import {generateDungeonForIdentity} from '../deriveIdentity';
import {buildDungeonLevelStack,generateDungeonLevelPlan,dungeonLevelVisitReceipt} from '../dungeonLevels';
import {enterDungeonExpedition,normalizeDungeonExpeditionLedger,recordDungeonProgress,retreatDungeonExpedition} from '../dungeonLifecycle';
import {dungeonRememberedSourceMatches,validateDungeonExplorationPosition} from '../dungeonExplorationResume';

// Retained readers must not consult a future atlas. These throw if any tested reader regenerates.
vi.mock('../../../bridge/legacySubmapBridge',()=>({
  getBridgeAtlas:()=>{throw Error('Unexpected atlas regeneration')},
  getBurgNamer:()=>{throw Error('Unexpected atlas naming')},
}));
const seedPath='wf:42/cell:751/dungeon:m28';
const identity={seedPath,dungeonId:canonicalDungeonId(seedPath)};
const plans=[0,1,2].map(depth=>generateDungeon({seed:42,
  seedPath:depth===0?seedPath:`${seedPath}/level:${depth}`,
  params:{theme:'crypt',roomCount:8}}));
const source=captureDungeonSource(identity,42,plans);
const jsonCopy=<T>(v:T):T=>JSON.parse(JSON.stringify(v));

describe('retained entered dungeon source',()=>{
  it('reuses all three exact plans after JSON save with no atlas or naming read',()=>{
    const saved=jsonCopy(source);
    for(let depth=0;depth<3;depth++) {
      const restored=generateDungeonLevelPlan(identity,depth,42,saved);
      expect(restored).toEqual(plans[depth]);
      expect(restored.grid).toBeInstanceOf(Uint8Array);
      expect(restored.bfs).toBeInstanceOf(Int16Array);
    }
    expect(generateDungeonForIdentity(identity,42,saved)).toEqual(plans[0]);
    expect(buildDungeonLevelStack(identity,plans[0],42,saved).map(level=>level.plan)).toEqual(plans);
  });
  it('retains source, discoveries, claim IDs and wounds through retreat, normalization and revisit',()=>{
    const before=JSON.stringify(source);
    const entered=enterDungeonExpedition(identity,undefined,source);
    const encounter=`encounter.v1:${identity.dungeonId}:room:1:cell:1,1`;
    const progressed=recordDungeonProgress(entered,{exploredCellKeysByLevel:{'level:0':['1,1']},
      claimedTreasureIds:['treasure-proof'],encounterHitPoints:{[encounter]:3}});
    const departed=retreatDungeonExpedition(progressed);
    const saved=normalizeDungeonExpeditionLedger(jsonCopy({[identity.dungeonId]:departed}))[identity.dungeonId];
    const revisited=enterDungeonExpedition(identity,saved,source);
    expect(revisited.source).toEqual(source);
    expect(revisited.progress.claimedTreasureIds).toEqual(['treasure-proof']);
    expect(revisited.progress.encounterHitPoints).toEqual({[encounter]:3});
    expect(revisited.progress.exploredCellKeysByLevel).toEqual(progressed.progress.exploredCellKeysByLevel);
    expect(revisited.visitCount).toBe(2);
    expect(JSON.stringify(source)).toBe(before);
    expect(entered.source).not.toBe(source);
    expect(entered.progress.claimedTreasureIds).toEqual([]);
    expect(entered.progress.exploredCellKeysByLevel).toEqual({});
  });
  it('does not recapture or silently bless a previously entered legacy expedition',()=>{
    const legacy=enterDungeonExpedition(identity);
    const normalized=normalizeDungeonExpeditionLedger(jsonCopy({[identity.dungeonId]:legacy}));
    expect(normalized[identity.dungeonId]).not.toHaveProperty('source');
    expect(()=>enterDungeonExpedition(identity,legacy,source)).toThrow('unqualified source');
    expect(enterDungeonExpedition(identity,legacy)).not.toHaveProperty('source');
  });
  it('refuses replacing an entered source, leaving the previous record unchanged',()=>{
    const entered=enterDungeonExpedition(identity,undefined,source),before=JSON.stringify(entered);
    const changed=captureDungeonSource(identity,42,plans.map(p=>({...p,name:p.name+' changed'})));
    expect(()=>enterDungeonExpedition(identity,entered,changed)).toThrow('different or unqualified source');
    expect(JSON.stringify(entered)).toBe(before);
  });
  it('keeps renderer and door-projection mutations outside the saved source',()=>{
    const before=JSON.stringify(source),plan=readDungeonSource(source,identity,42,0);
    plan.grid.fill(0);plan.props.length=0;plan.history.length=0;plan.spawns.length=0;
    expect(JSON.stringify(source)).toBe(before);
    expect(readDungeonSource(source,identity,42,0)).toEqual(plans[0]);
  });
  it.each(['grid','props','history','spawns'] as const)('refuses altered %s rather than regenerating',key=>{
    const changed=jsonCopy(source);
    if(key==='grid')changed.plans[0].grid[0]=(changed.plans[0].grid[0]+1)%3;
    else changed.plans[0][key].push(jsonCopy(changed.plans[0][key][0]??{changed:true}) as never);
    expect(()=>generateDungeonForIdentity(identity,42,changed)).toThrow('source changed');
    expect(()=>normalizeDungeonExpeditionLedger({[identity.dungeonId]:{...enterDungeonExpedition(identity),source:changed}})).toThrow('source changed');
  });
  it('refuses unknown versions, missing pages, cross-site sources and full-world seed aliases',()=>{
    expect(()=>validateDungeonSource({...source,version:2},identity,42)).toThrow('unsupported version');
    expect(()=>validateDungeonSource({...source,plans:source.plans.slice(0,2)},identity,42)).toThrow('unsupported version');
    expect(()=>readDungeonSource(source,{...identity,dungeonId:'wrong'},42,0)).toThrow('another journey');
    expect(()=>readDungeonSource(source,identity,42+2**32,0)).toThrow('another journey');
    expect(()=>readDungeonSource(source,identity,42,3)).toThrow('page is unavailable');
  });
  it('uses retained pages for footing and every remembered floor, without atlas regeneration',()=>{
    const levels=buildDungeonLevelStack(identity,plans[0],42,source);
    const position={depth:1,playerCell:levels[1].entryCell,entranceKind:'ruin-door' as const,
      returnContext:{worldSeed:42,cellId:751,tileX:1,tileY:0,xM:10,zM:10}};
    const record=recordDungeonProgress(enterDungeonExpedition(identity,undefined,source),{
      activeVisit:position,levelVisits:{'level:1':dungeonLevelVisitReceipt(levels[1])},
      exploredCellKeysByLevel:{'level:0':[`${levels[0].entryCell.x},${levels[0].entryCell.y}`]},
    });
    expect(validateDungeonExplorationPosition(record,{identity,source,plan:plans[0],
      entranceKind:position.entranceKind,returnContext:position.returnContext})).toEqual(position);
    expect(dungeonRememberedSourceMatches(retreatDungeonExpedition(record),{identity,source,plan:plans[0],
      returnContext:position.returnContext})).toBe(true);
    const incompatible=recordDungeonProgress(record,{exploredCellKeysByLevel:{'level:1':['99999,99999']}});
    expect(dungeonRememberedSourceMatches(retreatDungeonExpedition(incompatible),{identity,source,plan:plans[0],
      returnContext:position.returnContext})).toBe(false);
  });
});
