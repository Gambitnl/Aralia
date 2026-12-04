/** Read a proposed excavation against the world it would edit. Underground
 * cuts meet the existing structural collision owner, including basement slabs
 * and bridge piers. Surface openings additionally preserve roads, door
 * approaches, private building footprints and actual prop footprints.
 *
 * This observes a detached candidate. It neither clears land nor moves goods
 * or people. A passing edit survey is not structural support, construction,
 * ownership, inhabited-space or save admission. Call again after a source edit;
 * do not persist this result as authority for another world revision. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 14:43:15
 * Dependents: systems/world3d/excavatedHomeSites.ts, systems/world3d/freshCellarGround.ts
 * Imports: 14 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from '../worldforge/bridge/groundChunkLoader';
import type { ExcavatedGroundSource } from '../worldforge/town/excavatedSettlementGround';
import type { ExcavatedCavityGeometry } from '../worldforge/town/excavateSettlementVolume';
import { Material, type VoxelVolume } from '../worldforge/terrain/voxelVolume';
import type { CellarFoundationCandidate } from './cellarFoundationMaterials';
import type { LinedCellarCandidate } from './linedCellarVolume';
import { exteriorRouteExclusions } from '../worldforge/props/exteriorPropRevision';
import { freshPropFootprint } from '../worldforge/props/prospectivePropPlacement';
import { createPropGeometriesV1, disposePropGeometriesV1 } from '../worldforge/props/generators/propRenderRecipeV1';
import { propSourceId } from '../worldforge/props/propSchema';
import { footprintDistance, footprintRouteDistance, validFootprint, type FootprintPoint } from '../worldforge/props/propFootprint';
import { createGroundStructuralSurvey, type GroundWalkSurfaces } from './groundBuildingMotion';
import { WORLD3D_CONFIG } from './config';
import { checkCanonicalExcavatedGround } from './excavatedGroundObservation';

export interface ExcavatedWorldEditInput {
  original: ExcavatedGroundSource;
  candidate: ExcavatedCavityGeometry;
  /** These must come from the same retained world owner, not a nearby world
   * with matching dimensions. The owner supplies its current revision twice
   * deliberately, so stale prepared edits cannot silently acquire new context. */
  world: { ground: GroundWorld; sourceKey: string; revision: string; surfaces: GroundWalkSurfaces };
  maxWork?: number;
}
export type ExcavatedWorldEditResult =
  | { ok: true; candidateKey: string; sourceKey: string; revision: string; groundBinding: 'canonical-ground' | 'owner-contract'; removedCells: number; openedColumns: number }
  | { ok: false; reason: 'source-mismatch' | 'invalid-input' | 'budget-exceeded' | 'not-removal-only' | 'not-construction-addition' | 'unmounted-geometry' | 'structural-contact' | 'surface-reservation'; sourceId?: string };

export type CellarConstructionWorldResult =
  | { ok: true; candidateKey: string; sourceKey: string; revision: string; removedCells: number; addedCells: number; groundBinding: 'canonical-ground' | 'owner-contract' }
  | { ok: false; stage: 'removal' | 'addition'; failure: Extract<ExcavatedWorldEditResult, { ok: false }> };

/** Survey the removal first, then only mineral additions into that checked
 * void. Both phases keep the existing per-phase work cap and inspect the same
 * original world. This is geometric conflict proof, never a land/access grant
 * or permission to insert a building into an accepted campaign. */
export function surveyCellarConstructionWorldEdits(input: Omit<ExcavatedWorldEditInput, 'candidate'> & {
  excavation: LinedCellarCandidate; candidate: CellarFoundationCandidate;
}): CellarConstructionWorldResult {
  const removal = surveyExcavatedWorldEdits({ ...input, candidate: input.excavation });
  if (!removal.ok) return { ok: false, stage: 'removal', failure: removal };
  const { candidate, excavation } = input;
  if (candidate.constructionKey !== excavation.constructionKey || candidate.buildingId !== excavation.buildingId ||
      candidate.blueprintSignature !== excavation.blueprintSignature || !Number.isFinite(candidate.constructionMaterials.floorTopM))
    return { ok: false, stage: 'addition', failure: { ok: false, reason: 'source-mismatch' } };
  const addition = surveyWorldVoxelChanges(input, { volume: excavation.volume, floorTopM: candidate.constructionMaterials.floorTopM });
  if (!addition.ok) return { ok: false, stage: 'addition', failure: addition };
  return { ok: true, candidateKey: addition.candidateKey, sourceKey: addition.sourceKey, revision: addition.revision,
    groundBinding: addition.groundBinding, removedCells: removal.removedCells, addedCells: addition.removedCells };
}

/** Every cell is inspected within a finite work allowance. No sparse sampling
 * can certify an unvisited cut. Above a retained roof, an unchanged surface
 * does not become an opening merely because a chamber shares its X/Z. */
export function surveyExcavatedWorldEdits(input: ExcavatedWorldEditInput): ExcavatedWorldEditResult {
  return surveyWorldVoxelChanges(input);
}

/** Shared structure, chunk-readiness and surface-reservation checks. The
 * ordinary public excavation entry never receives the addition policy. */
function surveyWorldVoxelChanges(input: ExcavatedWorldEditInput, additionsFrom?: { volume: VoxelVolume; floorTopM: number }): ExcavatedWorldEditResult {
  const { original, candidate, world } = input, ground = world.ground;
  const n = original.volume.cells, ny = original.volume.cellsY, step = original.cellM;
  let remaining = input.maxWork ?? 2_000_000;
  if (![n, ny, remaining].every(Number.isSafeInteger) || n < 1 || ny < 1 || remaining < 1 ||
      ![...original.originM, step, original.cellHM].every(Number.isFinite) || step <= 0 || original.cellHM !== step ||
      !world.surfaces?.supportReadyAt) return { ok: false, reason: 'invalid-input' };
  if (!original.sourceKey || !original.revision || original.sourceKey !== candidate.sourceKey || original.revision !== candidate.sourceRevision ||
      world.sourceKey !== original.sourceKey || world.revision !== original.revision || candidate.volume === original.volume ||
      n !== candidate.volume.cells || ny !== candidate.volume.cellsY || step !== candidate.cellM ||
      original.originM.some((v, i) => v !== candidate.originM[i])) return { ok: false, reason: 'source-mismatch' };
  let identity: { source?: string[]; origin?: number[]; step?: number };
  try { identity = JSON.parse(candidate.candidateKey); } catch { return { ok: false, reason: 'invalid-input' }; }
  if (!identity || identity.source?.[0] !== original.sourceKey || identity.source?.[1] !== original.revision || identity.step !== step ||
      JSON.stringify(identity.origin) !== JSON.stringify(original.originM)) return { ok: false, reason: 'source-mismatch' };
  const cells = n * n * ny;
  // Budget before touching the volume or expanding a source-owned collection.
  if (!Number.isSafeInteger(cells) || cells > remaining) return { ok: false, reason: 'budget-exceeded' };
  remaining -= cells;
  const observation = checkCanonicalExcavatedGround(original, ground, remaining);
  if (observation.state === 'stale') return { ok: false, reason: 'source-mismatch' };
  if (observation.state === 'budget-exceeded') return { ok: false, reason: 'budget-exceeded' };
  remaining -= observation.work;
  const changed: Array<[number, number, number]> = [], openings: FootprintPoint[][] = [];
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    let oldTop = -1, newTop = -1;
    for (let y = 0; y < ny; y++) {
      const before = (additionsFrom?.volume ?? original.volume).get(x, y, z), after = candidate.volume.get(x, y, z);
      if (before !== Material.Air) oldTop = y;
      if (after !== Material.Air) newTop = y;
      if (before === after) continue;
      if (additionsFrom) {
        if (before !== Material.Air || ![Material.StoneMasonry, Material.BrickMasonry, Material.PackedGravel].includes(after) ||
            original.originM[1] + (y + 1) * step > additionsFrom.floorTopM + 1e-7)
          return { ok: false, reason: 'not-construction-addition' };
      } else if (before === Material.Air || after !== Material.Air) return { ok: false, reason: 'not-removal-only' };
      changed.push([x, y, z]);
    }
    if (oldTop !== newTop) {
      const px = original.originM[0] + x * step, pz = original.originM[2] + z * step;
      openings.push([{ x: px, z: pz }, { x: px + step, z: pz }, { x: px + step, z: pz + step }, { x: px, z: pz + step }]);
    }
  }
  // This is an upper bound on existing SAT visits, not a timer which can leave
  // half the world checked. Render-only dressing keeps its established rules.
  if (ground.buildings.length + ground.props.length > remaining) return { ok: false, reason: 'budget-exceeded' };
  const chunkSize = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  const coverageQueries = (Math.ceil(step / chunkSize) + 1) ** 2 + 5;
  const structuralWork = changed.length * (coverageQueries + 1);
  if (!Number.isSafeInteger(structuralWork) || structuralWork > remaining) return { ok: false, reason: 'budget-exceeded' };
  remaining -= structuralWork;
  const structural = createGroundStructuralSurvey(ground, remaining);
  if (!structural.ok) return { ok: false, reason: structural.reason === 'budget-exceeded' ? 'budget-exceeded' : 'structural-contact' };
  remaining -= structural.work;
  const footprint = { minXM: -step / 2, maxXM: step / 2, minZM: -step / 2, maxZM: step / 2, yawRad: 0 };
  for (const [x, y, z] of changed) {
    const p = { xM: original.originM[0] + (x + .5) * step, yM: original.originM[1] + y * step, zM: original.originM[2] + (z + .5) * step };
    // Point readiness belongs to full canonical chunks. Visit every chunk
    // intersecting the cell, not only its center/corners: a large voxel can
    // otherwise bridge an unmounted interior chunk. Custom providers must keep
    // this same full-chunk contract; a handful of point probes is no certificate.
    const minX = p.xM - step / 2, maxX = p.xM + step / 2, minZ = p.zM - step / 2, maxZ = p.zM + step / 2;
    for (let cz = Math.floor(minZ / chunkSize); cz <= Math.floor(maxZ / chunkSize); cz++)
      for (let cx = Math.floor(minX / chunkSize); cx <= Math.floor(maxX / chunkSize); cx++) {
        const x = (Math.max(minX, cx * chunkSize) + Math.min(maxX, (cx + 1) * chunkSize)) / 2;
        const z = (Math.max(minZ, cz * chunkSize) + Math.min(maxZ, (cz + 1) * chunkSize)) / 2;
        if (!world.surfaces.supportReadyAt!(x, z)) return { ok: false, reason: 'unmounted-geometry' };
      }
    for (const [dx, dz] of [[0, 0], [-.5, -.5], [-.5, .5], [.5, -.5], [.5, .5]]) {
      if (!world.surfaces.supportReadyAt!(p.xM + dx * step, p.zM + dz * step)) return { ok: false, reason: 'unmounted-geometry' };
    }
    const body = structural.check(p, step, footprint, remaining);
    if (body.budgetExceeded) return { ok: false, reason: 'budget-exceeded' };
    remaining -= body.work;
    if (!body.clear || world.surfaces.intersectsBody(p, step / 2, step))
      return { ok: false, reason: 'structural-contact' };
  }
  // The existing property/route owners supply the geometry. Discovery radii
  // are not building sizes, so unmeasured feature/site anchors reserve only an
  // opening containing that anchor; their full structural survey remains open.
  const rawCount = ground.buildings.length + ground.props.length + ground.roads.length + (ground.walls?.length ?? 0) + (ground.retainingWalls?.length ?? 0) +
    (ground.features?.length ?? 0) + (ground.hiddenSites?.length ?? 0) + (ground.dungeonEntrances?.length ?? 0);
  if (rawCount > remaining) return { ok: false, reason: 'budget-exceeded' };
  // Count original vertices before the route adapter copies any of them.
  const rawVertices = ground.roads.reduce((s, r) => s + r.points.length, 0) + ground.buildings.reduce((s, b) => s + b.cornersM.length, 0) +
    (ground.walls ?? []).reduce((s, r) => s + r.points.length, 0) + (ground.retainingWalls ?? []).reduce((s, r) => s + r.points.length, 0);
  if (!Number.isSafeInteger(rawVertices) || rawVertices > remaining) return { ok: false, reason: 'budget-exceeded' };
  remaining -= rawVertices;
  const routes = exteriorRouteExclusions(ground), polygons: Array<{ id: string; points: FootprintPoint[] }> = [];
  for (const [kind, rows] of [['wall', ground.walls], ['retaining-wall', ground.retainingWalls]] as const)
    rows?.forEach((r, i) => routes.push({ id: `${kind}:${i}`, kind: 'route', points: r.points, clearanceM: r.widthM / 2 }));
  const sourceCount = rawVertices * 4 + ground.buildings.length + ground.props.length * 128 + routes.reduce((s, r) => s + r.points.length, 0) +
    10 * ((ground.features?.length ?? 0) + (ground.hiddenSites?.length ?? 0) + (ground.dungeonEntrances?.length ?? 0));
  if (sourceCount > remaining) return { ok: false, reason: 'budget-exceeded' };
  remaining -= sourceCount;
  if (openings.length) {
    for (const b of ground.buildings) {
      if (!validFootprint(b.cornersM)) return { ok: false, reason: 'invalid-input', sourceId: b.id };
      polygons.push({ id: b.id, points: b.cornersM });
    }
    const library = createPropGeometriesV1();
    try {
      for (const prop of ground.props) {
        const points = freshPropFootprint(prop, library), id = propSourceId(prop);
        if (points.length > 128) return { ok: false, reason: 'budget-exceeded', sourceId: id };
        if (!validFootprint(points)) return { ok: false, reason: 'invalid-input', sourceId: id };
        polygons.push({ id, points });
      }
    } finally { disposePropGeometriesV1(library); }
    for (const route of routes) {
      if (!Number.isFinite(route.clearanceM) || route.clearanceM < 0 || route.points.some(p => ![p.x, p.z].every(Number.isFinite)))
        return { ok: false, reason: 'invalid-input', sourceId: route.id };
    }
    const anchors = [...(ground.features ?? []), ...(ground.hiddenSites ?? []), ...(ground.dungeonEntrances ?? [])];
    const anchorColumns = new Map<string, typeof anchors>();
    for (const source of anchors) {
      if (!Number.isFinite(source.xM) || !Number.isFinite(source.zM)) return { ok: false, reason: 'invalid-input', sourceId: String(source.id) };
      const x=Math.floor((source.xM-original.originM[0])/step),z=Math.floor((source.zM-original.originM[2])/step);
      // Neighbor bins conservatively retain shared-edge anchors even with
      // floating-point division. The original inclusive rectangle test below
      // remains the verdict; this index never enlarges or drops an anchor.
      for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++){
        const key=(x+dx)+':'+(z+dz),list=anchorColumns.get(key);
        if(list)list.push(source);else anchorColumns.set(key,[source]);
      }
    }
    const boundedPolygons = polygons.map(p => ({ ...p, minX: Math.min(...p.points.map(q => q.x)), maxX: Math.max(...p.points.map(q => q.x)),
      minZ: Math.min(...p.points.map(q => q.z)), maxZ: Math.max(...p.points.map(q => q.z)) }));
    for (const opening of openings) {
      // Broad bounds only reject provably disjoint reservations. Every near
      // polygon/segment still uses the same exact footprint-distance owner.
      const touches = (minX:number,maxX:number,minZ:number,maxZ:number) =>
        opening[2].x >= minX - 1e-8 && opening[0].x <= maxX + 1e-8 && opening[2].z >= minZ - 1e-8 && opening[0].z <= maxZ + 1e-8;
      for (const polygon of boundedPolygons) {
        if (--remaining < 0) return { ok: false, reason: 'budget-exceeded' };
        if (!touches(polygon.minX,polygon.maxX,polygon.minZ,polygon.maxZ)) continue;
        const work = opening.length * polygon.points.length;
        if (work > remaining) return { ok: false, reason: 'budget-exceeded' }; remaining -= work;
        if (footprintDistance(opening, polygon.points) <= 1e-8)
          return { ok: false, reason: 'surface-reservation', sourceId: polygon.id };
      }
      for (const route of routes) for (let i = 1; i < route.points.length; i++) {
        if (--remaining < 0) return { ok: false, reason: 'budget-exceeded' };
        const a=route.points[i-1],b=route.points[i],r=route.clearanceM;
        if (!touches(Math.min(a.x,b.x)-r,Math.max(a.x,b.x)+r,Math.min(a.z,b.z)-r,Math.max(a.z,b.z)+r)) continue;
        const work=opening.length*2;
        if(work>remaining)return {ok:false,reason:'budget-exceeded'};remaining-=work;
        if (footprintRouteDistance(opening, a, b) <= r)
          return { ok: false, reason: 'surface-reservation', sourceId: route.id };
      }
      const column=Math.round((opening[0].x-original.originM[0])/step)+':'+Math.round((opening[0].z-original.originM[2])/step);
      for (const source of anchorColumns.get(column) ?? []) {
        if (--remaining < 0) return { ok: false, reason: 'budget-exceeded' };
        if (source.xM >= opening[0].x && source.xM <= opening[2].x && source.zM >= opening[0].z && source.zM <= opening[2].z)
          return { ok: false, reason: 'surface-reservation', sourceId: String(source.id) };
      }
    }
  }
  return { ok: true, candidateKey: candidate.candidateKey, sourceKey: original.sourceKey, revision: original.revision,
    groundBinding: observation.state === 'current' ? 'canonical-ground' : 'owner-contract',
    removedCells: changed.length, openedColumns: openings.length };
}
