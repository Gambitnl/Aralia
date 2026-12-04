/** Review a resident age correction without changing the campaign on load.
 * Preparation measures the existing and proposed models. Apply borrows fresh
 * feet, bodies and mounted support from the ordinary scene, then lets the
 * existing guarded reducer decide. Cancel, travel and UI holds discard proof.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 02:25:26
 * Dependents: components/World3D/ResidentAgePolicyReviewPanel.tsx, components/World3D/World3DWrapper.tsx
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {useCallback,useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import type {GameState} from '@/types/state';
import type {AppAction} from '@/state/actionTypes';
import type {EntranceGenerationInput} from './useBuildingEntranceReview';
import type {createResidentWorldOwner} from './residentWorldOwner';
import type {AvatarFootfall} from './groundFurnishingInteraction';
import type {ActorBody} from './actorPersonalSpace';
import type {GroundWalkSurfaces} from './groundBuildingMotion';
import {prepareResidentAgePolicy,measureResidentAgePolicyBodies,readResidentAgePolicyBodies,admitResidentAgePolicy,
  type PreparedResidentAgePolicy,type MeasuredResidentAgePolicy} from './residentAgePolicyAdmission';
import {appendDebugLog} from '@/utils/debugLog';

export interface ResidentAgeReviewDisplay {stage:'preparing'|'ready'|'waiting'|'applied';message:string}
export interface ResidentAgeReviewInput {
  enabled:boolean;readState:()=>GameState|null;readGeneration:()=>EntranceGenerationInput|null;
  readOwner:()=>ReturnType<typeof createResidentWorldOwner>|null;
  readScene:()=>{ground:EntranceGenerationInput['ground'];bodies:ReadonlyMap<string,ActorBody>;surfaces:GroundWalkSurfaces}|null;
  readFootfall:()=>{pose:AvatarFootfall;ground:EntranceGenerationInput['ground']|null;at:number}|null;
  stillForMs:()=>number;pendingRoute:()=>boolean;dispatch:(action:AppAction)=>void;
}
interface Review {generation:EntranceGenerationInput;owner:ReturnType<typeof createResidentWorldOwner>;
  prepared:PreparedResidentAgePolicy;measured:MeasuredResidentAgePolicy}

export function useResidentAgePolicyReview(input:ResidentAgeReviewInput){
  const current=useRef(input);current.current=input;
  const alive=useRef(true),controller=useRef<AbortController|null>(null),review=useRef<Review|null>(null);
  const [display,setDisplay]=useState<ResidentAgeReviewDisplay|null>(null);
  const cancel=useCallback(()=>{controller.current?.abort();controller.current=null;review.current=null;setDisplay(null);},[]);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;controller.current?.abort();review.current=null;};},[]);
  useEffect(()=>{if(!input.enabled)cancel();},[input.enabled,cancel]);

  const begin=useCallback(async()=>{
    const live=current.current;if(!live.enabled)return;
    controller.current?.abort();const task=new AbortController();controller.current=task;review.current=null;
    const signal=AbortSignal.any([task.signal,AbortSignal.timeout(120000)]);
    const publish=(value:ResidentAgeReviewDisplay)=>{if(alive.current&&controller.current===task&&!task.signal.aborted)setDisplay(value);};
    publish({stage:'preparing',message:'Checking the retained resident source and age correction…'});
    try{
      const state=live.readState(),generation=live.readGeneration(),owner=live.readOwner(),scene=live.readScene();
      if(!state||!generation||!owner||scene?.ground!==generation.ground||!scene.bodies.has('player'))
        throw Error('Wait for the actual world, measured bodies and ground support.');
      const inspection=owner.inspect(state);if(inspection.kind!=='ready'||!inspection.towns.length)throw Error('Resident restoration is not ready.');
      const first=inspection.towns[0].source;
      if(inspection.towns.some(t=>t.source.signature!==first.signature))throw Error('Residents do not share the current source.');
      const {burgId,layoutRevision,signature,...base}=first;
      const frame={...base,layouts:Object.fromEntries(inspection.towns.map(t=>[t.source.burgId,t.source.layoutRevision]))};
      const prepared=await prepareResidentAgePolicy({state,ground:generation.ground,request:generation.request,frame,sourceSignature:signature},{signal});
      signal.throwIfAborted();if(prepared.kind==='refused')throw Error(prepared.reason);
      const fresh=current.current,latest=fresh.readState();
      if(!fresh.enabled||fresh.readGeneration()?.ground!==generation.ground||fresh.readOwner()!==owner||!latest)
        throw Error('The reviewed world is no longer current.');
      const capture=owner.capture(latest);if(capture.kind!=='ready')throw Error(capture.message);
      const measured=await measureResidentAgePolicyBodies(prepared,capture.batches,signal,(phase,done,total)=>
        publish({stage:'preparing',message:`Measuring ${phase==='before'?'current':'corrected'} resident bodies: ${done}/${total}…`}));
      signal.throwIfAborted();
      if(!current.current.enabled||current.current.readGeneration()?.ground!==generation.ground||current.current.readOwner()!==owner)
        throw Error('The reviewed world is no longer current.');
      review.current={generation,owner,prepared,measured};
      publish({stage:'ready',message:`${prepared.changedMembers.length} resident age recipes reviewed. Apply checks current feet, doors, support and neighbors.`});
    }catch(error){publish({stage:'waiting',message:`Current source retained: ${error instanceof Error?error.message:String(error)}`});}
  },[]);

  const apply=useCallback(()=>{
    const live=current.current,active=review.current;if(!live.enabled||!active)return;
    try{
      const state=live.readState(),generation=live.readGeneration(),scene=live.readScene(),footfall=live.readFootfall(),now=performance.now();
      if(!state||generation?.ground!==active.generation.ground||live.readOwner()!==active.owner||scene?.ground!==generation.ground
        ||footfall?.ground!==generation.ground||now-footfall.at>500||now<footfall.at||live.stillForMs()<1000||live.pendingRoute())
        throw Error('Stand still in the current world, with no pending walking route, before applying.');
      const capture=active.owner.capture(state);if(capture.kind!=='ready')throw Error(capture.message);
      const envelopes=readResidentAgePolicyBodies(active.prepared,active.measured,capture.batches),player=scene.bodies.get('player');
      if(!envelopes||!player?.footprint||player.yM===undefined||player.heightM===undefined)throw Error('Current people need a new body review.');
      const bodies=[{id:'player',xM:player.xM,yM:player.yM,zM:player.zM,heightM:player.heightM,footprint:{...player.footprint}}];
      for(const batch of capture.batches)for(const pose of batch.positions){
        const id=`${batch.burgId}:${pose.memberId}`,body=envelopes.after.get(id);if(!body)throw Error('A current resident lacks its reviewed body.');
        bodies.push({id,xM:pose.xM,yM:pose.yM,zM:pose.zM,heightM:body.heightM,
          footprint:{minXM:body.minXM,maxXM:body.maxXM,minZM:body.minZM,maxZM:body.maxZM,yawRad:pose.yawRad}});
      }
      // Readers remain scene-owned. No await separates this capture, contact
      // check and reducer dispatch, so another frame cannot supply old feet.
      const sample={ground:generation.ground,batches:capture.batches,bodies,walkSurfaces:scene.surfaces,mountedBodies:scene.bodies,
        sampledAtMs:footfall.at,nowMs:now,stillForMs:live.stillForMs(),pendingRoute:live.pendingRoute()};
      const result=admitResidentAgePolicy(state,active.prepared,active.measured,sample);
      if(result.kind==='refused')throw Error(result.reason);
      if(live.readState()!==state)throw Error('The campaign changed during the check. Review again.');
      flushSync(()=>live.dispatch({type:'ADMIT_RESIDENT_AGE_POLICY',payload:{prepared:active.prepared,measured:active.measured,sample}}));
      const committed=live.readState(),accepted=active.prepared.burgIds.every(id=>committed?.townSim[id]?.residentAgePolicyRevision===1
        &&(!result.patch.townSim?.[id]?.residentPhysicalState
          ||committed.townSim[id]?.residentPhysicalState?.source.signature===active.prepared.targetSignature));
      appendDebugLog('resident-ages','Resident age-policy apply checked the committed store.',{accepted,source:active.prepared.sourceSignature,
        target:active.prepared.targetSignature,checkedIds:result.checkedIds});
      if(!accepted)throw Error('The committed source did not confirm this correction.');
      review.current=null;setDisplay({stage:'applied',message:'Resident age correction recorded. Verify ordinary movement and a normal save/reload.'});
    }catch(error){setDisplay({stage:'waiting',message:`Current source retained: ${error instanceof Error?error.message:String(error)}`});}
  },[]);
  return {display,begin,apply,cancel};
}
