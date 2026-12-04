/** A finished street cursor reaches the frontage, not the work station.
 * Exercise the mounted actor with real body/terrain walking so a destination
 * floor cannot accidentally forbid the exterior part of its own approach.
 * Source time/route selection is fixed here; native attendance remains separate.
 */
import React from 'react';
import {act, render} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {InteriorOccupantActor} from '../InteriorOccupants';
import {GroundFurnishingContext} from '../GroundFurnishingContext';
import {ActorPersonalSpaceContext, ResidentPoseContext} from '../ActorPersonalSpaceContext';
import {ResidentPoseLedger} from '../residentPoseLedger';
import * as street from '../residentStreetProgress';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {SitePart} from '@/systems/worldforge/bridge/interiorParts';
import {createGroundDoorStore} from '../groundDoorStore';

const frames=vi.hoisted(()=>[] as Array<(frame:{clock:{elapsedTime:number}},delta:number)=>void>);
const anatomy=vi.hoisted(()=>({radiusM:.3,heightM:1.7,
  footprint:{minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:0}}));
vi.mock('@react-three/fiber',()=>({useFrame:(callback:typeof frames[number])=>{frames.push(callback);}}));
vi.mock('@react-three/drei',()=>({Html:({children}:{children:React.ReactNode})=><div>{children}</div>}));
vi.mock('../OccupantFigure',()=>({default:(props:{onBodySpace?:(body:typeof anatomy)=>void})=>{
  props.onBodySpace?.(anatomy);return null;
}}));
afterEach(()=>{frames.length=0;vi.restoreAllMocks();});

function approach(arrived:boolean,options:{routePlot?:number;qualified?:boolean;shell?:'open'|'closed'}={}){
 const key='675:b34:head',observed={sourceIdentity:'qualified-work-entry',observedAt:'0351-01-01T12:00:00Z'};
 const sourceKey='qualified-work-leg',accepted={xM:10,yM:0,zM:8.5,yawRad:0};
 const floor={x:0,z:1,w:4,d:4,h:.12,baseY:0,colorHex:'#aaa',walkSurface:'floor' as const};
 const leaf:SitePart={x:0,z:-1,w:1.2,d:.06,h:2.1,baseY:.12,colorHex:'#654',
  door:{id:'entry',index:0,level:0,axis:'x',swingX:0,swingZ:1}};
 const parts:SitePart[]=options.shell?[floor,leaf,
  ...[-1.3,1.3].map(x=>({x,z:-1,w:1.4,d:.12,h:2.5,baseY:.12,colorHex:'#aaa'})),
  ...[-2,2].map(x=>({x,z:1,w:.12,d:4,h:2.5,baseY:.12,colorHex:'#aaa'})),
  {x:0,z:3,w:4,d:.12,h:2.5,baseY:.12,colorHex:'#aaa'}]:[floor];
 const doors=createGroundDoorStore({openDoors:new Set(options.shell==='open'?['wf-plot-675-123/entry']:[])});
 const figure:React.ComponentProps<typeof InteriorOccupantActor>['figure']={key,siteId:'wf-plot-675-123',occ:{id:81,burgId:675,name:'Edmund Test',
  householdMemberId:'b34:head',ageBand:'adult',body:{} as never,stationsByHour:Array(24).fill({xFt:10,yFt:10+1/.3048,level:0,activity:'working'})},
  frame:{widthFt:20,depthFt:20,floorLevels:new Map([[0,[floor]]])},
  placement:{gx:10,gz:10,rotationY:0,doorZSign:-1},surfaceY:0,doorPosition:{x:10,y:0,z:8.5},parts,
 };
 const ground={cols:32,rows:32,heights:Array(1024).fill(0),biomeIds:Array(1024).fill('plains'),extentMetersX:48,extentMetersZ:48,
  features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],waterBodies:[],decks:[],gatehouses:[],towns:[],
  occupants:[],rivers:[],rosters:[{burgId:675,occupants:[{id:81,name:'Edmund Test',householdMemberId:'b34:head',homePlotId:34,
    employment:{plotId:123,role:'staff'}}]}],
  buildings:[{id:figure.siteId,xM:10,zM:10,cornersM:[{x:8,z:9},{x:12,z:9},{x:12,z:13},{x:8,z:13}],parts}],
 } as unknown as GroundWorld;
 const ledger=new ResidentPoseLedger(()=>observed);
 ledger.accept(key,accepted,{streetRoute:{sourceKey,nextWaypointIndex:arrived?2:1}});
 const space=new Map([['resident:'+key,{...accepted,...anatomy}]]);
 const target=vi.spyOn(street,'residentStreetTarget').mockReturnValue({kind:'target',arrived,departed:true,
  target:{xM:10,zM:arrived?8.5:8.9},cursor:{sourceKey,nextWaypointIndex:arrived?2:1},
  leg:{occupantId:81,memberId:'b34:head',fromPlotId:34,toPlotId:options.routePlot??123,legHour:8,elapsedHours:4,
   departureDelayHours:0,departed:true,route:[{xM:10,zM:8},{xM:10,zM:8.5}]}});
 const rendered=render(<ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
  <GroundFurnishingContext.Provider value={{origin:{x:0,z:0},doors,residentLife:{readObservation:()=>options.qualified===false?null:observed}}}>
   <InteriorOccupantActor figure={figure} clockRef={{current:12}} ground={ground}/>
  </GroundFurnishingContext.Provider></ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>);
 const group=rendered.container.querySelector('group')!;
 Object.assign(group,{visible:true,position:{x:10,y:0,z:8.5,set(x:number,y:number,z:number){this.x=x;this.y=y;this.z=z;}},
  rotation:{y:0,set(_x:number,y:number,_z:number){this.y=y;}}});
 const frame=frames.filter(f=>f.length===2).at(-1)!;
 return {ledger,key,accepted,target,step:()=>{for(let i=0;i<50;i++)act(()=>frame({clock:{elapsedTime:i*.1}},.1));},
  close:()=>{rendered.unmount();}};
}

describe('completed street to current workplace floor',()=>{
 it('still walks an unfinished exterior leg with the same measured actor',()=>{
  const f=approach(false);try{f.step();expect(f.ledger.read(f.key)!.zM).toBeGreaterThan(8.5);
   expect(f.ledger.read(f.key)!.zM).toBeLessThanOrEqual(8.91);
  }finally{f.close();}
 });
 it('walks from accepted frontage feet onto its admitted work floor after the street leg finishes',()=>{
  const f=approach(true);try{f.step();expect(f.ledger.read(f.key)!.zM).toBeGreaterThan(9.5);
   expect(f.ledger.read(f.key)!.yM).toBeCloseTo(.12);
   expect(f.ledger.readReceipt(f.key)!.streetRoute).toEqual({sourceKey:'qualified-work-leg',nextWaypointIndex:2});
  }finally{f.close();}
 });
 it('crosses the real source opening when its public leaf is already open',()=>{
  const f=approach(true,{shell:'open'});try{f.step();expect(f.ledger.read(f.key)!.zM).toBeGreaterThan(9.5);
   expect(f.ledger.read(f.key)!.yM).toBeCloseTo(.12);
  }finally{f.close();}
 });
 it('retains physical collision with a closed leaf and its enclosing source walls',()=>{
  const f=approach(true,{shell:'closed'});try{f.step();expect(f.ledger.read(f.key)!.zM).toBeLessThan(9);
  }finally{f.close();}
 });
 it.each([{routePlot:124},{qualified:false}])('retains the refusal without a matching completed source destination: %j',options=>{
  const f=approach(true,options);try{f.step();expect(f.ledger.read(f.key)).toEqual(f.accepted);
  }finally{f.close();}
 });
});
