/** Reader reload preferences contain UI intent and camera values only. Fresh
 * ground source and a new live walking capability must still be supplied. */
import {describe,expect,it} from 'vitest';
import type {LocaleMapSource} from '../../../systems/world3d/localeMapSource';
import {groundReaderBrowsingKey,groundReaderFrameKey,readGroundReaderBrowsing,writeGroundReaderBrowsing,
 closeGroundReaderBrowsing,rememberGroundReaderCamera,surveyBrowsingScopeForState,
 type GroundReaderBrowsingState,type SurveyBrowsingScope} from '../surveyBrowsingState';
const scope:SurveyBrowsingScope={worldSeed:1794095584964,leaderId:'retained-reader',terrainRevision:2,acceptedAddress:'original-accepted-address'};
const camera={view:{scale:.774933,offsetX:-463,offsetY:-1029},width:1190,height:526};
const record=():GroundReaderBrowsingState=>({version:1,scope,frameKey:'actual-fresh-frame',showReader:true,camera});
function storage(){const rows=new Map<string,string>();return {rows,getItem:(key:string)=>rows.get(key)??null,setItem:(key:string,value:string)=>{rows.set(key,value);}};}
function source(x=1000.125):LocaleMapSource{return {local:{seedPath:'same-rounded-path',bounds:{x,y:2000.25,width:3000,height:3000},
 terrain:{widthCells:600,heightCells:600},townPlan:{burgId:13}}} as LocaleMapSource;}
describe('ground reader tab preferences',()=>{
 it('retains reader intent and its exact camera without source geometry or capabilities',()=>{
  const port=storage(),input=record();let calls=0;
  expect(writeGroundReaderBrowsing(port,{...input,source:source(),requestWalk:()=>{calls++;}} as any)).toBe(true);
  expect(readGroundReaderBrowsing(port,scope)).toEqual({status:'ready',state:input,canWrite:true});
  expect(port.rows.get(groundReaderBrowsingKey(scope))).not.toMatch(/requestWalk|seedPath|widthCells/);
  expect(calls).toBe(0);
 });
 it('retains the camera when explicit close clears only the reader opening intent',()=>{
  const port=storage();writeGroundReaderBrowsing(port,record());expect(closeGroundReaderBrowsing(port,scope)).toBe(true);
  const read=readGroundReaderBrowsing(port,scope);expect(read.status).toBe('ready');
  if(read.status==='ready'){expect(read.state.showReader).toBe(false);expect(read.state.camera).toEqual(camera);}
 });
 it('camera cleanup cannot reopen a reader that a newer explicit action closed',()=>{
  const port=storage();writeGroundReaderBrowsing(port,record());closeGroundReaderBrowsing(port,scope);
  expect(rememberGroundReaderCamera(port,scope,'actual-fresh-frame',{...camera,view:{...camera.view,offsetX:20}})).toBe(true);
  const read=readGroundReaderBrowsing(port,scope);if(read.status!=='ready')throw Error('Missing UI record');
  expect(read.state.showReader).toBe(false);expect(read.state.camera?.view?.offsetX).toBe(20);
 });
 it('does not erase a known camera before a new reader has measured its layout',()=>{
  const port=storage();writeGroundReaderBrowsing(port,record());
  expect(rememberGroundReaderCamera(port,scope,'actual-fresh-frame',{})).toBe(false);
  const read=readGroundReaderBrowsing(port,scope);if(read.status!=='ready')throw Error('Missing UI record');expect(read.state.camera).toEqual(camera);
 });
 it('an old unmount cannot replace a newer source frame or recreate cleared storage',()=>{
  const port=storage();writeGroundReaderBrowsing(port,{...record(),frameKey:'new-frame'});const raw=port.rows.get(groundReaderBrowsingKey(scope));
  expect(rememberGroundReaderCamera(port,scope,'old-frame',camera)).toBe(false);expect(port.rows.get(groundReaderBrowsingKey(scope))).toBe(raw);
  port.rows.clear();expect(rememberGroundReaderCamera(port,scope,'old-frame',camera)).toBe(false);expect(port.rows.size).toBe(0);
 });
 it.each(['world','leader','terrain','arrival'])('isolates %s ownership from another saved journey or accepted frame',kind=>{
  const port=storage();writeGroundReaderBrowsing(port,record());
  const other={...scope,...(kind==='world'?{worldSeed:scope.worldSeed+2**32}:kind==='leader'?{leaderId:'other'}:kind==='terrain'?{terrainRevision:4 as const}:{acceptedAddress:'other-frame'})};
  expect(readGroundReaderBrowsing(port,other).status).toBe('absent');expect(closeGroundReaderBrowsing(port,other)).toBe(false);
 });
 it.each(['json','version','camera','frame','scope'])('retains rejected %s bytes before allowing a UI replacement',kind=>{
  const port=storage(),input:any=record();if(kind==='version')input.version=99;if(kind==='camera')input.camera={...camera,view:{...camera.view,scale:-1}};
  if(kind==='frame')input.frameKey='';if(kind==='scope')input.scope={...scope,leaderId:'other'};
  const raw=kind==='json'?'{bad preference':JSON.stringify(input),key=groundReaderBrowsingKey(scope);port.rows.set(key,raw);
  expect(readGroundReaderBrowsing(port,scope)).toEqual({status:'rejected',canWrite:true});expect(port.rows.get(key)).toBe(raw);expect(port.rows.get(key+':rejected')).toBe(raw);
 });
 it('keeps the prior frame evidence before a fresh explicit reader changes UI frames',()=>{
  const port=storage(),key=groundReaderBrowsingKey(scope);writeGroundReaderBrowsing(port,record());const old=port.rows.get(key);
  expect(writeGroundReaderBrowsing(port,{...record(),frameKey:'new-frame'})).toBe(true);expect(port.rows.get(key+':rejected')).toBe(old);
 });
 it('leaves both original blobs untouched if prior rejected evidence differs',()=>{
  const port=storage(),key=groundReaderBrowsingKey(scope);port.rows.set(key,'{new bad');port.rows.set(key+':rejected','{old bad');
  expect(writeGroundReaderBrowsing(port,record())).toBe(false);expect(port.rows.get(key)).toBe('{new bad');expect(port.rows.get(key+':rejected')).toBe('{old bad');
 });
 it('handles unavailable storage without involving saving or a gameplay callback',()=>{
  const port={getItem:()=>{throw Error('unavailable')},setItem:()=>{throw Error('quota')}};
  expect(readGroundReaderBrowsing(port,scope)).toEqual({status:'absent',canWrite:false});expect(writeGroundReaderBrowsing(port,record())).toBe(false);
 });
 it('keys the actual fractional frame and town layout without altering source objects',()=>{
  const a=source(),b=source(1000.25),before=JSON.stringify(a);
  expect(groundReaderFrameKey(2653,a,{13:{layoutRevision:2}})).not.toBe(groundReaderFrameKey(2653,b,{13:{layoutRevision:2}}));
  expect(groundReaderFrameKey(2653,a,{13:{layoutRevision:2}})).not.toBe(groundReaderFrameKey(2653,a,{13:{layoutRevision:4}}));
  expect(JSON.stringify(a)).toBe(before);
 });
 it('derives the existing full-world journey scope without accepted-position fields',()=>{
  const address={localBounds:{x:1000.125,y:2000.25,width:3000,height:3000}};
  const state={worldSeed:scope.worldSeed,party:[{id:scope.leaderId}],worldforgeTerrainRevision:2 as const,atlasGroundAddress:address};
  const before=JSON.stringify(state);expect(surveyBrowsingScopeForState(state)).toEqual({...scope,acceptedAddress:JSON.stringify(address)});
  expect(surveyBrowsingScopeForState({...state,party:[]})).toBeNull();expect(surveyBrowsingScopeForState(state,state.worldSeed+2**32)).toBeNull();
  expect(JSON.stringify(state)).toBe(before);
 });
});
