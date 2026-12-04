/**
 * Turns a defensive wall ring into wall runs interrupted only by its gates.
 * Town walls and a keep's bailey share this operation. The caller must name
 * the source policy: retained towns need the original geometry, including its
 * unwanted seam, while a newly admitted source can use the joined traversal.
 * This helper never selects a save revision or authorizes a town replacement.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 17:11:05
 * Dependents: systems/worldforge/bridge/groundChunkLoader.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export interface WallRingPoint { x: number; z: number }
export interface WallRingGate extends WallRingPoint { gapHalfM: number }
export type WallRunPolicy = 'legacy-v1' | 'closed-seam-v2';

export function wallGateRuns(
  ring: WallRingPoint[], gates: WallRingGate[], policy: WallRunPolicy,
): WallRingPoint[][] {
  // Worker/save data can reach this boundary despite TypeScript's union.
  // Unknown policies must never silently receive the corrected wall geometry.
  if (policy !== 'legacy-v1' && policy !== 'closed-seam-v2') {
    throw new Error('Unsupported wall-run source policy.');
  }
  if (ring.length < 3) return [ring];
  const gated = (p: WallRingPoint): boolean => gates.some(g =>
    (p.x - g.x) ** 2 + (p.z - g.z) ** 2 <= g.gapHalfM ** 2);

  // Retain the established gate sampling and clearance. This repair joins the
  // otherwise continuous wall; it does not narrow a gate or change its size.
  const minGapHalf = gates.reduce((m, g) => Math.min(m, g.gapHalfM), Infinity);
  const step = Math.max(0.5, minGapHalf / 4);
  const dense: WallRingPoint[] = [];
  const flags: boolean[] = [];
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const segLen = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const n = Math.max(1, Math.ceil(segLen / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const p = {x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t};
      dense.push(p);
      flags.push(gated(p));
    }
  }
  if (!flags.some(Boolean)) return [[...ring, ring[0]]];

  const count = dense.length;
  // A closed ring has no privileged starting corner. Starting immediately
  // AFTER a gate lets one run pass through that corner without interruption.
  // The old start is intentionally retained when reproducing an old source.
  const start = policy === 'legacy-v1' ? flags.findIndex(f => !f)
    : flags.findIndex((f, i) => !f && flags[(i + count - 1) % count]);
  if (start < 0) return []; // Every sampled part of this ring is a gate.
  const runs: WallRingPoint[][] = [];
  let current: WallRingPoint[] = [];
  for (let s = 0; s <= count; s++) {
    const index = (start + s) % count;
    if (s < count && !flags[index]) current.push(dense[index]);
    else {
      if (current.length >= 2) runs.push(current);
      current = [];
    }
  }
  return runs;
}
