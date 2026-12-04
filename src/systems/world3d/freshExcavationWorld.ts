/** Prepare a NEW world through the ordinary Region/Local/Ground builders and
 * observe its canonical material volume. This does not accept a save, migrate
 * an established household, choose an unresolved historical source or admit
 * construction. The caller must explicitly select the existing terrain recipe.
 *
 * Cached artifacts are copied before ground assembly. The returned world owns
 * its edits; an experiment must not carve the bridge cache or a live campaign.
 * Prepared-town observation also keeps the exact furnished world's foundation
 * grid instead of regenerating it. Source revisions include its actual heights,
 * material grid and snow line as well as the recipe/artifact/ordered edits.
 * Observation grants neither permission to cut nor a mounted walking receipt. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 04:06:57
 * Dependents: None (Orphan)
 * Imports: 10 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { getBridgeAtlas, getWorldforgeLocalForCell } from '../worldforge/bridge/legacySubmapBridge';
import { makeGroundWorld, type GroundWorld } from '../worldforge/bridge/groundChunkLoader';
import { sha256 } from '@noble/hashes/sha2.js';
import { groundArtifactSeedPath, groundShapesCutInto } from '../worldforge/bridge/groundRecord';
import { GROUND_METERS_PER_CELL } from '../worldforge/bridge/groundWorldAdapter';
import { requireTerrainSourceRevision, type TerrainSourceRevision } from '../worldforge/region/terrainSource';
import { bubbleCellsPerEdge, bubbleCellsY, fillBubbleFromGround, groundSource } from '../worldforge/terrain/groundVolumeFromWorld';
import { makeColumnStackSampler } from '../worldforge/terrain/groundBiomeStack';
import { SNOW_LINE_H } from '../worldforge/mountains/mountainTunables';
import { groundSurfaceYM } from './groundSurfaceYM';
import { observeCanonicalExcavatedGround, type CanonicalGroundObservationResult } from './excavatedGroundObservation';

export interface FreshExcavationWorldInput {
  worldSeed: number;
  cellId: number;
  terrainRevision: TerrainSourceRevision;
  centerPx?: readonly [number, number];
}
export interface FreshExcavationVolumeInput {
  centerXM: number; centerZM: number; extentM: number; cellM: number; heightM: number;
  maxWork?: number;
}

export function prepareFreshExcavationWorld(input: FreshExcavationWorldInput) {
  // No default here: an absent Region tag cannot distinguish recipes 1 and 2.
  const terrainRevision = requireTerrainSourceRevision(input.terrainRevision);
  if (!Number.isFinite(input.worldSeed) || !Number.isSafeInteger(input.cellId) || input.cellId < 0 ||
      input.centerPx && !input.centerPx.every(Number.isFinite)) throw Error('Invalid fresh excavation world address');
  const atlasHeight = getBridgeAtlas(input.worldSeed).pack.cells.h[input.cellId];
  if (!Number.isFinite(atlasHeight) || atlasHeight < 20) throw Error('Fresh excavation source requires the requested land cell');
  const cached = getWorldforgeLocalForCell(input.worldSeed, input.cellId, { terrainRevision, centerPx: input.centerPx });
  const local = structuredClone(cached.local), region = structuredClone(cached.region);
  if (region.terrainSourceRevision !== undefined && region.terrainSourceRevision !== terrainRevision) throw Error('Region terrain source mismatch');
  const world = makeGroundWorld(local, input.worldSeed, region, { anchorCellId: cached.anchorCellId });
  const artifactSeedPath = groundArtifactSeedPath(world);
  if (!artifactSeedPath || artifactSeedPath !== local.seedPath) throw Error('Fresh excavation ground has no matching artifact');
  return observePreparedExcavationWorld(world, terrainRevision);
}

/** Read the exact already-prepared world. The owning caller must select the
 * known terrain recipe; this does not resolve an old save's unknown provenance.
 * No clone/rebuild here: canonical observation binds this precise world object,
 * and existing conflict checks still protect every established structure. */
export function observePreparedExcavationWorld(world: GroundWorld, selectedTerrainRevision: TerrainSourceRevision) {
  const terrainRevision = requireTerrainSourceRevision(selectedTerrainRevision);
  const artifactSeedPath = groundArtifactSeedPath(world);
  if (!artifactSeedPath) throw Error('Prepared excavation ground has no matching artifact');
  const currentRevision = () => {
    const grid = world.cols * world.rows;
    if (![world.cols, world.rows, grid].every(Number.isSafeInteger) || world.cols < 2 || world.rows < 2 ||
        world.heights.length !== grid || world.biomeIds.length !== grid || !Number.isFinite(world.snowLineH ?? SNOW_LINE_H))
      throw Error('Invalid prepared excavation grid');
    // Two prepared towns can share an artifact and spell history while their
    // foundation pads differ. Hash real grid values, with row-sized text rather
    // than a whole-world JSON copy. Recompute so in-place edits become stale.
    const digest = sha256.create(), encoder = new TextEncoder();
    for (let row = 0; row < world.rows; row++) {
      const start = row * world.cols, end = start + world.cols;
      for (let i = start; i < end; i++) if (!Number.isFinite(world.heights[i]) ||
          typeof world.biomeIds[i] !== 'string' || !world.biomeIds[i]) throw Error('Invalid prepared excavation material grid');
      digest.update(encoder.encode(JSON.stringify([world.heights.slice(start, end), world.biomeIds.slice(start, end)])));
    }
    return JSON.stringify({ recipe: 'canonical-excavation-ground-v2', terrainRevision,
      artifactSeedPath: groundArtifactSeedPath(world), shapes: groundShapesCutInto(world),
      cols: world.cols, rows: world.rows, snowLineH: world.snowLineH ?? SNOW_LINE_H,
      heightMaterialDigest: Array.from(digest.digest(), byte => byte.toString(16).padStart(2, '0')).join('') });
  };
  const observeVolume = (request: FreshExcavationVolumeInput): CanonicalGroundObservationResult | { ok: false; reason: 'volume-source-refused' } => {
    const { centerXM, centerZM, extentM, cellM, heightM } = request, budget = request.maxWork ?? 2_000_000;
    if (![centerXM, centerZM, extentM, cellM, heightM].every(Number.isFinite) || extentM <= 0 || cellM <= 0 || heightM <= 0 ||
        !Number.isSafeInteger(budget) || budget < 1) return { ok: false, reason: 'invalid-input' };
    const n = bubbleCellsPerEdge(extentM, cellM), ny = bubbleCellsY(heightM, cellM), cells = n * n * ny;
    // Pay for filling + independent verification, two grid digest reads and the
    // observer's grid validation before allocating. Hashing is not free work.
    const grid = world.cols * world.rows, digestWork = grid;
    const work = cells * 2 + grid + digestWork * 2;
    if (n < 8 || !Number.isSafeInteger(work) || work > budget) return { ok: false, reason: 'budget-exceeded' };
    // Bound the actual rounded footprint before filling. The material sampler's
    // snow-slope neighbors also use this checked canonical-height callback.
    const height = (x: number, z: number) => {
      if (x < 0 || z < 0 || x > (world.cols - 1) * GROUND_METERS_PER_CELL || z > (world.rows - 1) * GROUND_METERS_PER_CELL)
        throw Error('Outside canonical ground');
      return groundSurfaceYM(world, x, z);
    };
    const half = n * cellM / 2;
    if (centerXM - half < 0 || centerZM - half < 0 || centerXM + half > (world.cols - 1) * GROUND_METERS_PER_CELL ||
        centerZM + half > (world.rows - 1) * GROUND_METERS_PER_CELL) return { ok: false, reason: 'outside-ground' };
    try {
      const stacks = makeColumnStackSampler({ cols: world.cols, rows: world.rows, heights: world.heights, biomeIds: world.biomeIds,
        snowLineH: world.snowLineH ?? SNOW_LINE_H, metersPerCell: GROUND_METERS_PER_CELL }, height);
      const fill = fillBubbleFromGround(groundSource(height), centerXM, centerZM, extentM, cellM,
        (x, z) => stacks(x, z).stack, { heightM, cellHM: cellM });
      const source = { ...fill, sourceKey: artifactSeedPath, revision: currentRevision() };
      const observed = observeCanonicalExcavatedGround(world, source, currentRevision, budget - cells - digestWork, digestWork);
      return observed.ok ? { ...observed, work: observed.work + cells + digestWork } : observed;
    } catch { return { ok: false, reason: 'volume-source-refused' }; }
  };
  return { world, terrainRevision, artifactSeedPath, currentRevision, observeVolume };
}
