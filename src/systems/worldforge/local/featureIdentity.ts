/** A feature keeps its original numeric variant id. Optional ownership makes
 * that id unique across shared source tiles without renumbering legacy trees,
 * saved edits or object targets. No generator opts into ownership here. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 11:43:07
 * Dependents: systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/delta/applyDeltas.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export interface FeatureIdentity {
  id: number;
  ownerKey?: string;
}

/** Old targets retain their exact spelling; owned targets use an unambiguous
 * owner/id pair, even when an owner contains punctuation or another id. */
export function featureIdentityKey(feature: FeatureIdentity): string {
  return feature.ownerKey === undefined
    ? `feature:${feature.id}`
    : `feature:${JSON.stringify([feature.ownerKey, feature.id])}`;
}
