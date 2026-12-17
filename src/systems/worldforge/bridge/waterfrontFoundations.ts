/** Fixed construction is chosen at ordinary water level. A temporary flood
 * or a camera/LOD change must never rebuild a house under its occupants. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 14/12/2026, 00:52:13
 * Dependents: systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/bridge/groundWaterMovement.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { GroundWorld } from './groundChunkLoader';
import type { SitePart } from './interiorParts';
import { siteOrientationFromQuad, sitePartScenePosition, worldOffsetToSiteLocal } from './sitePartTransform';

type House = GroundWorld['buildings'][number];
export type WaterfrontFoundation = {
  baseY: number;
  waterY: number;
  piles: boolean;
  /** The waterproof shell occupies only the cellar, never the whole lot. */
  cellar?: { left: number; right: number; front: number; back: number; bottom: number };
};

type Sample = (x: number, z: number) => number;
export function planWaterfrontFoundation(
  b: House, padY: number, soil: Sample, normalWater: (x: number, z: number) => number | undefined,
): WaterfrontFoundation | undefined {
  if (b.cornersM.length !== 4 || !(b.wallWidthM > 0 && b.wallDepthM > 0)) return;
  const floors = b.parts.filter(p => p.walkSurface === 'floor');
  if (!floors.some(p => Math.abs(p.baseY ?? 0) < .3)) return;
  const frame = { ...siteOrientationFromQuad(b.cornersM), groupX: b.xM, groupZ: b.zM, surfaceY: padY };
  const lower = floors.filter(p => (p.baseY ?? 0) < -.3);
  const cellar = lower.length ? {
    left: Math.min(...lower.map(p => p.x - p.w/2)), right: Math.max(...lower.map(p => p.x + p.w/2)),
    front: Math.min(...lower.map(p => p.z - p.d/2)), back: Math.max(...lower.map(p => p.z + p.d/2)),
    bottom: Math.min(...lower.map(p => p.baseY!)),
  } : undefined;
  // Include edges AND interior at sub-grid spacing. A corner over a shallow
  // inlet can need support even if the front door and centroid stand on land.
  const nx = Math.ceil(b.wallWidthM), nz = Math.ceil(b.wallDepthM);
  let high = -Infinity, wet = -Infinity;
  for (let i=0; i<=nx; i++) for (let j=0; j<=nz; j++) {
    const {x,z} = sitePartScenePosition({
      x: (i/nx-.5)*b.wallWidthM, z: (j/nz-.5)*b.wallDepthM, h: 0,
    }, frame);
    const y = normalWater(x,z);
    if (y === undefined || !Number.isFinite(y)) continue;
    high = Math.max(high, y);
    if (soil(x,z) <= y) wet = Math.max(wet,y);
  }
  const piles = Number.isFinite(wet);
  const baseY = Math.max(padY, wet + .65);
  const seal = cellar && baseY + cellar.bottom <= high ? cellar : undefined;
  if (!piles && !seal) return;
  return { baseY, waterY: high, piles, ...(seal ? { cellar: seal } : {}) };
}

/** The timber frame is shared by drawing and collision. Piles have their
 * own lengths, measured down to the finished bed, and carry cross-beams. */
export function waterfrontParts(b: House, bed: Sample): SitePart[] {
  const support = b.waterfront;
  if (!support) return [];
  const parts: SitePart[] = [];
  const frame = { ...siteOrientationFromQuad(b.cornersM), groupX: b.xM, groupZ: b.zM, surfaceY: support.baseY };
  // Wall cladding belongs to the facade. Piles must also stay out of the
  // cellar excavation, or cutting the room would remove their bearing soil.
  const timber = { tag: 'timber-support', colorHex: '#65452f' };
  const stone = { tag: 'cellar-seal', colorHex: '#686662' };
  const box = (x: number, z: number, w: number, d: number, baseY: number, h: number, material: typeof timber) =>
    parts.push({x,z,w,d,baseY,h,...material});
  const seal = support.cellar;
  const lining = .14;
  if (seal) {
    // A continuous mineral jacket outside the existing cellar walls and
    // under the lowest floor. No lid across the stair opening.
    const {left,right,front,back,bottom} = seal;
    const t=lining, w=right-left, d=back-front, x=(left+right)/2, z=(front+back)/2;
    box(x,z,w+2*t,d+2*t,bottom-t,t,stone);
    for (const edge of [left-t/2,right+t/2]) box(edge,z,t,d,bottom,-bottom,stone);
    for (const edge of [front-t/2,back+t/2]) box(x,edge,w+2*t,t,bottom,-bottom,stone);
  }
  if (!support.piles) return parts;
  // A full-width cellar leaves no space for interior piles. Bear on an
  // outside sill instead, with no beam or post crossing the stair shaft.
  // Measure each side separately for offset cellars. Leave the thickness
  // of the lining and half a post between the cellar and the post centre.
  const halfPost = .15, offset = lining + halfPost;
  const halfW = b.wallWidthM / 2, halfD = b.wallDepthM / 2;
  const left = seal ? Math.min(-halfW, seal.left) - offset : -Math.max(.05, halfW - .18);
  const front = seal ? Math.min(-halfD, seal.front) - offset : -Math.max(.05, halfD - .18);
  const right = seal ? Math.max(halfW, seal.right) + offset : -left;
  const back = seal ? Math.max(halfD, seal.back) + offset : -front;
  const w = right - left, d = back - front;
  const nx = Math.ceil(w / 2.5), nz = Math.ceil(d / 2.5);
  const beamDepth = .24;
  if (seal) {
    // Side beams terminate at the inside face of the end beams. Their
    // exposed upper faces would otherwise flicker at all four corners.
    for (const x of [left, right]) {
      box(x, (front + back)/2, 2*offset, d - 2*offset, -beamDepth, beamDepth, timber);
    }
  }
  for (let j = 0; j <= nz; j++) {
    const z = front + d*j/nz;
    const end = j === 0 || j === nz;
    if (!seal || end) {
      box((left + right)/2, z, w + (seal ? 2*offset : .32), seal ? 2*offset : .3, -beamDepth, beamDepth, timber);
    }
    for (let i = 0; i <= nx; i++) {
      if (seal && !end && i !== 0 && i !== nx) continue;
      const x = left + w*i/nx;
      const p = sitePartScenePosition({x, z, h:0}, frame);
      const bottom = bed(p.x, p.z) - support.baseY - .35;
      if (bottom < -beamDepth) box(x, z, 2*halfPost, 2*halfPost, bottom, -bottom - beamDepth, timber);
    }
  }
  return parts;
}

export function insideSealedCellar(b: House, feet: {xM:number;zM:number;yM:number}): boolean {
  const s=b.waterfront, c=s?.cellar;
  if (!s || !c || feet.yM >= s.baseY || feet.yM < s.baseY+c.bottom) return false;
  const {rotationY,doorZSign}=siteOrientationFromQuad(b.cornersM);
  const {lx,lz}=worldOffsetToSiteLocal(feet.xM-b.xM,feet.zM-b.zM,rotationY);
  const z=-doorZSign*lz;
  return lx>=c.left && lx<=c.right && z>=c.front && z<=c.back;
}
