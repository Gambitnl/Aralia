/** Canopy placement retains furnished demand and actual movement capabilities.
 * These source geometry/load checks do not certify host surveys or gameplay. */
import {describe,expect,it} from 'vitest';
import {proposeCanopySettlement,type CanopyBuildingRequest,type CanopySettlementInput} from '../canopySettlement';
import {reachableSettlementSpaces} from '../settlementTopology';

function home(id:number,width=20,depth=15):CanopyBuildingRequest {
  return {buildingId:id,identityKey:`established-home:${id}`,widthFt:width,depthFt:depth,envelopeHeightFt:12,clearHeightFt:9,
    designLoadLb:2000,entry:{offsetFt:width/2,widthFt:4.5,heightFt:8},accessProfiles:[{id:`member:${id}`,modes:['walk']}]};
}
function fixture():CanopySettlementInput {
  const sourceKey='trees:source-a';
  const site=(id:string,x:number,z:number,supportId:string)=>({id,sourceKey,supportId,bounds:{x,y:0,width:40,height:40},floorElevationFt:z,
    overheadClearanceFt:20,deckThicknessFt:1,siteCapacityLb:10000,platformAndPublicLoadLb:300});
  return {seedPath:'wf:21/burg:9',siteSourceKey:sourceKey,entranceSiteId:'lower',
    supports:[{id:'oak',treeId:'oak',parentId:null,sourceKey,capacityLb:20000},
      {id:'oak:bough',treeId:'oak',parentId:'oak',sourceKey,capacityLb:10000},
      {id:'beech',treeId:'beech',parentId:null,sourceKey,capacityLb:20000}],
    sites:[site('lower',0,20,'oak:bough'),site('neighbor',70,20,'beech'),site('upper',0,50,'oak:bough')],
    routes:[{id:'bridge',sourceKey,from:'lower',to:'neighbor',traversal:'walk',widthFt:4,heightFt:8,
      path:[{x:20,y:6,elevationFt:20},{x:90,y:6,elevationFt:20}],supportLoads:[{siteId:'lower',loadLb:100},{siteId:'neighbor',loadLb:100}]},
    {id:'ladder',sourceKey,from:'lower',to:'upper',traversal:'climb',widthFt:4,heightFt:8,
      path:[{x:20,y:6,elevationFt:20},{x:-6,y:6,elevationFt:20},{x:-6,y:6,elevationFt:50.1},
        {x:20,y:6,elevationFt:50.1},{x:20,y:6,elevationFt:50}],supportLoads:[{siteId:'lower',loadLb:50}]}],
    buildings:[home(1),home(2,25,20)],publicClearance:{widthFt:4,heightFt:8,landingWidthFt:8,landingHeightFt:10,landingDepthFt:12},protectedVolumes:[]};
}
function proposal(input:CanopySettlementInput){const r=proposeCanopySettlement(input);if(!r.ok)throw Error(r.reason);return r.proposal;}
function upstairsOnly(input:CanopySettlementInput){
  input.sites.filter(s=>s.id!=='upper').forEach(s=>s.bounds.width=30);
  // Keep the existing surveyed endpoint inside the narrowed decks.
  input.routes[0].path=[{x:15,y:6,elevationFt:20},{x:85,y:6,elevationFt:20}];
  input.buildings=[home(7,35)];input.buildings[0].accessProfiles=[{id:'member:7',modes:['walk','climb']}];
}

describe('canopy platform network proposals',()=>{
  it('retains varied furnished envelopes, identities, public landings and complete host loads over seeds',()=>{
    const arrangements=new Set<string>();
    for(let seed=0;seed<24;seed++){
      const input=fixture();input.seedPath=`wf:${seed}/burg:9`;const before=JSON.stringify(input),p=proposal(input);
      expect(JSON.stringify(input)).toBe(before);expect(p.status).toBe('proposal');expect(p.buildings).toHaveLength(2);
      expect(p.platforms).toHaveLength(3);expect(p.siteSourceKey).toBe(input.siteSourceKey);
      arrangements.add(p.buildings.map(b=>`${b.buildingId}:${b.siteId}`).join(','));
      for(const b of p.buildings){const requested=input.buildings.find(r=>r.buildingId===b.buildingId)!;
        expect(b.identityKey).toBe(requested.identityKey);expect(b.seedPath).toBe(`${input.seedPath}/building:${b.buildingId}`);
        expect([b.bounds.width,b.bounds.height,b.designLoadLb]).toEqual([requested.widthFt,requested.depthFt,requested.designLoadLb]);
        expect(b.bounds.y).toBe(12);expect(b.siteId).not.toBe('upper');
        expect(reachableSettlementSpaces(p.spaces,p.connections,p.entranceSpaceId,['walk']).has(b.spaceId)).toBe(true);
      }
      expect(Object.fromEntries(p.supportLoads.map(h=>[h.supportId,h.reservedLb]))).toEqual({oak:2750,'oak:bough':2750,beech:2400});
      expect(p.supportLoads.every(h=>h.reservedLb<=h.capacityLb)).toBe(true);
    }
    expect(arrangements.size).toBeGreaterThan(1);
  });
  it('is independent of caller enumeration and returns copies of source geometry',()=>{
    const input=fixture(),a=proposal(input),reordered=structuredClone(input);
    reordered.supports=[...reordered.supports].reverse();reordered.sites=[...reordered.sites].reverse();
    reordered.routes=[...reordered.routes].reverse();reordered.buildings=[...reordered.buildings].reverse();
    expect(proposal(reordered)).toEqual(a);a.platforms[0].bounds.x=999;
    expect(input.sites[0].bounds.x).toBe(0);
  });
  it('keeps vertically stacked sites separate and requires an actual allowed connection',()=>{
    const input=fixture();upstairsOnly(input);const p=proposal(input),b=p.buildings[0];
    expect(b.siteId).toBe('upper');expect(b.floorElevationFt).toBe(50);
    expect(reachableSettlementSpaces(p.spaces,p.connections,p.entranceSpaceId,['walk']).has(b.spaceId)).toBe(false);
    expect(reachableSettlementSpaces(p.spaces,p.connections,p.entranceSpaceId,['walk','climb']).has(b.spaceId)).toBe(true);
    input.routes=input.routes.filter(r=>r.id!=='ladder');expect(proposeCanopySettlement(input)).toMatchObject({ok:false,reason:'unsupported-access'});
  });
  it('does not give a child or mobility-limited household member the other residents flight or climbing',()=>{
    const input=fixture();upstairsOnly(input);
    input.buildings[0].accessProfiles=[{id:'adult',modes:['walk','climb','fly']},{id:'dependent',modes:['walk']}];
    expect(proposeCanopySettlement(input)).toMatchObject({ok:false,reason:'unsupported-access',buildingId:7});
  });
  it('keeps folded entrance clearance separate from wings-open landing and flight clearance',()=>{
    const input=fixture();upstairsOnly(input);const ladder=input.routes[1];
    input.routes=[input.routes[0],{...ladder,id:'air-route',traversal:'fly',widthFt:8,heightFt:10,supportLoads:[]}];
    input.buildings[0].accessProfiles=[{id:'flyer',modes:['walk','fly']}];
    const p=proposal(input);expect(p.buildings[0].siteId).toBe('upper');
    expect(p.connections.find(c=>c.id==='entry:7')?.opening.widthFt).toBe(4.5);
    input.routes[1].widthFt=6;
    expect(proposeCanopySettlement(input)).toMatchObject({ok:false,reason:'unsupported-access'});
  });
  it('does not turn a rise into a walking bridge by labeling it walkable',()=>{
    const input=fixture();upstairsOnly(input);input.routes[1].traversal='walk';
    expect(proposeCanopySettlement(input)).toMatchObject({ok:false,reason:'unsupported-access'});
  });
  it('refuses a vertical route through an uncut destination deck instead of inventing a hatch',()=>{
    const input=fixture();input.routes[1].path=[{x:20,y:6,elevationFt:20},{x:20,y:6,elevationFt:50}];
    expect(proposeCanopySettlement(input)).toEqual({ok:false,reason:'platform-conflict'});
  });
  it('reserves cumulative loads on one host across its different branches',()=>{
    const input=fixture();input.sites=input.sites.filter(s=>s.supportId==='oak:bough');input.routes=[input.routes[1]];input.buildings=[home(1)];
    input.supports=input.supports.filter(s=>s.treeId==='oak');input.supports.find(s=>s.id==='oak')!.capacityLb=2500;
    expect(input.sites.every(s=>s.platformAndPublicLoadLb+2000<=s.siteCapacityLb)).toBe(true);
    expect(proposeCanopySettlement(input)).toMatchObject({ok:false,reason:'no-compatible-assignment'});
  });
  it('refuses overloaded public decks before assigning any homes',()=>{
    const input=fixture();input.sites[0].siteCapacityLb=299;
    expect(proposeCanopySettlement(input)).toEqual({ok:false,reason:'insufficient-support-capacity'});
  });
  it('charges bridge and ladder attachments against the same site support as a home',()=>{
    const input=fixture();input.sites[0].siteCapacityLb=2390;
    input.sites.filter(s=>s.id!=='lower').forEach(s=>s.bounds.width=30);input.buildings=[home(1,35)];
    expect(proposeCanopySettlement(input)).toMatchObject({ok:false,reason:'no-compatible-assignment'});
  });
  it('does not grant a shared bough a fresh capacity for each of its platforms',()=>{
    const input=fixture();input.supports.find(s=>s.id==='oak:bough')!.capacityLb=2500;
    input.sites.find(s=>s.id==='neighbor')!.bounds.width=30;input.routes[0].path=[{x:20,y:6,elevationFt:20},{x:85,y:6,elevationFt:20}];
    input.buildings=[home(1,35)];
    expect(proposeCanopySettlement(input)).toMatchObject({ok:false,reason:'no-compatible-assignment'});
  });
  it('backtracks rather than losing a constrained home to the first attractive platform',()=>{
    for(let seed=1;seed<16;seed++){
      const input=fixture();input.seedPath=`wf:${seed}`;input.sites.find(s=>s.id==='neighbor')!.bounds.width=30;
      input.routes[0].path=[{x:20,y:6,elevationFt:20},{x:85,y:6,elevationFt:20}];
      input.buildings=[home(1,20,20),home(2,35,10)];const p=proposal(input);
      expect(p.buildings.find(b=>b.buildingId===1)?.siteId).toBe('neighbor');expect(p.buildings.find(b=>b.buildingId===2)?.siteId).toBe('lower');
    }
  });
  it('preserves failures at a finite search budget without asserting global impossibility',()=>{
    const input=fixture();input.maxSearchVisits=1;const before=JSON.stringify(input);
    expect(proposeCanopySettlement(input)).toEqual({ok:false,reason:'search-budget'});expect(JSON.stringify(input)).toBe(before);
  });
  it('refuses a roof entering the upper deck even though both floors and footprints individually fit',()=>{
    const input=fixture();input.sites[0].overheadClearanceFt=50;input.buildings=[{...home(1),envelopeHeightFt:35}];
    expect(proposeCanopySettlement(input)).toMatchObject({ok:false,reason:'no-compatible-assignment'});
  });
  it.each(['tree','corridor'] as const)('protects surveyed %s volume instead of cutting it away',kind=>{
    const input=fixture();input.protectedVolumes=[{x:kind==='tree'?10:45,y:4,width:3,height:3,bottomFt:10,topFt:35}];
    expect(proposeCanopySettlement(input)).toEqual({ok:false,reason:'platform-conflict'});
  });
  it.each(['host','site','route'] as const)('refuses a mixed source epoch in a %s',kind=>{
    const input=fixture();if(kind==='host')input.supports[0].sourceKey='other';else if(kind==='site')input.sites[0].sourceKey='other';else input.routes[0].sourceKey='other';
    expect(proposeCanopySettlement(input)).toEqual({ok:false,reason:'source-mismatch'});
  });
  it.each(['cycle','missing-parent','different-tree','duplicate-root','unknown-support'] as const)('refuses a malformed support path: %s',kind=>{
    const input=fixture();
    if(kind==='cycle')input.supports.find(s=>s.id==='oak:bough')!.parentId='oak:bough';
    if(kind==='missing-parent')input.supports.find(s=>s.id==='oak:bough')!.parentId='gone';
    if(kind==='different-tree')input.supports.find(s=>s.id==='oak:bough')!.parentId='beech';
    if(kind==='duplicate-root')input.supports=[...input.supports,{...input.supports[0],id:'oak-copy'}];
    if(kind==='unknown-support')input.sites[0].supportId='gone';
    expect(proposeCanopySettlement(input)).toEqual({ok:false,reason:'invalid-input'});
  });
  it.each(['duplicate','invalid-body','overflow','landing-endpoint','missing-bearing'] as const)('refuses malformed %s data',kind=>{
    const input=fixture();if(kind==='duplicate')input.buildings=[input.buildings[0],input.buildings[0]];
    if(kind==='invalid-body')input.publicClearance.heightFt=NaN;
    if(kind==='overflow')input.sites[0].bounds={x:1e308,y:0,width:1e308,height:40};
    if(kind==='landing-endpoint')input.routes[0].path=[{x:0,y:6,elevationFt:20},{x:90,y:6,elevationFt:20}];
    if(kind==='missing-bearing')input.routes[0].supportLoads=[];
    expect(proposeCanopySettlement(input)).toEqual({ok:false,reason:'invalid-input'});
  });
});
