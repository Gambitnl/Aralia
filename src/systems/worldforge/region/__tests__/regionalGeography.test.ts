/** These cases exercise real FMG subdivision and source ownership. They do not
 * stand in for actual gameplay return, travel or saved-world continuity. */
import {describe,it,expect} from 'vitest';
import {buildRegionalGeography,regionalAreaAt,regionalPointFacts,regionalTerrainSetting} from '../regionalGeography';
import {pointInPolygon} from '../../submap/submapEngine';
import {FEET_PER_FMG_PIXEL as feet} from '../../adapter/atlasArtifact';
import type {FmgAtlasResult} from '../../fmg/generateAtlas';
import type {RegionArtifact} from '../../artifacts';
import {drawRegionalAtlasLabels} from '../../../../components/Worldforge/regionDraw';

const atlas={pack:{cells:{h:new Uint8Array([35,65]),biome:new Uint8Array([7,9]),
  p:[[5000/feet,5000/feet],[15000/feet,5000/feet]],v:[[0,1,2,3],[1,4,5,2]],burg:[1,0]},
  vertices:{p:[[0,0],[10000/feet,0],[10000/feet,10000/feet],[0,10000/feet],[20000/feet,0],[20000/feet,10000/feet]]},
  burgs:[{}, {x:5000/feet,y:5000/feet,name:'Retained town'}],rivers:[],routes:[]},
  biomesData:{name:Array.from({length:13},(_,i)=>`Biome ${i}`),color:Array.from({length:13},()=>'#7dcb35'),iconsDensity:[],icons:[]},
} as unknown as FmgAtlasResult;
function region(x=0):RegionArtifact {return {layer:'region',schemaVersion:1,seedPath:'wf:42/cell:0',
 bounds:{x,y:0,width:12000,height:10000},heightfield:{width:13,height:11,resolutionFt:1000,samples:new Float32Array(143).fill(.35)},
 roads:[{routeId:77,kind:'road',widthFt:30,centerline:[[0,5000],[20000,5000]]}],
 rivers:[{riverId:88,widthFt:90,widthFtAt:[90,90],slopeAt:[0,0],centerline:[[4000,0],[4000,10000]]}],townSites:[]};}

describe('parent-owned regional Voronoi geography',()=>{
 it('inherits only actual named landscape membership and preserves it across overlapping surveys',()=>{
   const named=structuredClone(atlas);
   named.pack.forests=[{i:3,name:'Retained Wildwood',kind:'ordinary',cells:[0],pole:[0,0]}];
   named.pack.ranges=[{i:9,name:'Retained Spine',kind:'range',cells:[1],coreCells:[],pole:[0,0]}];
   const before=JSON.stringify(named),a=buildRegionalGeography(named,42,region()),b=buildRegionalGeography(named,42,region(6000));
   for(const area of a.areas){expect(area.landscapes).toEqual(area.parentCellId===0?
     [{kind:'forest',sourceId:3,name:'Retained Wildwood'}]:[{kind:'range',sourceId:9,name:'Retained Spine'}]);
     const other=b.areas.find(v=>v.id===area.id);if(other)expect(other.landscapes).toEqual(area.landscapes);}
   expect(JSON.stringify(named)).toBe(before);
   expect(buildRegionalGeography(atlas,42,region()).areas.every(a=>a.landscapes?.length===0)).toBe(true);
 });
 it('reveals a named landscape once at closer zoom, with source absence and offscreen members left unlabeled',()=>{
   const map=buildRegionalGeography(atlas,42,region());
   map.areas.forEach(a=>a.landscapes=a.parentCellId===0?[{kind:'forest',sourceId:3,name:'Retained Wildwood'}]:[]);
   const labels:string[]=[];
   const ctx={save(){},restore(){},measureText(text:string){return {width:text.length*6};},strokeText(){},fillText(text:string){labels.push(text);}} as unknown as CanvasRenderingContext2D;
   drawRegionalAtlasLabels(ctx,region(),.04,0,0,1200,700,map);expect(labels).not.toContain('Retained Wildwood');
   labels.length=0;drawRegionalAtlasLabels(ctx,region(),.08,0,0,1200,700,map);
   expect(labels.filter(l=>l==='Retained Wildwood')).toHaveLength(1);
   labels.length=0;drawRegionalAtlasLabels(ctx,region(),.08,-1000,0,1200,700,map);expect(labels).not.toContain('Retained Wildwood');
   labels.length=0;drawRegionalAtlasLabels(ctx,region(),.08,0,0,1200,700);expect(labels).not.toContain('Retained Wildwood');
 });
 it('uses the actual terrain profile vocabulary for water, arid lowland and frozen high country',()=>{
   expect(regionalTerrainSetting(0,.1)).toEqual({heightClass:'water',landforms:[]});
   expect(regionalTerrainSetting(1,.3)).toMatchObject({heightClass:'lowland'});
   expect(regionalTerrainSetting(1,.3).landforms).toContain('dunes');
   const alpine=regionalTerrainSetting(11,.8);
   expect(alpine.heightClass).toBe('alpine');
   expect(alpine.landforms).toEqual(expect.arrayContaining(['ridges','stepped ground','drainage valleys']));
   expect(alpine.landforms).not.toContain('dunes');
 });
 it('subdivides actual parents, preserves inherited biome and town anchor, and changes no source',()=>{
   const source=region(),before=JSON.stringify({atlas,source});
   const map=buildRegionalGeography(atlas,42,source);
   expect(map.areas.length).toBeGreaterThan(15);
   expect(new Set(map.areas.map(a=>a.parentCellId))).toEqual(new Set([0,1]));
   const town=map.areas.find(a=>a.burgId===1)!;
   expect(town.burgName).toBe('Retained town');
   expect(town.townAnchor).toEqual([atlas.pack.burgs![1]!.x*feet,atlas.pack.burgs![1]!.y*feet]);
   expect(pointInPolygon([5000,5000],town.polygon)).toBe(true);
   for(const a of map.areas){
     expect(a.biomeId).toBe(a.parentCellId===0?7:9);
     for(const [x,y] of a.polygon){expect(x).toBeGreaterThanOrEqual(a.parentCellId*10000-1e-6);expect(x).toBeLessThanOrEqual((a.parentCellId+1)*10000+1e-6);expect(y).toBeGreaterThanOrEqual(-1e-6);expect(y).toBeLessThanOrEqual(10000+1e-6);}
   }
   expect(JSON.stringify({atlas,source})).toBe(before);
 });
 it('keeps whole area identities and topology in overlapping surveys and on complete reconstruction',()=>{
   const a=buildRegionalGeography(atlas,42,region()),b=buildRegionalGeography(atlas,42,region(6000));
   const shared=a.areas.filter(area=>b.areas.some(other=>area.id===other.id));
   expect(shared.length).toBeGreaterThan(5);
   for(const area of shared){const other=b.areas.find(other=>other.id===area.id)!;expect(other.polygon).toEqual(area.polygon);expect(other.center).toEqual(area.center);expect(other.neighbours).toEqual(area.neighbours);}
   expect(buildRegionalGeography(atlas,42,region())).toEqual(a);
 });
 it('keeps high world-seed bits in both identity and subdivision',()=>{
   const a=buildRegionalGeography(atlas,42,region()),b=buildRegionalGeography(atlas,42+2**32,region());
   expect(a.areas[1].id).not.toBe(b.areas[1].id);
   expect(a.areas[1].polygon).not.toEqual(b.areas[1].polygon);
 });
 it('derives route and river membership from their actual lines, not plausible random features',()=>{
   const map=buildRegionalGeography(atlas,42,region());
   expect(map.areas.some(a=>a.roadIds.includes(77))).toBe(true);
   expect(map.areas.some(a=>a.riverIds.includes(88))).toBe(true);
   expect(map.areas.some(a=>a.roadIds.length===0&&a.riverIds.length===0)).toBe(true);
   expect(map.areas.flatMap(a=>a.riverIds).every(id=>id===88)).toBe(true);
   expect(regionalAreaAt(map,5000,5000)?.burgId).toBe(1);
   expect(regionalAreaAt(map,-100,0)).toBeUndefined();
 });
 it('reads retained water and height samples without stretching or extrapolating the survey',()=>{
   const source=region();source.heightfield.samples[0]=.1;source.heightfield.samples[1]=.3;
   expect(regionalPointFacts(source,0,0)?.water).toBe(true);
   expect(regionalPointFacts(source,1000,0)?.water).toBe(false);
   expect(regionalPointFacts(source,500,0)?.height).toBeCloseTo(.2);
   expect(regionalPointFacts(source,-1,0)).toBeNull();
   expect(regionalPointFacts(source,12001,0)).toBeNull();
 });
 it('elaborates the actual Consium survey without changing its measured terrain, roads, rivers or town source',async()=>{
   const {getBridgeAtlas}=await import('../../bridge/legacySubmapBridge');
   const {createAtlasSurveyRegion}=await import('../../leaf3d/atlasSurveyArtifacts');
   const {createHash}=await import('node:crypto');
   const worldSeed=1794152718947,real=getBridgeAtlas(worldSeed);
   const survey=createAtlasSurveyRegion(real,worldSeed,1303,{sourceBurgId:660});
   const digest=()=>createHash('sha256').update(JSON.stringify(survey)).digest('hex');
   const before=digest(),map=buildRegionalGeography(real,worldSeed,survey);
   expect(map.areas.length).toBeGreaterThan(30);
   expect(map.areas.some(a=>a.parentCellId===1303)).toBe(true);
   expect(map.areas.some(a=>a.burgId===660)).toBe(true);
   expect(map.areas.flatMap(a=>a.riverIds).length).toBeGreaterThan(0);
   expect(map.areas.flatMap(a=>a.roadIds).length).toBeGreaterThan(0);
   expect(digest()).toBe(before);
   expect(buildRegionalGeography(real,worldSeed,survey)).toEqual(map);
 },60000);
 it('keeps the town label clear and labels a river made from many short measured segments',()=>{
   const source=region();
   source.townSites=[{burgId:1,envelope:{x:5000,y:4500,width:1000,height:1000},gates:[],
     identity:{kind:'town',sourceKind:'atlas-burg',sourceId:1,name:'Retained town',settlementType:'town',biomeId:7,hasRoadAccess:true,hasRiverAccess:true,isCoastal:false}}];
   source.rivers[0].centerline=Array.from({length:81},(_,i)=>[6000,1000+i*100]);
   const labels:Array<{text:string;x:number;y:number}>=[];
   const ctx={save(){},restore(){},measureText(text:string){return {width:text.length*7};},
     strokeText(){},fillText(text:string,x:number,y:number){labels.push({text,x,y});}} as unknown as CanvasRenderingContext2D;
   drawRegionalAtlasLabels(ctx,source,.06,0,0,720,600);
   expect(labels.map(l=>l.text)).toEqual(expect.arrayContaining(['Retained town','Road','River']));
   const boxes=labels.map(l=>({left:l.x-l.text.length*3.5-8,right:l.x+l.text.length*3.5+8,top:l.y-21,bottom:l.y+7}));
   for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
     const a=boxes[i],b=boxes[j];expect(a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top).toBe(false);
   }
 });
});
