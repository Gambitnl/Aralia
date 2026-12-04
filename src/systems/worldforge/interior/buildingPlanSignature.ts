/** The existing exact JSON building identity, isolated from save admission.
 * Geometry/material readers need this pure function without importing the
 * retained-source reader and its layout/migration dependencies. Keep the byte
 * contract unchanged: older buildingSource imports re-export this same owner. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 13:24:43
 * Dependents: systems/worldforge/interior/buildingSource.ts, systems/worldforge/interior/cellarConstruction.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BlueprintPlan } from './blueprintTypes';
import { fnv1a } from '../seedPath';

export function buildingPlanSignature(plan: BlueprintPlan): string {
  return `blueprint-v1:${fnv1a(JSON.stringify(plan)).toString(36)}`;
}
