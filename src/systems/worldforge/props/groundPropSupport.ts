/**
 * Tests a proposed prop pose against the terrain using its actual captured
 * triangle underside. The existing placement gate still owns nominal seating;
 * this additional check prevents a passing class box from hiding a floating or
 * buried rendered model. It reuses the town's authored contact tolerances.
 * Nothing here changes the scene, terrain, source receipt, body or save.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 02/11/2026, 21:55:43
 * Dependents: components/World3D/groundPropSupport.ts, systems/worldforge/props/exteriorPropRevision.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

// Moved from components/World3D/groundPropSupport.ts on 2026-11-02 (GG-587): systems/ code
// may not import components/ (lint rule C11). The old path re-exports it.

import { propSourceId, type PropInstance } from '@/systems/worldforge/props/propSchema';
import { applyMatrixToPoint, type Vec3 } from './generators/plainGeometry';
import type { SurfaceProbe } from '@/systems/worldforge/terrain/surfaceProbe';
import { FEET_PER_METER } from '@/systems/worldforge/terrain/surfaceProbe';
import { TOWN_THRESHOLDS } from '@/systems/worldforge/placement/thresholds';
import { FOOTPRINT_GRID } from '@/systems/worldforge/placement/placedObject';
import { renderedPropPose } from './groundPropPose';
import type { RenderedGroundPropShape } from './groundPropGeometry';

export interface RenderedPropSupport {
  passed: boolean;
  issues: string[];
  samples: number;
  contactRatio: number;
  penetrationFt: number;
  supportSlopeVarianceRad2: number;
}

/** Vertical intersection with a triangle; lowest hit is the real lower hull. */
function hullY(x: number, z: number, a: Vec3, b: Vec3, c: Vec3): number | undefined {
  const denominator = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
  if (Math.abs(denominator) < 1e-12) return undefined;
  const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / denominator;
  const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / denominator;
  const w = 1 - u - v;
  return u >= -1e-8 && v >= -1e-8 && w >= -1e-8 ? u * a[1] + v * b[1] + w * c[1] : undefined;
}

export function verifyRenderedPropSupport(prop: PropInstance, shape: RenderedGroundPropShape,
  probe: SurfaceProbe): RenderedPropSupport {
  const refuse = (issue: string): RenderedPropSupport => ({ passed: false, issues: [issue], samples: 0,
    contactRatio: 0, penetrationFt: 0, supportSlopeVarianceRad2: 0 });
  const fit = prop.surface;
  if (shape.sourceId !== propSourceId(prop) || shape.defId !== prop.defId) return refuse('shape-source-mismatch');
  if (shape.variation.scale !== prop.variation.scale || shape.variation.variant !== prop.variation.variant)
    return refuse('shape-appearance-mismatch');
  if (!fit || ![fit.groundYM, fit.sinkM, fit.tiltRad, ...fit.tiltAxis, prop.xM, prop.zM, prop.rotationRad].every(Number.isFinite))
    return refuse('unseated-prop');
  if (!shape.triangles.length || shape.triangles.some(t => t.length !== 3 || t.some(p => p.length !== 3 || !p.every(Number.isFinite))))
    return refuse('invalid-prop-shape');
  const pose = renderedPropPose(prop, fit.groundYM - fit.sinkM);
  const triangles = shape.triangles.map(t => t.map(p => applyMatrixToPoint(pose, p)));
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const triangle of triangles) for (const point of triangle) {
    minX = Math.min(minX, point[0]); maxX = Math.max(maxX, point[0]);
    minZ = Math.min(minZ, point[2]); maxZ = Math.max(maxZ, point[2]);
  }
  if (maxX - minX < 1e-8 || maxZ - minZ < 1e-8) return refuse('degenerate-prop-footprint');
  const gaps: number[] = [], slopes: number[] = [];
  for (let ix = 0; ix < FOOTPRINT_GRID; ix++) for (let iz = 0; iz < FOOTPRINT_GRID; iz++) {
    const x = minX + (maxX - minX) * ix / (FOOTPRINT_GRID - 1);
    const z = minZ + (maxZ - minZ) * iz / (FOOTPRINT_GRID - 1);
    let lower = Infinity;
    for (const t of triangles) {
      const y = hullY(x, z, t[0], t[1], t[2]); if (y !== undefined) lower = Math.min(lower, y);
    }
    // Holes between legs/logs are empty air, not an invented flat-bottom box.
    if (!Number.isFinite(lower)) continue;
    const ground = probe.sampleAt(x * FEET_PER_METER, z * FEET_PER_METER);
    if (![ground.elevationFt, ground.slopeRad].every(Number.isFinite)) return refuse('unknown-ground');
    gaps.push(lower * FEET_PER_METER - ground.elevationFt); slopes.push(ground.slopeRad);
  }
  if (gaps.length < 3) return refuse('insufficient-hull-contact-samples');
  const t = TOWN_THRESHOLDS;
  const contactRatio = gaps.filter(gap => Math.abs(gap) <= t.contactToleranceFt).length / gaps.length;
  let penetrationFt = Math.max(0, ...gaps.map(gap => -gap));
  // A narrow buried tip can fall between the regular contact samples. Check
  // every actual vertex too; this strengthens penetration without widening
  // the existing tolerance or pretending an empty gap is a solid base.
  for (const triangle of triangles) for (const point of triangle) {
    const ground = probe.sampleAt(point[0] * FEET_PER_METER, point[2] * FEET_PER_METER);
    if (!Number.isFinite(ground.elevationFt)) return refuse('unknown-ground');
    penetrationFt = Math.max(penetrationFt, ground.elevationFt - point[1] * FEET_PER_METER);
  }
  const mean = slopes.reduce((a, b) => a + b, 0) / slopes.length;
  const variance = slopes.reduce((sum, slope) => sum + (slope - mean) ** 2, 0) / slopes.length;
  const issues: string[] = [];
  if (contactRatio < t.minContactRatio) issues.push('rendered-floater');
  if (penetrationFt > t.maxPenetrationFt) issues.push('rendered-sunken');
  if (variance > t.maxSupportSlopeVarianceRad2) issues.push('rendered-unstable-support');
  return { passed: !issues.length, issues, samples: gaps.length, contactRatio, penetrationFt, supportSlopeVarianceRad2: variance };
}
