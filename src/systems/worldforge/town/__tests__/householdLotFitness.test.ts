/** Block selection must compare usable family sites when a fresh caller
 * supplies that policy. Existing town packing remains byte-stable by default. */
import {describe,it,expect} from 'vitest';
import {packBlockRows,packBlockDeep,packBlockSquare,MIN_HOUSE_CORNER_DEG,type DeepLotOptions} from '../townLots';
import {generateTownPlan,type BuildingPlot} from '../townEngine';
import {generateBuilding} from '../../interior/generateBuilding';
import type {HouseholdBrief} from '../../interior/blueprintTypes';
import {rootSeedPath} from '../../seedPath';
const block:[number,number][]=[[0,0],[200,0],[200,100],[0,100]],seed=rootSeedPath(42);
const options:DeepLotOptions={lotWidth:20,minLotWidth:15,maxLotWidth:30,maxDepth:70,snap:5,
 alleyChance:.1,alleyWidth:5,minHouseWidth:12,minCornerDeg:MIN_HOUSE_CORNER_DEG};
const household:HouseholdBrief={homeId:'fixture',wealth:'common',worksAtHome:false,trade:'shop hand',slots:[
 {tag:'head',role:'head',ageBand:'adult'},{tag:'spouse',role:'spouse',ageBand:'adult'},
 ...Array.from({length:5},(_,i)=>({tag:'child:'+i,role:'child' as const,ageBand:'child' as const})),
 ...Array.from({length:2},(_,i)=>({tag:'servant:'+i,role:'servant' as const,ageBand:'adult' as const})),
]};
const fitMemo=new Map<string,number>();
function familyFit(plot:BuildingPlot):number{
 if(plot.shape!=='rect')return 0;
 const[a,b,,d]=plot.polygon;
 const width=Math.floor((Math.hypot(b[0]-a[0],b[1]-a[1])+1e-6)/5)*5;
 const depth=Math.floor((Math.hypot(d[0]-a[0],d[1]-a[1])+1e-6)/5)*5,key=width+':'+depth;
 if(!fitMemo.has(key)){
  try{generateBuilding({buildingId:0,type:'townhouse',seedPath:rootSeedPath(1),storeys:3,
   maxWidthFt:width,maxDepthFt:depth,household,householdLayoutRecipe:'household-demand-v1'});fitMemo.set(key,1);}
  catch{fitMemo.set(key,0);}
 }
 return fitMemo.get(key)!;
}
describe('fresh block fitness policy',()=>{
 it('chooses nine fitted family sites over the one fitted site in the more numerous cut',()=>{
  const rows=packBlockRows(block,seed,options),deep=packBlockDeep(block,seed,options);
  expect(deep.length).toBeGreaterThan(rows.length);
  expect(rows.reduce((n,p)=>n+familyFit(p),0)).toBe(9);
  expect(deep.reduce((n,p)=>n+familyFit(p),0)).toBe(1);
  expect(packBlockSquare(block,seed,{...options,lotFitness:familyFit})).toEqual(rows);
 });
 it('preserves the historical count choice without a policy and on equal fitness',()=>{
  const before=packBlockSquare(block,seed,options);
  expect(before).toEqual(packBlockDeep(block,seed,options));
  expect(packBlockSquare(block,seed,{...options,lotFitness:()=>0})).toEqual(before);
  expect(packBlockSquare(block,seed,{...options,lotFitness:()=>1})).toEqual(before);
 });
 for(const score of [NaN,Infinity,-1])it('refuses invalid source fitness '+score,()=>{
  expect(()=>packBlockSquare(block,seed,{...options,lotFitness:()=>score})).toThrow(/finite nonnegative/i);
 });
 it('carries the explicit policy through the production town generator',()=>{
  expect(()=>generateTownPlan([[-500,-500],[500,-500],[500,500],[-500,500]],rootSeedPath(7),
   {population:2500,wardCount:6,feetPerUnit:1,lotFitness:()=>NaN})).toThrow(/finite nonnegative/i);
 });
});

