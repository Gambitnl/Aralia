/** Connects existing shop goods to the same resident's physical market trip.
 * InteriorOccupants supplies accepted feet and its measured body; this bridge
 * admits a real civic stall and publishes through the normal economy reducer.
 * Nothing here moves an actor, creates merchandise, pays simulated customers
 * or changes household identity. Missing source/capacity/route evidence leaves
 * the keeper's existing responsibility in place rather than staging a crowd.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 05:48:12
 * Dependents: components/World3D/World3DWrapper.tsx
 * Imports: 19 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {useMemo,useRef,type Dispatch,type MutableRefObject} from 'react';
import type {GameState} from '../../types/state';
import type {AppAction} from '../../state/actionTypes';
import type {BusinessMarketVisit,BusinessMarketPoint} from '../../types/business';
import type {GroundWorld} from '../../systems/worldforge/bridge/groundChunkLoader';
import {streetGraphForTown} from '../../systems/worldforge/bridge/groundAgentMotion';
import {marketStallApproachSteps} from '../../systems/worldforge/town/marketStallApproach';
import {townBuildingVisit} from '../../systems/worldforge/town/townBuildingVisit';
import {householdMemberIdentity} from '../../systems/worldforge/town/householdBrief';
import {getGameDay} from '../../utils/core';
import {calculateCarryingCapacity} from '../../utils/combat/physicsUtils';
import {ALL_ITEMS} from '../../data/items';
import {physicalMerchantIdentityError,type PhysicalMerchantContact} from './physicalMerchantAccess';
import type {ReadResidentPick} from './groundResidentInteraction';
import type {ActorBody} from './actorPersonalSpace';
import {groundWalkHeight,resolveGroundWalk,type GroundWalkSurfaces} from './groundBuildingMotion';
import {groundInteriorRouteSteps} from './groundInteriorRoute';
import {residentRouteRadius} from './residentInteriorMotion';
import {advanceBusinessMarketVisit,replanBusinessMarketVisit,validBusinessMarketVisit,type BusinessMarketDetour} from '../../systems/economy/businessMarketVisit';
import {appendDebugLog} from '../../utils/debugLog';

export interface ResidentMarketLife {
  read(burgId:number|undefined,memberId:string):BusinessMarketVisit|null;
  paused():boolean;
  stepPreparation():void;
  permitted(visit:BusinessMarketVisit):boolean;
  prepare(burgId:number|undefined,read:ReadResidentPick,body:ActorBody,surfaces?:GroundWalkSurfaces):void;
  publish(visit:BusinessMarketVisit,position:BusinessMarketPoint,index:number,travelM:number,facingY?:number):boolean;
  replan(visit:BusinessMarketVisit,proposal:BusinessMarketDetour):boolean;
}
const active=(visit:BusinessMarketVisit|undefined)=>visit&&visit.phase!=='complete';
const hash=(text:string)=>{let n=2166136261;for(const c of text)n=Math.imul(n^c.charCodeAt(0),16777619);return n>>>0;};
const dist=(a:BusinessMarketPoint,b:BusinessMarketPoint)=>Math.hypot(a.xM-b.xM,a.yM-b.yM,a.zM-b.zM);
type MarketContact=PhysicalMerchantContact & {life:GameState['townSim'][number];day:number;revision:number};
// A normal save may update physical receipts without changing a household.
// Compare the actual visit inputs, not the containing town object, so that
// saving does not repeatedly reconstruct contacts or restart refused searches.
const contactIsCurrent=(contact:MarketContact,life:MarketContact['life']|undefined,day:number)=>!!life
  &&contact.day===day&&contact.life.villagers===life.villagers&&contact.life.shops===life.shops
  &&contact.life.buildingEvents===life.buildingEvents&&contact.life.buildingSources===life.buildingSources
  &&contact.life.layoutRevision===life.layoutRevision;

export function useResidentMarketLife(state:GameState,dispatch:Dispatch<AppAction>,groundRef:MutableRefObject<GroundWorld|null>,
  openDoors:ReadonlySet<string>|undefined,paused:boolean):ResidentMarketLife {
  const current=useRef({state,openDoors,paused});current.current={state,openDoors,paused};
  // Retain failed admissions until their actual source/body/doors change. A
  // refused geometric search must not run again for every render frame.
  const attempted=useRef(new Set<string>()),contacts=useRef(new Map<string,MarketContact>()),contactRevision=useRef(0);
  const preparation=useRef<{run:Generator<void,void,void>;ground:GroundWorld;doors:ReadonlySet<string>|undefined;
    seed:number;day:number;businessId:string;business:GameState['worldBusinesses'][string];contact:MarketContact}|null>(null);
  const reported=useRef(new Set<string>());
  const report=(visit:BusinessMarketVisit,reason:string,data?:Record<string,unknown>)=>{
    const key=visit.id+'|'+reason;if(current.current.paused||reported.current.has(key))return;
    reported.current.add(key);
    // A rare invisible refusal belongs in the existing visible Dev Menu log,
    // once per trip/reason. This is diagnostic evidence, never a goods/pose
    // correction, route permission or general per-frame AI log.
    appendDebugLog('market-route','A merchant trip held an unverified update.',{
      visitId:visit.id,memberId:visit.holderMemberId,reason,gameTime:current.current.state.gameTime.toISOString(),...data});
  };
  const permitted=(visit:BusinessMarketVisit)=>{
    const {state:s,paused}=current.current,ground=groundRef.current;
    const business=Object.values(s.worldBusinesses??{}).find(b=>b.marketVisit?.id===visit.id);
    const contact=business&&contacts.current.get(business.id),town=ground?.townPlans?.find(t=>t.burgId===business?.burgId);
    if(paused||!business||!ground||!contact||!town||visit.worldSeed!==s.worldSeed)return false;
    if(!contactIsCurrent(contact,s.townSim?.[business.burgId!],getGameDay(s.gameTime)))return false;
    const identityError=physicalMerchantIdentityError(s,contact,ground);
    if(identityError){report(visit,'identity: '+identityError,{siteId:contact.read()?.siteId,acceptedFeet:contact.read()?.pose,savedFeet:visit.position});return false;}
    if(visit.sourceSignature!==JSON.stringify([s.townSim?.[business.burgId!]?.layoutRevision,visit.sourceId,town.plan.civicGrounds])){
      report(visit,'civic source changed',{sourceId:visit.sourceId,layout:s.townSim?.[business.burgId!]?.layoutRevision});return false;
    }
    return true;
  };
  return useMemo(()=>({
    paused:()=>current.current.paused,
    stepPreparation:()=>{
      const job=preparation.current,{state:s,paused,openDoors}=current.current;if(!job||paused)return;
      if(job.ground!==groundRef.current||job.doors!==openDoors||job.seed!==s.worldSeed||job.day!==getGameDay(s.gameTime)
        ||s.worldBusinesses?.[job.businessId]!==job.business
        ||!contactIsCurrent(job.contact,s.townSim?.[job.business.burgId!],getGameDay(s.gameTime))){job.run.return();preparation.current=null;return;}
      // One allowance for the whole loaded resident layer, not one allowance
      // per merchant. A single cold source/physics operation can overrun2ms;
      // a full batch search is never drained in a frame.
      const started=performance.now();
      for(let work=0;work<16&&(work===0||performance.now()-started<2);work++){
        if(job.run.next().done){preparation.current=null;break;}
      }
    },
    permitted,
    read:(burgId,memberId)=>{
      if(burgId===undefined)return null;
      const s=current.current.state;
      const matches=Object.values(s.worldBusinesses??{}).filter(b=>{
        const visit=b.marketVisit;
        // Reject unrelated identities before validating their saved route/load.
        return b.burgId===burgId&&visit&&visit.phase!=='complete'
          &&visit.holderMemberId===memberId&&visit.worldSeed===s.worldSeed&&visit.ownerId===b.ownerId
          &&validBusinessMarketVisit(visit);
      });
      return matches.length===1?matches[0].marketVisit!:null;
    },
    prepare:(burgId,read,body,surfaces)=>{
      const {state:s,paused,openDoors}=current.current,ground=groundRef.current,pick=read();
      if(paused||burgId===undefined||!ground||!pick||!ground.boundsFeet)return;
      const day=getGameDay(s.gameTime),clock=s.gameTime.getUTCHours()+s.gameTime.getUTCMinutes()/60;
      const ownedPreparation=preparation.current;
      // No new trip can prepare outside this window. Keep live picking above
      // and still look up contact for an active visit or owned preparation.
      if((clock<14||clock>=15)&&ownedPreparation?.business.burgId!==burgId
        &&!Object.values(s.worldBusinesses??{}).some(b=>b.burgId===burgId&&active(b.marketVisit)))return;
      // Afternoon selling follows the existing noon household meal and ends
      // before the normal18:00 return-home responsibility. Stable offsets
      // spread individual preparations instead of releasing a synchronized row.
      const worker=ground.rosters.filter(r=>r.burgId===burgId).flatMap(r=>r.occupants)
        .filter(o=>o.householdMemberId===pick.memberId);
      if(worker.length!==1||worker[0].workPlotId===undefined||worker[0].retired||worker[0].ageBand==='child'||worker[0].publicHouseWorkRole)return;
      const businesses=Object.values(s.worldBusinesses??{}).filter(b=>b.burgId===burgId&&b.plotId===worker[0].workPlotId&&b.ownerType==='npc');
      if(businesses.length!==1)return;
      const business=businesses[0],npc=s.generatedNpcs?.[business.ownerId];
      if(!npc)return;
      const visitActive=active(business.marketVisit);
      const newCandidate=business.marketVisit?.day!==day&&!pick.streetOwned&&pick.activity==='work'
        &&!(clock<14+(hash(pick.memberId)%30)/60||clock>=15);
      // A dormant or completed visit has no consumer for a reconstructed
      // contact. Never gate a saved active visit or an owned preparation.
      if(!visitActive&&!newCandidate&&ownedPreparation?.businessId!==business.id)return;
      const town=ground.townPlans?.find(t=>t.burgId===burgId),life=s.townSim?.[burgId];
      if(!town||life?.layoutRevision===undefined)return;
      const visitFor=(plot:number)=>townBuildingVisit(s.worldSeed,burgId,plot,life.buildingEvents?.[plot],life.buildingSources?.[plot],life.layoutRevision,
        {life:{...life,canonicalPopulation:true},day});
      // Rebind a resumed trip to this live body before any movement. The
      // saved phase supplies no contact and cannot open a remote business.
      if(!contacts.current.has(business.id)||contacts.current.get(business.id)!.ground!==ground
        ||!contactIsCurrent(contacts.current.get(business.id)!,life,day)){
        const spaceVisit=visitFor(business.plotId!),visit=visitFor(worker[0].homePlotId);
        const memberIndex=visit.household?.members.findIndex((_,i)=>householdMemberIdentity(visit.household!,i)===pick.memberId)??-1;
        const contact={ground,visit,spaceVisit,burgId,memberIndex,npcId:npc.id,read,life,day,revision:++contactRevision.current};
        const identityError=physicalMerchantIdentityError(s,contact,ground);
        if(identityError){if(business.marketVisit)report(business.marketVisit,'rebind: '+identityError,{siteId:pick.siteId,acceptedFeet:pick.pose});return;}
        contacts.current.set(business.id,contact);
      }
      contacts.current.get(business.id)!.read=read;
      if(visitActive||!newCandidate)return;
      if(preparation.current)return;
      // One operator may prepare per square at a time; this is not a target
      // crowd count. Other real shops continue their ordinary responsibilities.
      if(Object.values(s.worldBusinesses??{}).filter(b=>active(b.marketVisit)).length>=2
        ||Object.values(s.worldBusinesses??{}).some(b=>b.burgId===burgId&&active(b.marketVisit)))return;
      const f=body.footprint;
      const contact=contacts.current.get(business.id)!;
      const key=[s.worldSeed,day,business.id,life.layoutRevision,contact.revision,body.radiusM,body.heightM,
        f&&[f.minXM,f.maxXM,f.minZM,f.maxZM].join(','),[...openDoors??[]].sort().join(',')].join('|');
      if(attempted.current.has(key))return;attempted.current.add(key);
      if(physicalMerchantIdentityError(s,contact,ground))return;
      const strength=npc.biography?.abilityScores?.Strength;
      if(!Number.isFinite(strength)||strength<=0||!Number.isFinite(npc.stats?.speed)||npc.stats.speed<=0)return;
      // NPCs currently lack a saved size choice. The existing Tiny multiplier
      // is a conservative lower capacity bound, not a guessed Medium size or a
      // newly awarded trait. Unknown strength or equipment weight refuses.
      const capacityLb=calculateCarryingCapacity(strength,.5).carryingCapacity;
      let personalLoadLb=0;
      for(const item of Object.values(npc.equippedItems??{})){
        if(!item||typeof item.weight!=='number'||!Number.isFinite(item.weight)||item.weight<0)return;personalLoadLb+=item.weight*(item.quantity??1);
      }
      const load=business.stock?.filter(line=>line.quantity>0&&ALL_ITEMS[line.itemId]?.type!=='service'
        &&typeof ALL_ITEMS[line.itemId]?.weight==='number'&&ALL_ITEMS[line.itemId].weight!>0&&ALL_ITEMS[line.itemId].weight!<=2)
        .slice(0,2).map(line=>({itemId:line.itemId,quantity:Math.min(3,line.quantity),shelfQuantity:line.quantity}));
      if(!load?.length||personalLoadLb+load.reduce((sum,l)=>sum+ALL_ITEMS[l.itemId].weight!*l.quantity,0)>capacityLb)return;
      const speed=Math.min(1.2,npc.stats.speed*.3048/6),radius=residentRouteRadius(body);
      const point=(p:readonly number[])=>{const xM=(p[0]-ground.boundsFeet!.x)*.3048,zM=(p[1]-ground.boundsFeet!.y)*.3048;return {xM,zM,yM:groundWalkHeight(ground,{xM,zM})};};
      const clear=(from:BusinessMarketPoint,to:BusinessMarketPoint)=>{
        const r=resolveGroundWalk(ground,from,to,openDoors,surfaces,body.heightM,radius,body.footprint);
        return !r.blocked&&dist(r,to)<.08;
      };
      const sources=(town.plan.civicGrounds??[]).filter(g=>g.civicKind==='plaza'&&g.setPiece==='market')
        .flatMap(g=>g.features.flatMap((f,i)=>{
          if(f.kind!=='stall'||f.polygon.length!==4)return [];
          const centre=point([f.polygon.reduce((n,p)=>n+p[0],0)/4,f.polygon.reduce((n,p)=>n+p[1],0)/4]);
          // Placement may have refused a plan feature. Only an actual retained
          // stall at that exact civic centre can host this trip.
          return ground.props.filter(p=>p.defId==='market-stall'&&Math.hypot(p.xM-centre.xM,p.zM-centre.zM)<.01).length===1
            ?[`burg:${burgId}:ward:${g.wardIndex}:stall:${i}`]:[];
        }));
      sources.sort((a,b)=>hash(a+pick.memberId)-hash(b+pick.memberId));
      preparation.current={ground,doors:openDoors,seed:s.worldSeed,day,businessId:business.id,business,contact,run:(function*(){
      for(const sourceId of sources){
        yield;
        const route=yield* marketStallApproachSteps({plan:town.plan,graph:streetGraphForTown(town),shopPlotId:business.plotId!,sourceId,
          radiusFt:radius/.3048,walkMetersPerSecond:speed,pointClear:p=>clear(point(p),{...point(p),xM:point(p).xM+.005}),
          segmentClear:(a,b)=>clear(point(a),point(b)),maxExpanded:2000});
        if(!route.ok)continue;
        const street=route.points.map(point),target=street[0];
        // The street planner did not cross the shop doorway. Qualify that leg
        // with the existing full-body room planner before reserving any goods.
        const exit=yield* groundInteriorRouteSteps(ground,pick.pose,target,{bodyRadiusM:radius,standingHeightM:body.heightM,
          bodyFootprint:body.footprint,doors:openDoors??new Set(),surfaces,
          acceptsFoot:p=>{const site=ground.buildings.find(b=>b.id===pick.siteId);return !!site&&
            (Math.hypot(p.xM-pick.pose.xM,p.zM-pick.pose.zM)<=Math.hypot(target.xM-pick.pose.xM,target.zM-pick.pose.zM)+radius*2);},
          grid:{originXM:pick.pose.xM,originZM:pick.pose.zM,yawRad:pick.transform.rotationY,stepM:.3048},maxNodes:600});
        if(exit.kind!=='route')continue;
        // Exit searches retain fine supported samples. Keep corners/risers,
        // but do not turn every4cm physics sample into a separate stop/commit.
        const simplified:BusinessMarketPoint[]=[exit.points[0]];let at=0;
        while(at<exit.points.length-1){let next=at+1;
          for(let i=Math.min(exit.points.length-1,at+24);i>at+1;i--){yield;if(clear(exit.points[at],exit.points[i])){next=i;break;}}
          simplified.push(exit.points[next]);at=next;
        }
        const points=[...simplified,...street.slice(1)],latest=current.current.state,actual=read();
        if(current.current.paused||groundRef.current!==ground||!actual||actual.activity!=='work'||actual.streetOwned
          ||dist(actual.pose,pick.pose)>.15||!contactIsCurrent(contact,latest.townSim?.[burgId],getGameDay(latest.gameTime))
          ||physicalMerchantIdentityError(latest,contact,ground))return;
        const start=new Date(latest.gameTime);start.setUTCHours(16,30,0,0);const returnTime=new Date(start);returnTime.setUTCHours(18,0,0,0);
        contacts.current.set(business.id,contact);
        dispatch({type:'BEGIN_BUSINESS_MARKET_VISIT',payload:{businessId:business.id,observedAt:latest.gameTime.getTime(),plan:{
          expectedOwnerId:business.ownerId,worldSeed:s.worldSeed,day,holderMemberId:pick.memberId,sourceId,
          sourceSignature:JSON.stringify([life.layoutRevision,sourceId,town.plan.civicGrounds]),shopPosition:{...pick.pose},stallPosition:points.at(-1)!,
          route:points,walkMetersPerSecond:speed,body:{radiusM:body.radiusM,heightM:body.heightM,footprint:body.footprint},
          capacityLb,personalLoadLb,load,closesAt:start.getTime(),returnBy:returnTime.getTime()}}});
        break;
      }
      })()};
    },
    replan:(visit,proposal)=>{
      const {state:s,paused}=current.current,ground=groundRef.current;
      if(paused||!ground||visit.worldSeed!==s.worldSeed||!permitted(visit))return false;
      const business=Object.values(s.worldBusinesses??{}).find(b=>b.marketVisit?.id===visit.id);
      const contact=business&&contacts.current.get(business.id),pick=contact?.read();
      // A proposal starts at published, live accepted feet. It never flushes
      // an unacknowledged movement or substitutes a saved-only resident body.
      if(!business||!contact||!pick)return false;
      const identityError=physicalMerchantIdentityError(s,contact,ground),footDistance=dist(pick.pose,visit.position);
      if(identityError||footDistance>.005){report(visit,'detour live contact',{identityError,footDistance,acceptedFeet:pick.pose,savedFeet:visit.position});return false;}
      const result=replanBusinessMarketVisit(business,visit.id,visit.revision,s.gameTime.getTime(),proposal);
      if(!result.ok){report(visit,'detour commit: '+result.reason,{revision:visit.revision,rejoinIndex:proposal.rejoinIndex,points:proposal.points.length});return false;}
      dispatch({type:'REPLAN_BUSINESS_MARKET_VISIT',payload:{businessId:business.id,visitId:visit.id,revision:visit.revision,
        observedAt:s.gameTime.getTime(),proposal}});
      return true;
    },
    publish:(visit,position,index,travelM,facingY)=>{
      const {state:s,paused}=current.current,ground=groundRef.current;
      if(paused||!ground||visit.worldSeed!==s.worldSeed)return false;
      const business=Object.values(s.worldBusinesses??{}).find(b=>b.marketVisit?.id===visit.id);
      const contact=business&&contacts.current.get(business.id);
      // Reload must reconstruct a contact from a live accepted body before
      // publishing; the saved route is never enough to grant movement/service.
      if(!business||!contact)return false;
      // Rebind current household/day facts through prepare before publishing;
      // a stale contact grants neither progress nor a goods acknowledgement.
      if(!contactIsCurrent(contact,s.townSim?.[business.burgId!],getGameDay(s.gameTime)))return false;
      const identityError=physicalMerchantIdentityError(s,contact,ground);
      if(identityError){report(visit,'publication identity: '+identityError,{siteId:contact.read()?.siteId,acceptedFeet:position,savedFeet:visit.position});return false;}
      const life=s.townSim?.[business.burgId!],town=ground.townPlans?.find(t=>t.burgId===business.burgId);
      if(!town||visit.sourceSignature!==JSON.stringify([life?.layoutRevision,visit.sourceId,town.plan.civicGrounds]))return false;
      const observation={position,routeIndex:index,admittedTravelM:travelM,sourceSignature:visit.sourceSignature,...(facingY===undefined?{}:{facingY})};
      const result=advanceBusinessMarketVisit(business,visit.id,visit.revision,s.gameTime.getTime(),observation);
      if(!result.ok){report(visit,'publication: '+result.reason,{acceptedFeet:position,savedFeet:visit.position,
        routeIndex:index,savedIndex:visit.routeIndex,travelM,revision:visit.revision});return false;}
      if(result.business===business)return false;
      dispatch({type:'ADVANCE_BUSINESS_MARKET_VISIT',payload:{businessId:business.id,visitId:visit.id,revision:visit.revision,
        observedAt:s.gameTime.getTime(),observation}});
      return true;
    },
  }),[dispatch,groundRef]);
}
