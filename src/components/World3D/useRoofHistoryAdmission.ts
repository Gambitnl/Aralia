/** Prepare a roof-only source transition without taking over play. Current
 * feet and measured bodies are sampled after a real frame; UI holds, movement,
 * source changes or cancellation leave the original world in place. No clock,
 * actor, door or economic outcome is advanced to make this check succeed.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 19:39:25
 * Dependents: components/World3D/World3DWrapper.tsx
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {useEffect,useRef} from 'react';
import {flushSync} from 'react-dom';
import type {GameState} from '@/types/state';
import type {AppAction} from '@/state/actionTypes';
import type {AcceptedBuildingBody} from '@/systems/world3d/buildingReplacementClearance';
import type {EntranceGenerationInput} from './useBuildingEntranceReview';
import type {AvatarFootfall} from './groundFurnishingInteraction';
import type {createResidentWorldOwner} from './residentWorldOwner';
import type {PreparedRoofHistory} from './roofHistoryAdmission';
import type {EntranceResidentMeasurements} from './measureEntranceResidents';
import {appendDebugLog} from '@/utils/debugLog';

export interface RoofHistoryAdmissionInput {
  enabled:boolean;requestId?:number;readState:()=>GameState|null;
  readGeneration:()=>EntranceGenerationInput|null;
  readOwner:()=>ReturnType<typeof createResidentWorldOwner>|null;
  readPlayerBody:()=>AcceptedBuildingBody|null;
  readFootfall:()=>{pose:AvatarFootfall;ground:EntranceGenerationInput['ground']|null;at:number}|null;
  stillForMs:()=>number;pendingRoute:()=>boolean;dispatch:(action:AppAction)=>void;
  onStatus?:(status:{stage:'preparing'|'waiting'|'applied';message:string})=>void;
}

export function useRoofHistoryAdmission(input:RoofHistoryAdmissionInput){
  const current=useRef(input);current.current=input;
  useEffect(()=>{
    let cancelled=false,pending=false,retryAt=0,lastReason='';
    const attempted=new WeakSet<object>(),controller=new AbortController();
    let flight:{ground:EntranceGenerationInput['ground'];controller:AbortController}|null=null;
    let review:{generation:EntranceGenerationInput;owner:ReturnType<typeof createResidentWorldOwner>;
      prepared:PreparedRoofHistory;measurements:EntranceResidentMeasurements}|null=null;
    const report=(reason:string)=>{if(cancelled)return;
      current.current.onStatus?.({stage:'waiting',message:`Original source retained: ${reason}`});
      if(lastReason!==reason){lastReason=reason;appendDebugLog('roof-history','Original roof source retained.',{reason});}};
    async function check(){
      const live=current.current;
      if(cancelled)return;
      if(!live.enabled){
        if(flight){flight.controller.abort();attempted.delete(flight.ground);}
        if(review){attempted.delete(review.generation.ground);review=null;}
        return;
      }
      if(pending){
        if(flight&&live.readGeneration()?.ground!==flight.ground)flight.controller.abort();
        return;
      }
      // Use an existing live scene body reader. No body is fabricated from a
      // saved position, and walking never waits for this background repair.
      if(performance.now()<retryAt||live.stillForMs()<1000||live.pendingRoute()||!live.readPlayerBody())return;
      const state=live.readState(),generation=live.readGeneration(),owner=live.readOwner();
      if(!state||state.party.length!==1||!generation||!owner||generation.request.roofHistoryRevision!==1)return;
      if(review&&(review.generation.ground!==generation.ground||review.owner!==owner))review=null;
      if(!review&&attempted.has(generation.ground))return;
      const c=new AbortController(),signal=AbortSignal.any([controller.signal,c.signal,AbortSignal.timeout(120000)]);
      flight={ground:generation.ground,controller:c};pending=true;
      try{
        const [admission,measurement]=await Promise.all([import('./roofHistoryAdmission'),import('./measureEntranceResidents')]);
        signal.throwIfAborted();
        if(!review){
          const inspection=owner.inspect(state);if(inspection.kind!=='ready'||!inspection.towns.length)return;
          const first=inspection.towns[0].source;
          if(inspection.towns.some(t=>t.source.signature!==first.signature))return;
          const ids=inspection.towns.map(t=>t.source.burgId);
          if(Object.values(state.worldBusinesses??{}).some(b=>ids.includes(b.burgId??-1)&&b.marketVisit&&b.marketVisit.phase!=='complete'))return;
          const {burgId,layoutRevision,signature,...base}=first;
          const frame={...base,layouts:Object.fromEntries(inspection.towns.map(t=>[t.source.burgId,t.source.layoutRevision]))};
          attempted.add(generation.ground);
          current.current.onStatus?.({stage:'preparing',message:'Checking the retained world and corrected roof projection…'});
          const prepared=await admission.prepareRoofHistory({state,ground:generation.ground,request:generation.request,
            frame,sourceSignature:signature},{signal});
          signal.throwIfAborted();
          if(prepared.kind==='refused'){report(prepared.reason);return;}
          if(!current.current.enabled){attempted.delete(generation.ground);return;}
          if(current.current.readGeneration()?.ground!==generation.ground||current.current.readOwner()!==owner)return;
          review={generation,owner,prepared,measurements:new measurement.EntranceResidentMeasurements()};
        }
        const active=review,beforeMeasure=current.current.readState();if(!beforeMeasure)return;
        const capture=owner.capture(beforeMeasure);if(capture.kind!=='ready'){report(capture.message);return;}
        current.current.onStatus?.({stage:'preparing',message:'Checking current resident bodies and support…'});
        const envelopes=await active.measurements.measure(generation.ground,capture.batches,signal);
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
        signal.throwIfAborted();
        const fresh=current.current,latest=fresh.readState(),next=fresh.readGeneration(),sourceOwner=fresh.readOwner();
        const footfall=fresh.readFootfall(),player=fresh.readPlayerBody(),now=performance.now();
        if(!fresh.enabled){attempted.delete(generation.ground);review=null;return;}
        if(!latest||next?.ground!==generation.ground||sourceOwner!==owner
          ||!footfall||footfall.ground!==generation.ground||now-footfall.at>500||!player
          ||fresh.stillForMs()<1000||fresh.pendingRoute())return;
        const batch=owner.capture(latest);if(batch.kind!=='ready'){report(batch.message);return;}
        const bodies:AcceptedBuildingBody[]=[{...player,footprint:{...player.footprint}}];
        for(const town of batch.batches)for(const p of town.positions){
          const key=`${town.burgId}:${p.memberId}`,envelope=envelopes.get(key);
          // Someone newly observed while measurement yielded needs their own
          // recipe on the next check. Never substitute another person's body.
          if(!envelope)return;
          bodies.push({id:key,xM:p.xM,yM:p.yM,zM:p.zM,heightM:envelope.heightM,
            footprint:{minXM:envelope.minXM,maxXM:envelope.maxXM,minZM:envelope.minZM,maxZM:envelope.maxZM,yawRad:p.yawRad}});
        }
        const sample={ground:generation.ground,batches:batch.batches,bodies,sampledAtMs:footfall.at,nowMs:now,
          stillForMs:fresh.stillForMs(),pendingRoute:fresh.pendingRoute()};
        if(fresh.readState()!==latest)return;
        const result=admission.admitRoofHistory(latest,active.prepared,sample);
        if(result.kind==='refused'){report(result.reason);retryAt=now+5000;return;}
        // No await follows capture. Repeated reducer evaluation is pure, and
        // the normal committed store must confirm the atomic history patch.
        flushSync(()=>fresh.dispatch({type:'ADMIT_ROOF_HISTORY',payload:{prepared:active.prepared,sample}}));
        const committed=fresh.readState(),accepted=active.prepared.burgIds.every(id=>
          !result.patch.townSim?.[id]?.residentPhysicalState||committed?.townSim[id]?.residentPhysicalState?.source.signature===active.prepared.targetSignature);
        // Record what the normal store actually committed before another
        // frame can move a resident. These are diagnostics, not a second save
        // or permission to repair a failed continuity check with new positions.
        const protectedKeys=['playerGroundPos','party','inventory','gold','worldBusinesses','generatedNpcs','npcMemory','metNpcIds'];
        const beforeState=latest as unknown as Record<string,unknown>,afterState=committed as unknown as Record<string,unknown>|null;
        const protectedGroups=Object.fromEntries(protectedKeys.map(key=>[key,{present:!!afterState&&Object.hasOwn(beforeState,key)&&Object.hasOwn(afterState,key),
          rawExact:!!afterState&&JSON.stringify(beforeState[key])===JSON.stringify(afterState[key])}]));
        const positions=(rows:Record<string,import('@/systems/worldforge/townsim/residentPhysicalState').ResidentPhysicalPosition>)=>
          Object.keys(rows).sort().map(id=>{const p=rows[id];return [id,p.occupantId,p.memberId,p.xM,p.yM,p.zM,p.yawRad,p.observedAt,p.blocked,p.turnBlocked,p.streetRoute];});
        const towns=active.prepared.burgIds.map(id=>{
          const saved=committed?.townSim[id]?.residentPhysicalState,transition=saved?.sourceTransitions?.at(-1);
          const expected=result.patch.townSim?.[id]?.residentPhysicalState?.sourceTransitions?.at(-1);
          return {burgId:id,source:saved?.source.signature,cause:transition?.cause,
            positions:saved?Object.keys(saved.positions).length:0,
            originalObservationsExact:!!saved&&!!transition&&JSON.stringify(positions(saved.positions))===JSON.stringify(positions(transition.previous.positions)),
            archivedCaptureRawExact:!!transition&&!!expected&&JSON.stringify(transition.previous)===JSON.stringify(expected.previous)};
        });
        appendDebugLog('roof-history',accepted?'Roof history source committed; continuity receipt recorded.'
          :'Roof history admission requested; committed outcome not yet confirmed.',{
          source:active.prepared.sourceSignature,target:active.prepared.targetSignature,removed:active.prepared.removed,accepted,
          protectedGroups,towns,bodyIds:bodies.map(body=>body.id)});
        if(accepted)review=null;
        current.current.onStatus?.({stage:accepted?'applied':'waiting',message:accepted
          ?'Roof trim repair recorded. Verify the rebuilt world and ordinary resident routines.'
          :'The committed source did not confirm the repair. The current world is retained.'});
      }catch(error){if(!cancelled&&!signal.aborted){report(error instanceof Error?error.message:String(error));retryAt=performance.now()+5000;}}
      finally{pending=false;flight=null;}
    }
    const timer=window.setInterval(()=>{void check();},1500);void check();
    return()=>{cancelled=true;controller.abort();flight?.controller.abort();window.clearInterval(timer);};
  },[input.enabled,input.requestId]);
}
