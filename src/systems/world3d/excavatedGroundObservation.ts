/** Check a retained volume against the canonical ground and biome layers it
 * claims to represent. This does not refill it, replace its geology, smooth a
 * cliff or pick a source version for an old save. A rendered-LOD bubble may
 * legitimately differ; that difference must refuse canonical preparation.
 *
 * The observation is local to this process and this exact world object. It is
 * not a persisted certificate, structural admission or permission to excavate.
 * The world owner supplies its explicit current source revision. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 12:24:47
 * Dependents: systems/world3d/excavatedWorldConflicts.ts, systems/world3d/freshExcavationWorld.ts
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '../worldforge/bridge/groundChunkLoader';
import { groundArtifactSeedPath } from '../worldforge/bridge/groundRecord';
import { GROUND_METERS_PER_CELL } from '../worldforge/bridge/groundWorldAdapter';
import { makeColumnStackSampler } from '../worldforge/terrain/groundBiomeStack';
import { substanceAtDepth } from '../worldforge/terrain/materials';
import { Material } from '../worldforge/terrain/voxelVolume';
import { SNOW_LINE_H } from '../worldforge/mountains/mountainTunables';
import type { ExcavatedGroundSource } from '../worldforge/town/excavatedSettlementGround';
import { groundSurfaceYM } from './groundSurfaceYM';

type Binding = { world: GroundWorld; heights: number[]; biomes: string[]; cols: number; rows: number;
  snow: number | undefined; heightValues: number[]; biomeValues: string[]; revision: () => string; work: number;
  volume: ExcavatedGroundSource['volume']; n: number; ny: number; origin: number[]; step: number; key: string; epoch: string };
const bindings = new WeakMap<ExcavatedGroundSource, Binding>();
function revisionAt(read: () => string): string | undefined { try { return read(); } catch { return undefined; } }
export type CanonicalGroundObservationResult = { ok: true; source: ExcavatedGroundSource; work: number } |
  { ok: false; reason: 'invalid-input' | 'source-mismatch' | 'budget-exceeded' | 'outside-ground' | 'material-or-height-mismatch' };

/** Canonical height and material checks cover every volume cell. The existing
 * sampler itself requests its snow-slope neighbors; checkedHeight refuses any
 * out-of-ground request rather than accepting its normal edge clamping. */
function volumeMatches(world: GroundWorld, source: ExcavatedGroundSource): boolean {
  const checkedHeight = (x: number, z: number) => {
    if (![x, z].every(Number.isFinite) || x < 0 || z < 0 || x > (world.cols - 1) * GROUND_METERS_PER_CELL || z > (world.rows - 1) * GROUND_METERS_PER_CELL)
      throw Error('Outside canonical ground');
    return groundSurfaceYM(world, x, z);
  };
  const stacks = makeColumnStackSampler({ cols: world.cols, rows: world.rows, heights: world.heights, biomeIds: world.biomeIds,
    metersPerCell: GROUND_METERS_PER_CELL, snowLineH: world.snowLineH ?? SNOW_LINE_H }, checkedHeight);
  for (let z = 0; z < source.volume.cells; z++) for (let x = 0; x < source.volume.cells; x++) {
    const wx = source.originM[0] + x * source.cellM, wz = source.originM[2] + z * source.cellM;
    const height = checkedHeight(wx, wz), top = Math.floor((height - source.originM[1]) / source.cellM), stack = stacks(wx, wz).stack;
    // A clipped ridge or column with no open sky cannot qualify this initial
    // heightfield observation. True neighboring volumes need another strategy.
    if (!Number.isFinite(height) || top < 0 || top >= source.volume.cellsY - 1) return false;
    for (let y = 0; y < source.volume.cellsY; y++) {
      const expected = y > top ? Material.Air : substanceAtDepth(height - (source.originM[1] + y * source.cellM), stack).id;
      if (source.volume.get(x, y, z) !== expected) return false;
    }
  }
  return true;
}

export function observeCanonicalExcavatedGround(world: GroundWorld, source: ExcavatedGroundSource,
  currentRevision: () => string, maxWork = 2_000_000, revisionWork = 0): CanonicalGroundObservationResult {
  // A revision backed by a real grid digest does work as well. Retain that
  // charge in the binding so later stale-source checks cannot evade the cap.
  const grid = world.cols * world.rows, cells = source.volume.cells ** 2 * source.volume.cellsY, work = grid + cells + revisionWork;
  if (![world.cols, world.rows, source.volume.cells, source.volume.cellsY, maxWork, revisionWork].every(Number.isSafeInteger) || revisionWork < 0 ||
      world.cols < 2 || world.rows < 2 || source.volume.cells < 1 || source.volume.cellsY < 2 || maxWork < 1 ||
      ![...source.originM, source.cellM, source.cellHM, world.snowLineH ?? SNOW_LINE_H].every(Number.isFinite) || source.cellM <= 0 || source.cellM !== source.cellHM)
    return { ok: false, reason: 'invalid-input' };
  if (!Number.isSafeInteger(work) || work > maxWork) return { ok: false, reason: 'budget-exceeded' };
  if (world.heights.length !== grid || world.biomeIds.length !== grid) return { ok: false, reason: 'invalid-input' };
  for (let i = 0; i < grid; i++) if (!Number.isFinite(world.heights[i]) || typeof world.biomeIds[i] !== 'string' || !world.biomeIds[i]) return { ok: false, reason: 'invalid-input' };
  if (!source.sourceKey || !source.revision || source.sourceKey !== groundArtifactSeedPath(world) || revisionAt(currentRevision) !== source.revision)
    return { ok: false, reason: 'source-mismatch' };
  if (source.originM[0] < 0 || source.originM[2] < 0 || source.originM[0] + source.volume.cells * source.cellM > (world.cols - 1) * GROUND_METERS_PER_CELL ||
      source.originM[2] + source.volume.cells * source.cellM > (world.rows - 1) * GROUND_METERS_PER_CELL) return { ok: false, reason: 'outside-ground' };
  try { if (!volumeMatches(world, source)) return { ok: false, reason: 'material-or-height-mismatch' }; }
  catch { return { ok: false, reason: 'material-or-height-mismatch' }; }
  bindings.set(source, { world, heights: world.heights, biomes: world.biomeIds, cols: world.cols, rows: world.rows, snow: world.snowLineH,
    heightValues: Array.from(world.heights), biomeValues: Array.from(world.biomeIds), revision: currentRevision, work,
    volume: source.volume, n: source.volume.cells, ny: source.volume.cellsY, origin: [...source.originM], step: source.cellM, key: source.sourceKey, epoch: source.revision });
  return { ok: true, source, work };
}

/** Unobserved means an owner-supplied protocol fixture, not a canonical-world
 * observation. Rechecking includes in-place array edits and volume tampering;
 * matching labels or a stale receipt cannot bless another world object. */
export function checkCanonicalExcavatedGround(source: ExcavatedGroundSource, world: GroundWorld, maxWork: number):
  { state: 'unobserved' | 'current' | 'stale' | 'budget-exceeded'; work: number } {
  const b = bindings.get(source);
  if (!b) return { state: 'unobserved', work: 0 };
  if (!Number.isSafeInteger(maxWork) || maxWork < 0 || b.work > maxWork) return { state: 'budget-exceeded', work: 0 };
  if (source.volume !== b.volume || source.volume.cells !== b.n || source.volume.cellsY !== b.ny || source.cellM !== b.step || source.cellHM !== b.step ||
      source.sourceKey !== b.key || source.revision !== b.epoch || b.origin.some((v, i) => v !== source.originM[i]) ||
      world !== b.world || world.heights !== b.heights || world.biomeIds !== b.biomes || world.cols !== b.cols || world.rows !== b.rows ||
      world.snowLineH !== b.snow || groundArtifactSeedPath(world) !== source.sourceKey || revisionAt(b.revision) !== source.revision ||
      world.heights.length !== b.heightValues.length || world.biomeIds.length !== b.biomeValues.length ||
      b.heightValues.some((v, i) => v !== world.heights[i]) || b.biomeValues.some((v, i) => v !== world.biomeIds[i])) return { state: 'stale', work: b.work };
  try { return { state: volumeMatches(world, source) ? 'current' : 'stale', work: b.work }; }
  catch { return { state: 'stale', work: b.work }; }
}
