/**
 * Retain the dungeon actually opened by the party, independently of future atlas recipes.
 * Geometry, history, occupants and authored rewards belong to this immutable source; visits,
 * opened doors, injuries and claimed items remain in the existing expedition progress ledger.
 * Readers receive detached typed arrays so rendering or door projection cannot edit the source.
 * This module never generates a world or grants discoveries, items or encounter outcomes.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 19:34:18
 * Dependents: systems/worldforge/dungeon/world/deriveIdentity.ts, systems/worldforge/dungeon/world/dungeonEntryRuntime.ts, systems/worldforge/dungeon/world/dungeonLevels.ts, systems/worldforge/dungeon/world/dungeonLifecycle.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {fnv1a} from '../../seedPath';
import {canonicalDungeonId, type DungeonIdentity} from './dungeonIdentity';
import type {DungeonPlan} from '../types';

type StoredDungeonPlan = Omit<DungeonPlan, 'grid'|'corridor'|'bfs'|'overlay'> & {
  grid: number[]; corridor: number[]; bfs: number[]; overlay: number[];
};

export interface DungeonSource {
  version: 1;
  provenance: 'entered';
  worldSeed: number;
  identity: DungeonIdentity;
  /** Complete existing three-page source, including pages not yet discovered. */
  plans: StoredDungeonPlan[];
  signature: string;
}

// Key order is not source identity. Saves and worker/browser transports may reorder objects.
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,item])=>[key,stable(item)]),
  );
  return value;
}
function signature(value: unknown): string {
  return `dungeon-source-v1:${fnv1a(JSON.stringify(stable(value))).toString(36)}`;
}
function detached<T>(value:T):T { return JSON.parse(JSON.stringify(value)); }

/** Refuse unknown, altered or foreign retained sources instead of falling back to regeneration. */
export function validateDungeonSource(
  value: unknown, identity: DungeonIdentity, expectedWorldSeed?: number,
): DungeonSource {
  const source=value as DungeonSource | undefined;
  if (!source || source.version!==1 || source.provenance!=='entered' ||
      !Number.isSafeInteger(source.worldSeed) || source.worldSeed<0 ||
      source.identity?.dungeonId!==identity.dungeonId || source.identity.seedPath!==identity.seedPath ||
      identity.dungeonId!==canonicalDungeonId(identity.seedPath) ||
      !identity.seedPath.startsWith(`wf:${source.worldSeed>>>0}/`) ||
      (expectedWorldSeed!==undefined && source.worldSeed!==expectedWorldSeed) ||
      !Array.isArray(source.plans) || source.plans.length!==3) {
    throw Error('The retained dungeon source has an unsupported version or belongs to another journey.');
  }
  const {signature:stored,...body}=source;
  if (stored!==signature(body)) throw Error('The retained dungeon source changed. Its saved progress has not been replaced.');
  for (const plan of source.plans) {
    const size=plan.W*plan.H;
    if (!Number.isSafeInteger(plan.W)||plan.W<1||!Number.isSafeInteger(plan.H)||plan.H<1||
        !Number.isSafeInteger(size)||!Number.isFinite(plan.cellFt)||plan.cellFt<=0||
        !['grid','corridor','overlay','bfs'].every(key=>Array.isArray(plan[key as keyof StoredDungeonPlan])&&
          (plan[key as 'grid']).length===size) ||
        !['rooms','edges','doorways','secretDoorCells','corridorCells','props','spawns','traps','doors','history','rumorHooks','criticalRoomIds']
          .every(key=>Array.isArray(plan[key as keyof StoredDungeonPlan])) ||
        !plan.rooms.some(room=>room.id===plan.entranceId)||!plan.rooms.some(room=>room.id===plan.bossId)||
        !plan.grid.every(v=>Number.isInteger(v)&&v>=0&&v<=2)||
        !plan.corridor.every(v=>v===0||v===1)||
        !plan.overlay.every(v=>Number.isInteger(v)&&v>=0&&v<=255)||
        !plan.bfs.every(v=>Number.isInteger(v)&&v>=-32768&&v<=32767)) {
      throw Error('The retained dungeon source is incomplete. It has not been regenerated.');
    }
  }
  return source;
}

/** Called only for a new real entry. Legacy expeditions require separate source qualification. */
export function captureDungeonSource(identity:DungeonIdentity, worldSeed:number, plans:readonly DungeonPlan[]):DungeonSource {
  const body={version:1 as const,provenance:'entered' as const,worldSeed,identity:{...identity},
    plans:plans.map(plan=>detached({...plan,grid:Array.from(plan.grid),corridor:Array.from(plan.corridor),
      bfs:Array.from(plan.bfs),overlay:Array.from(plan.overlay)}))};
  const source={...body,signature:signature(body)};
  validateDungeonSource(source,identity,worldSeed);
  return source;
}

/** Copy during save normalization without blessing absent legacy provenance. */
export function copyDungeonSource(value:unknown, identity:DungeonIdentity):DungeonSource {
  return detached(validateDungeonSource(value,identity));
}

/** Retained plans are authoritative; a missing page or bad signature never triggers generation. */
export function readDungeonSource(source:DungeonSource, identity:DungeonIdentity, worldSeed:number|undefined, depth:number):DungeonPlan {
  validateDungeonSource(source,identity,worldSeed);
  if (!Number.isInteger(depth)||depth<0||depth>=source.plans.length) throw Error('The retained dungeon page is unavailable.');
  return unpack(source.plans[depth]);
}
function unpack(stored:StoredDungeonPlan):DungeonPlan {
  const plan=detached(stored);
  return {...plan,grid:Uint8Array.from(plan.grid),corridor:Uint8Array.from(plan.corridor),
    overlay:Uint8Array.from(plan.overlay),bfs:Int16Array.from(plan.bfs)};
}

/** One validation for a complete stack, followed by independent mutable runtime copies. */
export function readDungeonSourcePlans(source:DungeonSource, identity:DungeonIdentity, worldSeed?:number):DungeonPlan[] {
  return validateDungeonSource(source,identity,worldSeed).plans.map(unpack);
}
