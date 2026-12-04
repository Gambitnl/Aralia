/** Request reconstruction is evidence intake, not source admission. The
 * separate owner must hash each complete generated archive before use. */
import{describe,it,expect}from'vitest';
import{createMockGameState}from'@/utils/core';
import{admitResidentPhysicalState,transitionResidentPhysicalSource,type ResidentPhysicalSourceTransition}from'@/systems/worldforge/townsim/residentPhysicalState';
import{residentHistoricalSourceRequests}from'../residentHistoricalSource';
import type{WorldGenRequest}from'../worldGenCore';
function fixture(){
  let state=createMockGameState({worldSeed:17,worldforgeTerrainRevision:2,playerCell:{cellId:4529,localeCoords:null},playerGroundPos:{tileX:4529,tileY:0,xM:5,yM:0,zM:5},gameTime:new Date('0351-01-01T08:00:00Z'),townSim:{379:{burgId:379,layoutRevision:2,lastSimDay:1,nextVillagerId:2,
    chronicle:{burgId:379,events:[],nextEventId:1},villagers:{1:{occupantId:1,householdMemberId:'b7:head',name:'Ned',race:'Dwarf',bornDay:-100,parentIds:[],childIds:[],homePlotId:7,wealth:1}}}}});
  const source={version:1 as const,worldSeed:17,burgId:379,cellId:4529,tileX:4529,tileY:0,terrainRevision:2 as const,layoutRevision:2 as const,
    artifactSeedPath:'wf:17/source',originFeet:{x:0,y:0},extentMetersX:64,extentMetersZ:64,signature:'a'.repeat(64)};
  const captured=admitResidentPhysicalState(state,{burgId:379,source,expectedRevision:0,observedAt:state.gameTime.toISOString(),positions:[
    {occupantId:1,memberId:'b7:head',xM:5,yM:0,zM:5,yawRad:0,observedAt:state.gameTime.toISOString()}]});if(captured.kind!=='accepted')throw Error('Initial receipt');state={...state,...captured.patch};
  const advance=(signature:string,cause:ResidentPhysicalSourceTransition['cause'])=>{
    const town=state.townSim[379];town.residentPhysicalState=transitionResidentPhysicalSource(town,{...source,signature},cause,'0351-01-01T08:05:00Z');
  };
  advance('b'.repeat(64),{kind:'staff-workplaces',revision:1,burgIds:[379]});state.townSim[379].staffOccupancyRevision=1;
  advance('c'.repeat(64),{kind:'roof-history',revision:2,burgIds:[379],buildingIds:['wf-plot-379-7']});
  advance('d'.repeat(64),{kind:'resident-age-policy',revision:1,burgIds:[379]});state.townSim[379].residentAgePolicyRevision=1;
  const request:WorldGenRequest={wfSeed:17,entryCellId:4529,terrainRevision:2,hour:8,roofHistoryRevision:2,
    townLife:{379:{layoutRevision:2,canonicalPopulation:true,staffOccupancyRevision:1,residentAgePolicyRevision:1,villagers:state.townSim[379].villagers}},
    retainedResidentSources:{tileX:4529,tileY:0,sources:[state.townSim[379].residentPhysicalState!.source]}};
  return{state,request,current:[state.townSim[379].residentPhysicalState!.source]};
}
describe('historical worker inputs from canonical source history',()=>{
  it('undoes only recorded age, roof and staff recipes, preserving input and saved feet byte-for-byte',()=>{
    const f=fixture(),state=JSON.stringify(f.state),request=JSON.stringify(f.request),p=residentHistoricalSourceRequests(f.state.townSim,f.request,f.current);
    expect([...p.keys()]).toEqual(['c'.repeat(64),'b'.repeat(64),'a'.repeat(64)]);
    expect(p.get('c'.repeat(64))!.townLife![379]).not.toHaveProperty('residentAgePolicyRevision');
    expect(p.get('c'.repeat(64))!.roofHistoryRevision).toBe(2);expect(p.get('c'.repeat(64))!.townLife![379].staffOccupancyRevision).toBe(1);
    expect(p.get('b'.repeat(64))!.roofHistoryRevision).toBe(1);expect(p.get('a'.repeat(64))!.townLife![379]).not.toHaveProperty('staffOccupancyRevision');
    for(const r of p.values())expect(r).not.toHaveProperty('retainedResidentSources');
    expect(JSON.stringify(f.state)).toBe(state);expect(JSON.stringify(f.request)).toBe(request);
    p.get('a'.repeat(64))!.townLife![379].villagers[1].name='Detached copy';expect(JSON.stringify(f.state)).toBe(state);
  });
  it.each(['missing-age','missing-staff','wrong-roof','source','history'])('refuses %s rather than guessing a replay profile',kind=>{
    const f=fixture();if(kind==='missing-age')delete f.request.townLife![379].residentAgePolicyRevision;
    else if(kind==='missing-staff')delete f.request.townLife![379].staffOccupancyRevision;
    else if(kind==='wrong-roof')f.request.roofHistoryRevision=1;
    else if(kind==='source')f.current=[{...f.current[0],signature:'e'.repeat(64)}];
    else f.state.townSim[379].residentPhysicalState!.sourceTransitions![0].previous.source.extentMetersX++;
    expect(()=>residentHistoricalSourceRequests(f.state.townSim,f.request,f.current)).toThrow();
  });
  it.each([false,true])('only removes the exact admitted entrance recipe (wrong signature: %s)',wrong=>{
    const f=fixture(),town=f.state.townSim[379],source=town.residentPhysicalState!.source;
    town.residentPhysicalState=transitionResidentPhysicalSource(town,{...source,signature:'e'.repeat(64)},
      {kind:'building-entrance',burgId:379,plotId:7,sourcePlanSignature:'blueprint-v1:old',planSignature:'blueprint-v1:new'},'0351-01-01T08:06:00Z');
    f.current=[town.residentPhysicalState.source];
    f.request.buildingSources={379:{7:{kept:'original belongings',entranceRevision:{sourceSignature:'blueprint-v1:old',planSignature:wrong?'blueprint-v1:other':'blueprint-v1:new'}}}} as never;
    if(wrong)expect(()=>residentHistoricalSourceRequests(f.state.townSim,f.request,f.current)).toThrow('entrance');
    else{const old=residentHistoricalSourceRequests(f.state.townSim,f.request,f.current).get('d'.repeat(64))!;
      expect(old.buildingSources![379][7]).toEqual({kept:'original belongings'});expect(f.request.buildingSources![379][7]).toHaveProperty('entranceRevision');}
  });
  it('returns no speculative recipes for a source without transitions',()=>{
    const f=fixture(),town=f.state.townSim[379],source=town.residentPhysicalState!.source;
    delete town.residentPhysicalState!.sourceTransitions;for(const p of Object.values(town.residentPhysicalState!.positions))delete p.observedSourceSignature;
    expect(residentHistoricalSourceRequests(f.state.townSim,f.request,[source]).size).toBe(0);
  });
});
