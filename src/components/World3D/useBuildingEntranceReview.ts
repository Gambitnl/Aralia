/** Developer review over a reached original door. Preparation uses production
 * workers and the real body recipes; Apply samples the current source owner on
 * a live frame and dispatches one guarded action. This is no ordinary player
 * renovation power, permission grant, teleport or alternate save authority.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 22:08:43
 * Dependents: components/World3D/World3DWrapper.tsx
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
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {WorldGenRequest} from './worldGenCore';
import type {FurnishingPick,AvatarFootfall} from './groundFurnishingInteraction';
import type {PreparedBuildingEntrance} from './buildingEntranceAdmission';
import type {EntranceResidentMeasurements} from './measureEntranceResidents';

export interface EntranceGenerationInput {ground:GroundWorld;request:WorldGenRequest}
interface Props {
  enabled:boolean;readState:()=>GameState|null;dispatch:(action:AppAction)=>void;
  readGeneration:()=>EntranceGenerationInput|null;
  readOwner:()=>ReturnType<typeof import('./residentWorldOwner').createResidentWorldOwner>|null;
  readFootfall:()=>{pose:AvatarFootfall;ground:GroundWorld|null;at:number}|null;
  stillForMs:()=>number;pendingRoute:()=>boolean;
}
export interface EntranceReviewDisplay {
  stage:'preparing'|'ready'|'applying'|'applied'|'error';name:string;message:string;widthFt?:number;residents?:number;
}
interface ActiveReview {pick:FurnishingPick;proof:PreparedBuildingEntrance;measurements:EntranceResidentMeasurements;controller:AbortController}

export function useBuildingEntranceReview(props:Props){
  const current=useRef(props);current.current=props;
  const controller=useRef<AbortController|null>(null),active=useRef<ActiveReview|null>(null),alive=useRef(true);
  const [display,setDisplay]=useState<EntranceReviewDisplay|null>(null);
  const cancel=useCallback(()=>{controller.current?.abort();controller.current=null;active.current=null;setDisplay(null);},[]);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;controller.current?.abort();};},[]);
  useEffect(()=>{if(!props.enabled)cancel();},[props.enabled,cancel]);

  const begin=useCallback(async(pick:FurnishingPick)=>{
    const c=current.current;if(!c.enabled)return;
    controller.current?.abort();const task=new AbortController();controller.current=task;active.current=null;
    const signal=AbortSignal.any([task.signal,AbortSignal.timeout(120000)]);
    let name='Building entrance';
    const publish=(value:EntranceReviewDisplay)=>{if(alive.current&&controller.current===task&&!task.signal.aborted)setDisplay(value);};
    publish({stage:'preparing',name,message:'Checking the retained entrance and complete world source…'});
    try{
      const state=c.readState(),generation=c.readGeneration(),owner=c.readOwner();
      const match=/^wf-plot-(\d+)-(\d+)$/.exec(pick.siteId),player=pick.readDoorBodies?.()?.get('player');
      if(!state||!generation||!owner||!match||!player?.footprint||!owner.readObservation())throw Error('Wait for the actual world and measured player body to be ready.');
      const burgId=Number(match[1]),plotId=Number(match[2]),source=state.townSim?.[burgId]?.buildingSources?.[plotId];
      const building=generation.ground.buildings.find(b=>b.id===pick.siteId);
      name=building?.name||'Building entrance';
      if(!source||!building)throw Error('Use this reached door normally before reviewing its retained entrance.');
      if(source.entranceRevision)throw Error('This entrance already has a retained width revision.');
      const inspection=owner.inspect(state);
      if(inspection.kind!=='ready')throw Error(inspection.reason);
      const physical=inspection.towns.find(t=>t.source.burgId===burgId)?.source;
      if(!physical)throw Error('The mounted resident source for this building is unavailable.');
      const {burgId:_burg,layoutRevision:_layout,signature,...base}=physical;
      const frame={...base,layouts:Object.fromEntries(inspection.towns.map(t=>[t.source.burgId,t.source.layoutRevision]))};
      const [admission,sources,entrances,measurement]=await Promise.all([import('./buildingEntranceAdmission'),
        import('@/systems/worldforge/interior/buildingSource'),import('@/systems/worldforge/interior/buildingEntrance'),import('./measureEntranceResidents')]);
      signal.throwIfAborted();
      const plan=sources.readObservedBuildingSource({worldSeed:state.worldSeed!,burgId,source},plotId,state.townSim[burgId].buildingEvents?.[plotId]).plan;
      const proposal=entrances.proposeBuildingEntrance(plan,{level:pick.part.door?.level??-1,doorIndex:pick.part.door?.index??-1,
        storeyHeightFt:building.heightM/.3048/plan.floors.filter(f=>f.level>=0).length,
        bodies:[{id:'player',heightM:player.heightM,footprint:{...player.footprint}}]});
      if(!proposal.ok)throw Error(`This entrance needs a different structural proposal: ${proposal.reason}.`);
      const proof=await admission.prepareBuildingEntrance({state,ground:generation.ground,frame,sourceSignature:signature,
        burgId,plotId,request:generation.request,proposal:proposal.proposal},{signal});
      // A worker can finish as cancellation arrives. Stop before reading the
      // source owner or constructing any detached resident models.
      signal.throwIfAborted();
      if(proof.kind!=='ready')throw Error(proof.reason);
      const capture=owner.capture(c.readState()!);if(capture.kind!=='ready')throw Error(capture.message);
      const measurements=new measurement.EntranceResidentMeasurements();
      await measurements.measure(generation.ground,capture.batches,signal,(complete,total)=>publish({stage:'preparing',name,
        message:`Measuring source bodies ${complete}/${total}…`,widthFt:proof.widthFt,residents:total}));
      signal.throwIfAborted();active.current={pick,proof,measurements,controller:task};
      publish({stage:'ready',name,widthFt:proof.widthFt,residents:capture.batches.reduce((n,b)=>n+b.positions.length,0),
        message:'Step at least three meters clear of the whole building, stop, then apply. People, property and access rules will be retained.'});
    }catch(error){publish({stage:'error',name,message:error instanceof Error?error.message:'The entrance could not be reviewed.'});}
  },[]);

  const apply=useCallback(async()=>{
    const review=active.current;if(!review||!current.current.enabled)return;
    const name=display?.name??'Building entrance';
    const publish=(value:EntranceReviewDisplay)=>{if(alive.current&&active.current===review&&!review.controller.signal.aborted)setDisplay(value);};
    publish({stage:'applying',name,widthFt:review.proof.widthFt,message:'Checking current people and the next live body frame…'});
    try{
      const {admitBuildingEntrance}=await import('./buildingEntranceAdmission');
      const signal=AbortSignal.any([review.controller.signal,AbortSignal.timeout(120000)]),c=current.current;
      const generation=c.readGeneration(),owner=c.readOwner(),state=c.readState();
      if(!generation||!owner||!state)throw Error('The actual source is no longer available. Review the reached door again.');
      const capture=owner.capture(state);if(capture.kind!=='ready')throw Error(capture.message);
      const envelopes=await review.measurements.measure(generation.ground,capture.batches,signal);
      signal.throwIfAborted();
      // R3F's ordinary frame runs first. We observe it; no frame/body/state is
      // simulated or advanced here to manufacture a fresh admission sample.
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
      signal.throwIfAborted();
      const live=current.current,next=live.readGeneration(),person=review.pick.readDoorBodies?.()?.get('player');
      const now=performance.now(),footfall=live.readFootfall(),latest=live.readState(),sourceOwner=live.readOwner();
      if(!live.enabled||!next||next.ground!==generation.ground||!latest||!sourceOwner||!footfall||footfall.ground!==next.ground||!person?.footprint)
        throw Error('The live source/body changed. Review the reached door again.');
      const fresh=sourceOwner.capture(latest);if(fresh.kind!=='ready')throw Error(fresh.message);
      const bodies=[{id:'player',xM:person.xM,yM:person.yM,zM:person.zM,heightM:person.heightM,footprint:{...person.footprint}}];
      for(const batch of fresh.batches)for(const p of batch.positions){
        const key=`${batch.burgId}:${p.memberId}`,body=envelopes.get(key);
        if(!body)throw Error('Another resident was observed during measurement. Apply again to include their actual body.');
        bodies.push({id:key,xM:p.xM,yM:p.yM,zM:p.zM,heightM:body.heightM,
          footprint:{minXM:body.minXM,maxXM:body.maxXM,minZM:body.minZM,maxZM:body.maxZM,yawRad:p.yawRad}});
      }
      const sample={ground:next.ground,batches:fresh.batches,bodies,sampledAtMs:footfall.at,nowMs:now,
        stillForMs:live.stillForMs(),pendingRoute:live.pendingRoute()};
      // No await follows the live capture: body checks and dispatch share this
      // turn, so another frame cannot move someone between sample and commit.
      if(live.readState()!==latest)throw Error('The journey advanced during admission. Apply again with a fresh sample.');
      const result=admitBuildingEntrance(latest,review.proof,sample);
      if(result.kind!=='admitted')throw Error(result.reason);
      const expected=result.patch.townSim?.[review.proof.burgId]?.buildingSources?.[review.proof.plotId]?.entranceRevision;
      if(!expected?.planSignature)throw Error('The review did not produce an entrance revision.');
      // GameProvider publishes only committed state. This rare source change
      // must commit before another frame can move accepted bodies, and before
      // feedback reads the store. Ordinary batched dispatch returned old state
      // here and falsely reported failure after the real admission succeeded.
      flushSync(()=>live.dispatch({type:'ADMIT_BUILDING_ENTRANCE',payload:{prepared:review.proof,sample}}));
      const applied=live.readState()?.townSim?.[review.proof.burgId]?.buildingSources?.[review.proof.plotId]?.entranceRevision;
      if(applied?.planSignature!==expected.planSignature)throw Error('The committed source did not confirm this reviewed entrance. Review the reached door again.');
      publish({stage:'applied',name,widthFt:review.proof.widthFt,message:'Entrance revision recorded. Verify the rebuilt world and ordinary passage before treating the route as qualified.'});
    }catch(error){publish({stage:'ready',name,widthFt:review.proof.widthFt,message:error instanceof Error?error.message:'The current entrance could not be admitted.'});}
  },[display?.name]);
  return {display,begin,apply,cancel};
}
