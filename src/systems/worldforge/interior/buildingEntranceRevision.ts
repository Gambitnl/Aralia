/** Retain an explicitly reviewed wider doorway without regenerating a home.
 * Only one ground-floor exterior opening may change width. The original plan,
 * rooms, household, furniture, history and door joins remain historical facts.
 * This frozen receipt is a building delta, not permission to replace a mounted
 * world: its caller still owes current-body, source, route and save admission.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 20:40:59
 * Dependents: systems/worldforge/interior/buildingSource.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {doorClearWidthFt, EXTERIOR, type BlueprintPlan} from './blueprintTypes';
import {buildingPlanSignature, type BuildingSourcePosition} from './buildingSource';
import type {BuildingEntranceProposal} from './buildingEntrance';

export interface BuildingEntranceRevision {
  version: 1;
  recipe: 'measured-entrance-v1';
  sourceSignature: string;
  planSignature: string;
  plan: BlueprintPlan;
  entrance: BuildingEntranceProposal['entrance'];
  admittedAt: string;
  position: BuildingSourcePosition;
}

const fail = (): never => {throw new Error('The recorded entrance no longer preserves its original building and door.');};

/** Check the stored delta rather than rerun a later generator. An unchanged
 * door index alone is insufficient: a moved hinge, room boundary or chest
 * would otherwise inherit the old access or ownership under the same key.
 */
export function validateBuildingEntranceRevision(before: BlueprintPlan, revision: BuildingEntranceRevision): void {
  if (!revision || revision.version !== 1 || revision.recipe !== 'measured-entrance-v1'
    || revision.sourceSignature !== buildingPlanSignature(before)
    || !revision.plan || revision.planSignature !== buildingPlanSignature(revision.plan)
    || !Number.isFinite(Date.parse(revision.admittedAt)) || !revision.position
    || !Number.isSafeInteger(revision.position.tileX) || !Number.isSafeInteger(revision.position.tileY)
    || !['tileX', 'tileY', 'xM', 'yM', 'zM'].every(k => Number.isFinite(revision.position[k as keyof BuildingSourcePosition]))) fail();
  const entrance = revision.entrance;
  if (!entrance || entrance.level !== 0 || !Number.isSafeInteger(entrance.doorIndex) || entrance.doorIndex < 0
    || !Number.isFinite(entrance.previousWidthFt) || !Number.isFinite(entrance.widthFt)
    || entrance.widthFt <= entrance.previousWidthFt || entrance.widthFt > 5
    || entrance.widthFt * 2 !== Math.round(entrance.widthFt * 2)) fail();
  const floors = before.floors.filter(f => f.level === entrance.level);
  const door = floors.length === 1 ? floors[0].doors[entrance.doorIndex] : undefined;
  if (!door?.isEntry || door.a !== EXTERIOR || door.b === EXTERIOR || door.swingInto !== door.b
    || !floors[0].rooms.some(r => r.id === door.b) || doorClearWidthFt(door) !== entrance.previousWidthFt) fail();
  const expected = structuredClone(before);
  expected.floors.find(f => f.level === entrance.level)!.doors[entrance.doorIndex].clearWidthFt = entrance.widthFt;
  // Exact serialized equality is intentional: the existing blueprint signature
  // includes field order, and no unrelated plan field is authorized here.
  if (JSON.stringify(expected) !== JSON.stringify(revision.plan)) fail();
}

/** Copy the reviewed result so later preview edits cannot rewrite a save.
 * No source fingerprint or resident cursor is changed by constructing this.
 */
export function freezeBuildingEntranceRevision(before: BlueprintPlan, proposal: BuildingEntranceProposal,
  admittedAt: string, position: BuildingSourcePosition): BuildingEntranceRevision {
  if (proposal.status !== 'unadmitted' || proposal.recipe !== 'measured-entrance-v1'
    || proposal.sourcePlanSignature !== buildingPlanSignature(before)) fail();
  const revision: BuildingEntranceRevision = {version: 1, recipe: proposal.recipe,
    sourceSignature: proposal.sourcePlanSignature, planSignature: proposal.planSignature,
    plan: structuredClone(proposal.plan), entrance: {...proposal.entrance}, admittedAt, position: {...position}};
  validateBuildingEntranceRevision(before, revision);
  return revision;
}
