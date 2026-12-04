/** Upgrade only a qualified station projection on the ordinary mounted world.
 * Background worker preparation grants no gameplay outcome. On a fresh frame,
 * the existing resident owner captures accepted feet for one normal reducer
 * transaction; the retained TownSim revision rebuilds the same source on load.
 * Refusal leaves the original campaign and public waiting fallback intact.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 00:55:02
 * Dependents: components/World3D/World3DWrapper.tsx
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {useEffect,useRef,type Dispatch} from 'react';
import type {GameState} from '@/types/state';
import type {AppAction} from '@/state/actionTypes';
import type {EntranceGenerationInput} from './useBuildingEntranceReview';
import type {createResidentWorldOwner} from './residentWorldOwner';
import {prepareStaffWorkplaces} from './staffWorkplaceAdmission';
import {appendDebugLog} from '@/utils/debugLog';

export function useStaffWorkplaceAdmission(input:{enabled:boolean;readState:()=>GameState|null;
  readGeneration:()=>EntranceGenerationInput|null;readOwner:()=>ReturnType<typeof createResidentWorldOwner>|null;
  dispatch:Dispatch<AppAction>}){
  const current=useRef(input);current.current=input;
  useEffect(()=>{
    let cancelled=false,pending=false;
    const attempted=new WeakSet<object>(),controller=new AbortController();
    async function check(){
      const live=current.current,state=live.readState(),generation=live.readGeneration(),owner=live.readOwner();
      if(cancelled||pending||!live.enabled||!state||!generation||!owner||attempted.has(generation.ground))return;
      const inspection=owner.inspect(state);if(inspection.kind!=='ready'||!inspection.towns.length)return;
      if(inspection.towns.every(t=>state.townSim[t.source.burgId]?.staffOccupancyRevision===1))return;
      const ids=inspection.towns.map(t=>t.source.burgId);
      // A goods visit keeps its existing source and acknowledgement boundary
      // through delivery/trading/return. Wait before starting any preflight.
      if(Object.values(state.worldBusinesses??{}).some(b=>ids.includes(b.burgId??-1)&&b.marketVisit&&b.marketVisit.phase!=='complete'))return;
      // Every observed town participates in the same complete source hash.
      // The resident source owner, never a preview timetable, supplies this frame.
      const first=inspection.towns[0].source;
      if(inspection.towns.some(t=>t.source.signature!==first.signature))return;
      const {burgId,layoutRevision,signature,...base}=first;
      const frame={...base,layouts:Object.fromEntries(inspection.towns.map(t=>[t.source.burgId,t.source.layoutRevision]))};
      pending=true;attempted.add(generation.ground);
      try{
        const prepared=await prepareStaffWorkplaces({state,ground:generation.ground,request:generation.request,frame,sourceSignature:signature},{signal:controller.signal});
        if(cancelled)return;
        if(prepared.kind==='refused'){
          appendDebugLog('resident-workplaces','Existing workplace source retained; staff station admission was refused.',{reason:prepared.reason,source:signature});return;
        }
        await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
        if(cancelled)return;
        const now=current.current,latest=now.readState(),active=now.readGeneration(),sourceOwner=now.readOwner();
        if(!now.enabled||!latest||active?.ground!==generation.ground||sourceOwner!==owner){
          // A temporary menu owns the player's attention, not the resident's
          // future ability to work. Retry after it closes, while a retired or
          // changed generation can never publish the old background result.
          if(!now.enabled&&active?.ground===generation.ground&&sourceOwner===owner)attempted.delete(generation.ground);
          return;
        }
        const capture=owner.capture(latest);
        if(capture.kind!=='ready')return;
        now.dispatch({type:'ADMIT_STAFF_WORKPLACES',payload:{prepared,sample:{ground:generation.ground,batches:capture.batches}}});
        // GameProvider publishes after React commits. An immediate store read
        // cannot distinguish a pending dispatch from a refused transaction.
        const committed=now.readState(),accepted=prepared.burgIds.every(id=>committed?.townSim[id]?.staffOccupancyRevision===1);
        appendDebugLog('resident-workplaces',accepted?'Staff stations admitted; accepted resident feet and routes retained.'
          :'Staff station admission requested; committed outcome not yet observed.',{
          source:prepared.sourceSignature,target:prepared.targetSignature,added:prepared.added,accepted:accepted?true:null});
      }catch(error){if(!cancelled)appendDebugLog('resident-workplaces','Existing workplace source retained after staff preparation failed.',{reason:error instanceof Error?error.message:String(error)});}
      finally{pending=false;}
    }
    // Registration/Stage B may settle after the first paint. This bounded
    // cadence waits for the actual owner. A completed/refused preflight is not
    // repeated; a temporary UI hold may retry after normal play resumes.
    const timer=window.setInterval(()=>{void check();},1500);void check();
    return()=>{cancelled=true;controller.abort();window.clearInterval(timer);};
  },[]);
}
