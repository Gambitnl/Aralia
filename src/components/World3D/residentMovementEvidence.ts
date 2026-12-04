/** Copies the mounted collision bodies only when a developer requests evidence.
 * The existing resident owner supplies identity/source observations. This is a
 * captured diagnostic, not another position owner or a save/collision mutation.
 * Missing neighbors and unmeasured shapes remain explicit limitations. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 21:37:21
 * Dependents: components/World3D/DebugHUD.tsx, components/World3D/InWorldHUD.tsx, components/World3D/World3DWrapper.tsx
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import type {DoorBodies} from './doorBodyClearance';
import type {AvatarFootfall} from './groundFurnishingInteraction';
import type {ResidentSourceInspection} from '@/services/saveLoad/residentPhysicalCapture';
import type {ActorBody} from './actorPersonalSpace';

export type ResidentMovementEvidence = {kind:'unavailable';reason:string} | {
  kind:'ready';capturedAtMs:number;observedAt:string;
  towns:Array<Omit<Extract<ResidentSourceInspection,{kind:'ready'}>['towns'][number],'plan'>>;
  bodies:Array<{key:string;body:ActorBody}>;
  missingResidentBodies:string[];unmatchedBodies:string[];poseMismatches:string[];
  radiusOnlyBodies:string[];limitations:string[];
};
export type ReadResidentMovementEvidence=()=>ResidentMovementEvidence;

export function snapshotResidentMovementEvidence(
  ground:GroundWorld|null,
  reader:{ground:GroundWorld|null;read:()=>DoorBodies|null}|null,
  inspection:ResidentSourceInspection,
  footfall:{ground:GroundWorld|null;pose:AvatarFootfall;at:number}|null,
  nowMs:number,
):ResidentMovementEvidence {
  if(inspection.kind!=='ready')return inspection;
  if(!ground||reader?.ground!==ground||!footfall||footfall.ground!==ground
    ||!Number.isFinite(nowMs)||!Number.isFinite(footfall.at)||nowMs<footfall.at||nowMs-footfall.at>500)
    return {kind:'unavailable',reason:'The mounted body source or player observation is unavailable or stale.'};
  const current=reader.read(),player=current?.get('player');
  if(!current||!player||!['xM','yM','zM'].every(axis=>
    Number.isFinite(footfall.pose[axis as keyof AvatarFootfall])
    &&Math.abs(player[axis as 'xM'|'yM'|'zM']-footfall.pose[axis as 'xM'|'yM'|'zM'])<=.001))
    return {kind:'unavailable',reason:'The current player body does not match the observed feet.'};
  const bodies: Array<{key:string;body:ActorBody}>=[];
  for(const [key,body] of current){
    const f=body.footprint;
    if(![body.xM,body.yM,body.zM,body.radiusM,body.heightM,body.marginM??0].every(Number.isFinite)
      ||body.radiusM<=0||body.heightM<=0||(body.marginM??0)<0
      ||f&&(![f.minXM,f.maxXM,f.minZM,f.maxZM,f.yawRad].every(Number.isFinite)||f.minXM>=f.maxXM||f.minZM>=f.maxZM))
      return {kind:'unavailable',reason:`Invalid current collision body: ${key}`};
    bodies.push({key,body:{xM:body.xM,yM:body.yM,zM:body.zM,radiusM:body.radiusM,heightM:body.heightM,
      ...(f?{footprint:{...f}}:{}),...(body.marginM===undefined?{}:{marginM:body.marginM}),
      ...(body.yielding===undefined?{}:{yielding:body.yielding})}});
  }
  // Do not reconstruct missing people from their last saved feet. Report the
  // exact ledger/body join, including other actors in the collision map.
  // Both detailed and crowd controllers prefix the stable burg/member key.
  // Numeric occupant ids address render packets and can change independently.
  const accepted=new Map<string,Extract<ResidentSourceInspection,{kind:'ready'}>['towns'][number]['positions'][number]>(inspection.towns.flatMap(town=>town.positions.map(position=>
    [`resident:${town.source.burgId}:${position.memberId}`,position] as const)));
  const poseMismatches=[...accepted].filter(([key,p])=>{
    const b=current.get(key);return b&&Math.hypot(b.xM-p.xM,b.yM-p.yM,b.zM-p.zM)>.001;
  }).map(([key])=>key);
  return {kind:'ready',capturedAtMs:nowMs,observedAt:inspection.observedAt,
    towns:structuredClone(inspection.towns.map(({source,roster,positions})=>({source,roster,positions}))),bodies,
    missingResidentBodies:[...accepted.keys()].filter(key=>!current.has(key)),
    unmatchedBodies:[...current.keys()].filter(key=>key!=='player'&&!accepted.has(key)),poseMismatches,
    radiusOnlyBodies:bodies.filter(({body})=>!body.footprint).map(({key})=>key),
    limitations:['Captured once; not a live view or a whole-town census.',
      'Collision bodies do not prove rendered figure uniqueness, mesh appearance or schedule completion.',
      'Mounted walking surfaces and effective door states are not included.']};
}
