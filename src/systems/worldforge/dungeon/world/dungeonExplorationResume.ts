/** Resume accepted footing only when regenerated pages still contain the party's remembered map. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 19:34:18
 * Dependents: components/World3D/DungeonExpeditionOverlay.tsx, components/World3D/hooks/useInteriorTransition.ts, systems/worldforge/dungeon/world/dungeonLoadAdmission.ts, systems/worldforge/dungeon/world/dungeonObjectResolution.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { ActiveDungeonEntry } from './dungeonEntryRuntime';
import { CellKind } from '../types';
import { buildDungeonLevelStack } from './dungeonLevels';
import { withOpenedDungeonDoors } from './dungeonDoorActions';
import { normalizeDungeonExplorationPosition, type DungeonExplorationPosition, type DungeonExpeditionRecord } from './dungeonLifecycle';

/** Revisit and combat-return checks share the same remembered-floor rule as full reload. */
export function dungeonRememberedSourceMatches(record:DungeonExpeditionRecord,
  entry:Pick<ActiveDungeonEntry,'identity'|'plan'|'source'> & {returnContext:Pick<ActiveDungeonEntry['returnContext'],'worldSeed'>}):boolean {
  if (record.identity.dungeonId!==entry.identity.dungeonId ||
      (record.source && entry.source && record.source.signature!==entry.source.signature)) return false;
  return rememberedFloorsMatch(record,buildDungeonLevelStack(entry.identity,entry.plan,
    entry.returnContext.worldSeed,record.source ?? entry.source));
}

function rememberedFloorsMatch(record:DungeonExpeditionRecord,levels:ReturnType<typeof buildDungeonLevelStack>):boolean {
  // Footing alone cannot qualify a regenerated legacy source. Preserve every mark
  // when refusing changed passages; do not move the party or choose another plan.
  // A compatible footprint still cannot establish unseen legacy geometry or actors.
  for (const [levelId,keys] of Object.entries(record.progress.exploredCellKeysByLevel)) {
    if (keys.length===0) continue;
    const source=levels.find(level=>level.identity.levelId===levelId)?.plan;
    if (!source) return false;
    for (const key of keys) {
      if (!/^\d+,\d+$/.test(key)) return false;
      const [x,y]=key.split(',').map(Number);
      if (!Number.isSafeInteger(x)||!Number.isSafeInteger(y)||x>=source.W||y>=source.H||
          source.grid[y*source.W+x]!==CellKind.Floor) return false;
    }
  }
  return true;
}

/** Never recover into an unknown page, changed remembered geography, or another world's visit. */
export function validateDungeonExplorationPosition(
  record: DungeonExpeditionRecord | undefined, entry: ActiveDungeonEntry,
): DungeonExplorationPosition | null {
  const p = normalizeDungeonExplorationPosition(record?.progress.activeVisit);
  if (!record || record.visitPhase !== 'active' || !p ||
      record.identity.dungeonId !== entry.identity.dungeonId ||
      p.returnContext.worldSeed !== entry.returnContext.worldSeed ||
      p.returnContext.cellId !== entry.returnContext.cellId) return null;
  if (record.source && entry.source && record.source.signature!==entry.source.signature) return null;
  const levels = buildDungeonLevelStack(entry.identity, entry.plan, entry.returnContext.worldSeed,entry.source ?? record.source);
  if (!rememberedFloorsMatch(record,levels)) return null;
  const level = levels[p.depth];
  if (!level || (p.depth > 0 && !record.progress.levelVisits[level.identity.levelId])) return null;
  const plan = withOpenedDungeonDoors(level.plan, level.identity, record.progress.openedRouteIds);
  const {x,y} = p.playerCell;
  if (x < 0 || y < 0 || x >= plan.W || y >= plan.H || plan.grid[y * plan.W + x] !== CellKind.Floor ||
      plan.doors.some(d => d.cell.x === x && d.cell.y === y && d.state !== 'open')) return null;
  return p;
}
