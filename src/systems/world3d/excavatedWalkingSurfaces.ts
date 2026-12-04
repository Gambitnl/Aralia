/**
 * Feed an excavated volume's actual floors and solids to the existing walking
 * solver. A column can have a tunnel floor AND land above it; retain both and
 * let the existing near-feet support policy choose, never the highest floor.
 * This adapter neither moves people nor changes the canonical heightfield.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 02:51:34
 * Dependents: systems/world3d/excavatedHomeSites.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {groundBodyFootprintPolygon,type GroundWalkSurfaces} from './groundBuildingMotion';
import { groundSurfaceY, type GroundWorld } from '../worldforge/bridge/groundChunkLoader';
import { GROUND_METERS_PER_CELL } from '../worldforge/bridge/groundWorldAdapter';
import type { ExcavatedCavityGeometry } from '../worldforge/town/excavateSettlementVolume';
import { columnSpans } from '../worldforge/terrain/volumeSurface';
import { Material } from '../worldforge/terrain/voxelVolume';

/** A production worker's returned source. Optional identity fields permit its
 * existing BubbleVolume type; missing values refuse runtime support. */
export interface ExcavatedLiveSource {
  volume: ExcavatedCavityGeometry['volume'];
  originM: readonly [number, number, number];
  cellM: number;
  cellsPerEdge: number;
  cellsY: number;
  candidateKey?: string;
  sourceKey?: string;
  sourceRevision?: string;
  meshRecipe?: string;
}

/** The original heightfield and mounted deck registry for this same source.
 * Its owner must supply the actual mounted source context, never a terrain
 * diagnostic or another world's registry. This is no generation/access grant. */
export interface ExcavatedExteriorSource {
  sourceKey: string;
  sourceRevision: string;
  ground: GroundWorld;
  surfaces: GroundWalkSurfaces;
}

/** Preparation probes may use their detached candidate. A live caller supplies
 * the worker-returned source; absent/stale live data never falls back to that
 * old candidate. Both the terrain and furnished-home mounts gate this key. */
export function createExcavatedWalkingSurfaces(candidate: ExcavatedCavityGeometry, mountedKey: () => string | undefined,
  liveSource?: () => ExcavatedLiveSource | null | undefined,
  exteriorSource?: () => ExcavatedExteriorSource | null | undefined): GroundWalkSurfaces {
  const { volume, cellM, candidateKey, sourceKey, sourceRevision } = candidate;
  const originM = [...candidate.originM] as [number, number, number];
  const current = () => {
    if (mountedKey() !== candidateKey) return undefined;
    if (!liveSource) return { volume, originM, cellM };
    const source = liveSource();
    if (!source || source.candidateKey !== candidateKey || source.sourceKey !== sourceKey || source.sourceRevision !== sourceRevision ||
        source.meshRecipe !== 'excavated-worked-v1' || source.cellM !== cellM ||
        source.cellsPerEdge !== volume.cells || source.cellsY !== volume.cellsY ||
        source.volume.cells !== volume.cells || source.volume.cellsY !== volume.cellsY ||
        originM.some((v, axis) => source.originM[axis] !== v)) return undefined;
    return source;
  };
  const exterior = () => {
    // Crossing a boundary is a live-world operation. Preparation-only probes
    // keep their original closed retained-volume boundary.
    if (!liveSource || !current()) return undefined;
    const e = exteriorSource?.(), g = e?.ground;
    if (!e || !g || e.sourceKey !== sourceKey || e.sourceRevision !== sourceRevision ||
        !Number.isSafeInteger(g.cols) || !Number.isSafeInteger(g.rows) || g.cols < 2 || g.rows < 2 ||
        !Number.isSafeInteger(g.cols * g.rows) || !g.heights || !Number.isSafeInteger(g.heights.length) || g.heights.length < g.cols * g.rows ||
        !e.surfaces || typeof e.surfaces.supportReadyAt !== 'function' || typeof e.surfaces.surfaceHeightsAt !== 'function' ||
        typeof e.surfaces.intersectsBody !== 'function') return undefined;
    return e;
  };
  const exteriorHeight = (e: ExcavatedExteriorSource, x: number, z: number) => {
    const g = e.ground, step = GROUND_METERS_PER_CELL;
    if (![x, z].every(Number.isFinite) || x < 0 || z < 0 || x > (g.cols - 1) * step || z > (g.rows - 1) * step ||
        e.surfaces.supportReadyAt?.(x, z) !== true) return undefined;
    // The canonical sampler clamps unknown edges and defaults missing cells to
    // zero. Those conveniences must not certify a safe exterior here.
    const ix = Math.floor(x / step), iz = Math.floor(z / step);
    for (const cx of [ix, Math.min(g.cols - 1, ix + 1)]) for (const cz of [iz, Math.min(g.rows - 1, iz + 1)]) {
      if (!Number.isFinite(g.heights[cz * g.cols + cx])) return undefined;
    }
    const height = groundSurfaceY(g, x, z); return Number.isFinite(height) ? height : undefined;
  };
  type Rect = { x0: number; x1: number; z0: number; z1: number };
  const beyond = (min: number[], max: number[]): Rect[] => {
    const x0 = originM[0], x1 = x0 + volume.cells * cellM, z0 = originM[2], z1 = z0 + volume.cells * cellM;
    const ax = Math.max(min[0], x0), bx = Math.min(max[0], x1);
    return [
      { x0: min[0], x1: Math.min(max[0], x0), z0: min[2], z1: max[2] },
      { x0: Math.max(min[0], x1), x1: max[0], z0: min[2], z1: max[2] },
      { x0: ax, x1: bx, z0: min[2], z1: Math.min(max[2], z0) },
      { x0: ax, x1: bx, z0: Math.max(min[2], z1), z1: max[2] },
    ].filter(r => r.x1 > r.x0 && r.z1 > r.z0);
  };
  const cuts = (lo: number, hi: number): number[] | undefined => {
    const step = GROUND_METERS_PER_CELL, first = Math.floor(lo / step) + 1, last = Math.ceil(hi / step) - 1;
    if (![first, last].every(Number.isSafeInteger) || last - first > 4096) return undefined;
    const out = [lo, hi]; for (let i = first; i <= last; i++) out.push(i * step); return out;
  };
  const column = (xM: number, zM: number) => [Math.floor((xM - originM[0]) / cellM), Math.floor((zM - originM[2]) / cellM)];
  const inside = (x: number, z: number) => x >= 0 && z >= 0 && x < volume.cells && z < volume.cells;
  const ready = () => current() !== undefined;
  return {
    // Rendering removed this footprint's old sheet. It cannot remain a phantom
    // walking floor, including while the matching source is temporarily absent.
    replacesTerrainAt(xM, zM) { const [x, z] = column(xM, zM); return inside(x, z); },
    supportReadyAt(xM, zM) {
      const [x, z] = column(xM, zM);
      if (!ready()) return false;
      if (!exteriorSource) return inside(x, z);
      const e = exterior(); return !!e && exteriorHeight(e, xM, zM) !== undefined;
    },
    surfaceHeightsAt(xM, zM) {
      const [x, z] = column(xM, zM);
      const source = current();
      if (!source) return [];
      const e = exteriorSource ? exterior() : undefined;
      if (exteriorSource && (!e || exteriorHeight(e, xM, zM) === undefined)) return [];
      // Retain real mounted deck layers over the replaced footprint too.
      // Near-feet selection still chooses the actor's current layer.
      const decks = e ? e.surfaces.surfaceHeightsAt(xM, zM) : [];
      return inside(x, z) ? [...columnSpans(source, x, z).map(span => span.floorY), ...decks] : decks;
    },
    footprintSupportAt(point,footprint){
      const hull=groundBodyFootprintPolygon(point,footprint),source=current();
      if(!hull||!source||!Number.isFinite(point.yM))return null;
      const min=[Math.min(...hull.map(p=>p.x)),point.yM,Math.min(...hull.map(p=>p.z))];
      const max=[Math.max(...hull.map(p=>p.x)),point.yM,Math.max(...hull.map(p=>p.z))];
      const e=exteriorSource?exterior():undefined;
      if(exteriorSource&&!e||beyond(min,max).length&&!e)return null;
      // The exterior owner must know the actual boundary, including narrow
      // strips between corners. Detached probes retain their closed boundary.
      if(e){
        const xs=cuts(min[0],max[0]),zs=cuts(min[2],max[2]);
        if(!xs||!zs||xs.length*zs.length>4096)return null;
        for(const x of xs)for(const z of zs)if(exteriorHeight(e,x,z)===undefined)return null;
      }
      const extra=e?.surfaces.footprintSupportAt?.(point,footprint);
      if(e?.surfaces.footprintSupportAt&&!extra||e?.surfaces.replacesTerrainAt&&!extra)return null;
      const regions=extra?[...extra.regions]:[];
      const rect=(x0:number,z0:number,x1:number,z1:number)=>[{x:x0,z:z0},{x:x1,z:z0},{x:x1,z:z1},{x:x0,z:z1}];
      const [loX,loZ]=column(min[0],min[2]),[hiX,hiZ]=column(max[0],max[2]);
      if(![loX,loZ,hiX,hiZ].every(Number.isSafeInteger)||(hiX-loX+1)*(hiZ-loZ+1)>4096)return null;
      for(let z=Math.max(0,loZ);z<=Math.min(volume.cells-1,hiZ);z++)for(let x=Math.max(0,loX);x<=Math.min(volume.cells-1,hiX);x++){
        if(columnSpans(source,x,z).some(span=>span.floorY>=point.yM-.3-1e-7&&span.floorY<=point.yM+.22+1e-7)){
          regions.push(rect(originM[0]+x*cellM,originM[2]+z*cellM,originM[0]+(x+1)*cellM,originM[2]+(z+1)*cellM));
          if(regions.length>512)return null;
        }
      }
      return {regions,terrainReplacements:[rect(originM[0],originM[2],originM[0]+volume.cells*cellM,originM[2]+volume.cells*cellM),
        ...(extra?.terrainReplacements??[])]};
    },
    intersectsBody(point, halfWidth, height) {
      const min = [point.xM - halfWidth, point.yM, point.zM - halfWidth];
      const max = [point.xM + halfWidth, point.yM + height, point.zM + halfWidth];
      if (![...min, ...max, halfWidth, height].every(Number.isFinite) || halfWidth <= 0 || height <= 0) return true;
      const lo = min.map((v, a) => Math.floor((v - originM[a]) / cellM));
      const hi = max.map((v, a) => Math.ceil((v - originM[a]) / cellM));
      const overlaps = hi[0] > 0 && hi[2] > 0 && lo[0] < volume.cells && lo[2] < volume.cells;
      if (!overlaps && !exteriorSource) return false; // unchanged detached-probe scope
      const source = current();
      if (!source) return true;
      // Known exterior can cover the horizontal part outside this source.
      // Vertical unknown space INSIDE the retained volume still refuses.
      if (overlaps && (lo[1] < 0 || hi[1] > volume.cellsY)) return true;
      const outside = beyond(min, max), e = exteriorSource ? exterior() : undefined;
      let visits = 0;
      if (exteriorSource) {
        if (!e) return true;
        const xs = cuts(min[0], max[0]), zs = cuts(min[2], max[2]);
        if (!xs || !zs || (visits += xs.length * zs.length) > 4096) return true;
        for (const x of xs) for (const z of zs) if (exteriorHeight(e, x, z) === undefined) return true;
        // The registry still owns decks/rails anywhere in this world, including
        // above the replacement. Removing land must not remove those objects.
        if (e.surfaces.intersectsBody(point, halfWidth, height)) return true;
      }
      if (outside.length) {
        if (!e) return true;
        for (const r of outside) {
          const xs = cuts(r.x0, r.x1), zs = cuts(r.z0, r.z1);
          if (!xs || !zs || (visits += xs.length * zs.length) > 4096) return true;
          // Bilinear terrain reaches its extrema at each cell's corners. Check
          // every crossed grid line, including thin outside strips and corners;
          // checking only the body's center/corners can miss a buried ridge.
          for (const x of xs) for (const z of zs) {
            const top = exteriorHeight(e, x, z);
            if (top === undefined || top > min[1] + 1e-7) return true;
          }
        }
      }
      for (let y = lo[1]; overlaps && y < hi[1]; y++) for (let z = Math.max(0, lo[2]); z < Math.min(volume.cells, hi[2]); z++) for (let x = Math.max(0, lo[0]); x < Math.min(volume.cells, hi[0]); x++) {
        if (source.volume.get(x, y, z) !== Material.Air) return true;
      }
      return false;
    },
  };
}
