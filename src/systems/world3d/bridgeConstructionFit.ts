/** Fit proposed bridge ends to occupied land without moving a home. This is a
 * bounded construction search over the existing approach builder. A caller must
 * check real connections with its body, support, water and access policy before
 * any candidate can be selected. Selection is not source or save admission.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 07:09:35
 * Dependents: components/World3D/World3DDemo.tsx, systems/world3d/bridgePublicConnections.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { bridgeApproachFootprint, bridgeApproachConstructionFootprints, proposeBridgeApproachProfile, type BridgeApproachProfile } from './bridgeApproachProfile';
import { footprintDistance, validFootprint } from '../worldforge/props/propFootprint';

type Point = {x: number; z: number};
export interface BridgeConstructionCandidate {
  cornersM: Point[];
  profile: BridgeApproachProfile;
  /** Retraction along the original span, never a translation of the world. */
  retreatM: [number, number];
  footprint: Point[];
}
export interface BridgeConstructionFitInput extends ParametersInput {
  occupied: readonly {id: string; cornersM: readonly Point[]}[];
  clearanceM: number;
  /** The same validator must check every alternative, including the original.
   * It grants no permission to ignore collision or enter a private building. */
  connectionsFit(candidate: BridgeConstructionCandidate): boolean;
  maxRetreatM?: number;
  retreatStepM?: number;
}
type ParametersInput = Parameters<typeof proposeBridgeApproachProfile>[0];
export interface BridgeConstructionRefusals { span: number; bank: number; occupied: number; connection: number }
export type BridgeConstructionFitResult = {ok: true; candidate: BridgeConstructionCandidate; attempted: number; refusals: BridgeConstructionRefusals}
  | {ok: false; reason: 'invalid-query' | 'no-clear-connected-site'; attempted: number; refusals: BridgeConstructionRefusals};

/** Shared explicit design operation for fitting and unadmitted visual review.
 * It returns new corners only; it never edits an established source deck. */
export function retractBridgeConstructionCorners(c:readonly Point[],retreatM:readonly [number,number]):Point[]|undefined {
  if(c.length!==4||!c.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.z))
    ||!retreatM.every(n=>Number.isFinite(n)&&n>=0))return undefined;
  const length=(a:Point,b:Point)=>Math.hypot(b.x-a.x,b.z-a.z);
  const along01=length(c[0],c[1])>=length(c[1],c[2]);
  const a=along01?[c[0],c[1]]:[c[1],c[2]],b=along01?[c[3],c[2]]:[c[0],c[3]];
  const span=length(a[0],a[1]),width=length(a[0],b[0]);
  if(span<1||width<1||(retreatM[0]+retreatM[1]>0&&span-retreatM[0]-retreatM[1]<width+1e-6))return undefined;
  const dx=(a[1].x-a[0].x)/span,dz=(a[1].z-a[0].z)/span;
  return c.map((p,i)=>{const near=along01?(i===0||i===3):(i===0||i===1),shift=near?retreatM[0]:-retreatM[1];
    return {x:p.x+dx*shift,z:p.z+dz*shift};});
}

/** Prefer the smallest total change, then the most balanced pair of ends.
 * The original width and span axis stay fixed. A short wide slab cannot flip
 * its arch sideways through the legacy longest-edge convention. Failures are
 * retained as counts; refusal never replaces the caller's established deck. */
export function fitBridgeConstruction(input: BridgeConstructionFitInput): BridgeConstructionFitResult {
  const refusals: BridgeConstructionRefusals = {span:0,bank:0,occupied:0,connection:0};
  const invalid = (): BridgeConstructionFitResult => ({ok:false,reason:'invalid-query',attempted:0,refusals});
  const c=input.cornersM, max=input.maxRetreatM ?? 4, step=input.retreatStepM ?? .5;
  if(c.length!==4 || !c.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.z))
    || !Number.isFinite(max)||max<0||!Number.isFinite(step)||step<=0
    || !Number.isFinite(input.clearanceM)||input.clearanceM<0||typeof input.connectionsFit!=='function'
    || !input.occupied.every(p=>!!p.id&&validFootprint(p.cornersM))) return invalid();
  const n=Math.floor(max/step);
  // Explicitly bounded work; no silent widening or progressively finer retry.
  if(!Number.isSafeInteger(n)||(n+1)*(n+1)>256) return invalid();
  const length=(a:Point,b:Point)=>Math.hypot(b.x-a.x,b.z-a.z);
  const along01=length(c[0],c[1])>=length(c[1],c[2]);
  const a=along01?[c[0],c[1]]:[c[1],c[2]],b=along01?[c[3],c[2]]:[c[0],c[3]];
  const span=length(a[0],a[1]),width=length(a[0],b[0]);
  if(span<1||width<1) return invalid();
  const pairs: [number,number][]=[];
  for(let near=0;near<=n;near++)for(let far=0;far<=n;far++)pairs.push([near*step,far*step]);
  pairs.sort((p,q)=>(p[0]+p[1])-(q[0]+q[1])||Math.abs(p[0]-p[1])-Math.abs(q[0]-q[1])||p[0]-q[0]);
  let attempted=0;
  for(const retreatM of pairs){
    attempted++;
    if(span-retreatM[0]-retreatM[1]<width+1e-6 && (retreatM[0]>0||retreatM[1]>0)){refusals.span++;continue;}
    const cornersM=retractBridgeConstructionCorners(c,retreatM)!;
    const proposal=proposeBridgeApproachProfile({...input,cornersM});
    if(!proposal.ok){refusals.bank++;continue;}
    const footprint=bridgeApproachFootprint(proposal.profile);
    const occupiedParts=bridgeApproachConstructionFootprints(proposal.profile);
    if(input.occupied.some(p=>occupiedParts.some(part=>footprintDistance(part,p.cornersM)<input.clearanceM+1e-9))){refusals.occupied++;continue;}
    const candidate: BridgeConstructionCandidate={cornersM,profile:proposal.profile,retreatM,footprint};
    if(!input.connectionsFit(candidate)){refusals.connection++;continue;}
    return {ok:true,candidate,attempted,refusals};
  }
  return {ok:false,reason:'no-clear-connected-site',attempted,refusals};
}
