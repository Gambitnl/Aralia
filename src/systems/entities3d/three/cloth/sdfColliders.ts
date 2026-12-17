/**
 * @file sdfColliders.ts — Tier-0 baked bone-local 3D Signed Distance Field
 * (SDF) colliders for GPU cloth physics.
 *
 * ============================================================================
 * FILE HEADER
 * ============================================================================
 * WHAT THIS FILE DOES:
 *   Bakes the exact 3D shape of a character's body and currently worn garments
 *   (tunic, belt, trousers, boots) into 18 compact, bone-attached 32x32x32
 *   Signed Distance Field ("SDF") voxel bricks at load / outfit-toggle time.
 *   During gameplay or animation, ZERO geometry work happens on the CPU: each
 *   brick simply rides its bone's 4x4 matrix, and the WebGL2 cloth shader
 *   (`clothShaders.ts`) samples the smooth 3D distance field in hardware via a
 *   single `sampler3D` texture (`R16F`, trilinear filtered) to push cloth out
 *   of the true body/garment contour.
 *
 *   Also provides:
 *   - `poseSdfBricks`: packs each brick's live world-to-brick transform for GPU upload.
 *   - `sdfClearanceOf` / `sdfSurfaceNormalAt`: exact CPU trilinear readback matching
 *     the GPU shader 1:1 so automated walk/clearance checks and brooch seating
 *     read the exact same surface.
 *   - `extractSdfBrickContourSegments`: marching-squares cross-section contour
 *     extractor so the studio's green "Show Collision Shell" overlay draws the
 *     real 3D SDF collision boundary rather than old boxy approximations.
 *
 * WHY IT EXISTS:
 *   Step 1 fitted 20 rigid superellipse boxes (`bodyColliders.ts`) to bone
 *   segments. Those stay valuable as our ultra-cheap Tier-1 / Crowd collider
 *   for hundreds of distant NPCs, but close up on a detailed MetaHuman rig
 *   (Wildkin M5) rigid single-bone boxes showed five structural limits:
 *     1. Shoulders baked in 35-degree A-pose swung sideways into mid-air when
 *        arms lowered to idle.
 *     2. Hemispherical end-caps at the ankles/feet plunged 6-8 cm underground
 *        below `y = 0`.
 *     3. The skull was approximated by a flat ring instead of the real cranium.
 *     4. All five fingers stood outside the palm box with no collision.
 *     5. Rigid trunk/hip boxes bridged across the lumbar hollow and collided in
 *        jagged stair-steps over the buttocks.
 *
 *   Baking per-bone 3D SDF bricks in the character's standing reference pose
 *   (using true 4-bone linear-blend skinning at bake time, filtered per brick
 *   to that bone's connected anatomical chain so a hanging hand never bakes
 *   onto the adjacent hip) solves all five problems at once while keeping
 *   per-frame CPU cost at ~0.02 ms (18 matrix inversions).
 *
 * HOW IT FITS IN THE ARCHITECTURE:
 *   - Built by: `wildkinCloth.ts` (`wildkinSdfColliders`) when a cape or shell
 *     is built/rebuilt on outfit change.
 *   - Uploaded & solved on GPU by: `clothSystem.ts` + `clothShaders.ts`.
 *   - Visualized in Entity Forge (`&shell=1`) by: `colliderShellOverlay.ts`.
 * ============================================================================
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 26/11/2026, 00:46:27
 * Dependents: systems/entities3d/character/wildkinCloth.ts, systems/entities3d/character/wildkinMetaHumanAdapter.ts, systems/entities3d/three/cloth/clothGarment.ts, systems/entities3d/three/cloth/clothShaders.ts, systems/entities3d/three/cloth/clothSystem.ts, systems/entities3d/three/cloth/colliderShellOverlay.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { Matrix4, Vector3, type Bone, type SkinnedMesh } from 'three';

/** Voxels along each edge of one cubic bone SDF brick (`32^3 = 32,768` voxels). */
export const SDF_BRICK_RES = 32;

/** Bricks packed per X and Y row of the shared 3D GPU atlas (`4 x 4 = 16` per Z-slab). */
export const SDF_ATLAS_BRICKS_X = 4;
export const SDF_ATLAS_BRICKS_Y = 4;

/**
 * RGBA32F texels uploaded per brick each frame in `uSdfMeta` (`8 vec4s = 32 floats`):
 *   0..2: rows 0..2 of `worldToBrickUnit` (maps world `p` -> `[0, 1]^3` brick coords)
 *   3:    `[axisX.x, axisX.y, axisX.z, margin]`
 *   4:    `[axisY.x, axisY.y, axisY.z, pushWeight]`
 *   5:    `[axisZ.x, axisZ.y, axisZ.z, brickSizeM]`
 *   6:    `[atlasOriginX, atlasOriginY, atlasOriginZ, packedXGate]`
 *   7:    `[1 / atlasW, 1 / atlasH, 1 / atlasD, packedYGate]`
 */
export const SDF_BRICK_TEXELS = 8;
export const SDF_BRICK_STRIDE = SDF_BRICK_TEXELS * 4;

/** Maximum SDF bricks one garment may collide against (18 covers full body + hands + feet). */
export const MAX_GARMENT_SDF_BRICKS = 24;

const INF_D2 = 1e12;

// ============================================================================
// SECTION 1: DATA TYPES
// ============================================================================

/**
 * Specification for one anatomical region's SDF brick before baking.
 * Separating `coreBones` (which size the brick's bounding box) from `chainBones`
 * (which supply triangles inside that box, including 1-ring parent/child joints)
 * keeps every joint seam smooth and continuous while preventing an unrelated
 * nearby limb (like a hanging hand beside the thigh) from contaminating the brick.
 */
export interface SdfBrickSpec {
  /** Stable collider id (`torso.chest`, `handL`, `footL`, `head`, ...). */
  readonly id: string;
  /** Skeleton bone index whose live transform carries this brick at runtime. */
  readonly boneIndex: number;
  /** Bones whose dominated vertices define this brick's tight bounding box. */
  readonly coreBones: ReadonlySet<number>;
  /** Connected chain bones (`coreBones` + immediate parent/child) rasterized inside the box. */
  readonly chainBones: ReadonlySet<number>;
  /** Outward cloth resting margin (meters) added outside the `d = 0` skin/garment surface. */
  readonly margin: number;
  /** Overlap priority weight (`1.0` torso -> `0.25` hands/feet). */
  readonly pushWeight: number;
  /** Optional vertical joint-pivot caps (meters in posed root space) so hip
   * and pelvis bricks hand off cleanly at the sub-gluteal fold without carving
   * an inner-thigh cleft up through the buttocks. */
  readonly maxRootY?: number;
  readonly minRootY?: number;
  /** Optional lateral midline query gates (meters in posed root space) so a
   * wide cubic limb/clavicle brick whose `chainBones` include the bilateral
   * pelvis or chest never answers collision queries on the opposite side of
   * the body when the limb swings. */
  readonly minRootX?: number;
  readonly maxRootX?: number;
  /** Optional extra bones whose vertices above `extraCoreMinY` (or `minRootY`)
   * also contribute to this brick's core AABB without changing query gates. */
  readonly extraCoreBonesAboveMinY?: ReadonlySet<number>;
  readonly extraCoreMinY?: number;
  readonly extraCoreMinX?: number;
  readonly extraCoreMaxX?: number;
  /** Optional extra bones whose vertices below `extraCoreMaxY` also contribute
   * to this brick's core AABB (e.g. boot heel/ankle skin on `footL`/`footR`). */
  readonly extraCoreBonesBelowMaxY?: ReadonlySet<number>;
  readonly extraCoreMaxY?: number;
  /** Optional skin-weight threshold (`0..1`) to include vertices weighted to
   * `coreBones` even when another bone has a slightly larger weight (used on
   * `clavicleL`/`clavicleR` so shoulder-blade & trapezius skin sizes the brick). */
  readonly coreWeightThreshold?: number;
}

/** Complete baked Tier-0 SDF collider set for a character + outfit combination. */
export interface ClothSdfBrick {
  readonly id: string;
  readonly boneIndex: number;
  /** Inverse of `(rootInverse * bone.matrixWorld)` captured at the standing bake pose. */
  readonly bakeBoneInverse: Matrix4;
  /** Minimum corner `[x, y, z]` of the brick in bake-time root-local meters. */
  readonly min: readonly [number, number, number];
  /** Edge lengths `[sizeX, sizeY, sizeZ]` of the brick (meters). */
  readonly size: readonly [number, number, number];
  /** Voxel dimensions `[hx, hy, hz]` along each axis (meters). */
  readonly voxelSize: readonly [number, number, number];
  /** Vertical edge length `sizeY` (kept for backward-compatible callers/tests). */
  readonly sizeM: number;
  /** Vertical voxel size `hy` (kept for backward-compatible callers/tests). */
  readonly voxelSizeM: number;
  /** Outward cloth thickness margin (meters). */
  readonly margin: number;
  /** Contact overlap weight (`1.0` trunk, `0.75` upper limb, `0.5` lower limb, `0.25` hand/foot). */
  readonly pushWeight: number;
  /** Active normalized `[uMinX, uMaxX]` lateral query gate in `[0, 1]`. */
  readonly uMinX: number;
  readonly uMaxX: number;
  /** Active normalized `[uMinY, uMaxY]` vertical query gate in `[0, 1]` (keeps SDF uncut inside!). */
  readonly uMinY: number;
  readonly uMaxY: number;
  /** Float32 signed distances in meters (`< 0` inside body/garments, `0` on surface, `> 0` air). */
  readonly dist: Float32Array;
  /** Pre-encoded IEEE-754 binary16 (`HalfFloatType`) values ready for `Data3DTexture` upload. */
  readonly half: Uint16Array;
}

export interface ClothSdfColliderSet {
  readonly bricks: readonly ClothSdfBrick[];
  readonly bakeMs: number;
}

// ============================================================================
// SECTION 2: IEEE-754 FLOAT16 CONVERSION
// ============================================================================
// Converts 32-bit JS numbers into 16-bit half-floats for WebGL2 `R16F` 3D
// textures (`HalfFloatType` is hardware-trilinear-filterable on all WebGL2 GPUs).

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

/** Convert one float32 value into an IEEE-754 binary16 `uint16` bit pattern. */
export function floatToHalfBits(val: number): number {
  _f32[0] = val;
  const x = _u32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x800000) >>> (1 - exp);
    return sign | ((mant + 0x1000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | ((mant + 0x1000) >>> 13);
}

// ============================================================================
// SECTION 3: EXACT POINT-TO-TRIANGLE DISTANCE & FELZENSZWALB 3D EDT
// ============================================================================
// Narrow-band voxels next to triangles get exact sub-voxel analytical distance,
// while interior/exterior voxels get exact O(N) 3D Euclidean Distance Transform
// propagation via Felzenszwalb & Huttenlocher's lower-envelope parabola pass.

const _edtF = new Float64Array(SDF_BRICK_RES);
const _edtD = new Float64Array(SDF_BRICK_RES);
const _edtV = new Int32Array(SDF_BRICK_RES);
const _edtZ = new Float64Array(SDF_BRICK_RES + 1);

/** One-dimensional squared Euclidean lower envelope of `n` samples in `_edtF`. */
function edt1d(n: number): void {
  let k = 0;
  _edtV[0] = 0;
  _edtZ[0] = -1e20;
  _edtZ[1] = 1e20;
  for (let q = 1; q < n; q++) {
    const fq = _edtF[q] + q * q;
    let s = (fq - (_edtF[_edtV[k]] + _edtV[k] * _edtV[k])) / (2 * q - 2 * _edtV[k]);
    while (s <= _edtZ[k]) {
      k--;
      s = (fq - (_edtF[_edtV[k]] + _edtV[k] * _edtV[k])) / (2 * q - 2 * _edtV[k]);
    }
    k++;
    _edtV[k] = q;
    _edtZ[k] = s;
    _edtZ[k + 1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (_edtZ[k + 1] < q) k++;
    const dx = q - _edtV[k];
    _edtD[q] = dx * dx + _edtF[_edtV[k]];
  }
}

/**
 * In-place 3D squared metric Euclidean distance transform on an anisotropic
 * `R x R x R` grid with voxel steps `(hx, hy, hz)` meters (`grid` in meters^2).
 */
function edt3dMetric(grid: Float64Array, R: number, hx: number, hy: number, hz: number): void {
  const R2 = R * R;
  const hx2 = hx * hx, invHx2 = 1 / hx2;
  const hy2 = hy * hy, invHy2 = 1 / hy2;
  const hz2 = hz * hz, invHz2 = 1 / hz2;
  // Pass 1: X
  for (let iz = 0; iz < R; iz++) {
    for (let iy = 0; iy < R; iy++) {
      const base = iz * R2 + iy * R;
      for (let ix = 0; ix < R; ix++) _edtF[ix] = grid[base + ix] * invHx2;
      edt1d(R);
      for (let ix = 0; ix < R; ix++) grid[base + ix] = _edtD[ix] * hx2;
    }
  }
  // Pass 2: Y
  for (let iz = 0; iz < R; iz++) {
    for (let ix = 0; ix < R; ix++) {
      const base = iz * R2 + ix;
      for (let iy = 0; iy < R; iy++) _edtF[iy] = grid[base + iy * R] * invHy2;
      edt1d(R);
      for (let iy = 0; iy < R; iy++) grid[base + iy * R] = _edtD[iy] * hy2;
    }
  }
  // Pass 3: Z
  for (let iy = 0; iy < R; iy++) {
    for (let ix = 0; ix < R; ix++) {
      const base = iy * R + ix;
      for (let iz = 0; iz < R; iz++) _edtF[iz] = grid[base + iz * R2] * invHz2;
      edt1d(R);
      for (let iz = 0; iz < R; iz++) grid[base + iz * R2] = _edtD[iz] * hz2;
    }
  }
}

// ============================================================================
// SECTION 4: POSED MESH EXTRACTION & 3-AXIS SOLID RASTERIZATION
// ============================================================================
// Evaluates true 4-bone linear-blend skinning on the body + worn garments at
// bake time, then rasterizes 3-axis silhouette intervals so double-walled
// garments (like a lined Viking tunic over bare skin) form a single solid
// interior without internal air pockets that could trap cloth.

interface PosedMeshData {
  /** World-or-root-local posed vertex positions (`vertCount * 3`). */
  readonly pos: Float32Array;
  /** Dominant bone index per vertex (`vertCount`). */
  readonly domBone: Int32Array;
  /** All 4 bone indices per vertex (`vertCount * 4`). */
  readonly boneIdx: Int32Array;
  /** All 4 skin weights per vertex (`vertCount * 4`). */
  readonly weights: Float32Array;
  /** Triangle vertex triplets (`triCount * 3`). */
  readonly tris: Uint32Array;
}

function extractPosedMeshes(
  meshes: readonly SkinnedMesh[],
  bones: readonly Bone[],
  boneInverses: readonly Matrix4[],
  rootInverse: Matrix4,
): PosedMeshData {
  // Precompute `rootInverse * bone.matrixWorld * boneInverse` once per skeleton bone.
  const skinMats = bones.map((b, i) => {
    const m = new Matrix4();
    const inv = boneInverses[i];
    if (b && inv) m.multiplyMatrices(rootInverse, b.matrixWorld).multiply(inv);
    return m.elements;
  });

  let totalVerts = 0;
  let totalTris = 0;
  for (const m of meshes) {
    const p = m.geometry.getAttribute('position');
    if (!p) continue;
    totalVerts += p.count;
    const idx = m.geometry.index;
    totalTris += idx ? Math.floor(idx.count / 3) : Math.floor(p.count / 3);
  }

  const pos = new Float32Array(totalVerts * 3);
  const domBone = new Int32Array(totalVerts);
  const boneIdx = new Int32Array(totalVerts * 4);
  const weights = new Float32Array(totalVerts * 4);
  const tris = new Uint32Array(totalTris * 3);

  let vBase = 0;
  let tBase = 0;
  for (const m of meshes) {
    const g = m.geometry;
    const p = g.getAttribute('position');
    const si = g.getAttribute('skinIndex');
    const sw = g.getAttribute('skinWeight');
    if (!p || !si || !sw) continue;

    for (let v = 0; v < p.count; v++) {
      const bx = p.getX(v);
      const by = p.getY(v);
      const bz = p.getZ(v);
      let px = 0, py = 0, pz = 0;
      let bestK = 0;
      let bestW = -1;
      let wSum = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(v, k);
        const bi = si.getComponent(v, k);
        boneIdx[(vBase + v) * 4 + k] = bi;
        weights[(vBase + v) * 4 + k] = w;
        if (w > bestW) {
          bestW = w;
          bestK = bi;
        }
        if (w > 0 && bi >= 0 && bi < skinMats.length) {
          const e = skinMats[bi];
          px += w * (e[0] * bx + e[4] * by + e[8] * bz + e[12]);
          py += w * (e[1] * bx + e[5] * by + e[9] * bz + e[13]);
          pz += w * (e[2] * bx + e[6] * by + e[10] * bz + e[14]);
          wSum += w;
        }
      }
      if (wSum > 1e-6 && Math.abs(wSum - 1) > 1e-3) {
        px /= wSum;
        py /= wSum;
        pz /= wSum;
      }
      pos[(vBase + v) * 3] = px;
      pos[(vBase + v) * 3 + 1] = py;
      pos[(vBase + v) * 3 + 2] = pz;
      domBone[vBase + v] = bestK;
    }

    const idx = g.index;
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(p.count / 3);
    for (let t = 0; t < triCount; t++) {
      const a = idx ? idx.getX(t * 3) : t * 3;
      const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      tris[(tBase + t) * 3] = vBase + a;
      tris[(tBase + t) * 3 + 1] = vBase + b;
      tris[(tBase + t) * 3 + 2] = vBase + c;
    }
    vBase += p.count;
    tBase += triCount;
  }

  return { pos, domBone, boneIdx, weights, tris };
}

/**
 * 2D ray-triangle intersection in `(u, v)` grid coordinates, returning depth `w`
 * along the ray (`< -1e19` on miss) and the signed normal component along `+w`.
 */
function rayTriOrtho(
  ru: number, rv: number,
  au: number, av: number, aw: number,
  bu: number, bv: number, bw: number,
  cu: number, cv: number, cw: number,
): [hit: boolean, w: number, nw: number] {
  const e1u = bu - au, e1v = bv - av;
  const e2u = cu - au, e2v = cv - av;
  const det = e1u * e2v - e1v * e2u;
  if (Math.abs(det) < 1e-12) return [false, 0, 0];
  const inv = 1 / det;
  const du = ru - au, dv = rv - av;
  const s = (du * e2v - dv * e2u) * inv;
  if (s < -1e-5 || s > 1 + 1e-5) return [false, 0, 0];
  const t = (e1u * dv - e1v * du) * inv;
  if (t < -1e-5 || s + t > 1 + 1e-5) return [false, 0, 0];
  return [true, aw + s * (bw - aw) + t * (cw - aw), det];
}

/**
 * Bake a complete `ClothSdfColliderSet` for a posed character and its visible
 * garments. Call with the skeleton already in its standing reference pose so
 * shoulder, lumbar, buttock, wrist, finger and sole skinning are captured with
 * zero A-pose distortion.
 */
export function bakeClothSdfColliders(
  meshes: readonly SkinnedMesh[],
  bones: readonly Bone[],
  boneInverses: readonly Matrix4[],
  rootMatrixWorld: Matrix4,
  specs: readonly SdfBrickSpec[],
): ClothSdfColliderSet {
  const t0 = performance.now();
  const R = SDF_BRICK_RES;
  const R2 = R * R;
  const R3 = R * R * R;

  const rootInverse = rootMatrixWorld.clone().invert();
  const posed = extractPosedMeshes(meshes, bones, boneInverses, rootInverse);
  const { pos, domBone, boneIdx, weights, tris } = posed;
  const triCount = tris.length / 3;

  // Precompute triangle AABBs once so per-brick filtering is instant.
  const triMinX = new Float32Array(triCount);
  const triMinY = new Float32Array(triCount);
  const triMinZ = new Float32Array(triCount);
  const triMaxX = new Float32Array(triCount);
  const triMaxY = new Float32Array(triCount);
  const triMaxZ = new Float32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    triMinX[t] = Math.min(pos[a], pos[b], pos[c]);
    triMaxX[t] = Math.max(pos[a], pos[b], pos[c]);
    triMinY[t] = Math.min(pos[a + 1], pos[b + 1], pos[c + 1]);
    triMaxY[t] = Math.max(pos[a + 1], pos[b + 1], pos[c + 1]);
    triMinZ[t] = Math.min(pos[a + 2], pos[b + 2], pos[c + 2]);
    triMaxZ[t] = Math.max(pos[a + 2], pos[b + 2], pos[c + 2]);
  }

  const outD2 = new Float64Array(R3);
  const inD2 = new Float64Array(R3);
  const narrowD2 = new Float64Array(R3);
  const insideMask = new Uint8Array(R3);

  const zMin = new Float64Array(R2);
  const zMax = new Float64Array(R2);
  const xMin = new Float64Array(R2);
  const xMax = new Float64Array(R2);

  // 2x2 sub-voxel ray offsets inside each cell so narrow collars, raised belt
  // rims, tunic hem trim, and curved limb silhouettes never slip between rays.
  const SUB_OFFS = [0.25, 0.75] as const;

  const bricks: ClothSdfBrick[] = [];

  for (const spec of specs) {
    // 1. Tight bounding box of vertices belonging to `spec.coreBones` (plus any
    //    configured seam-overlap regions).
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;
    let coreCount = 0;
    const vCount = domBone.length;
    const minYForExtra = spec.extraCoreMinY ?? spec.minRootY;
    const maxYForExtra = spec.extraCoreMaxY ?? spec.maxRootY;
    for (let v = 0; v < vCount; v++) {
      const vx = pos[v * 3], vy = pos[v * 3 + 1], vz = pos[v * 3 + 2];
      let weightedToCore = false;
      if (spec.coreWeightThreshold !== undefined) {
        const v4 = v * 4;
        for (let k = 0; k < 4; k++) {
          if (weights[v4 + k] >= spec.coreWeightThreshold && spec.coreBones.has(boneIdx[v4 + k])) {
            weightedToCore = true;
            break;
          }
        }
      }
      const inExtraAbove =
        spec.extraCoreBonesAboveMinY !== undefined &&
        minYForExtra !== undefined &&
        vy >= minYForExtra &&
        (spec.extraCoreMinX === undefined || vx >= spec.extraCoreMinX) &&
        (spec.extraCoreMaxX === undefined || vx <= spec.extraCoreMaxX) &&
        spec.extraCoreBonesAboveMinY.has(domBone[v]);
      const inExtraBelow =
        spec.extraCoreBonesBelowMaxY !== undefined &&
        maxYForExtra !== undefined &&
        vy <= maxYForExtra &&
        spec.extraCoreBonesBelowMaxY.has(domBone[v]);
      const inCore = spec.coreBones.has(domBone[v]) || weightedToCore || inExtraAbove || inExtraBelow;
      if (!inCore) continue;
      if (spec.maxRootY !== undefined && vy > spec.maxRootY + 0.04) continue;
      if (spec.minRootY !== undefined && vy < spec.minRootY - 0.04) continue;
      if (vx < cMinX) cMinX = vx;
      if (vx > cMaxX) cMaxX = vx;
      if (vy < cMinY) cMinY = vy;
      if (vy > cMaxY) cMaxY = vy;
      if (vz < cMinZ) cMinZ = vz;
      if (vz > cMaxZ) cMaxZ = vz;
      coreCount++;
    }
    if (coreCount === 0) continue;

    // Tight anisotropic brick with 3.5 voxels of air/seam padding on each axis
    // (`R - 7` core span) so narrow limbs get ~4-6 mm cross-sectional voxels
    // instead of wasting 75% of the 32^3 grid on empty side air.
    const spanX = Math.max(0.05, cMaxX - cMinX);
    const spanY = Math.max(0.05, cMaxY - cMinY);
    const spanZ = Math.max(0.05, cMaxZ - cMinZ);
    const hx = spanX / (R - 7);
    const hy = spanY / (R - 7);
    const hz = spanZ / (R - 7);
    const sizeX = R * hx;
    const sizeY = R * hy;
    const sizeZ = R * hz;
    const midX = 0.5 * (cMinX + cMaxX);
    const midY = 0.5 * (cMinY + cMaxY);
    const midZ = 0.5 * (cMinZ + cMaxZ);
    const minX = midX - 0.5 * sizeX;
    const minY = midY - 0.5 * sizeY;
    const minZ = midZ - 0.5 * sizeZ;
    const maxX = minX + sizeX;
    const maxY = minY + sizeY;
    const maxZ = minZ + sizeZ;
    const invHx = 1 / hx;
    const invHy = 1 / hy;
    const invHz = 1 / hz;
    const minH = Math.min(hx, hy, hz);
    const maxH = Math.max(hx, hy, hz);
    const maxVoxelM2 = hx * hx + hy * hy + hz * hz;

    // 2. Collect triangles belonging to `spec.chainBones` (any vertex with weight >= 0.10
    //    on `chainBones`) that overlap this brick's 2D projections for ray-casting.
    const chainTris: number[] = [];
    for (let t = 0; t < triCount; t++) {
      const ox = triMaxX[t] >= minX - hx && triMinX[t] <= maxX + hx;
      const oy = triMaxY[t] >= minY - hy && triMinY[t] <= maxY + hy;
      const oz = triMaxZ[t] >= minZ - hz && triMinZ[t] <= maxZ + hz;
      if ((ox ? 1 : 0) + (oy ? 1 : 0) + (oz ? 1 : 0) < 2) continue;

      let inChain = false;
      for (let corner = 0; corner < 3 && !inChain; corner++) {
        const v4 = tris[t * 3 + corner] * 4;
        for (let k = 0; k < 4; k++) {
          if (weights[v4 + k] >= 0.10 && spec.chainBones.has(boneIdx[v4 + k])) {
            inChain = true;
            break;
          }
        }
      }
      if (inChain) chainTris.push(t);
    }
    if (chainTris.length === 0) continue;

    // 3. Rasterize horizontal 2x2 super-sampled silhouette intervals (`[zMin, zMax]`
    //    and `[xMin, xMax]` per height slice `iy`) and narrow-band exact metric
    //    triangle distances simultaneously.
    zMin.fill(Infinity); zMax.fill(-Infinity);
    xMin.fill(Infinity); xMax.fill(-Infinity);
    narrowD2.fill(INF_D2);

    for (let ti = 0; ti < chainTris.length; ti++) {
      const t = chainTris[ti];
      const ia = tris[t * 3] * 3, ib = tris[t * 3 + 1] * 3, ic = tris[t * 3 + 2] * 3;
      const wax = pos[ia], way = pos[ia + 1], waz = pos[ia + 2];
      const wbx = pos[ib], wby = pos[ib + 1], wbz = pos[ib + 2];
      const wcx = pos[ic], wcy = pos[ic + 1], wcz = pos[ic + 2];

      const ax = (wax - minX) * invHx, ay = (way - minY) * invHy, az = (waz - minZ) * invHz;
      const bx = (wbx - minX) * invHx, by = (wby - minY) * invHy, bz = (wbz - minZ) * invHz;
      const cx = (wcx - minX) * invHx, cy = (wcy - minY) * invHy, cz = (wcz - minZ) * invHz;

      const gx0 = Math.max(0, Math.floor(Math.min(ax, bx, cx) - 0.75));
      const gx1 = Math.min(R - 1, Math.ceil(Math.max(ax, bx, cx) - 0.25));
      const gy0 = Math.max(0, Math.floor(Math.min(ay, by, cy) - 0.75));
      const gy1 = Math.min(R - 1, Math.ceil(Math.max(ay, by, cy) - 0.25));
      const gz0 = Math.max(0, Math.floor(Math.min(az, bz, cz) - 0.75));
      const gz1 = Math.min(R - 1, Math.ceil(Math.max(az, bz, cz) - 0.25));

      // Z-rays over (ix, iy) using 2x2 sub-voxel rays per cell
      for (let iy = gy0; iy <= gy1; iy++) {
        for (let ix = gx0; ix <= gx1; ix++) {
          const cell = iy * R + ix;
          for (let sy = 0; sy < 2; sy++) {
            const ry = iy + SUB_OFFS[sy];
            for (let sx = 0; sx < 2; sx++) {
              const [hit, wz] = rayTriOrtho(ix + SUB_OFFS[sx], ry, ax, ay, az, bx, by, bz, cx, cy, cz);
              if (!hit) continue;
              if (wz < zMin[cell]) zMin[cell] = wz;
              if (wz > zMax[cell]) zMax[cell] = wz;
            }
          }
        }
      }

      // X-rays over (iy, iz) using 2x2 sub-voxel rays per cell
      for (let iz = gz0; iz <= gz1; iz++) {
        for (let iy = gy0; iy <= gy1; iy++) {
          const cell = iz * R + iy;
          for (let sz = 0; sz < 2; sz++) {
            const rz = iz + SUB_OFFS[sz];
            for (let sy = 0; sy < 2; sy++) {
              const [hit, wx] = rayTriOrtho(iy + SUB_OFFS[sy], rz, ay, az, ax, by, bz, bx, cy, cz, cx);
              if (!hit) continue;
              if (wx < xMin[cell]) xMin[cell] = wx;
              if (wx > xMax[cell]) xMax[cell] = wx;
            }
          }
        }
      }

      // Narrow-band exact metric point-triangle squared distance (meters^2)
      const bandM = 2.0 * maxH;
      if (triMaxX[t] < minX - bandM || triMinX[t] > maxX + bandM) continue;
      if (triMaxY[t] < minY - bandM || triMinY[t] > maxY + bandM) continue;
      if (triMaxZ[t] < minZ - bandM || triMinZ[t] > maxZ + bandM) continue;

      const nx0 = Math.max(0, Math.floor((Math.min(wax, wbx, wcx) - bandM - minX) * invHx));
      const nx1 = Math.min(R - 1, Math.ceil((Math.max(wax, wbx, wcx) + bandM - minX) * invHx));
      const ny0 = Math.max(0, Math.floor((Math.min(way, wby, wcy) - bandM - minY) * invHy));
      const ny1 = Math.min(R - 1, Math.ceil((Math.max(way, wby, wcy) + bandM - minY) * invHy));
      const nz0 = Math.max(0, Math.floor((Math.min(waz, wbz, wcz) - bandM - minZ) * invHz));
      const nz1 = Math.min(R - 1, Math.ceil((Math.max(waz, wbz, wcz) + bandM - minZ) * invHz));

      // Triangle-only invariants; voxel coordinates and exact narrow-band predicate remain unchanged.
      const abx = wbx - wax, aby = wby - way, abz = wbz - waz;
      const acx = wcx - wax, acy = wcy - way, acz = wcz - waz;
      const tx = aby * acz - abz * acy;
      const ty = abz * acx - abx * acz;
      const tz = abx * acy - aby * acx;
      const tl2 = tx * tx + ty * ty + tz * tz;
      for (let iz = nz0; iz <= nz1; iz++) {
        const pz = minZ + (iz + 0.5) * hz;
        for (let iy = ny0; iy <= ny1; iy++) {
          const py = minY + (iy + 0.5) * hy;
          const row = iz * R2 + iy * R;
          for (let ix = nx0; ix <= nx1; ix++) {
            const px = minX + (ix + 0.5) * hx;
            let distanceSq: number;
            narrowDistance: {
                const apx = px - wax, apy = py - way, apz = pz - waz;
                const d1 = abx * apx + aby * apy + abz * apz;
                const dotAC = acx * apx + acy * apy + acz * apz;
                if (d1 <= 0 && dotAC <= 0) {
                  distanceSq = apx * apx + apy * apy + apz * apz;
                  break narrowDistance;
                }

                const bpx = px - wbx, bpy = py - wby, bpz = pz - wbz;
                const d3 = abx * bpx + aby * bpy + abz * bpz;
                const d4 = acx * bpx + acy * bpy + acz * bpz;
                if (d3 >= 0 && d4 <= d3) {
                  distanceSq = bpx * bpx + bpy * bpy + bpz * bpz;
                  break narrowDistance;
                }

                const vc = d1 * d4 - d3 * dotAC;
                if (vc <= 0 && d1 >= 0 && d3 <= 0) {
                  const v = d1 / (d1 - d3);
                  const dx = px - (wax + v * abx), dy = py - (way + v * aby), dz = pz - (waz + v * abz);
                  distanceSq = dx * dx + dy * dy + dz * dz;
                  break narrowDistance;
                }

                const cpx = px - wcx, cpy = py - wcy, cpz = pz - wcz;
                const d5 = abx * cpx + aby * cpy + abz * cpz;
                const d6 = acx * cpx + acy * cpy + acz * cpz;
                if (d6 >= 0 && d5 <= d6) {
                  distanceSq = cpx * cpx + cpy * cpy + cpz * cpz;
                  break narrowDistance;
                }

                const vb = d5 * dotAC - d1 * d6;
                if (vb <= 0 && dotAC >= 0 && d6 <= 0) {
                  const w = dotAC / (dotAC - d6);
                  const dx = px - (wax + w * acx), dy = py - (way + w * acy), dz = pz - (waz + w * acz);
                  distanceSq = dx * dx + dy * dy + dz * dz;
                  break narrowDistance;
                }

                const va = d3 * d6 - d5 * d4;
                if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
                  const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
                  const dx = px - (wbx + w * (wcx - wbx)), dy = py - (wby + w * (wcy - wby)), dz = pz - (wbz + w * (wcz - wbz));
                  distanceSq = dx * dx + dy * dy + dz * dz;
                  break narrowDistance;
                }

                if (tl2 < 1e-20) {
                  distanceSq = apx * apx + apy * apy + apz * apz;
                  break narrowDistance;
                }
                const dot = apx * tx + apy * ty + apz * tz;
                distanceSq = (dot * dot) / tl2;
                break narrowDistance;
            }
            if (distanceSq < narrowD2[row + ix]) narrowD2[row + ix] = distanceSq;
          }
        }
      }
    }

    // 4. Classify inside vs outside across all `R^3` voxels using the horizontal
    //    cross-sectional visual hull `[xLo, xHi] ∩ [zLo, zHi]` at each height `iy`.
    insideMask.fill(0);
    for (let iz = 0; iz < R; iz++) {
      const gz = iz + 0.5;
      for (let iy = 0; iy < R; iy++) {
        const xCell = iz * R + iy;
        const xLo = xMin[xCell], xHi = xMax[xCell];
        if (!(xLo <= xHi)) continue;
        const row = iz * R2 + iy * R;
        for (let ix = 0; ix < R; ix++) {
          const gx = ix + 0.5;
          if (gx < xLo || gx > xHi) continue;
          const zCell = iy * R + ix;
          if (gz < zMin[zCell] || gz > zMax[zCell]) continue;
          insideMask[row + ix] = 1;
        }
      }
    }

    // 5. Seed dual metric 3D EDTs (`outD2` for exterior, `inD2` for interior) in meters^2.
    outD2.fill(INF_D2);
    inD2.fill(INF_D2);
    for (let iz = 0; iz < R; iz++) {
      for (let iy = 0; iy < R; iy++) {
        const row = iz * R2 + iy * R;
        for (let ix = 0; ix < R; ix++) {
          const idx = row + ix;
          const ins = insideMask[idx];
          let boundary = false;
          if (ix > 0 && insideMask[idx - 1] !== ins) boundary = true;
          else if (ix + 1 < R && insideMask[idx + 1] !== ins) boundary = true;
          else if (iy > 0 && insideMask[idx - R] !== ins) boundary = true;
          else if (iy + 1 < R && insideMask[idx + R] !== ins) boundary = true;
          else if (iz > 0 && insideMask[idx - R2] !== ins) boundary = true;
          else if (iz + 1 < R && insideMask[idx + R2] !== ins) boundary = true;

          if (ins === 1) {
            outD2[idx] = 0;
            if (boundary) inD2[idx] = Math.min(maxVoxelM2, narrowD2[idx]);
          } else {
            inD2[idx] = 0;
            if (boundary) outD2[idx] = Math.min(maxVoxelM2, narrowD2[idx]);
            else if (narrowD2[idx] < 0.5 * maxVoxelM2) {
              outD2[idx] = narrowD2[idx];
            }
          }
        }
      }
    }

    edt3dMetric(outD2, R, hx, hy, hz);
    edt3dMetric(inD2, R, hx, hy, hz);

    // Keep exact metric distance to the real skin/garment triangles (`ridgeBiasM = 0`)
    // so the `d = 0` isosurface sits flush on the actual mesh instead of inflating
    // outward by a fraction of a voxel.
    const exactBandM2 = 4.0 * maxVoxelM2;
    const dist = new Float32Array(R3);
    const half = new Uint16Array(R3);
    for (let i = 0; i < R3; i++) {
      let dMeters: number;
      if (insideMask[i] === 1) {
        dMeters = -Math.max(0.05 * minH, Math.sqrt(inD2[i]));
      } else {
        const edtOut = Math.sqrt(outD2[i]);
        const exactOut = narrowD2[i] < exactBandM2 ? Math.sqrt(narrowD2[i]) : Infinity;
        dMeters = Math.min(edtOut, exactOut);
      }
      dist[i] = dMeters;
      half[i] = floatToHalfBits(dMeters);
    }

    const bone = bones[spec.boneIndex];
    const bakeBoneMatrix = new Matrix4().multiplyMatrices(rootInverse, bone.matrixWorld);
    const bakeBoneInverse = bakeBoneMatrix.invert();

    const padU = 1.5 / R;
    const effMinX = spec.minRootX ?? cMinX - spec.margin - 2.5 * hx;
    const effMaxX = spec.maxRootX ?? cMaxX + spec.margin + 2.5 * hx;
    const uMinX = Math.max(padU, Math.min(1 - padU, (effMinX - minX) / sizeX));
    const uMaxX = Math.max(uMinX, Math.min(1 - padU, (effMaxX - minX) / sizeX));
    const uMinY =
      spec.minRootY !== undefined
        ? Math.max(padU, Math.min(1 - padU, (spec.minRootY - minY) / sizeY))
        : padU;
    const uMaxY =
      spec.maxRootY !== undefined
        ? Math.max(uMinY, Math.min(1 - padU, (spec.maxRootY - minY) / sizeY))
        : 1 - padU;

    bricks.push({
      id: spec.id,
      boneIndex: spec.boneIndex,
      bakeBoneInverse,
      min: [minX, minY, minZ],
      size: [sizeX, sizeY, sizeZ],
      voxelSize: [hx, hy, hz],
      sizeM: sizeY,
      voxelSizeM: hy,
      margin: spec.margin,
      pushWeight: spec.pushWeight,
      uMinX,
      uMaxX,
      uMinY,
      uMaxY,
      dist,
      half,
    });
  }

  return { bricks, bakeMs: performance.now() - t0 };
}

// ============================================================================
// SECTION 5: RUNTIME POSING & CPU TRILINEAR SAMPLING
// ============================================================================
// Packs 8 `vec4` texels per brick per frame (`poseSdfBricks`) and provides the
// matching CPU trilinear evaluator (`sdfClearanceOf` / `sdfSurfaceNormalAt`).

const _worldFromBake = new Matrix4();
const _bakeFromWorld = new Matrix4();
const _ax = new Vector3();
const _ay = new Vector3();
const _az = new Vector3();

/**
 * Write every SDF brick's live posed GPU metadata (`SDF_BRICK_STRIDE = 32` floats
 * per brick) into `out` starting at brick slot `atlasStartBrick`.
 */
export function poseSdfBricks(
  bricks: readonly ClothSdfBrick[],
  bones: readonly Bone[],
  out: Float32Array,
  atlasStartBrick: number,
  atlasDim: readonly [number, number, number],
): void {
  const [atlasW, atlasH, atlasD] = atlasDim;
  const invW = 1 / atlasW;
  const invH = 1 / atlasH;
  const invD = 1 / atlasD;

  for (let i = 0; i < bricks.length; i++) {
    const b = bricks[i];
    const bone = bones[b.boneIndex];
    _worldFromBake.multiplyMatrices(bone.matrixWorld, b.bakeBoneInverse);
    _bakeFromWorld.copy(_worldFromBake).invert();

    const invLx = 1 / b.size[0];
    const invLy = 1 / b.size[1];
    const invLz = 1 / b.size[2];
    const [hx, hy, hz] = b.voxelSize;
    const minH = Math.min(hx, hy, hz);
    const e = _bakeFromWorld.elements;
    // Column-major `e`: `p_bake = M * p_world`
    const o = i * SDF_BRICK_STRIDE;
    out[o + 0] = e[0] * invLx;
    out[o + 1] = e[4] * invLx;
    out[o + 2] = e[8] * invLx;
    out[o + 3] = (e[12] - b.min[0]) * invLx;

    out[o + 4] = e[1] * invLy;
    out[o + 5] = e[5] * invLy;
    out[o + 6] = e[9] * invLy;
    out[o + 7] = (e[13] - b.min[1]) * invLy;

    out[o + 8] = e[2] * invLz;
    out[o + 9] = e[6] * invLz;
    out[o + 10] = e[10] * invLz;
    out[o + 11] = (e[14] - b.min[2]) * invLz;

    const we = _worldFromBake.elements;
    _ax.set(we[0], we[1], we[2]).normalize().multiplyScalar(minH / hx);
    _ay.set(we[4], we[5], we[6]).normalize().multiplyScalar(minH / hy);
    _az.set(we[8], we[9], we[10]).normalize().multiplyScalar(minH / hz);

    out[o + 12] = _ax.x;
    out[o + 13] = _ax.y;
    out[o + 14] = _ax.z;
    out[o + 15] = b.margin;

    out[o + 16] = _ay.x;
    out[o + 17] = _ay.y;
    out[o + 18] = _ay.z;
    out[o + 19] = b.pushWeight;

    out[o + 20] = _az.x;
    out[o + 21] = _az.y;
    out[o + 22] = _az.z;
    out[o + 23] = b.sizeM;

    const slot = atlasStartBrick + i;
    const bx = (slot % SDF_ATLAS_BRICKS_X) * SDF_BRICK_RES;
    const by = (Math.floor(slot / SDF_ATLAS_BRICKS_X) % SDF_ATLAS_BRICKS_Y) * SDF_BRICK_RES;
    const bz = Math.floor(slot / (SDF_ATLAS_BRICKS_X * SDF_ATLAS_BRICKS_Y)) * SDF_BRICK_RES;

    out[o + 24] = bx;
    out[o + 25] = by;
    out[o + 26] = bz;
    out[o + 27] = Math.round(b.uMinX * 1000) * 2048 + Math.round(b.uMaxX * 1000);

    out[o + 28] = invW;
    out[o + 29] = invH;
    out[o + 30] = invD;
    out[o + 31] = Math.round(b.uMinY * 1000) * 2048 + Math.round(b.uMaxY * 1000);
  }
}

/** Sample one `ClothSdfBrick` trilinearly at unit coordinates `(ux, uy, uz)` in `[0, 1]^3`. */
export function sampleBrickUnit(brick: ClothSdfBrick, ux: number, uy: number, uz: number): number {
  const R = SDF_BRICK_RES;
  const R2 = R * R;
  const gx = Math.max(0, Math.min(R - 1.0001, ux * R - 0.5));
  const gy = Math.max(0, Math.min(R - 1.0001, uy * R - 0.5));
  const gz = Math.max(0, Math.min(R - 1.0001, uz * R - 0.5));
  const ix = Math.floor(gx), iy = Math.floor(gy), iz = Math.floor(gz);
  const fx = gx - ix, fy = gy - iy, fz = gz - iz;
  const d = brick.dist;
  const i000 = iz * R2 + iy * R + ix;
  const c00 = d[i000] * (1 - fx) + d[i000 + 1] * fx;
  const c10 = d[i000 + R] * (1 - fx) + d[i000 + R + 1] * fx;
  const c01 = d[i000 + R2] * (1 - fx) + d[i000 + R2 + 1] * fx;
  const c11 = d[i000 + R2 + R] * (1 - fx) + d[i000 + R2 + R + 1] * fx;
  const c0 = c00 * (1 - fy) + c10 * fy;
  const c1 = c01 * (1 - fy) + c11 * fy;
  return c0 * (1 - fz) + c1 * fz;
}

/**
 * Signed clearance (meters) from world point `(px, py, pz)` to posed brick `k`'s
 * margin surface (`d - margin`: negative = inside margin/skin, `0` = resting on
 * cloth margin, positive = clear). Returns `+Infinity` when outside the brick's
 * active volume, matching `pushOutSdf` in `clothShaders.ts`.
 */
export function sdfClearanceOf(
  brick: ClothSdfBrick,
  posedMeta: Float32Array,
  k: number,
  px: number,
  py: number,
  pz: number,
): number {
  const o = k * SDF_BRICK_STRIDE;
  const ux = posedMeta[o] * px + posedMeta[o + 1] * py + posedMeta[o + 2] * pz + posedMeta[o + 3];
  const uy = posedMeta[o + 4] * px + posedMeta[o + 5] * py + posedMeta[o + 6] * pz + posedMeta[o + 7];
  const uz = posedMeta[o + 8] * px + posedMeta[o + 9] * py + posedMeta[o + 10] * pz + posedMeta[o + 11];
  const pad = 1.5 / SDF_BRICK_RES;
  const xGate = Math.round(posedMeta[o + 27]);
  const uMinX = Math.floor(xGate / 2048) * 0.001;
  const uMaxX = (xGate % 2048) * 0.001;
  const yGate = Math.round(posedMeta[o + 31]);
  const uMinY = Math.floor(yGate / 2048) * 0.001;
  const uMaxY = (yGate % 2048) * 0.001;
  if (ux < uMinX || ux > uMaxX || uy < uMinY || uy > uMaxY || uz < pad || uz > 1 - pad) {
    return Infinity;
  }
  return sampleBrickUnit(brick, ux, uy, uz) - posedMeta[o + 15];
}

/**
 * Sample the smooth outward unit normal of a baked SDF set at bake-space point
 * `(x, y, z)` (used to orient shoulder brooches flat on the real back/tunic).
 */
export function sdfBakeNormalAt(
  sdf: ClothSdfColliderSet,
  x: number,
  y: number,
  z: number,
  preferredBrickId?: string,
): Vector3 {
  let target: ClothSdfBrick | undefined = preferredBrickId
    ? sdf.bricks.find((b) => b.id === preferredBrickId)
    : undefined;
  if (!target) {
    let bestD = Infinity;
    for (const b of sdf.bricks) {
      const ux = (x - b.min[0]) / b.size[0];
      const uy = (y - b.min[1]) / b.size[1];
      const uz = (z - b.min[2]) / b.size[2];
      if (ux < 0.05 || ux > 0.95 || uy < 0.05 || uy > 0.95 || uz < 0.05 || uz > 0.95) continue;
      const d = Math.abs(sampleBrickUnit(b, ux, uy, uz));
      if (d < bestD) { bestD = d; target = b; }
    }
  }
  if (!target) return new Vector3(0, 0, -1);
  const ux = Math.max(0.05, Math.min(0.95, (x - target.min[0]) / target.size[0]));
  const uy = Math.max(0.05, Math.min(0.95, (y - target.min[1]) / target.size[1]));
  const uz = Math.max(0.05, Math.min(0.95, (z - target.min[2]) / target.size[2]));
  const eps = 0.75 / SDF_BRICK_RES;
  const d0 = sampleBrickUnit(target, ux + eps, uy - eps, uz - eps);
  const d1 = sampleBrickUnit(target, ux - eps, uy - eps, uz + eps);
  const d2 = sampleBrickUnit(target, ux - eps, uy + eps, uz - eps);
  const d3 = sampleBrickUnit(target, ux + eps, uy + eps, uz + eps);
  const [hx, hy, hz] = target.voxelSize;
  const g = new Vector3((d0 - d1 - d2 + d3) / hx, (-d0 - d1 + d2 + d3) / hy, (-d0 + d1 - d2 + d3) / hz);
  return g.lengthSq() > 1e-12 ? g.normalize() : new Vector3(0, 0, -1);
}

// ============================================================================
// SECTION 6: MARCHING-SQUARES SHELL CONTOUR EXTRACTION (FOR `&shell=1`)
// ============================================================================
// Extracts crisp cross-section contour rings + sagittal/coronal profile ribs
// directly from `brick.dist - isoLevel` so "Show Collision Shell" draws the
// exact 3D SDF surface the GPU cloth solver collides against.

const MS_EDGES: ReadonlyArray<readonly number[]> = [
  [],
  [0, 3],
  [0, 1],
  [1, 3],
  [1, 2],
  [0, 1, 2, 3],
  [0, 2],
  [2, 3],
  [2, 3],
  [0, 2],
  [0, 3, 1, 2],
  [1, 2],
  [1, 3],
  [0, 1],
  [0, 3],
  [],
];

/**
 * Extract `LineSegments` vertex pairs (`[x0,y0,z0, x1,y1,z1, ...]`) in bake-time
 * root-local meters along the `d = brick.margin` collision isosurface of `brick`.
 */
export function extractSdfBrickContourSegments(brick: ClothSdfBrick): Float32Array {
  const R = SDF_BRICK_RES;
  const R2 = R * R;
  const [hx, hy, hz] = brick.voxelSize;
  const [minX, minY, minZ] = brick.min;
  const iso = brick.margin;
  const verts: number[] = [];

  const edgePt = (
    edge: number,
    u0: number,
    v0: number,
    d00: number,
    d10: number,
    d11: number,
    d01: number,
  ): [number, number] => {
    switch (edge) {
      case 0: {
        const t = Math.max(0, Math.min(1, d00 / (d00 - d10 || 1e-9)));
        return [u0 + t, v0];
      }
      case 1: {
        const t = Math.max(0, Math.min(1, d10 / (d10 - d11 || 1e-9)));
        return [u0 + 1, v0 + t];
      }
      case 2: {
        const t = Math.max(0, Math.min(1, d01 / (d01 - d11 || 1e-9)));
        return [u0 + t, v0 + 1];
      }
      default: {
        const t = Math.max(0, Math.min(1, d00 / (d00 - d01 || 1e-9)));
        return [u0, v0 + t];
      }
    }
  };

  const ixLo = Math.max(1, Math.floor(brick.uMinX * R));
  const ixHi = Math.min(R - 2, Math.ceil(brick.uMaxX * R));
  const iyLo = Math.max(1, Math.floor(brick.uMinY * R));
  const iyHi = Math.min(R - 2, Math.ceil(brick.uMaxY * R));

  // Horizontal Y-slices every 3 voxels within the brick's active `[uMinX..uMaxX, uMinY..uMaxY]` gate
  for (let iy = iyLo; iy <= iyHi; iy += 3) {
    const wy = minY + (iy + 0.5) * hy;
    for (let iz = 1; iz < R - 2; iz++) {
      for (let ix = ixLo; ix < ixHi; ix++) {
        const d00 = brick.dist[iz * R2 + iy * R + ix] - iso;
        const d10 = brick.dist[iz * R2 + iy * R + ix + 1] - iso;
        const d11 = brick.dist[(iz + 1) * R2 + iy * R + ix + 1] - iso;
        const d01 = brick.dist[(iz + 1) * R2 + iy * R + ix] - iso;
        const mask = (d00 < 0 ? 1 : 0) | (d10 < 0 ? 2 : 0) | (d11 < 0 ? 4 : 0) | (d01 < 0 ? 8 : 0);
        const segs = MS_EDGES[mask];
        for (let s = 0; s < segs.length; s += 2) {
          const [ax, az] = edgePt(segs[s], ix + 0.5, iz + 0.5, d00, d10, d11, d01);
          const [bx, bz] = edgePt(segs[s + 1], ix + 0.5, iz + 0.5, d00, d10, d11, d01);
          verts.push(minX + ax * hx, wy, minZ + az * hz, minX + bx * hx, wy, minZ + bz * hz);
        }
      }
    }
  }

  // Two longitudinal meridian slices (central sagittal X-slice + coronal Z-slice)
  // within `[ixLo..ixHi, iyLo..iyHi]` so every brick reads as a connected 3D volume.
  const midSliceX = Math.max(ixLo, Math.min(ixHi, Math.round(0.5 * (ixLo + ixHi))));
  const midSliceZ = R >> 1;
  const wx = minX + (midSliceX + 0.5) * hx;
  for (let iz = 1; iz < R - 2; iz++) {
    for (let iy = iyLo; iy < iyHi; iy++) {
      const d00 = brick.dist[iz * R2 + iy * R + midSliceX] - iso;
      const d10 = brick.dist[iz * R2 + (iy + 1) * R + midSliceX] - iso;
      const d11 = brick.dist[(iz + 1) * R2 + (iy + 1) * R + midSliceX] - iso;
      const d01 = brick.dist[(iz + 1) * R2 + iy * R + midSliceX] - iso;
      const mask = (d00 < 0 ? 1 : 0) | (d10 < 0 ? 2 : 0) | (d11 < 0 ? 4 : 0) | (d01 < 0 ? 8 : 0);
      const segs = MS_EDGES[mask];
      for (let s = 0; s < segs.length; s += 2) {
        const [ay, az] = edgePt(segs[s], iy + 0.5, iz + 0.5, d00, d10, d11, d01);
        const [by, bz] = edgePt(segs[s + 1], iy + 0.5, iz + 0.5, d00, d10, d11, d01);
        verts.push(wx, minY + ay * hy, minZ + az * hz, wx, minY + by * hy, minZ + bz * hz);
      }
    }
  }

  const wz = minZ + (midSliceZ + 0.5) * hz;
  for (let iy = iyLo; iy < iyHi; iy++) {
    for (let ix = ixLo; ix < ixHi; ix++) {
      const d00 = brick.dist[midSliceZ * R2 + iy * R + ix] - iso;
      const d10 = brick.dist[midSliceZ * R2 + iy * R + ix + 1] - iso;
      const d11 = brick.dist[midSliceZ * R2 + (iy + 1) * R + ix + 1] - iso;
      const d01 = brick.dist[midSliceZ * R2 + (iy + 1) * R + ix] - iso;
      const mask = (d00 < 0 ? 1 : 0) | (d10 < 0 ? 2 : 0) | (d11 < 0 ? 4 : 0) | (d01 < 0 ? 8 : 0);
      const segs = MS_EDGES[mask];
      for (let s = 0; s < segs.length; s += 2) {
        const [ax, ay] = edgePt(segs[s], ix + 0.5, iy + 0.5, d00, d10, d11, d01);
        const [bx, by] = edgePt(segs[s + 1], ix + 0.5, iy + 0.5, d00, d10, d11, d01);
        verts.push(minX + ax * hx, minY + ay * hy, wz, minX + bx * hx, minY + by * hy, wz);
      }
    }
  }

  return new Float32Array(verts);
}
