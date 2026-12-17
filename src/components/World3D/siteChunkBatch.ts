/**
 * ============================================================================
 * CHUNK-LEVEL TOWN BUILDING EXTERIOR BATCHING FOR WORLD3D
 * ============================================================================
 *
 * WHAT THIS FILE DOES:
 * Merges the static exterior shells (walls, architectural trim, window glass,
 * and solved roofs) of all non-enterable town buildings in a loaded chunk into
 * a handful of chunk-level geometries grouped by material look.
 *
 * WHY IT EXISTS:
 * Previously, every building across all 81 loaded chunks mounted 4 separate React
 * `<mesh>` nodes (walls, detail, glass, roof), producing 1,600+ main-scene draws
 * and 440+ individual `world3d:site-building` shadow draws per frame. Batching
 * distant shells cuts draw and shadow submissions by an order of magnitude while
 * keeping walk-up enterable interiors and interactive furniture completely intact.
 *
 * HOW IT CONNECTS:
 * - Consumed by: `SitePieces` in `World3DScene.tsx`.
 * - Reuses: `buildExteriorGeometry`, `applyRoofSurfaceUvs`, `houseSurfaceColor`,
 *   `getSemanticAssetKey`, `siteHasSurfaceRoof`, and `emissiveForPart`.
 * ============================================================================
 */

import * as THREE from 'three';
import type { LoadedChunk } from '@/systems/world3d/types';
import { siteHasSurfaceRoof } from '@/systems/world3d/siteRoofPolicy';
import { getSemanticAssetKey } from '@/systems/worldforge/bridge/forgeMaterials';
import { buildExteriorGeometry } from './buildingExteriorGeometry';
import { applyRoofSurfaceUvs } from './buildingSurfaceUvs';
import { houseSurfaceColor } from './townSurfaceTextures';
import { emissiveForPart } from './InteriorHourContext';

export type World3DSite = LoadedChunk['bundle']['sites'][number];

export interface PreparedSiteExterior {
  site: World3DSite;
  wallKey: string;
  roofKey: string;
  roofColorHex: string | null;
  exterior: ReturnType<typeof buildExteriorGeometry>;
  solvedRoof: THREE.BufferGeometry | null;
}

export interface PreparedChunkExteriors {
  sites: readonly PreparedSiteExterior[];
  dispose(): void;
}

export interface MergedWallBatch {
  wallKey: string;
  geometry: THREE.BufferGeometry;
}

export interface MergedGlassBatch {
  emissiveIntensity: number;
  geometry: THREE.BufferGeometry;
}

export interface MergedRoofBatch {
  roofKey: string;
  colorHex: string;
  geometry: THREE.BufferGeometry;
}

export interface SiteChunkExteriorBatch {
  walls: MergedWallBatch[];
  detail: THREE.BufferGeometry | null;
  glass: MergedGlassBatch[];
  roofs: MergedRoofBatch[];
  dispose(): void;
}

interface PositionedGeometryPiece {
  geometry: THREE.BufferGeometry;
  x: number;
  y: number;
  z: number;
  rotationY: number;
  zScale: number;
}

/**
 * Returns true when a site has a solved blueprint exterior (walls/detail/glass
 * and, when roofed, a solved roof mesh) that can be safely merged at chunk level.
 * Legacy primitive cubes, marker-only plots, and missing-roof sites stay on
 * `<SiteBuilding />`.
 */
export function canBatchExteriorSite(site: World3DSite): boolean {
  if (site.markerOnly) return false;
  if (!site.boxWidth || !site.boxDepth || !site.boxHeight) return false;
  if (!site.parts || site.parts.length === 0) return false;
  if (siteHasSurfaceRoof(site) && !site.solvedRoof) return false;
  return true;
}

function buildSolvedRoofGeometry(site: World3DSite): THREE.BufferGeometry | null {
  if (!site.solvedRoof) return null;
  const g = new THREE.BufferGeometry();
  const positions = site.solvedRoof.positions;
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(site.solvedRoof.normals, 3));
  const uv = new Float32Array((positions.length / 3) * 2);
  for (let i = 0; i < positions.length / 3; i++) {
    uv[i * 2] = positions[i * 3] / 4;
    uv[i * 2 + 1] = positions[i * 3 + 2] / 4;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(site.solvedRoof.indices, 1));
  return applyRoofSurfaceUvs(g);
}

/**
 * Builds and caches individual un-merged exterior & roof geometries once per
 * chunk bundle so toggling an interior building when the player walks up to
 * a doorway re-batches in <1 ms without rebuilding any site geometry.
 */
export function prepareChunkSiteExteriors(sites: readonly World3DSite[]): PreparedChunkExteriors {
  const prepared: PreparedSiteExterior[] = [];

  for (const s of sites) {
    if (!canBatchExteriorSite(s)) continue;
    const role = s.role ?? (s.colorHex === '#c8923f' ? 'market' : s.colorHex === '#b09a72' ? 'house' : s.kind);
    const wallKey = getSemanticAssetKey({
      surface: 'wall',
      role,
      wallMaterial: s.parts?.find((p) => p.wallMaterial)?.wallMaterial,
    });
    const roofKey = getSemanticAssetKey({
      surface: 'roof',
      role,
      roofCovering: s.solvedRoof?.roofCovering,
    });
    const exterior = buildExteriorGeometry(s, wallKey);
    const drawSurfaceRoof = siteHasSurfaceRoof(s);
    const solvedRoof = drawSurfaceRoof ? buildSolvedRoofGeometry(s) : null;
    const roofColorHex = drawSurfaceRoof && s.solvedRoof
      ? `#${houseSurfaceColor('roof', roofKey, s.solvedRoof.colorHex).getHexString()}`
      : null;

    prepared.push({
      site: s,
      wallKey,
      roofKey,
      roofColorHex,
      exterior,
      solvedRoof,
    });
  }

  return {
    sites: prepared,
    dispose() {
      for (const item of prepared) {
        Object.values(item.exterior).forEach((g) => g.dispose());
        item.solvedRoof?.dispose();
      }
    },
  };
}

/**
 * Merges positioned geometries into a single non-indexed BufferGeometry.
 * Expanding indexed geometries lets us flip triangle winding cleanly when
 * `doorZSign` mirrors the solved roof along Z (`zScale = -1`) and ensures every
 * piece shares one uniform attribute layout for WebGPU/WebGL draw stability.
 */
function mergePositionedPieces(
  pieces: readonly PositionedGeometryPiece[],
  includeColor: boolean,
): THREE.BufferGeometry | null {
  let totalVerts = 0;
  for (const piece of pieces) {
    const pos = piece.geometry.getAttribute('position');
    if (!pos || pos.count === 0) continue;
    const idx = piece.geometry.getIndex();
    totalVerts += idx ? idx.count : pos.count;
  }
  if (totalVerts === 0) return null;

  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outUv = new Float32Array(totalVerts * 2);
  const outCol = includeColor ? new Float32Array(totalVerts * 3) : null;
  let cursor = 0;

  for (const piece of pieces) {
    const pos = piece.geometry.getAttribute('position');
    if (!pos || pos.count === 0) continue;
    const norm = piece.geometry.getAttribute('normal');
    const uv = piece.geometry.getAttribute('uv');
    const col = includeColor ? piece.geometry.getAttribute('color') : undefined;
    const idx = piece.geometry.getIndex();
    const count = idx ? idx.count : pos.count;

    const cos = Math.cos(piece.rotationY);
    const sin = Math.sin(piece.rotationY);
    const zSign = piece.zScale < 0 ? -1 : 1;

    const copyVertex = (srcIdx: number, dstVert: number): void => {
      const lx = pos.getX(srcIdx);
      const ly = pos.getY(srcIdx);
      const lz = pos.getZ(srcIdx) * zSign;
      outPos[dstVert * 3] = lx * cos + lz * sin + piece.x;
      outPos[dstVert * 3 + 1] = ly + piece.y;
      outPos[dstVert * 3 + 2] = -lx * sin + lz * cos + piece.z;

      if (norm) {
        const nx = norm.getX(srcIdx);
        const ny = norm.getY(srcIdx);
        const nz = norm.getZ(srcIdx) * zSign;
        outNorm[dstVert * 3] = nx * cos + nz * sin;
        outNorm[dstVert * 3 + 1] = ny;
        outNorm[dstVert * 3 + 2] = -nx * sin + nz * cos;
      } else {
        outNorm[dstVert * 3 + 1] = 1;
      }

      if (uv) {
        outUv[dstVert * 2] = uv.getX(srcIdx);
        outUv[dstVert * 2 + 1] = uv.getY(srcIdx);
      }

      if (outCol) {
        if (col) {
          outCol[dstVert * 3] = col.getX(srcIdx);
          outCol[dstVert * 3 + 1] = col.getY(srcIdx);
          outCol[dstVert * 3 + 2] = col.getZ(srcIdx);
        } else {
          outCol[dstVert * 3] = 1;
          outCol[dstVert * 3 + 1] = 1;
          outCol[dstVert * 3 + 2] = 1;
        }
      }
    };

    if (idx) {
      // Negative Z scale reverses winding, so swap the last two vertices of each
      // triangle when `zSign < 0` to keep outward-facing front faces & shadows.
      for (let i = 0; i + 2 < count; i += 3) {
        const i0 = idx.getX(i);
        const i1 = idx.getX(zSign < 0 ? i + 2 : i + 1);
        const i2 = idx.getX(zSign < 0 ? i + 1 : i + 2);
        copyVertex(i0, cursor++);
        copyVertex(i1, cursor++);
        copyVertex(i2, cursor++);
      }
    } else if (zSign < 0) {
      for (let i = 0; i + 2 < count; i += 3) {
        copyVertex(i, cursor++);
        copyVertex(i + 2, cursor++);
        copyVertex(i + 1, cursor++);
      }
    } else {
      for (let i = 0; i < count; i++) {
        copyVertex(i, cursor++);
      }
    }
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos.subarray(0, cursor * 3), 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm.subarray(0, cursor * 3), 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(outUv.subarray(0, cursor * 2), 2));
  if (outCol) {
    merged.setAttribute('color', new THREE.BufferAttribute(outCol.subarray(0, cursor * 3), 3));
  }
  merged.computeBoundingSphere();
  // Precompute the box too: the camera sightline's Box3.setFromObject and
  // raycast culling would otherwise lazily scan every merged vertex the first
  // time each streamed chunk is queried, landing as a mid-walk spike.
  merged.computeBoundingBox();
  return merged;
}

/**
 * Merges every cached non-excluded site in `prepared` into chunk-local batches
 * keyed by `(wallKey)`, single merged `detail`, `(emissiveIntensity)` glass,
 * and `(roofKey, colorHex)` roof groups.
 */
export function buildSiteChunkExteriorBatch(
  prepared: PreparedChunkExteriors,
  excludeIds: ReadonlySet<string>,
  wholeHour: number,
): SiteChunkExteriorBatch {
  const wallBuckets = new Map<string, PositionedGeometryPiece[]>();
  const detailPieces: PositionedGeometryPiece[] = [];
  const glassBuckets = new Map<number, PositionedGeometryPiece[]>();
  const roofBuckets = new Map<string, { roofKey: string; colorHex: string; pieces: PositionedGeometryPiece[] }>();

  for (const item of prepared.sites) {
    const s = item.site;
    if (excludeIds.has(s.id)) continue;

    const ry = s.rotationY ?? 0;
    const x = s.localX;
    const y = s.surfaceY;
    const z = s.localZ;

    if ((item.exterior.walls.getAttribute('position')?.count ?? 0) > 0) {
      let bucket = wallBuckets.get(item.wallKey);
      if (!bucket) {
        bucket = [];
        wallBuckets.set(item.wallKey, bucket);
      }
      bucket.push({ geometry: item.exterior.walls, x, y, z, rotationY: ry, zScale: 1 });
    }

    if ((item.exterior.detail.getAttribute('position')?.count ?? 0) > 0) {
      detailPieces.push({ geometry: item.exterior.detail, x, y, z, rotationY: ry, zScale: 1 });
    }

    if ((item.exterior.glass.getAttribute('position')?.count ?? 0) > 0) {
      const intensity = emissiveForPart('window', wholeHour, s.litHours, s.hearthHours).emissiveIntensity;
      let bucket = glassBuckets.get(intensity);
      if (!bucket) {
        bucket = [];
        glassBuckets.set(intensity, bucket);
      }
      bucket.push({ geometry: item.exterior.glass, x, y, z, rotationY: ry, zScale: 1 });
    }

    if (item.solvedRoof && item.roofColorHex && (item.solvedRoof.getAttribute('position')?.count ?? 0) > 0) {
      const roofBucketKey = `${item.roofKey}|${item.roofColorHex}`;
      let bucket = roofBuckets.get(roofBucketKey);
      if (!bucket) {
        bucket = { roofKey: item.roofKey, colorHex: item.roofColorHex, pieces: [] };
        roofBuckets.set(roofBucketKey, bucket);
      }
      bucket.pieces.push({
        geometry: item.solvedRoof,
        x,
        y,
        z,
        rotationY: ry,
        zScale: -(s.doorZSign ?? -1),
      });
    }
  }

  const walls: MergedWallBatch[] = [];
  for (const [wallKey, pieces] of wallBuckets) {
    const geometry = mergePositionedPieces(pieces, true);
    if (geometry) walls.push({ wallKey, geometry });
  }

  const detail = mergePositionedPieces(detailPieces, true);

  const glass: MergedGlassBatch[] = [];
  for (const [emissiveIntensity, pieces] of glassBuckets) {
    const geometry = mergePositionedPieces(pieces, true);
    if (geometry) glass.push({ emissiveIntensity, geometry });
  }

  const roofs: MergedRoofBatch[] = [];
  for (const bucket of roofBuckets.values()) {
    const geometry = mergePositionedPieces(bucket.pieces, false);
    if (geometry) {
      roofs.push({
        roofKey: bucket.roofKey,
        colorHex: bucket.colorHex,
        geometry,
      });
    }
  }

  return {
    walls,
    detail,
    glass,
    roofs,
    dispose() {
      walls.forEach((w) => w.geometry.dispose());
      detail?.dispose();
      glass.forEach((g) => g.geometry.dispose());
      roofs.forEach((r) => r.geometry.dispose());
    },
  };
}
