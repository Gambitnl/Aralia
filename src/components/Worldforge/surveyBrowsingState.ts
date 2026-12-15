/** Small tab-local map preferences, deliberately outside GameState and saves.
 * A view can be rebuilt only through the current source-owned survey recipes.
 * Rejected UI data is retained before replacement; source/party records are
 * never cleared, migrated or substituted by this module. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 08:45:43
 * Dependents: components/MapPane.tsx, components/World3D/World3DWrapper.tsx, components/Worldforge/AtlasDemo.tsx
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {FmgAtlasResult} from '../../systems/worldforge/fmg/generateAtlas';
import type {RegionArtifact,LocalArtifact} from '../../systems/worldforge/artifacts';
import {CURRENT_TERRAIN_REVISION,TERRAIN_SOURCE_REVISIONS,type TerrainSourceRevision} from '../../systems/worldforge/region/terrainSource';
import type {LocaleMapSource} from '../../systems/world3d/localeMapSource';
import {CURRENT_TOWN_LAYOUT_REVISION,type TownLayoutStates} from '../../systems/worldforge/town/townLayoutRevision';
import {createAtlasSurveyRegion,createAtlasSurveyLocal} from '../../systems/worldforge/leaf3d/atlasSurveyArtifacts';
import type {MapViewportMemory} from './mapViewportMemory';

export interface SurveyBrowsingScope {
  worldSeed:number;
  leaderId:string;
  terrainRevision:TerrainSourceRevision;
  /** An actual arrival changes this key; ordinary steps within it do not. */
  acceptedAddress:string;
}
export type SurveyCamera={scale:number;offsetX:number;offsetY:number};
export type AtlasCamera={k:number;x:number;y:number};
type Memory<T>=Pick<MapViewportMemory<T>,'view'|'width'|'height'>;
type Bounds=RegionArtifact['bounds'];
export interface SurveyBrowsingState {
  version:1;
  scope:SurveyBrowsingScope;
  tier:'atlas'|'region'|'local';
  region?:{cellId:number;sourceBurgId?:number;seedPath:string;bounds:Bounds};
  /** Retained inspected child also survives while its Region is displayed.
   * This is browsing intent, never an accepted position or ground receipt. */
  local?:{seedPath:string;bounds:Bounds;town?:{burgId:number;layoutRevision:number}};
  atlasCamera?:Memory<AtlasCamera>;
  regionCamera?:Memory<SurveyCamera>;
  localCamera?:Memory<SurveyCamera>;
  /** Recent inspected cameras survive ascending before reload. These are only
   * views, keyed by exact source frames; they cannot create child artifacts. */
  visitedCameras?:Array<{key:string;camera:Memory<AtlasCamera|SurveyCamera>}>;
}
type StoragePort=Pick<Storage,'getItem'|'setItem'>;
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const integer=(value:unknown)=>finite(value)&&Number.isSafeInteger(value);
const isRecord=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null;
const bounds=(value:unknown):value is Bounds=>{
  if(!isRecord(value))return false;
  const {x,y,width,height}=value;
  return finite(x)&&finite(y)&&finite(width)&&finite(height)&&width>0&&height>0;
};
const sameBounds=(a:Bounds,b:Bounds)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
const validScope=(s:unknown):s is SurveyBrowsingScope=>isRecord(s)&&integer(s.worldSeed)&&typeof s.leaderId==='string'&&s.leaderId.length>0&&s.leaderId.length<=1024
  &&(TERRAIN_SOURCE_REVISIONS as readonly unknown[]).includes(s.terrainRevision)&&typeof s.acceptedAddress==='string'&&s.acceptedAddress.length<=8192;
const sameScope=(a:SurveyBrowsingScope,b:SurveyBrowsingScope)=>a.worldSeed===b.worldSeed&&a.leaderId===b.leaderId
  &&a.terrainRevision===b.terrainRevision&&a.acceptedAddress===b.acceptedAddress;
export function surveyBrowsingKey(scope:SurveyBrowsingScope):string {
  return 'aralia:survey-browsing:v1:'+JSON.stringify([scope.worldSeed,scope.leaderId,scope.terrainRevision,scope.acceptedAddress]);
}
export function surveyViewportKey(tier:'region'|'local',seedPath:string,frame:Bounds,anchor?:number):string {
  // Rounded seed paths alone do not identify a fractional clicked window.
  return JSON.stringify([tier,seedPath,frame.x,frame.y,frame.width,frame.height,anchor??null]);
}
function camera(value:unknown,atlas=false):boolean {
  if(value===undefined)return true;
  if(!isRecord(value))return false;
  const keys=atlas?['k','x','y']:['scale','offsetX','offsetY'];
  const {width,height,view}=value;
  if(!finite(width)||!finite(height)||!integer(width)||!integer(height)||!isRecord(view))return false;
  return width>0&&height>0&&width<=32768&&height<=32768
    &&keys.every(key=>finite(view[key])&&Math.abs(view[key] as number)<=1e9)&&(view[keys[0]] as number)>0&&(view[keys[0]] as number)<=10000;
}
function valid(value:unknown,scope:SurveyBrowsingScope):value is SurveyBrowsingState {
  if(!isRecord(value)||value.version!==1||!validScope(scope)||!validScope(value.scope)||!sameScope(value.scope,scope)
    ||!(['atlas','region','local'] as readonly unknown[]).includes(value.tier)
    ||!camera(value.atlasCamera,true)||!camera(value.regionCamera)||!camera(value.localCamera))return false;
  const visited=value.visitedCameras;
  if(visited!==undefined&&(!Array.isArray(visited)||visited.length>24
    ||!visited.every((entry:unknown)=>isRecord(entry)&&typeof entry.key==='string'&&entry.key.length>0&&entry.key.length<=2048
      &&entry.camera!==undefined&&camera(entry.camera,entry.key==='atlas'))))return false;
  const r=value.region,l=value.local;
  if(value.tier!=='atlas'&&(!isRecord(r)||!integer(r.cellId)||(r.cellId as number)<0||typeof r.seedPath!=='string'||!bounds(r.bounds)
    ||r.sourceBurgId!==undefined&&(!integer(r.sourceBurgId)||(r.sourceBurgId as number)<=0)))return false;
  return !(value.tier==='local'||value.tier==='region'&&l!==undefined)||!!(isRecord(l)&&typeof l.seedPath==='string'&&bounds(l.bounds)
    &&(!l.town||(isRecord(l.town)&&integer(l.town.burgId)&&(l.town.burgId as number)>0&&([1,2,3,4] as readonly unknown[]).includes(l.town.layoutRevision))));
}
/** Quota/private-mode errors affect only map preference retention. If an old
 * rejected blob cannot be retained, leave its original key untouched too. */
function retainRejected(storage:StoragePort,key:string,raw:string):boolean {
  try{const prior=storage.getItem(key+':rejected');if(prior===null){storage.setItem(key+':rejected',raw);return true;}return prior===raw;}catch{return false;}
}
export function readSurveyBrowsing(storage:StoragePort,scope:SurveyBrowsingScope):
  {status:'absent';canWrite:boolean}|{status:'ready';state:SurveyBrowsingState;canWrite:boolean}|{status:'rejected';canWrite:boolean} {
  const key=surveyBrowsingKey(scope);let raw:string|null;
  try{raw=storage.getItem(key);}catch{return {status:'absent',canWrite:false};}
  if(raw===null)return {status:'absent',canWrite:true};
  try{const state=raw.length<=16384?JSON.parse(raw):null;if(valid(state,scope))return {status:'ready',state,canWrite:true};}catch{/* retain below */}
  return {status:'rejected',canWrite:retainRejected(storage,key,raw)};
}
export function writeSurveyBrowsing(storage:StoragePort,state:SurveyBrowsingState):boolean {
  // A parent camera may never have mounted yet. Keep it absent instead of
  // treating an empty in-memory camera holder as a malformed preference.
  const record={...state,atlasCamera:state.atlasCamera?.view?state.atlasCamera:undefined,
    regionCamera:state.regionCamera?.view?state.regionCamera:undefined,localCamera:state.localCamera?.view?state.localCamera:undefined,
    visitedCameras:state.visitedCameras?.filter(entry=>entry.camera?.view).slice(-24)};
  if(!valid(record,record.scope))return false;
  // Keep our own record within the reader's limit even after many visits.
  // Drop only old UI cameras; current hierarchy and source evidence stay exact.
  let raw=JSON.stringify(record);
  while(raw.length>16384&&record.visitedCameras?.length){record.visitedCameras.shift();raw=JSON.stringify(record);}
  if(raw.length>16384)return false;
  try{storage.setItem(surveyBrowsingKey(record.scope),raw);return true;}catch{return false;}
}
export function retainRejectedSurveyBrowsing(storage:StoragePort,scope:SurveyBrowsingScope):boolean {
  try{const key=surveyBrowsingKey(scope),raw=storage.getItem(key);return raw===null||retainRejected(storage,key,raw);}catch{return false;}
}
/** Rebuild inspected artifacts, never an AtlasGroundDrilldown or arrival. */
export function restoreSurveyBrowsing(atlas:FmgAtlasResult,state:SurveyBrowsingState,layouts?:TownLayoutStates):{
  tier:SurveyBrowsingState['tier'];cellId:number|null;sourceBurgId?:number;region:RegionArtifact|null;local:LocalArtifact|null;
} {
  if(!valid(state,state.scope))throw Error('The saved map view is invalid.');
  if(state.tier==='atlas')return {tier:'atlas',cellId:null,region:null,local:null};
  const selected=state.region!;
  const region=createAtlasSurveyRegion(atlas,state.scope.worldSeed,selected.cellId,{sourceBurgId:selected.sourceBurgId,terrainRevision:state.scope.terrainRevision});
  if(region.seedPath!==selected.seedPath||!sameBounds(region.bounds,selected.bounds))throw Error('The saved Region view no longer matches its source.');
  // Older Region records have no retained child and keep their old behavior.
  // New records reconstruct the exact child through the same source guards,
  // while leaving the Region selected until the user explicitly reopens it.
  if(state.tier==='region'&&!state.local)return {tier:'region',cellId:selected.cellId,sourceBurgId:selected.sourceBurgId,region,local:null};
  const selectedLocal=state.local!;
  const local=createAtlasSurveyLocal(atlas,state.scope.worldSeed,selected.cellId,region,
    {x:selectedLocal.bounds.x+selectedLocal.bounds.width/2,y:selectedLocal.bounds.y+selectedLocal.bounds.height/2},layouts);
  if(local.seedPath!==selectedLocal.seedPath||!sameBounds(local.bounds,selectedLocal.bounds)
    ||(local.townPlan?.burgId??null)!==(selectedLocal.town?.burgId??null)
    ||selectedLocal.town&&(layouts?.[selectedLocal.town.burgId]?.layoutRevision??CURRENT_TOWN_LAYOUT_REVISION)!==selectedLocal.town.layoutRevision)
    throw Error('The saved Local view no longer matches its source.');
  return {tier:state.tier,cellId:selected.cellId,sourceBurgId:selected.sourceBurgId,region,local};
}

// The built-ground reader has a different owner from the terrain cartographer.
// Retain only its UI intent and camera here. The ground session must supply a
// fresh source and live walking callback after reload; neither is serialized.
export interface GroundReaderBrowsingState {
  version:1;
  scope:SurveyBrowsingScope;
  frameKey:string;
  showReader:boolean;
  camera?:Memory<SurveyCamera>;
}
interface SurveyBrowsingOwner {
  worldSeed?:number;
  party:ReadonlyArray<{id:string}>;
  worldforgeTerrainRevision?:TerrainSourceRevision;
  atlasGroundAddress?:unknown;
}
/** Same full-world/leader/accepted-address scope already used by AtlasDemo.
 * Missing party/world metadata cannot borrow another journey's map view. */
export function surveyBrowsingScopeForState(state:SurveyBrowsingOwner|null|undefined,worldSeed=state?.worldSeed):SurveyBrowsingScope|null {
  if(!state||worldSeed!==state.worldSeed||!integer(worldSeed)||!state.party?.[0]?.id)return null;
  try{
    const scope={worldSeed,leaderId:state.party[0].id,terrainRevision:state.worldforgeTerrainRevision??CURRENT_TERRAIN_REVISION,
      acceptedAddress:JSON.stringify(state.atlasGroundAddress??null)};
    return validScope(scope)?scope:null;
  }catch{return null;}
}
/** A camera belongs to an exact already-built frame, not its rounded seed
 * alone. Read metadata only; do not generate terrain or edit the source. */
export function groundReaderFrameKey(cellId:number,source:LocaleMapSource,layouts?:TownLayoutStates):string|null {
  const local=source?.local,frame=local?.bounds,terrain=local?.terrain;
  if(!integer(cellId)||cellId<0||!local||typeof local.seedPath!=='string'||!bounds(frame)
    ||!integer(terrain?.widthCells)||terrain.widthCells<=0||!integer(terrain?.heightCells)||terrain.heightCells<=0)return null;
  const ids=[...new Set((source.townPlans??(local.townPlan?[local.townPlan]:[])).map(plan=>plan.burgId))].sort((a,b)=>a-b);
  if(ids.some(id=>!integer(id)||id<=0))return null;
  return JSON.stringify([cellId,local.seedPath,frame.x,frame.y,frame.width,frame.height,terrain.widthCells,terrain.heightCells,
    ids.map(id=>[id,layouts?.[id]?.layoutRevision??CURRENT_TOWN_LAYOUT_REVISION])]);
}
export function groundReaderBrowsingKey(scope:SurveyBrowsingScope):string {
  return 'aralia:ground-reader:v1:'+JSON.stringify([scope.worldSeed,scope.leaderId,scope.terrainRevision,scope.acceptedAddress]);
}
function validGroundReader(value:unknown,scope:SurveyBrowsingScope):value is GroundReaderBrowsingState {
  return isRecord(value)&&value.version===1&&validScope(scope)&&validScope(value.scope)&&sameScope(value.scope,scope)
    &&typeof value.frameKey==='string'&&value.frameKey.length>0&&value.frameKey.length<=4096
    &&typeof value.showReader==='boolean'&&camera(value.camera);
}
export function readGroundReaderBrowsing(storage:StoragePort,scope:SurveyBrowsingScope):
  {status:'absent';canWrite:boolean}|{status:'ready';state:GroundReaderBrowsingState;canWrite:boolean}|{status:'rejected';canWrite:boolean} {
  const key=groundReaderBrowsingKey(scope);let raw:string|null;
  try{raw=storage.getItem(key);}catch{return {status:'absent',canWrite:false};}
  if(raw===null)return {status:'absent',canWrite:true};
  try{const state=raw.length<=16384?JSON.parse(raw):null;if(validGroundReader(state,scope))return {status:'ready',state,canWrite:true};}catch{/* retain below */}
  return {status:'rejected',canWrite:retainRejected(storage,key,raw)};
}
export function retainRejectedGroundReaderBrowsing(storage:StoragePort,scope:SurveyBrowsingScope):boolean {
  try{const key=groundReaderBrowsingKey(scope),raw=storage.getItem(key);return raw===null||retainRejected(storage,key,raw);}catch{return false;}
}
export function writeGroundReaderBrowsing(storage:StoragePort,state:GroundReaderBrowsingState):boolean {
  if(!state||!validScope(state.scope))return false;
  // Project the allowed fields explicitly. A live source/callback accidentally
  // supplied by a caller must never become a persisted capability or save copy.
  const record:GroundReaderBrowsingState={version:state.version,scope:{worldSeed:state.scope.worldSeed,leaderId:state.scope.leaderId,
    terrainRevision:state.scope.terrainRevision,acceptedAddress:state.scope.acceptedAddress},frameKey:state.frameKey,showReader:state.showReader,
    ...(state.camera?.view?{camera:{width:state.camera.width,height:state.camera.height,view:{scale:state.camera.view.scale,
      offsetX:state.camera.view.offsetX,offsetY:state.camera.view.offsetY}}}: {})};
  if(!validGroundReader(record,record.scope))return false;
  const prior=readGroundReaderBrowsing(storage,record.scope);
  if(!prior.canWrite)return false;
  if(prior.status==='ready'&&prior.state.frameKey!==record.frameKey&&!retainRejectedGroundReaderBrowsing(storage,record.scope))return false;
  const raw=JSON.stringify(record);if(raw.length>16384)return false;
  try{storage.setItem(groundReaderBrowsingKey(record.scope),raw);return true;}catch{return false;}
}
/** Explicit close changes the desired surface, never the retained camera. */
export function closeGroundReaderBrowsing(storage:StoragePort,scope:SurveyBrowsingScope):boolean {
  const read=readGroundReaderBrowsing(storage,scope);
  return read.status==='ready'&&writeGroundReaderBrowsing(storage,{...read.state,showReader:false});
}
/** Late camera cleanup may update only its still-current frame. It cannot
 * reopen a closed reader, replace a newer source or recreate cleared storage. */
export function rememberGroundReaderCamera(storage:StoragePort,scope:SurveyBrowsingScope,frameKey:string,memory:Memory<SurveyCamera>):boolean {
  if(!memory?.view||!camera(memory))return false;
  const read=readGroundReaderBrowsing(storage,scope);
  return read.status==='ready'&&read.state.frameKey===frameKey
    &&writeGroundReaderBrowsing(storage,{...read.state,camera:memory});
}
