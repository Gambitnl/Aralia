/**
 * Reserve canopy homes and workplaces on source-bound, elevated platforms.
 * Unlike surface plot packing, two sites can share horizontal coordinates at
 * different heights. Every furnished building keeps its full envelope and
 * identity; tree and branch budgets include public decks and connections.
 * A resident's actual access capabilities, not ancestry, select usable routes.
 *
 * This is fresh-generation proposal data. Supplied surveys are not certified
 * by this allocator. Real host trees, decks, bridges, flight/climb controllers,
 * furnished interiors, utilities, weather, privacy, camera and save admission
 * still need implementation/verification before normal generation can use it.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 22:59:40
 * Dependents: None (Orphan)
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {childSeedPath,rngFromPath,streamPath,type SeedPath} from '../seedPath';
import type {BoundsFt} from '../units';
import {reachableSettlementSpaces,type SettlementConnection,type SettlementSpace} from './settlementTopology';

type Mode=SettlementConnection['traversal'];
export interface CanopyVolume extends BoundsFt {bottomFt:number;topFt:number}
/** A full support path reaches one source tree root. Shared boughs and trunks
 * are charged once per carried load, not treated as independent site budgets. */
export interface CanopySupport {id:string;treeId:string;sourceKey:string;parentId:string|null;capacityLb:number}
export interface CanopyPlatformSite {
  id:string;sourceKey:string;supportId:string;bounds:BoundsFt;floorElevationFt:number;
  /** Entire roof/structure must fit below this surveyed vertical clearance. */
  overheadClearanceFt:number;deckThicknessFt:number;
  siteCapacityLb:number;
  /** Deck, public traffic, goods and attachments, before adding a building. */
  platformAndPublicLoadLb:number;
}
export interface CanopyRoutePoint {x:number;y:number;elevationFt:number}
export interface CanopyRoute {
  id:string;sourceKey:string;from:string;to:string;traversal:Mode;
  path:readonly CanopyRoutePoint[];widthFt:number;heightFt:number;
  /** Surveyed loads on the actual hosts; airborne travel has no bridge load. */
  supportLoads:readonly {siteId:string;loadLb:number}[];
}
export interface CanopyBuildingRequest {
  buildingId:number;identityKey:string;
  /** Full structural footprint AFTER furnishing, never an occupation preset. */
  widthFt:number;depthFt:number;envelopeHeightFt:number;clearHeightFt:number;
  /** Complete structure, inhabitants, furniture, stock and stored possessions. */
  designLoadLb:number;
  /** Supplied plan is normalized to minY frontage; no furniture is rotated here. */
  entry:{offsetFt:number;widthFt:number;heightFt:number};
  /** All supplied people must have a route, including children and guests. */
  accessProfiles:readonly {id:string;modes:readonly Mode[]}[];
}
export interface CanopySettlementInput {
  seedPath:SeedPath;siteSourceKey:string;entranceSiteId:string;
  supports:readonly CanopySupport[];sites:readonly CanopyPlatformSite[];routes:readonly CanopyRoute[];
  buildings:readonly CanopyBuildingRequest[];
  /** Folded walking envelope is separate from wings-open flight/turning space.
   * A large flight landing must not invent an equally wide private doorway. */
  publicClearance:{widthFt:number;heightFt:number;landingWidthFt:number;landingHeightFt:number;landingDepthFt:number};
  /** Explicit source survey, including trunks, branches and established sites. */
  protectedVolumes:readonly CanopyVolume[];
  maxSearchVisits?:number;
}
export interface CanopySettlementProposal {
  recipe:'canopy-platform-network-v1';status:'proposal';seedPath:SeedPath;siteSourceKey:string;
  entranceSpaceId:string;spaces:SettlementSpace[];connections:SettlementConnection[];
  platforms:CanopyPlatformSite[];routes:CanopyRoute[];
  excludedRoutes:Array<{id:string;reason:'clearance'|'unsupported-walking-rise'}>;
  buildings:Array<{buildingId:number;identityKey:string;seedPath:SeedPath;siteId:string;spaceId:string;
    bounds:BoundsFt;floorElevationFt:number;designLoadLb:number;entry:CanopyRoutePoint}>;
  supportLoads:Array<{supportId:string;treeId:string;parentId:string|null;reservedLb:number;capacityLb:number}>;
  requiredChecks:readonly string[];
}
export type CanopySettlementResult={ok:true;proposal:CanopySettlementProposal}|{ok:false;
  reason:'invalid-input'|'source-mismatch'|'platform-conflict'|'insufficient-support-capacity'|
    'unsupported-access'|'insufficient-platform-space'|'no-compatible-assignment'|'search-budget';buildingId?:number};

const positive=(v:number)=>Number.isFinite(v)&&v>0;
const rect=(b:BoundsFt)=>[b.x,b.y,b.x+b.width,b.y+b.height].every(Number.isFinite)&&[b.width,b.height].every(positive);
const volume=(v:CanopyVolume)=>rect(v)&&Number.isFinite(v.bottomFt)&&Number.isFinite(v.topFt)&&v.topFt>v.bottomFt;
const overlaps=(a:CanopyVolume,b:CanopyVolume)=>a.x<b.x+b.width-1e-8&&a.x+a.width>b.x+1e-8&&
  a.y<b.y+b.height-1e-8&&a.y+a.height>b.y+1e-8&&a.bottomFt<b.topFt-1e-8&&a.topFt>b.bottomFt+1e-8;
const landingId=(id:string)=>`platform:${id}:landing`;
const validModes=(modes:readonly Mode[])=>modes.length>0&&new Set(modes).size===modes.length&&modes.every(m=>['walk','climb','fly'].includes(m));

/** Conservative swept corridor envelope. This can refuse a fit; it does not
 * replace the mounted oriented-body solver or prove a real flight corridor. */
function routeVolumes(route:CanopyRoute):CanopyVolume[]{
  return route.path.slice(1).map((p,i)=>{const a=route.path[i];return {
    x:Math.min(a.x,p.x)-route.widthFt/2,y:Math.min(a.y,p.y)-route.widthFt/2,
    width:Math.abs(a.x-p.x)+route.widthFt,height:Math.abs(a.y-p.y)+route.widthFt,
    bottomFt:Math.min(a.elevationFt,p.elevationFt),topFt:Math.max(a.elevationFt,p.elevationFt)+route.heightFt,
  };});
}

/** Keep all requests, or refuse without changing the caller's households,
 * possessions, surveys or established world. A bounded search refusal is not
 * a claim that no continuous arrangement could exist. */
export function proposeCanopySettlement(input:CanopySettlementInput):CanopySettlementResult {
  const {buildings,routes,publicClearance:c}=input;
  const supports=[...input.supports].sort((a,b)=>a.id.localeCompare(b.id));
  const sites=[...input.sites].sort((a,b)=>a.id.localeCompare(b.id));
  const budget=input.maxSearchVisits??50000;
  if(!input.seedPath||!input.siteSourceKey||!input.entranceSiteId||!supports.length||!sites.length||!buildings.length||
    supports.length>128||sites.length>64||buildings.length>32||routes.length>128||!Number.isSafeInteger(budget)||budget<1||budget>200000||
    ![c.widthFt,c.heightFt,c.landingWidthFt,c.landingHeightFt,c.landingDepthFt].every(positive)||
    c.landingWidthFt<c.widthFt||c.landingDepthFt<c.landingWidthFt||c.landingHeightFt<c.heightFt||
    new Set(supports.map(h=>h.id)).size!==supports.length||new Set(sites.map(s=>s.id)).size!==sites.length||
    new Set(routes.map(r=>r.id)).size!==routes.length||new Set(buildings.map(b=>b.buildingId)).size!==buildings.length||
    new Set(buildings.map(b=>b.identityKey)).size!==buildings.length||
    supports.some(h=>!h.id||!h.treeId||!positive(h.capacityLb)||(h.parentId!==null&&typeof h.parentId!=='string'))||
    sites.some(s=>!s.id||!rect(s.bounds)||!Number.isFinite(s.floorElevationFt)||
      ![s.overheadClearanceFt,s.deckThicknessFt,s.siteCapacityLb,s.platformAndPublicLoadLb].every(positive)||
      s.bounds.width<c.landingWidthFt||s.bounds.height<c.landingDepthFt||s.overheadClearanceFt<c.landingHeightFt)||
    input.protectedVolumes.some(v=>!volume(v))||
    buildings.some(b=>!Number.isSafeInteger(b.buildingId)||b.buildingId<0||!b.identityKey||
      ![b.widthFt,b.depthFt,b.envelopeHeightFt,b.clearHeightFt,b.designLoadLb,b.entry.widthFt,b.entry.heightFt].every(positive)||
      !Number.isFinite(b.entry.offsetFt)||b.entry.offsetFt<b.entry.widthFt/2||b.entry.offsetFt+b.entry.widthFt/2>b.widthFt||
      b.envelopeHeightFt<b.clearHeightFt||b.clearHeightFt<c.heightFt||
      !b.accessProfiles.length||new Set(b.accessProfiles.map(p=>p.id)).size!==b.accessProfiles.length||
      b.accessProfiles.some(p=>!p.id||!validModes(p.modes))))return {ok:false,reason:'invalid-input'};
  const supportMap=new Map(supports.map(h=>[h.id,h])),siteMap=new Map(sites.map(s=>[s.id,s]));
  if(!siteMap.has(input.entranceSiteId)||sites.some(s=>!supportMap.has(s.supportId)))return {ok:false,reason:'invalid-input'};
  if([...supports,...sites,...routes].some(s=>s.sourceKey!==input.siteSourceKey))return {ok:false,reason:'source-mismatch'};
  const roots=supports.filter(s=>s.parentId===null);
  if(new Set(roots.map(s=>s.treeId)).size!==roots.length)return {ok:false,reason:'invalid-input'};
  const supportPaths=new Map<string,string[]>();
  for(const node of supports){
    const seen=new Set<string>(),path:string[]=[];let cursor:CanopySupport|undefined=node;
    while(cursor){
      if(seen.has(cursor.id)||cursor.treeId!==node.treeId)return {ok:false,reason:'invalid-input'};
      seen.add(cursor.id);path.push(cursor.id);
      if(cursor.parentId===null)break;
      cursor=supportMap.get(cursor.parentId);if(!cursor)return {ok:false,reason:'invalid-input'};
    }
    supportPaths.set(node.id,path);
  }
  const spaces:SettlementSpace[]=sites.map(s=>({id:landingId(s.id),kind:'platform',floorElevationFt:s.floorElevationFt,
    clearHeightFt:c.landingHeightFt,bounds:{...s.bounds,height:c.landingDepthFt}}));
  const fitsLanding=(p:CanopyRoutePoint,siteId:string,width:number)=>{
    const s=siteMap.get(siteId);if(!s)return false;
    return [p.x,p.y,p.elevationFt].every(Number.isFinite)&&Math.abs(p.elevationFt-s.floorElevationFt)<1e-8&&
      p.x-width/2>=s.bounds.x-1e-8&&p.x+width/2<=s.bounds.x+s.bounds.width+1e-8&&
      p.y-width/2>=s.bounds.y-1e-8&&p.y+width/2<=s.bounds.y+c.landingDepthFt+1e-8;
  };
  const usable:CanopyRoute[]=[],excludedRoutes:CanopySettlementProposal['excludedRoutes']=[];
  const deckSolids:CanopyVolume[]=sites.map(s=>({...s.bounds,bottomFt:s.floorElevationFt-s.deckThicknessFt,topFt:s.floorElevationFt}));
  for(const r of [...routes].sort((a,b)=>a.id.localeCompare(b.id))){
    if(!r.id||r.from===r.to||!['walk','climb','fly'].includes(r.traversal)||r.path.length<2||r.path.length>256||r.supportLoads.length>128||
      ![r.widthFt,r.heightFt].every(positive)||!fitsLanding(r.path[0],r.from,r.widthFt)||!fitsLanding(r.path.at(-1)!,r.to,r.widthFt)||
      r.path.some(p=>![p.x,p.y,p.elevationFt].every(Number.isFinite))||
      r.path.slice(1).some((p,i)=>Math.hypot(p.x-r.path[i].x,p.y-r.path[i].y,p.elevationFt-r.path[i].elevationFt)<1e-8)||
      r.supportLoads.some(l=>!siteMap.has(l.siteId)||!positive(l.loadLb))||
      (r.traversal==='fly'?r.supportLoads.length!==0:r.supportLoads.length===0))return {ok:false,reason:'invalid-input'};
    if(r.widthFt<(r.traversal==='fly'?c.landingWidthFt:c.widthFt)||r.heightFt<(r.traversal==='fly'?c.landingHeightFt:c.heightFt)){
      excludedRoutes.push({id:r.id,reason:'clearance'});continue;
    }
    // Existing topology has no stair primitive. Do not label a vertical gap a
    // walkable bridge; future stair geometry must supply its own real route.
    if(r.traversal==='walk'&&r.path.some(p=>Math.abs(p.elevationFt-r.path[0].elevationFt)>1e-8)){
      excludedRoutes.push({id:r.id,reason:'unsupported-walking-rise'});continue;
    }
    // A vertical logical link must not pass through the destination deck.
    // These complete slabs have no implicit hatch: use a surveyed side approach
    // until an actual opening/mesh owner can represent another arrangement.
    if(routeVolumes(r).some(v=>[...input.protectedVolumes,...deckSolids].some(p=>overlaps(v,p))))return {ok:false,reason:'platform-conflict'};
    usable.push(structuredClone(r));
  }
  const connections:SettlementConnection[]=usable.map(r=>({id:r.id,from:landingId(r.from),to:landingId(r.to),traversal:r.traversal,
    opening:{x:r.path[0].x,y:r.path[0].y,elevationFt:r.path[0].elevationFt,widthFt:r.widthFt,heightFt:r.heightFt}}));
  const loads=new Map(supports.map(h=>[h.id,0])),siteLoads=new Map(sites.map(s=>[s.id,0]));
  const charge=(siteId:string,pounds:number)=>{
    const site=siteMap.get(siteId)!;siteLoads.set(siteId,siteLoads.get(siteId)!+pounds);
    for(const id of supportPaths.get(site.supportId)!)loads.set(id,loads.get(id)!+pounds);
  };
  for(const s of sites)charge(s.id,s.platformAndPublicLoadLb);
  for(const r of usable)for(const load of r.supportLoads)charge(load.siteId,load.loadLb);
  if(sites.some(s=>siteLoads.get(s.id)!>s.siteCapacityLb)||supports.some(h=>loads.get(h.id)!>h.capacityLb))
    return {ok:false,reason:'insufficient-support-capacity'};
  const entry=landingId(input.entranceSiteId),corridors=usable.flatMap(routeVolumes);
  const ordered=[...buildings].sort((a,b)=>b.widthFt*b.depthFt-a.widthFt*a.depthFt||b.designLoadLb-a.designLoadLb||a.buildingId-b.buildingId);
  const reach=new Map<string,Set<string>>();
  const candidates=new Map<number,Array<{site:CanopyPlatformSite;bounds:BoundsFt}>>();
  for(const b of ordered){
    const fitting=[...sites].sort((a,b)=>a.id.localeCompare(b.id)).filter(s=>b.widthFt<=s.bounds.width&&
      b.depthFt+c.landingDepthFt<=s.bounds.height&&b.envelopeHeightFt<=s.overheadClearanceFt&&
      b.entry.widthFt>=c.widthFt&&b.entry.heightFt>=c.heightFt).map(site=>({site,bounds:{
        x:site.bounds.x+(site.bounds.width-b.widthFt)/2,y:site.bounds.y+c.landingDepthFt,width:b.widthFt,height:b.depthFt}}));
    if(!fitting.length)return {ok:false,reason:'insufficient-platform-space',buildingId:b.buildingId};
    const accessible=fitting.filter(({site})=>b.accessProfiles.every(profile=>{
      if(!profile.modes.includes('walk'))return false; // The supplied furnished home still has an ordinary walking entrance.
      const key=[...profile.modes].sort().join(',');
      if(!reach.has(key))reach.set(key,reachableSettlementSpaces(spaces,connections,entry,profile.modes));
      return reach.get(key)!.has(landingId(site.id));
    }));
    if(!accessible.length)return {ok:false,reason:'unsupported-access',buildingId:b.buildingId};
    const rng=rngFromPath(streamPath(childSeedPath(input.seedPath,`building:${b.buildingId}`),'canopy-platform-network-v1'));
    for(let i=accessible.length-1;i>0;i--){const j=rng.nextInt(0,i+1);[accessible[i],accessible[j]]=[accessible[j],accessible[i]];}
    candidates.set(b.buildingId,accessible);
  }
  const chosen:CanopySettlementProposal['buildings']=[],occupied=new Set<string>();let visits=0,exhausted=false;
  const reservedVolumes=()=>sites.flatMap(s=>{
    const b=chosen.find(b=>b.siteId===s.id),request=b&&buildings.find(r=>r.buildingId===b.buildingId);
    return [{...s.bounds,siteId:s.id,bottomFt:s.floorElevationFt-s.deckThicknessFt,topFt:s.floorElevationFt+c.landingHeightFt},
      ...(b&&request?[{...b.bounds,siteId:s.id,bottomFt:s.floorElevationFt,topFt:s.floorElevationFt+request.envelopeHeightFt}]:[])];
  });
  const conflicting=(volumes:ReturnType<typeof reservedVolumes>)=>volumes.some((v,i)=>input.protectedVolumes.some(p=>overlaps(v,p))||
    volumes.slice(i+1).some(other=>v.siteId!==other.siteId&&overlaps(v,other)));
  const fit=(index:number):boolean=>{
    if(index===ordered.length)return true;
    const b=ordered[index];
    for(const {site,bounds}of candidates.get(b.buildingId)!){
      if(++visits>budget){exhausted=true;return false;}
      if(occupied.has(site.id)||siteLoads.get(site.id)!+b.designLoadLb>site.siteCapacityLb||
        supportPaths.get(site.supportId)!.some(id=>loads.get(id)!+b.designLoadLb>supportMap.get(id)!.capacityLb))continue;
      const occupiedHome={...bounds,bottomFt:site.floorElevationFt,topFt:site.floorElevationFt+b.envelopeHeightFt};
      if(corridors.some(v=>overlaps(occupiedHome,v)))continue;
      chosen.push({buildingId:b.buildingId,identityKey:b.identityKey,seedPath:childSeedPath(input.seedPath,`building:${b.buildingId}`),
        siteId:site.id,spaceId:`building:${b.buildingId}`,bounds,floorElevationFt:site.floorElevationFt,designLoadLb:b.designLoadLb,
        entry:{x:bounds.x+b.entry.offsetFt,y:bounds.y,elevationFt:site.floorElevationFt}});
      const volumes=reservedVolumes();
      const conflict=conflicting(volumes);
      if(!conflict){
        occupied.add(site.id);charge(site.id,b.designLoadLb);
        if(fit(index+1))return true;
        occupied.delete(site.id);charge(site.id,-b.designLoadLb);
      }
      chosen.pop();if(exhausted)return false;
    }
    return false;
  };
  // Public decks exist even on sites without homes; their full source-bound
  // baseline loads and reserved overhead are therefore never free capacity.
  const initial=reservedVolumes();
  if(conflicting(initial))
    return {ok:false,reason:'platform-conflict'};
  if(!fit(0))return {ok:false,reason:exhausted?'search-budget':'no-compatible-assignment'};
  for(const placement of chosen){
    const b=buildings.find(b=>b.buildingId===placement.buildingId)!;
    spaces.push({id:placement.spaceId,kind:'platform',bounds:{...placement.bounds},floorElevationFt:placement.floorElevationFt,clearHeightFt:b.clearHeightFt});
    connections.push({id:`entry:${b.buildingId}`,from:landingId(placement.siteId),to:placement.spaceId,traversal:'walk',
      opening:{...placement.entry,widthFt:b.entry.widthFt,heightFt:b.entry.heightFt}});
  }
  return {ok:true,proposal:{recipe:'canopy-platform-network-v1',status:'proposal',seedPath:input.seedPath,siteSourceKey:input.siteSourceKey,
    entranceSpaceId:entry,spaces,connections,platforms:structuredClone([...sites]),routes:usable,excludedRoutes,buildings:structuredClone(chosen),
    supportLoads:supports.map(h=>({supportId:h.id,treeId:h.treeId,parentId:h.parentId,reservedLb:loads.get(h.id)!,capacityLb:h.capacityLb})),
    requiredChecks:['source-survey-and-host-structure','physical-platform-bridge-and-landing-mesh','inhabited-building-and-utilities',
      'body-privacy-camera','movement-and-weather','normal-source-save-reload']}};
}
