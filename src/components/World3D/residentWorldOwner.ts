/** Connects one mounted ground generation to ordinary resident movement and
 * normal saves. The fingerprint includes the actual ground, building parts,
 * doors, props, street graph and ordered people, rather than only a seed.
 * Until the complete prop stage is hashed and saved feet are restored, the
 * renderers receive no movement observation. Incompatible saves stay intact.
 * This preserves positions; it does not approve an initial riverbed spawn or
 * manufacture a route to a bridge. Those require physical gameplay repair.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 01:52:23
 * Dependents: components/World3D/World3DWrapper.tsx, components/World3D/buildingEntranceAdmission.ts, components/World3D/residentAgePolicyAdmission.ts, components/World3D/retainedRoofSource.ts, components/World3D/roofHistoryAdmission.ts, components/World3D/staffWorkplaceAdmission.ts, components/World3D/useRoofHistoryAdmission.ts, components/World3D/useStaffWorkplaceAdmission.ts
 * Imports: 11 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {captureObservedTownSource,townSourceSignature,type TownSourceContent,type ObservedTownSource} from '@/systems/worldforge/town/observedTownSource';
import type {GameState} from '@/types/state';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {retainVerifiedResidentStreetSource,forgetResidentStreetHistory,type ResidentStreetObservation} from '@/systems/worldforge/bridge/groundAgentMotion';
import {sameResidentPhysicalSource,readResidentPhysicalState,residentObservationSource,type ResidentPhysicalSource,type ResidentPhysicalBatch,type ResidentPhysicalState} from '@/systems/worldforge/townsim/residentPhysicalState';
import type {ResidentPhysicalCaptureOwner,ResidentSourceInspection} from '@/services/saveLoad/residentPhysicalCapture';
import {ResidentPoseLedger,type ResidentPoseReceipt} from './residentPoseLedger';
import {createResidentStreetAccess} from './residentStreetAccess';
import {townBuildingVisit,type TownBuildingVisit} from '@/systems/worldforge/town/townBuildingVisit';
import {getGameDay} from '@/utils/core';
import {residentSourceDigest} from './residentSourceDigest';

type Frame=Omit<ResidentPhysicalSource,'burgId'|'layoutRevision'|'signature'> & {
  layouts:Readonly<Record<number,ResidentPhysicalSource['layoutRevision']>>;
};

export async function residentGroundSignature(ground:GroundWorld,frame:Frame):Promise<string> {
  // Hostile death and discovery are separately owned gameplay changes. Every
  // structural field, including props and the full ordered roster, is retained.
  const {hostiles:_hostiles,hiddenSites:_hidden,dungeonEntrances:_dungeons,occupants:_scheduledMarkers,...structure}=ground;
  const buildings=structure.buildings.map(building=>({...building,
    parts:building.parts.filter(part=>part.tag!=='occupant')}));
  // Large town roofs exceeded the engine's single-string limit before normal
  // saves could capture residents. Stream the exact original canonical bytes
  // into SHA-256 instead; no structural field or saved identity is omitted.
  return residentSourceDigest({version:1,frame,structure:{...structure,buildings}});
}

/** Qualifies an archived source for route replay only. This does not admit the
 * current candidate or publish feet. The compact detached context is runtime
 * data; a new owner must repeat the full hash check after a document reload. */
export async function qualifyResidentStreetHistory(observation:ResidentStreetObservation,actual:GroundWorld,expected:readonly ResidentPhysicalSource[],frame:Frame):Promise<boolean> {
  const compatibility=observation.compatibleRouteSources;
  if(!compatibility||!observation.sourceIdentity||!Number.isFinite(Date.parse(observation.observedAt))
    ||actual.artifactSeedPath!==frame.artifactSeedPath||actual.boundsFeet?.x!==frame.originFeet.x||actual.boundsFeet?.y!==frame.originFeet.y
    ||actual.extentMetersX!==frame.extentMetersX||actual.extentMetersZ!==frame.extentMetersZ)return false;
  const projection=structuredClone({rosters:actual.rosters,townPlans:actual.townPlans,boundsFeet:actual.boundsFeet});
  const hash=await residentGroundSignature(actual,frame),{layouts,...base}=frame;
  const admitted=expected.some(source=>compatibility[source.burgId]?.includes(hash)
    &&sameResidentPhysicalSource(source,{...base,burgId:source.burgId,layoutRevision:layouts[source.burgId],signature:hash}));
  if(!admitted||observation.compatibleRouteSources!==compatibility)return false;
  retainVerifiedResidentStreetSource(compatibility,hash,projection);return true;
}

export function createResidentWorldOwner(frame:Frame,leaderId:string,readState:()=>GameState,
  townSourceInputs?:readonly TownSourceContent[]) {
  // Inputs originate in this generation's town adapter, not a later seed rerun.
  // Keep them detached until complete Stage B supplies the real physical hash.
  const townInputs=townSourceInputs?structuredClone(townSourceInputs):[];
  let observedTowns:ObservedTownSource[]|null=townInputs.length?null:[];
  let sources:ResidentPhysicalSource[]|null=null;
  let ground:GroundWorld|null=null;
  let hydrated=false,retired=false,historyReady=false;
  let signature='';
  let problem='Resident positions are waiting for the complete world source. Your previous save was kept.';
  const people=new Map<string,{burgId:number;occupantId:number;memberId:string;name:string;homePlotId:number}>();
  // This remembers only which immutable canonical population was checked,
  // including refusal. It is not another person or position store, and avoids
  // rescanning hundreds of people on every held frame of an incompatible save.
  const populationChecks=new Map<number,{villagers:object;ready:boolean;problem?:string}>();
  const checkedReceipts=new Map<number,ResidentPhysicalState>();
  const observationSources=new Map<number,ReadonlySet<string>>();
  let compatibleRouteSources:ResidentStreetObservation['compatibleRouteSources'];
  let accessInputs:unknown[]=[];
  const streetAccess=new Map<string,ReturnType<typeof createResidentStreetAccess>>();
  const streetVisits=new Map<string,TownBuildingVisit|null>();
  const matches=(state:GameState)=>state.worldSeed===frame.worldSeed&&state.party[0]?.id===leaderId
    &&state.playerCell?.cellId===frame.cellId&&state.playerGroundPos?.tileX===frame.tileX
    &&state.playerGroundPos?.tileY===frame.tileY&&state.worldforgeTerrainRevision===frame.terrainRevision;

  const ledger=new ResidentPoseLedger(()=>readObservation());
  function validatePopulation(state:GameState):boolean {
    if(!sources||!ground)return false;
    for(const source of sources){
      const town=state.townSim?.[source.burgId];
      // Town registration is idle work after Stage A. Waiting must not be
      // mistaken for an absent save or permission to seed schedule positions.
      if(!town)return false;
      const checked=populationChecks.get(source.burgId);
      if(checked?.villagers===town.villagers){
        if(!checked.ready){problem=checked.problem!;return false;}
        continue;
      }
      const refuse=(message:string)=>{
        problem=message;populationChecks.set(source.burgId,{villagers:town.villagers,ready:false,problem});return false;
      };
      for(const [key,person]of people)if(person.burgId===source.burgId){
        const exact=Object.values(town.villagers).filter(v=>v.householdMemberId===person.memberId);
        if(exact.length!==1||exact[0].occupantId!==person.occupantId||exact[0].name!==person.name
          ||exact[0].homePlotId!==person.homePlotId||key!==`${source.burgId}:${person.memberId}`)
          return refuse('Resident identities no longer match the loaded town. Your previous save was kept.');
      }
      for(const building of ground.buildings)for(const body of building.occupants??[]){
        if(body.burgId!==source.burgId||!body.householdMemberId)continue;
        const exact=Object.values(town.villagers).filter(v=>v.householdMemberId===body.householdMemberId);
        // Two accepted sources can disagree even when the numeric id and name
        // match. Never resolve a retained Aasimar/Goliath conflict by changing
        // either the observed household or the canonical saved person.
        if(exact.length!==1||exact[0].occupantId!==body.id||exact[0].name!==body.name||exact[0].race!==body.race)
          return refuse('A resident’s saved identity and appearance disagree. Your previous save was kept.');
      }
      populationChecks.set(source.burgId,{villagers:town.villagers,ready:true});
    }
    return true;
  }
  function restore(state:GameState):boolean {
    if(!validatePopulation(state))return false;
    if(hydrated)return true;
    const entries:Array<[string,ResidentPoseReceipt]>=[];
    for(const source of sources!){
      const town=state.townSim![source.burgId];
      const saved=readResidentPhysicalState(town,source);
      if(saved.status==='incompatible'){problem=saved.reason+' Your previous save was kept.';return false;}
      if(saved.positions.some(position=>Date.parse(position.observedAt)>new Date(state.gameTime).getTime())){
        problem='Saved residents are newer than the current journey clock. Your previous save was kept.';return false;
      }
      for(const position of saved.positions){
        const key=`${source.burgId}:${position.memberId}`;
        if(!people.has(key)){problem='A saved resident is absent from the loaded roster. Your previous save was kept.';return false;}
        entries.push([key,{pose:{xM:position.xM,yM:position.yM,zM:position.zM,yawRad:position.yawRad},
          observation:{sourceIdentity:residentObservationSource(position,source),observedAt:position.observedAt},
          ...(position.streetRoute?{streetRoute:{...position.streetRoute}}:{}),
          ...(position.blocked===undefined?{}:{blocked:position.blocked}),
          ...(position.turnBlocked===undefined?{}:{turnBlocked:position.turnBlocked})}]);
      }
    }
    const compatibility:Record<number,readonly string[]>={};
    for(const source of sources!){
      const saved=state.townSim![source.burgId].residentPhysicalState;
      const old=[...new Set(saved?.sourceTransitions?.map(change=>change.previous.source.signature)??[])];
      observationSources.set(source.burgId,new Set([source.signature,...old]));
      if(old.length)compatibility[source.burgId]=Object.freeze(old);
      if(saved)checkedReceipts.set(source.burgId,saved);
    }
    compatibleRouteSources=Object.keys(compatibility).length?Object.freeze(compatibility):undefined;
    ledger.hydrate(entries);hydrated=true;return true;
  }
  function readObservation():ResidentStreetObservation|null {
    const state=readState(),at=new Date(state.gameTime).getTime();
    if(retired||!historyReady||!matches(state)||!Number.isFinite(at)||!sources||observedTowns===null||!restore(state)
      ||sources.some(source=>state.townSim?.[source.burgId]?.layoutRevision!==source.layoutRevision))return null;
    // A committed source transition stops the retiring generation immediately,
    // before React teardown. It cannot accept one more old-ground step or save
    // an old observation as if it belonged to the newly admitted building.
    for(const source of sources){
      const town=state.townSim![source.burgId],saved=town.residentPhysicalState;
      if(saved&&checkedReceipts.get(source.burgId)!==saved){
        const check=readResidentPhysicalState(town,source);
        if(check.status!=='ready'){problem='The resident ground source changed. Wait for the admitted world to load before saving.';return null;}
        checkedReceipts.set(source.burgId,saved);
      }
    }
    return {sourceIdentity:signature,observedAt:new Date(at).toISOString(),
      ...(compatibleRouteSources?{compatibleRouteSources}:{})};
  }
  const positionsFor=(source:ResidentPhysicalSource,snapshot:ReturnType<typeof ledger.snapshot>)=>
    snapshot.flatMap(([key,receipt])=>{
        const person=people.get(key);
        if(!person||person.burgId!==source.burgId)return [];
        if(!receipt.observation||!observationSources.get(source.burgId)?.has(receipt.observation.sourceIdentity))
          throw new Error('An accepted resident receipt has no matching source observation');
        return [{occupantId:person.occupantId,memberId:person.memberId,...receipt.pose,
          observedAt:receipt.observation.observedAt,
          ...(receipt.observation.sourceIdentity!==source.signature?{observedSourceSignature:receipt.observation.sourceIdentity}:{}),
          ...(receipt.streetRoute?{streetRoute:{...receipt.streetRoute}}:{}),
          ...(receipt.blocked===undefined?{}:{blocked:receipt.blocked}),
          ...(receipt.turnBlocked===undefined?{}:{turnBlocked:receipt.turnBlocked})}];
    });
  const capture:ResidentPhysicalCaptureOwner['capture']=(state)=>{
    if(!readObservation()||!matches(state)||!sources)return {kind:'blocked',message:problem};
    const snapshot=ledger.snapshot(),batches:ResidentPhysicalBatch[]=[];
    for(const source of sources){
      const positions=positionsFor(source,snapshot);
      if(positions.length)batches.push({burgId:source.burgId,source,expectedRevision:state.townSim![source.burgId].residentPhysicalState?.revision??0,
        observedAt:new Date(state.gameTime).toISOString(),positions});
    }
    const townSources=observedTowns?.filter(town=>batches.some(batch=>batch.burgId===town.burgId));
    return {kind:'ready',batches,...(townSources?.length?{townSources:structuredClone(townSources)}:{})};
  };
  const inspect=(state:GameState):ResidentSourceInspection=>{
    // Inspection cannot initiate restoration or seed any bodies. The existing
    // actor/source lifecycle must already have qualified and hydrated its feet.
    if(!hydrated||!matches(state)||!readObservation()||!sources||!ground)
      return {kind:'unavailable',reason:problem};
    const snapshot=ledger.snapshot(),towns=[];
    for(const source of sources){
      const plans=ground.townPlans?.filter(town=>town.burgId===source.burgId)??[];
      const rosters=ground.rosters.filter(roster=>roster.burgId===source.burgId);
      if(plans.length!==1||rosters.length!==1||plans[0].plan?.burgId!==source.burgId)
        return {kind:'unavailable',reason:'The mounted town plan and resident roster do not agree.'};
      // Timetable previews may be scrubbed, but never receive writable source
      // geometry or ledger entries. Each person's original date stays intact.
      towns.push({source:structuredClone(source),plan:structuredClone(plans[0].plan),
        roster:structuredClone(rosters[0]),positions:positionsFor(source,snapshot)});
    }
    return {kind:'ready',observedAt:new Date(state.gameTime).toISOString(),towns};
  };
  const readStreetAccess=(burgId:number,memberId:string)=>{
    // Reuse the admitted generation and exact saved identity. This is a
    // transient permission query, not another source admission or save repair.
    if(!ground||!readObservation()||!people.has(`${burgId}:${memberId}`))return null;
    const state=readState(),day=getGameDay(state.gameTime);
    const inputs:unknown[]=[day,...ground.rosters.flatMap(roster=>{
      const town=state.townSim?.[roster.burgId];
      return [town?.villagers,town?.buildingSources,town?.buildingEvents,town?.layoutRevision];
    })];
    // Physical saves replace the containing town object. Only actual plan,
    // household/history/day changes invalidate these read-only projections.
    if(inputs.length!==accessInputs.length||inputs.some((input,i)=>input!==accessInputs[i])){
      accessInputs=inputs;streetAccess.clear();streetVisits.clear();
    }
    const key=`${burgId}:${memberId}`;
    if(!streetAccess.has(key))streetAccess.set(key,createResidentStreetAccess(ground,burgId,memberId,(siteBurgId,plotId)=>{
      const visitKey=`${siteBurgId}:${plotId}`;
      if(streetVisits.has(visitKey))return streetVisits.get(visitKey)!;
      const town=state.townSim?.[siteBurgId];let visit:TownBuildingVisit|null=null;
      const plans=ground!.townPlans?.filter(candidate=>candidate.burgId===siteBurgId);
      if(town?.layoutRevision!==undefined&&plans?.length===1)try{
        visit=townBuildingVisit(frame.worldSeed,siteBurgId,plotId,town.buildingEvents?.[plotId],town.buildingSources?.[plotId],town.layoutRevision,
          {life:{...town,canonicalPopulation:true},day},plans[0].plan);
      }catch{/* The policy reports unavailable source; it never substitutes a different plan. */}
      // The policy separately checks the complete mounted blueprint signature
      // before using rooms from either a retained or reconstructed candidate.
      streetVisits.set(visitKey,visit);return visit;
    }));
    return streetAccess.get(key)??null;
  };
  return {ledger,readObservation,capture,inspect,readStreetAccess,worldSeed:frame.worldSeed,leaderId,readState,
    retire:()=>{retired=true;forgetResidentStreetHistory(compatibleRouteSources);},
    /** Only an archived full source may lend its original route facts. The
     * normal current-source/life guards still own every physical observation. */
    retainHistoricalSource:async(actual:GroundWorld)=>{
      const observation=readObservation();if(!observation)return false;
      const state=readState(),expected=(sources??[]).flatMap(source=>state.townSim?.[source.burgId]?.residentPhysicalState?.sourceTransitions?.map(change=>change.previous.source)??[]);
      const qualified=await qualifyResidentStreetHistory(observation,actual,expected,frame);
      if(!readObservation()||readState()!==state){forgetResidentStreetHistory(observation.compatibleRouteSources);return false;}
      return qualified;
    },
    /** Call only for the complete Stage B ground, including its props. The
     * copied hash input is built synchronously before the digest yields. */
    settle:async(actual:GroundWorld,options?:{loadHistoricalSource?:(source:ResidentPhysicalSource)=>Promise<GroundWorld>})=>{
      if(ground)throw new Error('A resident generation source may settle only once');
      ground=actual;
      try{
        if(!actual.boundsFeet||actual.artifactSeedPath!==frame.artifactSeedPath
          ||actual.boundsFeet.x!==frame.originFeet.x||actual.boundsFeet.y!==frame.originFeet.y
          ||actual.extentMetersX!==frame.extentMetersX||actual.extentMetersZ!==frame.extentMetersZ)
          throw new Error('Resident ground frame does not match the generated artifact');
        for(const roster of actual.rosters)for(const person of roster.occupants){
          if(!person.householdMemberId)continue; // Unjoined legacy markers are not canonical people.
          const key=`${roster.burgId}:${person.householdMemberId}`;
          if(people.has(key))throw new Error('The resident source repeats a household identity');
          people.set(key,{burgId:roster.burgId,occupantId:person.id,memberId:person.householdMemberId,name:person.name,homePlotId:person.homePlotId});
        }
        const burgIds=actual.rosters.map(roster=>roster.burgId);
        signature=await residentGroundSignature(actual,frame);
        if(retired)return;
        sources=burgIds.map(burgId=>{
          const layoutRevision=frame.layouts[burgId];
          if(!layoutRevision)throw new Error('The generated resident layout revision is unresolved');
          const {layouts:_layouts,...base}=frame;
          return {...base,burgId,layoutRevision,signature};
        });
        if(townInputs.length){
          const at=new Date(readState().gameTime).toISOString();
          const seen=new Set<number>();
          const observations:ObservedTownSource[]=[];
          for(const content of townInputs){
            const physical=sources.find(source=>source.burgId===content.burgId);
            if(!physical||seen.has(content.burgId))throw Error('The producer town has no unique mounted resident source');
            seen.add(content.burgId);
            observations.push(await captureObservedTownSource(content,at,{physicalSource:physical,
              normalizedSignature:await townSourceSignature(content.normalized),adaptedSignature:await townSourceSignature(content.adapted)}));
          }
          if(retired)return;
          observedTowns=observations;
        }
        const state=readState(),restored=restore(state);
        const ageHistory=sources.some(s=>state.townSim?.[s.burgId]?.residentAgePolicyRevision===1
          &&state.townSim[s.burgId].residentPhysicalState?.sourceTransitions?.some(c=>c.cause.kind==='resident-age-policy'));
        if(ageHistory){
          if(!restored)throw Error('The admitted age-policy residents cannot be restored.');
          const expected=sources.flatMap(s=>state.townSim[s.burgId].residentPhysicalState?.sourceTransitions?.map(c=>c.previous.source)??[]);
          const needed=new Set<string>();
          for(const s of sources)for(const p of Object.values(state.townSim[s.burgId].residentPhysicalState?.positions??{})){
            const observation=residentObservationSource(p,s);if(observation!==signature)needed.add(observation);
            if(p.streetRoute)try{const key=JSON.parse(p.streetRoute.sourceKey);if(Array.isArray(key)&&key[0]===1&&typeof key[1]==='string'&&key[1]!==signature)needed.add(key[1]);}catch{/* Invalid raw keys retain their ordinary route refusal. */}
          }
          problem='Resident journeys are waiting for their verified historical sources. Your previous save was kept.';
          for(const archived of needed){
            const source=expected.find(s=>s.signature===archived);
            if(!source||!options?.loadHistoricalSource)throw Error('The resident historical source loader is unavailable.');
            const original=await options.loadHistoricalSource(source);
            if(retired||!matches(readState())||!sources.every(s=>!state.townSim[s.burgId]?.residentPhysicalState
              ||!!readState().townSim[s.burgId]?.residentPhysicalState&&sameResidentPhysicalSource(readState().townSim[s.burgId].residentPhysicalState!.source,s)))
              throw Error('The resident journey changed during historical source restoration.');
            if(!await qualifyResidentStreetHistory({sourceIdentity:signature,observedAt:new Date(readState().gameTime).toISOString(),compatibleRouteSources},original,expected,frame))
              throw Error('An archived resident route source could not be reproduced.');
          }
        }
        historyReady=true;
      }catch(error){historyReady=false;forgetResidentStreetHistory(compatibleRouteSources);sources=null;problem=(error instanceof Error?error.message:'Resident source failed')+'. Your previous save was kept.';throw error;}
    },
  };
}
