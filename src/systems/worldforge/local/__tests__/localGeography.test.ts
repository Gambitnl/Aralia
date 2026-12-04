/** Actual delivered terrain and features own Local attributes. These source
 * cases do not qualify travel, an old physical source, or native reload. */
import {describe,it,expect} from 'vitest';
import {buildLocalGeography,localGeographicPoint} from '../localGeography';
import type {LocalArtifact} from '../../artifacts';
import type {RegionalGeography} from '../../region/regionalGeography';
import {rasterizeLocalAtlasTerrain,drawLocalFeatures} from '../../../../components/Worldforge/localDraw';
const parentId='wf-full:1794155628182/regional-voronoi:1/cell:339/area:0';
const regional:RegionalGeography={revision:1,worldSeed:1794155628182,biomes:{} as never,areas:[{
 id:parentId,parentCellId:339,polygon:[[0,0],[6000,0],[6000,6000],[0,6000]],visiblePolygon:[[0,0],[6000,0],[6000,6000],[0,6000]],
 center:[3000,3000],neighbours:[],biomeId:8,biomeName:'Temperate rainforest',color:'#409c43',roadIds:[1],riverIds:[2],
}]};
function local(x=1000):LocalArtifact {
 const elevationFt=new Float32Array(900),materialIndex=new Uint8Array(900);
 for(let row=0;row<30;row++)for(let col=0;col<30;col++){
   const px=x+(col+.5)*100; elevationFt[row*30+col]=100+px/1000+row;
   materialIndex[row*30+col]=px>=2500?1:0;
 }
 return {schemaVersion:1,layer:'local',seedPath:'wf:42/cell:339/local:original',bounds:{x,y:1000,width:3000,height:3000},
   terrain:{widthCells:30,heightCells:30,elevationFt,materialIndex,materials:['grass','water']},
   features:[{id:17,kind:'tree',x:1650,y:1650},{id:18,kind:'boulder',x:2650,y:1950}]};
}
describe('finer Local areas inherit real regional ownership',()=>{
 it('keeps the original named-world landscape through overlapping finer areas without adding features',()=>{
   const landscapes=[{kind:'forest' as const,sourceId:3,name:'Retained Wildwood'}];
   const parent={...regional,areas:[{...regional.areas[0],landscapes}]};
   const source=local(),before=JSON.stringify(source),a=buildLocalGeography(parent,source),b=buildLocalGeography(parent,local(2000));
   expect(a.areas.every(area=>area.landscapes===landscapes)).toBe(true);
   for(const area of a.areas){const other=b.areas.find(v=>v.id===area.id);if(other)expect(other.landscapes).toEqual(area.landscapes);}
   expect(JSON.stringify(source)).toBe(before);
 });
 it('inherits the source country setting and draws measured land contours at cell-center coordinates',()=>{
   const source=local(),before=JSON.stringify(source);
   const setting={heightClass:'lowland' as const,landforms:['dunes']};
   const parent={...regional,areas:[{...regional.areas[0],terrainSetting:setting}]};
   const map=buildLocalGeography(parent,source);
   expect(map.areas.every(area=>area.terrainSetting===setting)).toBe(true);
   expect(map.contourIntervalFt).toBe(20);expect(map.contours.length).toBeGreaterThan(0);
   for(const contour of map.contours)for(const segment of contour.segments)for(const [x,y]of segment){
     expect(x).toBeGreaterThanOrEqual(1050);expect(x).toBeLessThan(2500);
     expect(y).toBeGreaterThanOrEqual(1050);expect(y).toBeLessThanOrEqual(3950);
     // The delivered analytic plane is sampled at cell centers, not corners.
     expect(100+x/1000+(y-1050)/100).toBeCloseTo(contour.elevationFt,4);
   }
   expect(JSON.stringify(source)).toBe(before);
 });
 it('covers the delivered samples, derives material/elevation/object attributes and changes no source',()=>{
   const source=local(),before=JSON.stringify({regional,source}),map=buildLocalGeography(regional,source);
   expect(map.areas.length).toBeGreaterThan(50);
   expect(map.focusParentAreaId).toBe(parentId);
   expect(Array.from(map.sampleAreas).every(i=>i>=0)).toBe(true);
   expect(map.areas.reduce((n,a)=>n+a.sampleCount,0)).toBe(900);
   expect(map.areas.reduce((n,a)=>n+(a.materialCounts.water??0),0)).toBe(450);
   expect(map.areas.reduce((n,a)=>n+(a.featureCounts.tree??0),0)).toBe(1);
   expect(map.areas.reduce((n,a)=>n+(a.featureCounts.boulder??0),0)).toBe(1);
   expect(map.areas.every(a=>a.parentAreaId===parentId&&a.parentWorldCellId===339)).toBe(true);
   expect(map.areas.some(a=>a.partial)).toBe(true);
   expect(JSON.stringify({regional,source})).toBe(before);
 });
 it('retains complete child polygons and neighbor identities across overlapping crops and reconstruction',()=>{
   const a=buildLocalGeography(regional,local()),b=buildLocalGeography(regional,local(2000));
   const shared=a.areas.filter(area=>b.areas.some(other=>other.id===area.id));
   expect(shared.length).toBeGreaterThan(30);
   for(const area of shared){const other=b.areas.find(other=>other.id===area.id)!;expect(other.polygon).toEqual(area.polygon);expect(other.neighbours).toEqual(area.neighbours);}
   expect(buildLocalGeography(regional,local())).toEqual(a);
 });
 it('reports actual terrain at the pointer without inventing standing height or extrapolating outside the map',()=>{
   const source=local(),map=buildLocalGeography(regional,source);
   expect(localGeographicPoint(map,1050,1050)).toMatchObject({elevationFt:source.terrain.elevationFt[0],physicalMaterial:'grass',displayMaterial:'grass'});
   expect(localGeographicPoint(map,2550,1050)).toMatchObject({physicalMaterial:'water',displayMaterial:'water'});
   expect(localGeographicPoint(map,1000,999)).toBeNull();
   expect(localGeographicPoint(map,4000,1000)).toBeNull();
 });
 it('keeps the exact inherited town anchor inside its Local child without deriving it from a centroid',()=>{
   const withTown:RegionalGeography={...regional,areas:[{...regional.areas[0],burgId:16,burgName:'Bygsnes',townAnchor:[2650,1950]}]};
   const map=buildLocalGeography(withTown,local());
   const point=localGeographicPoint(map,2650,1950);
   expect(point?.area?.parentAreaId).toBe(parentId);
   expect(point?.area?.id).toContain('/local-voronoi:1/area:0');
   expect(withTown.areas[0].townAnchor).toEqual([2650,1950]);
 });
 it('uses fixed material ink without a per-window relief stretch and refuses another artifact',()=>{
   const source=local(),before=JSON.stringify(source),map=buildLocalGeography(regional,source),raster=rasterizeLocalAtlasTerrain(source,map);
   const pixel=(x:number,y:number)=>Array.from(raster.data.slice((y*30+x)*4,(y*30+x)*4+4));
   expect(pixel(0,0)).toEqual(pixel(0,29));
   expect(pixel(20,0)).toEqual(pixel(20,29));
   expect(pixel(0,0)).not.toEqual(pixel(20,0));
   expect(()=>rasterizeLocalAtlasTerrain(local(),map)).toThrow('does not describe');
   expect(JSON.stringify(source)).toBe(before);
 });
 it('reveals tiny actual plants with zoom while keeping trees at their source positions and leaving all records intact',()=>{
   const source=local();source.features.push({id:19,kind:'fern',x:1800,y:1700});const before=JSON.stringify(source);
   function paint(scale:number){const fills:string[]=[],arcs:number[][]=[];const ctx={fillStyle:'',beginPath(){},moveTo(){},lineTo(){},closePath(){},stroke(){},ellipse(){},
     arc(...args:number[]){arcs.push(args);},fill(this:{fillStyle:string}){fills.push(String(this.fillStyle));},fillText(){}} as unknown as CanvasRenderingContext2D;
     drawLocalFeatures(ctx,source,{scale,offsetX:0,offsetY:0},undefined,undefined,{atlasStyle:true});return {fills,arcs};}
   const overview=paint(.2),detail=paint(1);
   expect(overview.fills).not.toContain('#3f6b33');expect(detail.fills).toContain('#3f6b33');
   expect(overview.arcs[0].slice(0,2)).toEqual([(1650-source.bounds.x)*.2,(1650-source.bounds.y)*.2]);
   expect(detail.arcs[0].slice(0,2)).toEqual([1650-source.bounds.x,1650-source.bounds.y]);
   expect(JSON.stringify(source)).toBe(before);
 });
 it('identifies a real footprint and street before their underlying material, without snapping nearby points into either',()=>{
   const source=local();source.townPlan={burgId:16,plots:[{id:7,role:'inn',storeys:2,footprint:[[1700,1600],[1800,1600],[1800,1700],[1700,1700]]}],
     streets:[{id:4,widthFt:20,centerline:[[1500,1900],[3500,1900]]}]};
   const before=JSON.stringify(source),map=buildLocalGeography(regional,source);
   expect(localGeographicPoint(map,1750,1650)).toMatchObject({physicalMaterial:'grass',site:{kind:'building',role:'inn',storeys:2,plotId:7}});
   expect(localGeographicPoint(map,2200,1900)?.site).toEqual({kind:'street',widthFt:20});
   expect(localGeographicPoint(map,2200,1911)?.site).toBeUndefined();
   expect(JSON.stringify(source)).toBe(before);
 });
 it('identifies an existing bridge over its water sample instead of calling the deck open water',()=>{
   const source=local();
   const surface={bounds:source.bounds,riverInfluenceM:10,waterBodies:[],decks:[{kind:'bridge',cornersM:[[2600,2100],[2700,2100],[2700,2300],[2600,2300]].map(([x,z])=>({x:x*.3048,z:z*.3048}))}]} as unknown as Parameters<typeof buildLocalGeography>[2];
   const before=JSON.stringify({source,surface}),map=buildLocalGeography(regional,source,surface);
   expect(localGeographicPoint(map,2650,2200)).toMatchObject({physicalMaterial:'water',site:{kind:'bridge'}});
   expect(localGeographicPoint(map,2750,2200)?.site).toBeUndefined();
   expect(JSON.stringify({source,surface})).toBe(before);
 });
 it('reads the actual Bygsnes town survey without changing any terrain, object, town or source identity',async()=>{
   const {getBridgeAtlas}=await import('../../bridge/legacySubmapBridge');
   const {createAtlasSurveyRegion,createAtlasSurveyLocal}=await import('../../leaf3d/atlasSurveyArtifacts');
   const {buildRegionalGeography}=await import('../../region/regionalGeography');
   const {createHash}=await import('node:crypto');
   const seed=1794155628182,atlas=getBridgeAtlas(seed),region=createAtlasSurveyRegion(atlas,seed,339,{sourceBurgId:16});
   const site=region.townSites.find(site=>site.burgId===16)!;
   const source=createAtlasSurveyLocal(atlas,seed,339,region,{x:site.envelope.x+site.envelope.width/2,y:site.envelope.y+site.envelope.height/2});
   const hash=()=>createHash('sha256').update(JSON.stringify(source)).digest('hex'),before=hash();
   const map=buildLocalGeography(buildRegionalGeography(atlas,seed,region),source);
   expect(map.areas.length).toBeGreaterThan(30);expect(map.focusParentAreaId).toContain('/cell:339/');
   expect(Array.from(map.sampleAreas).filter(i=>i<0)).toHaveLength(0);
   expect(source.townPlan?.burgId).toBe(16);
   expect(rasterizeLocalAtlasTerrain(source,map).width).toBe(600);
   expect(hash()).toBe(before);
 },60000);
});
