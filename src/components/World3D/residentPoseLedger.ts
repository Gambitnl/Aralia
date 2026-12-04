/** Scene-local continuity for accepted resident feet. Unlike the collision
 * ledger, these receipts survive a model unmount or a camera-distance change.
 * Keys are canonical person identities, never names or bare numeric ids. The
 * generation owner controls lifetime. Route progress and reported refusals
 * travel atomically with feet across drawing models. This class does not write
 * town state or admit a saved source; the normal source/save owner must do so. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 14:11:50
 * Dependents: components/World3D/ActorPersonalSpaceContext.ts, components/World3D/World3DScene.tsx, components/World3D/World3DWrapper.tsx, components/World3D/residentWorldOwner.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { CrowdGroundPose } from './crowdGroundMotion';
import type {ResidentStreetCursor,ResidentStreetObservation} from '@/systems/worldforge/bridge/groundAgentMotion';

export interface ResidentPoseReceipt {
  pose:CrowdGroundPose;
  streetRoute?:ResidentStreetCursor;
  blocked?:boolean;
  turnBlocked?:boolean;
  observation?:Pick<ResidentStreetObservation,'sourceIdentity'|'observedAt'>;
}
export interface ResidentPoseUpdate {
  /** Omission keeps progress; null is the owner's explicit route handoff. */
  streetRoute?:ResidentStreetCursor|null;
  /** Omission keeps the last reported fact; false explicitly clears refusal. */
  blocked?:boolean;
  turnBlocked?:boolean;
}

function copyReceipt(receipt:ResidentPoseReceipt):ResidentPoseReceipt {
  return {pose:{...receipt.pose},
    ...(receipt.streetRoute?{streetRoute:{...receipt.streetRoute}}:{}),
    ...(receipt.blocked===undefined?{}:{blocked:receipt.blocked}),
    ...(receipt.turnBlocked===undefined?{}:{turnBlocked:receipt.turnBlocked}),
    // Route compatibility belongs to the current source owner, not to a body
    // receipt that could outlive that permission or share its mutable map.
    ...(receipt.observation?{observation:{sourceIdentity:receipt.observation.sourceIdentity,observedAt:receipt.observation.observedAt}}:{})};
}

export class ResidentPoseLedger {
  private readonly receipts = new Map<string, ResidentPoseReceipt>();

  constructor(private readonly readObservation?:()=>ResidentStreetObservation|null) {}

  /** Saving copies each person's last observed time. Seeing somebody else or
   * pressing Save must not make an offscreen person's receipt newer. */
  snapshot():Array<[string,ResidentPoseReceipt]> {
    return [...this.receipts].map(([key,value])=>[key,copyReceipt(value)]);
  }

  /** Restore once, before models can accept feet. Validate the entire set in
   * isolation so one bad person cannot partially replace an established town. */
  hydrate(entries:ReadonlyArray<readonly [string,ResidentPoseReceipt]>):void {
    if(this.receipts.size)throw new Error('Resident restoration requires an untouched generation');
    const restored=new ResidentPoseLedger();
    for(const [key,receipt]of entries){
      const observation=receipt.observation;
      if(restored.read(key)||!observation?.sourceIdentity||!Number.isFinite(Date.parse(observation.observedAt)))
        throw new RangeError('Resident restoration requires unique dated source receipts');
      restored.accept(key,receipt.pose,receipt);
      restored.receipts.get(key)!.observation={sourceIdentity:observation.sourceIdentity,observedAt:observation.observedAt};
    }
    for(const [key,receipt]of restored.receipts)this.receipts.set(key,receipt);
  }

  read(key: string): CrowdGroundPose | undefined {
    const receipt = this.receipts.get(key);
    return receipt ? { ...receipt.pose } : undefined;
  }

  /** One receipt prevents a model switch from pairing old feet with a newer
   * route cursor. Returned objects cannot mutate the next model's state. */
  readReceipt(key:string):ResidentPoseReceipt|undefined {
    const receipt=this.receipts.get(key);
    return receipt?copyReceipt(receipt):undefined;
  }

  /** The caller supplies physically accepted motion, never a schedule target.
   * Return copies so a model cannot mutate another representation's receipt. */
  accept(key: string, pose: CrowdGroundPose, update:ResidentPoseUpdate={}): void {
    const observation=this.readObservation?.();
    // A mounted generation with an unresolved source may keep its old feet,
    // but cannot publish a new schedule placement or undated movement.
    if(this.readObservation&&!observation)return;
    if(observation&&(!observation.sourceIdentity||!Number.isFinite(Date.parse(observation.observedAt))))
      throw new RangeError('Resident movement requires a qualified source and game clock');
    if (typeof key!=='string'||!key || ![pose.xM, pose.yM, pose.zM, pose.yawRad].every(Number.isFinite)) {
      throw new RangeError('Resident pose requires stable identity and finite accepted feet');
    }
    // Validate the whole update before changing any accepted field. Route
    // bounds/source agreement remain the physical route owner's responsibility.
    if(!update||typeof update!=='object'||Array.isArray(update)
      ||update.blocked!==undefined&&typeof update.blocked!=='boolean'
      ||update.turnBlocked!==undefined&&typeof update.turnBlocked!=='boolean'
      ||update.streetRoute!==undefined&&update.streetRoute!==null
        &&(typeof update.streetRoute.sourceKey!=='string'||!update.streetRoute.sourceKey
          ||!Number.isSafeInteger(update.streetRoute.nextWaypointIndex)||update.streetRoute.nextWaypointIndex<0))
      throw new RangeError('Resident receipt requires valid route progress and reported refusal flags');
    const previous=this.receipts.get(key);
    const streetRoute=update.streetRoute===undefined?previous?.streetRoute:update.streetRoute??undefined;
    const blocked=update.blocked??previous?.blocked,turnBlocked=update.turnBlocked??previous?.turnBlocked;
    this.receipts.set(key,copyReceipt({pose:{xM:pose.xM,yM:pose.yM,zM:pose.zM,yawRad:pose.yawRad},
      ...(streetRoute?{streetRoute}:{}),...(blocked===undefined?{}:{blocked}),
      ...(turnBlocked===undefined?{}:{turnBlocked}),
      ...(observation?{observation}:previous?.observation?{observation:previous.observation}:{})}));
  }
}
