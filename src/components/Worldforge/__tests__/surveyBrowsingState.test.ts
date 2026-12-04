/** Saved map preferences reconstruct inspection only. The existing ground
 * restorer independently checks that the shared cartographer recipe stays exact. */
import {describe,expect,it} from 'vitest';
import {getBridgeAtlas} from '../../../systems/worldforge/bridge/legacySubmapBridge';
import {createAtlasSurveyRegion,createAtlasSurveyLocal} from '../../../systems/worldforge/leaf3d/atlasSurveyArtifacts';
import {buildAtlasGroundDrilldown,atlasGroundAddressFromDrilldown,groundFocusesForLocal} from '../../../systems/worldforge/leaf3d/atlasGroundDrilldown';
import {restoreAtlasGroundDrilldown} from '../../../systems/worldforge/leaf3d/atlasGroundRestore';
import {readSurveyBrowsing,writeSurveyBrowsing,restoreSurveyBrowsing,surveyBrowsingKey,surveyViewportKey,retainRejectedSurveyBrowsing,type SurveyBrowsingState,type SurveyBrowsingScope} from '../surveyBrowsingState';
const scope:SurveyBrowsingScope={worldSeed:1794095584964,leaderId:'reader-proof',terrainRevision:2,acceptedAddress:'retained-frame'};
const atlas=getBridgeAtlas(scope.worldSeed);
function storage(){const rows=new Map<string,string>();return {rows,getItem:(key:string)=>rows.get(key)??null,setItem:(key:string,value:string)=>{rows.set(key,value);}};}
function actualLocal():SurveyBrowsingState {
 const region=createAtlasSurveyRegion(atlas,scope.worldSeed,2653,{sourceBurgId:13,terrainRevision:2});
 const local=createAtlasSurveyLocal(atlas,scope.worldSeed,2653,region,{x:region.bounds.x+12500.125,y:region.bounds.y+12499.75},{13:{layoutRevision:2}});
 return {version:1,scope,tier:'local',region:{cellId:2653,sourceBurgId:13,seedPath:region.seedPath,bounds:region.bounds},
  local:{seedPath:local.seedPath,bounds:local.bounds,town:{burgId:13,layoutRevision:2}},
  atlasCamera:{view:{k:3,x:-120,y:50},width:1280,height:720},regionCamera:{view:{scale:.08,offsetX:-10,offsetY:21},width:1280,height:648},
  localCamera:{view:{scale:.7,offsetX:-302,offsetY:40},width:1280,height:648}};
}
describe('tab-local survey browsing state',()=>{
 it('retains an exact fractional child behind its Region through tab-storage reconstruction',()=>{
  const state=actualLocal();state.tier='region';const original=JSON.stringify(state),port=storage();
  expect(writeSurveyBrowsing(port,state)).toBe(true);const read=readSurveyBrowsing(port,scope);
  if(read.status!=='ready')throw Error('Region child record rejected');
  const rebuilt=restoreSurveyBrowsing(atlas,read.state,{13:{layoutRevision:2}});
  expect(rebuilt.tier).toBe('region');expect(rebuilt.local?.bounds).toEqual(state.local!.bounds);
  expect(rebuilt.local?.seedPath).toBe(state.local!.seedPath);expect(JSON.stringify(state)).toBe(original);
  const legacy={...state};delete legacy.local;expect(restoreSurveyBrowsing(atlas,legacy).local).toBeNull();
 },60000);
 it('refuses a stale or malformed retained child without replacing its source bytes',()=>{
  const state=actualLocal();state.tier='region';state.local!.bounds.width++;
  const original=JSON.stringify(state);expect(()=>restoreSurveyBrowsing(atlas,state,{13:{layoutRevision:2}})).toThrow('Local view');
  expect(JSON.stringify(state)).toBe(original);
  const malformed={...state,local:{...state.local,bounds:{x:0,y:0,width:-1,height:1}}} as SurveyBrowsingState;
  expect(writeSurveyBrowsing(storage(),malformed)).toBe(false);
 },60000);
 it('round-trips exact fractional frames and cameras without storing party or world objects',()=>{
  const port=storage(),state=actualLocal();expect(writeSurveyBrowsing(port,state)).toBe(true);
  const read=readSurveyBrowsing(port,scope);expect(read).toEqual({status:'ready',state,canWrite:true});
  const raw=port.rows.get(surveyBrowsingKey(scope))!;expect(raw).not.toContain('playerGroundPos');expect(raw).not.toContain('elevationFt');
  const restored=restoreSurveyBrowsing(atlas,state,{13:{layoutRevision:2}});
  expect(restored.local?.bounds).toEqual(state.local!.bounds);expect(restored.region?.bounds).toEqual(state.region!.bounds);
  expect(restored).not.toHaveProperty('focus');expect(restored).not.toHaveProperty('returnTarget');
 },60000);
 it('keeps the unchanged ground-address reader exact after using the shared survey recipe',()=>{
  const state=actualLocal(),rebuilt=restoreSurveyBrowsing(atlas,state,{13:{layoutRevision:2}}),local=rebuilt.local!,region=rebuilt.region!;
  const receipt=buildAtlasGroundDrilldown({worldSeed:scope.worldSeed,atlasCellId:2653,regionAnchorBurgId:13,region,local,focus:groundFocusesForLocal(local)[0]});
  const reader=restoreAtlasGroundDrilldown(atlasGroundAddressFromDrilldown(receipt),scope.worldSeed,{13:{layoutRevision:2}},2);
  expect(reader.status).toBe('ready');if(reader.status!=='ready')throw Error('Original reader rejected source');
  expect(reader.drilldown.local.bounds).toEqual(local.bounds);expect(reader.drilldown.local.townPlan).toEqual(local.townPlan);
  expect(new Uint8Array(reader.drilldown.local.terrain.elevationFt.buffer)).toEqual(new Uint8Array(local.terrain.elevationFt.buffer));
 },60000);
 it.each(['world','leader','terrain','arrival'])('isolates %s identity instead of adopting another browsing frame',kind=>{
  const port=storage(),state={version:1,scope,tier:'atlas'} as SurveyBrowsingState;writeSurveyBrowsing(port,state);
  const other={...scope,...(kind==='world'?{worldSeed:scope.worldSeed+2**32}:kind==='leader'?{leaderId:'other'}:kind==='terrain'?{terrainRevision:4 as const}:{acceptedAddress:'another-arrival'})};
  expect(readSurveyBrowsing(port,other).status).toBe('absent');expect(port.rows.get(surveyBrowsingKey(scope))).toBe(JSON.stringify(state));
 });
 it.each(['json','version','camera','scope'])('retains rejected %s bytes before allowing a replacement',kind=>{
  const port=storage(),state={version:1,scope,tier:'atlas'} as any;
  if(kind==='version')state.version=99;if(kind==='camera')state.atlasCamera={width:800,height:500,view:{k:-1,x:0,y:0}};
  if(kind==='scope')state.scope={...scope,worldSeed:scope.worldSeed+2**32};
  const raw=kind==='json'?'{bad map data':JSON.stringify(state),key=surveyBrowsingKey(scope);port.rows.set(key,raw);
  expect(readSurveyBrowsing(port,scope)).toEqual({status:'rejected',canWrite:true});expect(port.rows.get(key)).toBe(raw);expect(port.rows.get(key+':rejected')).toBe(raw);
 });
 it('leaves both original rejected blobs untouched if the retained slot already differs',()=>{
  const port=storage(),key=surveyBrowsingKey(scope);port.rows.set(key,'{newbad');port.rows.set(key+':rejected','{priorbad');
  expect(readSurveyBrowsing(port,scope)).toEqual({status:'rejected',canWrite:false});expect(port.rows.get(key)).toBe('{newbad');expect(port.rows.get(key+':rejected')).toBe('{priorbad');
 });
 it('handles unavailable tab storage and leaves game saving outside its API',()=>{
  const port={getItem:()=>{throw Error('unavailable');},setItem:()=>{throw Error('quota');}};
  expect(readSurveyBrowsing(port,scope)).toEqual({status:'absent',canWrite:false});expect(writeSurveyBrowsing(port,{version:1,scope,tier:'atlas'})).toBe(false);
 });
 it('bounds visited cameras and writes a record that its own reader can accept',()=>{
  const port=storage(),visitedCameras=Array.from({length:40},(_,i)=>({key:'local:'+i,camera:{width:1280,height:648,view:{scale:.7,offsetX:i,offsetY:0}}}));
  expect(writeSurveyBrowsing(port,{version:1,scope,tier:'atlas',visitedCameras} as any)).toBe(true);
  const read=readSurveyBrowsing(port,scope);expect(read.status).toBe('ready');
  if(read.status!=='ready')throw Error('Own bounded map record was rejected');
  expect((read.state as any).visitedCameras).toHaveLength(24);
  expect((read.state as any).visitedCameras[23].key).toBe('local:39');
  expect(port.rows.get(surveyBrowsingKey(scope))!.length).toBeLessThanOrEqual(16384);
 });
 it('retains malformed visited camera bytes instead of applying them on revisit',()=>{
  const port=storage(),key=surveyBrowsingKey(scope),raw=JSON.stringify({version:1,scope,tier:'atlas',visitedCameras:[{key:'local',camera:{width:1280,height:648,view:{scale:-2,offsetX:0,offsetY:0}}}]});
  port.rows.set(key,raw);expect(readSurveyBrowsing(port,scope).status).toBe('rejected');expect(port.rows.get(key+':rejected')).toBe(raw);
 });
 it.each(['region','local','town','layout'])('refuses stale %s source rather than choosing nearby terrain',kind=>{
  const state=actualLocal();if(kind==='region')state.region!.bounds={...state.region!.bounds,x:state.region!.bounds.x+1};
  if(kind==='local')state.local!.bounds={...state.local!.bounds,width:3001};if(kind==='town')state.region!.sourceBurgId=999999;
  expect(()=>restoreSurveyBrowsing(atlas,state,{13:{layoutRevision:kind==='layout'?4:2}})).toThrow();
 },60000);
 it('distinguishes exact fractional bounds even when rounded Local seed paths agree',()=>{
  const bounds={x:1000.1,y:2000.1,width:3000,height:3000};
  expect(surveyViewportKey('local','same-rounded-seed',bounds)).not.toBe(surveyViewportKey('local','same-rounded-seed',{...bounds,x:1000.2}));
 });
 it('retains a semantically stale source record before replacement too',()=>{
  const port=storage(),state=actualLocal();state.region!.bounds.x++;writeSurveyBrowsing(port,state);
  const raw=port.rows.get(surveyBrowsingKey(scope));expect(retainRejectedSurveyBrowsing(port,scope)).toBe(true);expect(port.rows.get(surveyBrowsingKey(scope)+':rejected')).toBe(raw);
 });
});
