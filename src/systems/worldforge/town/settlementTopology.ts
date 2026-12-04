/**
 * Spaces and connections shared by proposed settlements that cannot be described
 * as street-facing surface lots. Horizontal coordinates follow Worldforge's
 * x/y feet convention; elevation is separate so stacked places retain identity.
 *
 * The first caller is excavatedSettlement.ts. These are generation proposals,
 * not a navigation mesh, permission grant, geology certificate or save schema.
 * Existing TownPlan and retained building readers are deliberately unchanged.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 06/11/2026, 13:40:17
 * Dependents: systems/worldforge/town/excavatedSettlement.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BoundsFt, Feet } from '../units';

export interface SettlementSpace {
  id: string;
  kind: 'chamber' | 'passage' | 'platform';
  bounds: BoundsFt;
  floorElevationFt: Feet;
  clearHeightFt: Feet;
}

export interface SettlementConnection {
  id: string;
  from: string;
  to: string;
  /** A proposed opening, not an implemented door or access permission. */
  opening: { x: Feet; y: Feet; elevationFt: Feet; widthFt: Feet; heightFt: Feet };
  traversal: 'walk' | 'climb' | 'fly';
}

/**
 * Check only proposed graph reachability for the named movement modes. This
 * must never replace body collision, door permission or terrain validation.
 * In particular, sharing horizontal coordinates does not connect two floors.
 */
export function reachableSettlementSpaces(
  spaces: readonly SettlementSpace[],
  connections: readonly SettlementConnection[],
  start: string,
  modes: readonly SettlementConnection['traversal'][],
): Set<string> {
  const ids = new Set(spaces.map(space => space.id));
  if (ids.size !== spaces.length) throw new Error('Settlement space IDs must be unique.');
  if (!ids.has(start)) throw new Error('Settlement entrance does not name a space.');
  const links = new Map<string, string[]>();
  for (const edge of connections) {
    if (!ids.has(edge.from) || !ids.has(edge.to)) {
      throw new Error('Settlement connection names an unknown space.');
    }
    if (!modes.includes(edge.traversal)) continue;
    links.set(edge.from, [...(links.get(edge.from) ?? []), edge.to]);
    links.set(edge.to, [...(links.get(edge.to) ?? []), edge.from]);
  }
  const reached = new Set([start]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (const next of links.get(queue[i]) ?? []) {
      if (!reached.has(next)) { reached.add(next); queue.push(next); }
    }
  }
  return reached;
}
