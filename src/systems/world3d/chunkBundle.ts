/**
 * @file chunkBundle.ts
 * Assemble all per-chunk builders into a ChunkMeshBundle. Optional sub-meshes are
 * omitted (left undefined) when empty so the scene can skip rendering them.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 11:52:35
 * Dependents: systems/world3d/chunkWorkerCore.ts, systems/worldforge/bridge/groundChunkMesh.ts
 * Imports: 11 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { ChunkData, ChunkMeshBundle } from './types';
import { buildTerrainMesh } from './chunkGeometry';
import { refineNativeLakeTerrain } from '../worldforge/bridge/groundRibbonBed';
import { weldChunkEdgeHeights } from './edgeWeld';
import { buildWaterMesh } from './waterGeometry';
import { buildRoadMesh, buildRoadVergeMesh } from './roadGeometry';
import { buildWallMesh } from './wallGeometry';
import { buildDeckMesh } from './deckGeometry';
import { buildGateMesh } from './gateGeometry';
import { buildSiteMeshes } from './siteGeometry';
import { buildVegetationScatter } from './vegetationScatter';

export function buildChunkBundle(rawData: ChunkData): ChunkMeshBundle {
  // Weld border heights onto the cross-tier anchor polyline BEFORE any builder
  // reads them, so neighboring chunks of any LOD mix stay watertight (edgeWeld.ts).
  const data: ChunkData = {
    ...rawData,
    heights: weldChunkEdgeHeights(rawData.heights, rawData.resolution),
  };
  // Native polygon water and its original bed travel together. Replace the
  // coarse terrain faces before publishing the same chunk's water geometry.
  const terrain = refineNativeLakeTerrain(data, buildTerrainMesh(data));
  const water = buildWaterMesh(data);
  const roads = buildRoadMesh(data);
  const roadVerges = buildRoadVergeMesh(data);
  const walls = buildWallMesh(data);
  const decks = buildDeckMesh(data);
  const gates = buildGateMesh(data);
  const sites = buildSiteMeshes(data);
  const vegetation = buildVegetationScatter(data);

  return {
    cx: data.cx,
    cy: data.cy,
    terrain,
    water: water.positions.length > 0 ? water : undefined,
    roads: roads.positions.length > 0 ? roads : undefined,
    roadVerges: roadVerges.positions.length > 0 ? roadVerges : undefined,
    walls: walls.positions.length > 0 ? walls : undefined,
    decks: decks.positions.length > 0 ? decks : undefined,
    gates: gates.positions.length > 0 ? gates : undefined,
    sites,
    vegetation: vegetation.positions.length > 0 ? vegetation : undefined,
  };
}
