/**
 * @file liveSkinnedSdf.ts — General GPU live-skinned 3D Signed Distance & Surface
 * Velocity Field for cloth collision against arbitrary deforming models and clothes.
 *
 * ============================================================================
 * FILE HEADER
 * ============================================================================
 * WHAT THIS FILE DOES:
 *   Turns ANY set of animated Three.js `SkinnedMesh` objects (a character's body
 *   plus whatever tunic, belt, skirt, trousers, armor, or boots they are wearing)
 *   into a live, watertight 3D Signed Distance & Surface-Velocity Field on the GPU
 *   every frame — with zero bone-name tables, zero garment-specific curtains, and
 *   zero front/back direction assumptions.
 *
 * WHY IT EXISTS:
 *   Rigid per-bone colliders (boxes, capsules, or rigid per-bone voxel bricks) break
 *   whenever a garment or joint deforms across multiple bones via 4-bone Linear Blend
 *   Skinning ("LBS") — for example, a Viking tunic skirt stretching smoothly between
 *   two striding thighs, an armpit opening during a sword slash, or a bending knee.
 *   Approximating those multi-bone deformations with rigid pieces leads to endless
 *   per-pose microfixes.
 *
 *   Instead, this module solves model-vs-cloth collision from first principles:
 *     1. Once at load / outfit change (`buildSkinnedSurfaceSamples`), it subdivides
 *        every triangle of the body and visible garments into a uniform <= 6.5 mm
 *        surface point cloud carrying each sample's exact bind position, 4 bone
 *        indices, and 4 skin weights.
 *     2. Every frame on the GPU (`LiveSkinnedSdfRenderer.update`), it:
 *        - Skins all surface samples with exact 4-bone LBS (both current pose and
 *          previous-frame pose, giving exact 3D surface displacement `vSurf`) and
 *          splats them into a 64x96x64 tiled-3D voxel grid (`512x768` RGBA32F).
 *        - Runs a 6-pass 3D Jump Flooding Algorithm ("JFA") so every voxel knows
 *          the exact float32 world coordinates of the nearest skinned mesh point.
 *        - Classifies inside vs. outside via 14-direction sphere-traced escape rays
 *          (automatically sealing closed bodies, stretched tunic skirts, and double-
 *          walled garments without relying on triangle winding or normals).
 *        - Runs a 5-pass interior JFA from the outer boundary so interior signed
 *          distance decreases monotonically into the core and its gradient always
 *          points straight out of the outermost visible garment.
 *
 * HOW IT CONNECTS TO THE SYSTEM:
 *   - Built & owned by `ClothSystem` (`clothSystem.ts`), keyed per character/outfit.
 *   - Sampled in `CONTACT_FRAGMENT` (`clothShaders.ts`) for swept kinematic surface
 *     contact, surface friction, and smooth trilinear push-out, alongside exact
 *     intra-garment cloth self-collision.
 * ============================================================================
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 26/11/2026, 00:46:27
 * Dependents: systems/entities3d/three/cloth/clothShaders.ts, systems/entities3d/three/cloth/clothSystem.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  BackSide,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  FloatType,
  GLSL3,
  Group,
  LessEqualDepth,
  Matrix4,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  PlaneGeometry,
  Points,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type Bone,
  type SkinnedMesh,
  type WebGLRenderer,
} from 'three';

// ============================================================================
// Grid Constants (96 x 144 x 96 Voxels Packed in 8 x 12 Tiles = 768 x 1728 2D)
// ============================================================================
// Packing the 1.33M-voxel 3D volume (~8 mm x 11 mm x 8 mm cells around a posed
// character) into a 768x1728 2D float render target lets WebGL2 update the
// entire fine-grained 3D field in single fullscreen quad passes with zero
// per-slice framebuffer rebinding.
// ============================================================================

export const LIVE_SDF_NX = 96;
export const LIVE_SDF_NY = 144;
export const LIVE_SDF_NZ = 96;
export const LIVE_SDF_TILES_X = 8;
export const LIVE_SDF_TILES_Y = 12;
export const LIVE_SDF_TEX_W = LIVE_SDF_NX * LIVE_SDF_TILES_X; // 768
export const LIVE_SDF_TEX_H = LIVE_SDF_NY * LIVE_SDF_TILES_Y; // 1728

/** Maximum skeleton bones supported per skinned character (`4` RGBA32F texels per bone). */
export const MAX_LIVE_SDF_BONES = 256;

// ============================================================================
// Skinned Surface Point-Cloud Sampler (Runs Once on Load / Outfit Toggle)
// ============================================================================
// Subdivides every triangle of every visible SkinnedMesh until no point on any
// triangle stands farther than ~4 mm from a sample, then deduplicates samples
// on a fine 3.8 mm 3D spatial grid so thin collars, belt rims, tunic hems,
// fingers, and boots form a gap-free 4-bone-skinned collision surface.
// ============================================================================

export interface SkinnedSurfaceCloud {
  readonly geometry: BufferGeometry;
  readonly sampleCount: number;
}

/**
 * Sample every triangle of `meshes` into a dense 4-bone-skinned `BufferGeometry`
 * ready for single-draw `gl.POINTS` GPU skinning.
 */
export function buildSkinnedSurfaceSamples(meshes: readonly SkinnedMesh[]): SkinnedSurfaceCloud {
  // Maximum triangle edge length before subdivision (meters). At 5.5 mm max edge,
  // every point on a triangle lies within <= 3.2 mm of a sample point.
  const maxEdgeM = 0.0055;
  // Spatial deduplication cell size (meters) in bind space so overlapping inner
  // skin / garment vertices stay compact without creating > 4.2 mm gaps.
  const cellM = 0.0035;
  const invCell = 1 / cellM;
  const occupied = new Set<number>();

  const outPos: number[] = [];
  const outIdx: number[] = [];
  const outWgt: number[] = [];

  const hashCell = (x: number, y: number, z: number): number => {
    const ix = Math.floor(x * invCell) + 4096;
    const iy = Math.floor(y * invCell) + 4096;
    const iz = Math.floor(z * invCell) + 4096;
    // 13 bits per axis = 39 bits (well inside JS 53-bit safe integer precision)
    return ix + iy * 8192 + iz * 67108864;
  };

  // Emit one barycentrically blended sample inside triangle `(v0, v1, v2)`.
  // Picks the top 4 bone influences from the 12 corner weights (`3 corners x 4`)
  // and normalizes them so multi-bone seam triangles skin identically to Three.js!
  const candBi = new Int32Array(12);
  const candBw = new Float32Array(12);

  const emitBary = (
    p: BufferAttribute,
    si: BufferAttribute,
    sw: BufferAttribute,
    i0: number,
    i1: number,
    i2: number,
    b0: number,
    b1: number,
    b2: number,
  ): void => {
    const x = p.getX(i0) * b0 + p.getX(i1) * b1 + p.getX(i2) * b2;
    const y = p.getY(i0) * b0 + p.getY(i1) * b1 + p.getY(i2) * b2;
    const z = p.getZ(i0) * b0 + p.getZ(i1) * b1 + p.getZ(i2) * b2;
    const key = hashCell(x, y, z);
    if (occupied.has(key)) return;
    occupied.add(key);

    let nCand = 0;
    const accumCorner = (vi: number, bary: number): void => {
      if (bary <= 1e-5) return;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(vi, k) * bary;
        if (w <= 1e-5) continue;
        const bi = si.getComponent(vi, k);
        let merged = false;
        for (let c = 0; c < nCand; c++) {
          if (candBi[c] === bi) {
            candBw[c] += w;
            merged = true;
            break;
          }
        }
        if (!merged && nCand < 12) {
          candBi[nCand] = bi;
          candBw[nCand] = w;
          nCand++;
        }
      }
    };
    accumCorner(i0, b0);
    accumCorner(i1, b1);
    accumCorner(i2, b2);

    // Partial selection sort for top 4 bone weights
    for (let a = 0; a < 4 && a < nCand; a++) {
      let best = a;
      for (let b = a + 1; b < nCand; b++) {
        if (candBw[b] > candBw[best]) best = b;
      }
      if (best !== a) {
        const tb = candBi[a]; candBi[a] = candBi[best]; candBi[best] = tb;
        const tw = candBw[a]; candBw[a] = candBw[best]; candBw[best] = tw;
      }
    }

    const w0 = nCand > 0 ? candBw[0] : 1;
    const w1 = nCand > 1 ? candBw[1] : 0;
    const w2 = nCand > 2 ? candBw[2] : 0;
    const w3 = nCand > 3 ? candBw[3] : 0;
    const wSum = w0 + w1 + w2 + w3 || 1;

    outPos.push(x, y, z);
    outIdx.push(
      nCand > 0 ? candBi[0] : 0,
      nCand > 1 ? candBi[1] : 0,
      nCand > 2 ? candBi[2] : 0,
      nCand > 3 ? candBi[3] : 0,
    );
    outWgt.push(w0 / wSum, w1 / wSum, w2 / wSum, w3 / wSum);
  };

  // Process garments before bare body so when a garment sits tightly on skin,
  // the outer garment sample claims any shared 4.2 mm cell first.
  const ordered = meshes.length > 1 ? [...meshes.slice(1), meshes[0]] : meshes;

  for (const mesh of ordered) {
    const g = mesh.geometry;
    const p = g.getAttribute('position') as BufferAttribute | undefined;
    const si = g.getAttribute('skinIndex') as BufferAttribute | undefined;
    const sw = g.getAttribute('skinWeight') as BufferAttribute | undefined;
    if (!p || !si || !sw) continue;

    const index = g.index;
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(p.count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

      const x0 = p.getX(i0), y0 = p.getY(i0), z0 = p.getZ(i0);
      const x1 = p.getX(i1), y1 = p.getY(i1), z1 = p.getZ(i1);
      const x2 = p.getX(i2), y2 = p.getY(i2), z2 = p.getZ(i2);

      const e01 = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
      const e12 = Math.hypot(x2 - x1, y2 - y1, z2 - z1);
      const e20 = Math.hypot(x0 - x2, y0 - y2, z0 - z2);
      const maxE = Math.max(e01, e12, e20);
      const divs = Math.min(16, Math.max(1, Math.ceil(maxE / maxEdgeM)));

      for (let u = 0; u <= divs; u++) {
        for (let v = 0; v <= divs - u; v++) {
          const b1 = u / divs;
          const b2 = v / divs;
          const b0 = 1 - b1 - b2;
          emitBary(p, si, sw, i0, i1, i2, b0, b1, b2);
        }
      }
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(outPos), 3));
  geometry.setAttribute('aSkinIndex', new BufferAttribute(new Float32Array(outIdx), 4));
  geometry.setAttribute('aSkinWeight', new BufferAttribute(new Float32Array(outWgt), 4));

  return {
    geometry,
    sampleCount: outPos.length / 3,
  };
}

// ============================================================================
// Shared GLSL Grid & Velocity Packing Helpers
// ============================================================================
// Packs 3D frame displacement `[-0.25 m, +0.25 m]^3` into a single positive
// 24-bit integer float (`>= 1.0`, while `0.0` marks an empty voxel) so one
// `RGBA32F` JFA buffer carries both exact `sPos.xyz` and `vSurf.xyz`!
// ============================================================================

export const LIVE_SDF_GLSL_COMMON = /* glsl */ `
const int LIVE_NX = ${LIVE_SDF_NX};
const int LIVE_NY = ${LIVE_SDF_NY};
const int LIVE_NZ = ${LIVE_SDF_NZ};
const int LIVE_TILES_X = ${LIVE_SDF_TILES_X};

ivec2 liveVoxToTexel(ivec3 v) {
  ivec3 c = clamp(v, ivec3(0), ivec3(LIVE_NX - 1, LIVE_NY - 1, LIVE_NZ - 1));
  int tx = c.z - (c.z / LIVE_TILES_X) * LIVE_TILES_X;
  int ty = c.z / LIVE_TILES_X;
  return ivec2(tx * LIVE_NX + c.x, ty * LIVE_NY + c.y);
}

ivec3 liveTexelToVox(ivec2 px) {
  int tx = px.x / LIVE_NX;
  int ty = px.y / LIVE_NY;
  return ivec3(px.x - tx * LIVE_NX, px.y - ty * LIVE_NY, ty * LIVE_TILES_X + tx);
}

float packDisp24(vec3 d) {
  vec3 u = clamp(d * (1.0 / 0.50) + 0.5, 0.0, 1.0);
  float ix = floor(u.x * 254.0 + 0.5);
  float iy = floor(u.y * 254.0 + 0.5);
  float iz = floor(u.z * 254.0 + 0.5);
  return 1.0 + ix + iy * 256.0 + iz * 65536.0;
}

vec3 unpackDisp24(float code) {
  if (code < 0.5) return vec3(0.0);
  float v = floor(code - 1.0 + 0.5);
  float iz = floor(v / 65536.0);
  float rem = v - iz * 65536.0;
  float iy = floor(rem / 256.0);
  float ix = rem - iy * 256.0;
  return (vec3(ix, iy, iz) / 254.0 - 0.5) * 0.50;
}
`;

// ============================================================================
// Stage 1..4 GPU Shaders (GLSL ES 3.00)
// ============================================================================

const SPLAT_VERTEX = /* glsl */ `
precision highp float;
precision highp sampler2D;

in vec4 aSkinIndex;
in vec4 aSkinWeight;

uniform sampler2D uBoneCurr;
uniform sampler2D uBonePrev;
uniform vec3 uGridMin;
uniform vec3 uGridInvStep;
uniform vec3 uGridStep;
uniform vec2 uTexDim;

out vec3 vPosCurr;
out float vPackedDisp;

${LIVE_SDF_GLSL_COMMON}

mat4 boneMat(sampler2D tex, float idx) {
  int b = int(idx + 0.5) * 4;
  return mat4(
    texelFetch(tex, ivec2(b, 0), 0),
    texelFetch(tex, ivec2(b + 1, 0), 0),
    texelFetch(tex, ivec2(b + 2, 0), 0),
    texelFetch(tex, ivec2(b + 3, 0), 0)
  );
}

void main() {
  vec4 bindP = vec4(position, 1.0);
  mat4 mCurr =
    boneMat(uBoneCurr, aSkinIndex.x) * aSkinWeight.x +
    boneMat(uBoneCurr, aSkinIndex.y) * aSkinWeight.y +
    boneMat(uBoneCurr, aSkinIndex.z) * aSkinWeight.z +
    boneMat(uBoneCurr, aSkinIndex.w) * aSkinWeight.w;
  mat4 mPrev =
    boneMat(uBonePrev, aSkinIndex.x) * aSkinWeight.x +
    boneMat(uBonePrev, aSkinIndex.y) * aSkinWeight.y +
    boneMat(uBonePrev, aSkinIndex.z) * aSkinWeight.z +
    boneMat(uBonePrev, aSkinIndex.w) * aSkinWeight.w;

  vec3 pCurr = (mCurr * bindP).xyz;
  vec3 pPrev = (mPrev * bindP).xyz;
  vPosCurr = pCurr;
  vPackedDisp = packDisp24(pCurr - pPrev);

  vec3 g = (pCurr - uGridMin) * uGridInvStep;
  if (g.x < 0.0 || g.y < 0.0 || g.z < 0.0 || g.x >= float(LIVE_NX) || g.y >= float(LIVE_NY) || g.z >= float(LIVE_NZ)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  ivec3 vox = ivec3(floor(g));
  ivec2 px = liveVoxToTexel(vox);
  vec3 voxCenter = uGridMin + (vec3(vox) + 0.5) * uGridStep;
  float maxDiag = length(uGridStep);
  float depth01 = clamp(distance(pCurr, voxCenter) / max(1e-5, maxDiag), 0.0, 0.9999);

  vec2 ndc = ((vec2(px) + 0.5) / uTexDim) * 2.0 - 1.0;
  gl_Position = vec4(ndc, depth01 * 2.0 - 1.0, 1.0);
  gl_PointSize = 1.0;
}
`;

const SPLAT_FRAGMENT = /* glsl */ `
precision highp float;
in vec3 vPosCurr;
in float vPackedDisp;
out vec4 outSeed;
void main() {
  outSeed = vec4(vPosCurr, vPackedDisp);
}
`;

const QUAD_VERTEX = /* glsl */ `
precision highp float;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const JFA_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;

uniform sampler2D uSeed;
uniform int uStep;
uniform vec3 uGridMin;
uniform vec3 uGridStep;

out vec4 outSeed;

${LIVE_SDF_GLSL_COMMON}

void main() {
  ivec2 px = ivec2(floor(gl_FragCoord.xy));
  ivec3 vox = liveTexelToVox(px);
  vec3 center = uGridMin + (vec3(vox) + 0.5) * uGridStep;

  vec4 best = texelFetch(uSeed, px, 0);
  float bestD2 = best.w > 0.5 ? dot(center - best.xyz, center - best.xyz) : 1e20;

  for (int dz = -1; dz <= 1; dz++) {
    int nz = vox.z + dz * uStep;
    if (nz < 0 || nz >= LIVE_NZ) continue;
    for (int dy = -1; dy <= 1; dy++) {
      int ny = vox.y + dy * uStep;
      if (ny < 0 || ny >= LIVE_NY) continue;
      for (int dx = -1; dx <= 1; dx++) {
        if (dx == 0 && dy == 0 && dz == 0) continue;
        int nx = vox.x + dx * uStep;
        if (nx < 0 || nx >= LIVE_NX) continue;
        vec4 cand = texelFetch(uSeed, liveVoxToTexel(ivec3(nx, ny, nz)), 0);
        if (cand.w < 0.5) continue;
        vec3 diff = center - cand.xyz;
        float d2 = dot(diff, diff);
        if (d2 < bestD2) {
          bestD2 = d2;
          best = cand;
        }
      }
    }
  }
  outSeed = best;
}
`;

// Stage 3: 14-direction sphere-traced escape classification.
// Outputs:
//   - EXTERIOR voxels (`escapes >= 3`):
//       `uClass` = `vec4(sPos.xyz, +packedDisp)` (also seeds outer-boundary JFA when `uDist < 0.032`!)
//   - INTERIOR voxels (`escapes < 3`):
//       `uClass` = `vec4(0.0, 0.0, 0.0, -1.0)` (awaits outer-shell propagation in Stage 4)
const CLASSIFY_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;

uniform sampler2D uNearest;
uniform vec3 uGridMin;
uniform vec3 uGridMax;
uniform vec3 uGridStep;
uniform vec3 uGridInvStep;

out vec4 outClass;

${LIVE_SDF_GLSL_COMMON}

float exactUDist(vec3 q) {
  ivec3 v = ivec3(floor((q - uGridMin) * uGridInvStep));
  vec4 s = texelFetch(uNearest, liveVoxToTexel(v), 0);
  return s.w > 0.5 ? distance(q, s.xyz) : 1.0;
}

bool rayEscapes(vec3 p, vec3 dir) {
  // Start 5.0 mm along dir so exterior voxels sitting just 2-3 mm outside skin
  // or clothes can march cleanly into open air without inflating the d = 0 shell.
  float t = 0.0050;
  for (int i = 0; i < 18; i++) {
    vec3 q = p + dir * t;
    if (
      q.x <= uGridMin.x + 0.004 || q.x >= uGridMax.x - 0.004 ||
      q.y <= uGridMin.y + 0.004 || q.y >= uGridMax.y - 0.004 ||
      q.z <= uGridMin.z + 0.004 || q.z >= uGridMax.z - 0.004
    ) {
      return true;
    }
    float d = exactUDist(q);
    // Surface sample spacing circumradius is <= 3.2 mm; hitting < 4.5 mm catches
    // every closed body/garment wall reliably without sign-flip noise on limbs.
    if (d < 0.0045) return false;
    if (d > 0.095) return true;
    t += max(0.0035, d - 0.0035);
  }
  return false;
}

void main() {
  ivec2 px = ivec2(floor(gl_FragCoord.xy));
  ivec3 vox = liveTexelToVox(px);
  vec3 p = uGridMin + (vec3(vox) + 0.5) * uGridStep;
  vec4 nearest = texelFetch(uNearest, px, 0);
  if (nearest.w < 0.5) {
    outClass = vec4(p + vec3(0.0, 2.0, 0.0), 1.0);
    return;
  }

  // Border voxels of the padded box are guaranteed exterior air.
  if (
    vox.x == 0 || vox.x == LIVE_NX - 1 ||
    vox.y == 0 || vox.y == LIVE_NY - 1 ||
    vox.z == 0 || vox.z == LIVE_NZ - 1
  ) {
    outClass = nearest;
    return;
  }

  const float D = 0.57735027;
  const float S = 0.70710678;
  int horizEscapes = 0;
  if (rayEscapes(p, vec3( 1.0, 0.0,  0.0))) horizEscapes++;
  if (rayEscapes(p, vec3(-1.0, 0.0,  0.0))) horizEscapes++;
  if (rayEscapes(p, vec3( 0.0, 0.0,  1.0))) horizEscapes++;
  if (rayEscapes(p, vec3( 0.0, 0.0, -1.0))) horizEscapes++;
  if (horizEscapes == 0) {
    if (rayEscapes(p, vec3( S, 0.0,  S))) horizEscapes++;
    if (rayEscapes(p, vec3(-S, 0.0,  S))) horizEscapes++;
    if (rayEscapes(p, vec3( S, 0.0, -S))) horizEscapes++;
    if (rayEscapes(p, vec3(-S, 0.0, -S))) horizEscapes++;
  }

  int escapes = horizEscapes;
  if (horizEscapes >= 1) {
    if (rayEscapes(p, vec3( 0.0,  1.0,  0.0))) escapes++;
    if (rayEscapes(p, vec3( 0.0, -1.0,  0.0))) escapes++;
    if (escapes < 3) {
      if (rayEscapes(p, vec3( D,  D,  D))) escapes++;
      if (rayEscapes(p, vec3(-D,  D,  D))) escapes++;
      if (rayEscapes(p, vec3( D, -D,  D))) escapes++;
      if (rayEscapes(p, vec3(-D, -D,  D))) escapes++;
    }
    if (escapes < 3) {
      if (rayEscapes(p, vec3( D,  D, -D))) escapes++;
      if (rayEscapes(p, vec3(-D,  D, -D))) escapes++;
      if (rayEscapes(p, vec3( D, -D, -D))) escapes++;
      if (rayEscapes(p, vec3(-D, -D, -D))) escapes++;
    }
  }

  // Require at least one horizontal escape so open-bottomed garment bells
  // (tunic skirts, coats, cuffs) whose inner pocket only sees downward rays are
  // sealed solid rather than pulling exterior cloth up underneath the hem.
  if (horizEscapes >= 1 && escapes >= 3) {
    outClass = nearest;
  } else {
    outClass = vec4(0.0, 0.0, 0.0, -1.0);
  }
}
`;

// Prepare seed for Stage 4 interior JFA: keep only near-surface EXTERIOR seeds
// (`uDist < 0.035 m`) so INTERIOR voxels find the exact OUTER garment boundary!
const OUTER_SEED_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;

uniform sampler2D uClass;
uniform vec3 uGridMin;
uniform vec3 uGridStep;

out vec4 outSeed;

${LIVE_SDF_GLSL_COMMON}

void main() {
  ivec2 px = ivec2(floor(gl_FragCoord.xy));
  vec4 c = texelFetch(uClass, px, 0);
  if (c.w < 0.5) {
    outSeed = vec4(0.0);
    return;
  }
  ivec3 vox = liveTexelToVox(px);
  vec3 center = uGridMin + (vec3(vox) + 0.5) * uGridStep;
  if (distance(center, c.xyz) < 0.036) {
    outSeed = c;
  } else {
    outSeed = vec4(0.0);
  }
}
`;

// Final combine pass -> `vec4(signedDistanceMeters, surfDisp.x, surfDisp.y, surfDisp.z)`
const FINALIZE_SDF_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;

uniform sampler2D uClass;
uniform sampler2D uOuterJfa;
uniform vec3 uGridMin;
uniform vec3 uGridStep;

out vec4 outSdf;

${LIVE_SDF_GLSL_COMMON}

void main() {
  ivec2 px = ivec2(floor(gl_FragCoord.xy));
  ivec3 vox = liveTexelToVox(px);
  vec3 center = uGridMin + (vec3(vox) + 0.5) * uGridStep;

  vec4 cl = texelFetch(uClass, px, 0);
  if (cl.w > 0.5) {
    float d = distance(center, cl.xyz);
    outSdf = vec4(d, unpackDisp24(cl.w));
  } else {
    vec4 outerNearest = texelFetch(uOuterJfa, px, 0);
    if (outerNearest.w > 0.5) {
      float d = -max(0.002, distance(center, outerNearest.xyz));
      outSdf = vec4(d, unpackDisp24(outerNearest.w));
    } else {
      outSdf = vec4(-0.08, 0.0, 0.0, 0.0);
    }
  }
}
`;

// ============================================================================
// LiveSkinnedSdfInstance — Per-Character State + Final 512x768 SDF Target
// ============================================================================

export class LiveSkinnedSdfInstance {
  readonly cloud: SkinnedSurfaceCloud;
  readonly finalTarget: WebGLRenderTarget;
  readonly boneCurrTex: DataTexture;
  readonly bonePrevTex: DataTexture;
  readonly gridMin = new Vector3(-0.5, -0.1, -0.5);
  readonly gridMax = new Vector3(0.5, 1.8, 0.5);
  readonly gridStep = new Vector3(1 / LIVE_SDF_NX, 1.9 / LIVE_SDF_NY, 1 / LIVE_SDF_NZ);
  readonly gridInvStep = new Vector3(LIVE_SDF_NX, LIVE_SDF_NY / 1.9, LIVE_SDF_NZ);
  readonly pointsMesh: Points;
  readonly margin: number;
  private hasPrevBones = false;

  constructor(
    meshes: readonly SkinnedMesh[],
    readonly bones: readonly Bone[],
    readonly boneInverses: readonly Matrix4[],
    margin: number,
    splatMaterial: ShaderMaterial,
  ) {
    this.margin = margin;
    this.cloud = buildSkinnedSurfaceSamples(meshes);
    this.finalTarget = new WebGLRenderTarget(LIVE_SDF_TEX_W, LIVE_SDF_TEX_H, {
      type: FloatType,
      format: RGBAFormat,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
    this.boneCurrTex = new DataTexture(
      new Float32Array(MAX_LIVE_SDF_BONES * 16),
      MAX_LIVE_SDF_BONES * 4,
      1,
      RGBAFormat,
      FloatType,
    );
    this.boneCurrTex.minFilter = NearestFilter;
    this.boneCurrTex.magFilter = NearestFilter;

    this.bonePrevTex = new DataTexture(
      new Float32Array(MAX_LIVE_SDF_BONES * 16),
      MAX_LIVE_SDF_BONES * 4,
      1,
      RGBAFormat,
      FloatType,
    );
    this.bonePrevTex.minFilter = NearestFilter;
    this.bonePrevTex.magFilter = NearestFilter;

    this.pointsMesh = new Points(this.cloud.geometry, splatMaterial);
    this.pointsMesh.frustumCulled = false;
  }

  /** Reset previous-frame bone matrices on teleport or garment re-init. */
  resetHistory(): void {
    this.hasPrevBones = false;
  }

  /** Upload live `bone.matrixWorld * boneInverse` transforms and update tight world bounds. */
  uploadBones(): void {
    const curr = this.boneCurrTex.image.data as Float32Array;
    const prev = this.bonePrevTex.image.data as Float32Array;
    if (this.hasPrevBones) {
      prev.set(curr);
    }

    const n = Math.min(MAX_LIVE_SDF_BONES, this.bones.length);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let i = 0; i < n; i++) {
      const b = this.bones[i];
      const inv = this.boneInverses[i];
      _skinM.multiplyMatrices(b.matrixWorld, inv);
      curr.set(_skinM.elements, i * 16);

      const bx = b.matrixWorld.elements[12];
      const by = b.matrixWorld.elements[13];
      const bz = b.matrixWorld.elements[14];
      if (bx < minX) minX = bx;
      if (bx > maxX) maxX = bx;
      if (by < minY) minY = by;
      if (by > maxY) maxY = by;
      if (bz < minZ) minZ = bz;
      if (bz > maxZ) maxZ = bz;
    }

    if (!this.hasPrevBones) {
      prev.set(curr);
      this.hasPrevBones = true;
    }

    // Detect > 1.5 m character teleport: zero out surface velocity on that frame
    if (Math.hypot(curr[12] - prev[12], curr[13] - prev[13], curr[14] - prev[14]) > 1.5) {
      prev.set(curr);
    }

    if (!Number.isFinite(minX)) {
      minX = -0.35; maxX = 0.35;
      minY = 0.0; maxY = 1.65;
      minZ = -0.35; maxZ = 0.35;
    }

    // Pad generously for skull crown (+24 cm above head joint), fingertips, boot toes, and cloth margin
    this.gridMin.set(minX - 0.19, minY - 0.09, minZ - 0.21);
    this.gridMax.set(maxX + 0.19, maxY + 0.25, maxZ + 0.21);
    this.gridStep.set(
      Math.max(0.4, this.gridMax.x - this.gridMin.x) / LIVE_SDF_NX,
      Math.max(0.6, this.gridMax.y - this.gridMin.y) / LIVE_SDF_NY,
      Math.max(0.4, this.gridMax.z - this.gridMin.z) / LIVE_SDF_NZ,
    );
    this.gridMax.set(
      this.gridMin.x + this.gridStep.x * LIVE_SDF_NX,
      this.gridMin.y + this.gridStep.y * LIVE_SDF_NY,
      this.gridMin.z + this.gridStep.z * LIVE_SDF_NZ,
    );
    this.gridInvStep.set(1 / this.gridStep.x, 1 / this.gridStep.y, 1 / this.gridStep.z);

    this.boneCurrTex.needsUpdate = true;
    this.bonePrevTex.needsUpdate = true;
  }

  dispose(): void {
    this.cloud.geometry.dispose();
    this.finalTarget.dispose();
    this.boneCurrTex.dispose();
    this.bonePrevTex.dispose();
  }
}

const _skinM = new Matrix4();

// ============================================================================
// LiveSkinnedSdfRenderer — Shared GPU Pass Runner (One per ClothSystem)
// ============================================================================

export class LiveSkinnedSdfRenderer {
  private readonly splatTarget: WebGLRenderTarget;
  private readonly jfa = [this.makeTarget(), this.makeTarget()];
  private readonly classTarget = this.makeTarget();

  private readonly splatScene = new Scene();
  private readonly quadScene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: Mesh;

  readonly splatMat: ShaderMaterial;
  private readonly jfaMat: ShaderMaterial;
  private readonly classifyMat: ShaderMaterial;
  private readonly outerSeedMat: ShaderMaterial;
  private readonly finalizeMat: ShaderMaterial;

  constructor(private readonly renderer: WebGLRenderer) {
    this.splatTarget = new WebGLRenderTarget(LIVE_SDF_TEX_W, LIVE_SDF_TEX_H, {
      type: FloatType,
      format: RGBAFormat,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    });

    this.splatMat = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: SPLAT_VERTEX,
      fragmentShader: SPLAT_FRAGMENT,
      uniforms: {
        uBoneCurr: { value: null as unknown },
        uBonePrev: { value: null as unknown },
        uGridMin: { value: new Vector3() },
        uGridInvStep: { value: new Vector3() },
        uGridStep: { value: new Vector3() },
        uTexDim: { value: new Vector2(LIVE_SDF_TEX_W, LIVE_SDF_TEX_H) },
      },
      depthTest: true,
      depthWrite: true,
      depthFunc: LessEqualDepth,
    });

    this.jfaMat = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: QUAD_VERTEX,
      fragmentShader: JFA_FRAGMENT,
      uniforms: {
        uSeed: { value: null as unknown },
        uStep: { value: 1 },
        uGridMin: { value: new Vector3() },
        uGridStep: { value: new Vector3() },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.classifyMat = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: QUAD_VERTEX,
      fragmentShader: CLASSIFY_FRAGMENT,
      uniforms: {
        uNearest: { value: null as unknown },
        uGridMin: { value: new Vector3() },
        uGridMax: { value: new Vector3() },
        uGridStep: { value: new Vector3() },
        uGridInvStep: { value: new Vector3() },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.outerSeedMat = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: QUAD_VERTEX,
      fragmentShader: OUTER_SEED_FRAGMENT,
      uniforms: {
        uClass: { value: null as unknown },
        uGridMin: { value: new Vector3() },
        uGridStep: { value: new Vector3() },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.finalizeMat = new ShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: QUAD_VERTEX,
      fragmentShader: FINALIZE_SDF_FRAGMENT,
      uniforms: {
        uClass: { value: null as unknown },
        uOuterJfa: { value: null as unknown },
        uGridMin: { value: new Vector3() },
        uGridStep: { value: new Vector3() },
      },
      depthTest: false,
      depthWrite: false,
    });

    this.quad = new Mesh(new PlaneGeometry(2, 2), this.jfaMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  private makeTarget(): WebGLRenderTarget {
    return new WebGLRenderTarget(LIVE_SDF_TEX_W, LIVE_SDF_TEX_H, {
      type: FloatType,
      format: RGBAFormat,
      minFilter: NearestFilter,
      magFilter: NearestFilter,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });
  }

  private runQuad(mat: ShaderMaterial, out: WebGLRenderTarget): void {
    this.quad.material = mat;
    this.renderer.setRenderTarget(out);
    this.renderer.render(this.quadScene, this.camera);
  }

  /** Recompute `inst.finalTarget` (`signedDistance` + `vSurf`) for the current skeleton pose. */
  update(inst: LiveSkinnedSdfInstance): void {
    inst.uploadBones();
    const r = this.renderer;

    // 1. Splat live 4-bone LBS surface samples into `splatTarget` (nearest-to-center wins depth)
    this.splatMat.uniforms.uBoneCurr.value = inst.boneCurrTex;
    this.splatMat.uniforms.uBonePrev.value = inst.bonePrevTex;
    (this.splatMat.uniforms.uGridMin.value as Vector3).copy(inst.gridMin);
    (this.splatMat.uniforms.uGridInvStep.value as Vector3).copy(inst.gridInvStep);
    (this.splatMat.uniforms.uGridStep.value as Vector3).copy(inst.gridStep);

    this.splatScene.add(inst.pointsMesh);
    r.setRenderTarget(this.splatTarget);
    const prevClearColor = r.getClearColor(_tmpColor);
    const prevClearAlpha = r.getClearAlpha();
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(this.splatScene, this.camera);
    this.splatScene.remove(inst.pointsMesh);
    r.setClearColor(prevClearColor, prevClearAlpha);

    // 2. 6-pass 3D Jump Flooding (`48, 24, 12, 6, 3, 1`) to propagate exact nearest surface sample
    (this.jfaMat.uniforms.uGridMin.value as Vector3).copy(inst.gridMin);
    (this.jfaMat.uniforms.uGridStep.value as Vector3).copy(inst.gridStep);
    const surfaceSteps = [48, 24, 12, 6, 3, 1];
    let srcTex = this.splatTarget.texture;
    let ping = 0;
    for (let i = 0; i < surfaceSteps.length; i++) {
      this.jfaMat.uniforms.uSeed.value = srcTex;
      this.jfaMat.uniforms.uStep.value = surfaceSteps[i];
      this.runQuad(this.jfaMat, this.jfa[ping]);
      srcTex = this.jfa[ping].texture;
      ping = 1 - ping;
    }
    const nearestSurfaceTex = srcTex;

    // 3. 14-ray sphere-traced escape classification (`EXTERIOR` vs `INTERIOR`)
    this.classifyMat.uniforms.uNearest.value = nearestSurfaceTex;
    (this.classifyMat.uniforms.uGridMin.value as Vector3).copy(inst.gridMin);
    (this.classifyMat.uniforms.uGridMax.value as Vector3).copy(inst.gridMax);
    (this.classifyMat.uniforms.uGridStep.value as Vector3).copy(inst.gridStep);
    (this.classifyMat.uniforms.uGridInvStep.value as Vector3).copy(inst.gridInvStep);
    this.runQuad(this.classifyMat, this.classTarget);

    // 4. Seed outer-shell samples & run 5-pass interior JFA (`24, 12, 6, 3, 1`) so interior
    //    signed distance points monotonically outward to the outermost garment silhouette
    this.outerSeedMat.uniforms.uClass.value = this.classTarget.texture;
    (this.outerSeedMat.uniforms.uGridMin.value as Vector3).copy(inst.gridMin);
    (this.outerSeedMat.uniforms.uGridStep.value as Vector3).copy(inst.gridStep);
    this.runQuad(this.outerSeedMat, this.jfa[0]);

    srcTex = this.jfa[0].texture;
    ping = 1;
    const innerSteps = [24, 12, 6, 3, 1];
    for (let i = 0; i < innerSteps.length; i++) {
      this.jfaMat.uniforms.uSeed.value = srcTex;
      this.jfaMat.uniforms.uStep.value = innerSteps[i];
      this.runQuad(this.jfaMat, this.jfa[ping]);
      srcTex = this.jfa[ping].texture;
      ping = 1 - ping;
    }

    // 5. Finalize signed distance + unpacked 3D surface displacement into `inst.finalTarget`
    this.finalizeMat.uniforms.uClass.value = this.classTarget.texture;
    this.finalizeMat.uniforms.uOuterJfa.value = srcTex;
    (this.finalizeMat.uniforms.uGridMin.value as Vector3).copy(inst.gridMin);
    (this.finalizeMat.uniforms.uGridStep.value as Vector3).copy(inst.gridStep);
    this.runQuad(this.finalizeMat, inst.finalTarget);
  }

  dispose(): void {
    this.splatTarget.dispose();
    this.jfa[0].dispose();
    this.jfa[1].dispose();
    this.classTarget.dispose();
    for (const m of [this.splatMat, this.jfaMat, this.classifyMat, this.outerSeedMat, this.finalizeMat]) {
      m.dispose();
    }
    this.quad.geometry.dispose();
  }
}

import { Color } from 'three';
const _tmpColor = new Color();

// ============================================================================
// GPU Live 3D SDF Isosurface Contour Overlay (Zero CPU Readback)
// ============================================================================
// Sphere-traces the live `96x144x96` world-space `uLiveSdf` texture directly on
// the GPU inside a single bounding-box draw call and draws crisp emerald-green
// contour rings on the exact `d = uIsoLevel` collision surface. Because it reads
// the exact same texture the GPU cloth solver collides against, what you see is
// 1:1 faithful to the live posed GLB even in extreme Doll Poser poses (splits,
// high kicks, outstretched arms) with zero rigid-brick ghost limbs.

const LIVE_SDF_VIS_VERT = /* glsl */ `
out vec3 vWorldPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const LIVE_SDF_VIS_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;

${LIVE_SDF_GLSL_COMMON}

uniform sampler2D uLiveSdf;
uniform vec3 uGridMin;
uniform vec3 uGridMax;
uniform vec3 uGridInvStep;
uniform float uIsoLevel;

in vec3 vWorldPos;
out vec4 fragColor;

float sampleLiveSdfDist(vec3 p) {
  vec3 g = clamp(
    (p - uGridMin) * uGridInvStep - 0.5,
    vec3(0.0),
    vec3(float(LIVE_NX - 1), float(LIVE_NY - 1), float(LIVE_NZ - 1)) - 1e-4
  );
  ivec3 g0 = ivec3(floor(g));
  ivec3 g1 = min(g0 + ivec3(1), ivec3(LIVE_NX - 1, LIVE_NY - 1, LIVE_NZ - 1));
  vec3 f = g - vec3(g0);

  float d000 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g0.x, g0.y, g0.z)), 0).r;
  float d100 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g1.x, g0.y, g0.z)), 0).r;
  float d010 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g0.x, g1.y, g0.z)), 0).r;
  float d110 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g1.x, g1.y, g0.z)), 0).r;
  float d001 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g0.x, g0.y, g1.z)), 0).r;
  float d101 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g1.x, g0.y, g1.z)), 0).r;
  float d011 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g0.x, g1.y, g1.z)), 0).r;
  float d111 = texelFetch(uLiveSdf, liveVoxToTexel(ivec3(g1.x, g1.y, g1.z)), 0).r;

  float d00 = mix(d000, d100, f.x);
  float d10 = mix(d010, d110, f.x);
  float d01 = mix(d001, d101, f.x);
  float d11 = mix(d011, d111, f.x);
  return mix(mix(d00, d10, f.y), mix(d01, d11, f.y), f.z);
}

void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vWorldPos - ro);
  vec3 invRd = 1.0 / (rd + sign(rd + 1e-8) * 1e-8);
  vec3 t0s = (uGridMin - ro) * invRd;
  vec3 t1s = (uGridMax - ro) * invRd;
  vec3 tSm = min(t0s, t1s);
  vec3 tLg = max(t0s, t1s);
  float tNear = max(max(tSm.x, tSm.y), max(tSm.z, 0.0));
  float tFar = min(min(tLg.x, tLg.y), tLg.z);
  if (tFar <= tNear) discard;

  float t = tNear + 0.002;
  bool hit = false;
  vec3 p = ro + rd * t;
  for (int i = 0; i < 64; i++) {
    if (t >= tFar) break;
    p = ro + rd * t;
    float d = sampleLiveSdfDist(p) - uIsoLevel;
    if (d < 0.0018) {
      hit = true;
      break;
    }
    t += max(0.004, d * 0.85);
  }
  if (!hit) discard;

  // Finite-difference normal for clean Fresnel rim + contour spacing.
  float e = 0.005;
  vec3 n = normalize(vec3(
    sampleLiveSdfDist(p + vec3(e, 0.0, 0.0)) - sampleLiveSdfDist(p - vec3(e, 0.0, 0.0)),
    sampleLiveSdfDist(p + vec3(0.0, e, 0.0)) - sampleLiveSdfDist(p - vec3(0.0, e, 0.0)),
    sampleLiveSdfDist(p + vec3(0.0, 0.0, e)) - sampleLiveSdfDist(p - vec3(0.0, 0.0, e))
  ));

  // Crisp 3D contour lattice (horizontal rings every 4 cm + vertical rings every 5 cm).
  float ringY = abs(fract(p.y / 0.040 + 0.5) - 0.5) * 0.040;
  float ringX = abs(fract(p.x / 0.050 + 0.5) - 0.5) * 0.050;
  float ringZ = abs(fract(p.z / 0.050 + 0.5) - 0.5) * 0.050;
  float lineY = 1.0 - smoothstep(0.0014, 0.0028, ringY);
  float lineX = (1.0 - smoothstep(0.0013, 0.0026, ringX)) * (1.0 - abs(n.x) * 0.75);
  float lineZ = (1.0 - smoothstep(0.0013, 0.0026, ringZ)) * (1.0 - abs(n.z) * 0.75);
  float grid = max(lineY, max(lineX, lineZ) * 0.72);
  float rim = pow(1.0 - abs(dot(n, -rd)), 2.2);

  float alpha = clamp(grid * 0.62 + rim * 0.28, 0.0, 0.78);
  if (alpha < 0.04) discard;
  vec3 col = mix(vec3(0.28, 0.92, 0.54), vec3(0.55, 1.0, 0.74), rim);
  fragColor = vec4(col, alpha);
}
`;

export interface LiveSdfShellOverlay {
  readonly group: Group;
  setVisible(visible: boolean): void;
  /** Sync bounding box and uniforms from the latest LiveSkinnedSdfInstance. */
  sync(inst: LiveSkinnedSdfInstance | null): void;
  dispose(): void;
}

/**
 * Create a zero-readback GPU raymarched contour overlay visualizing the live
 * `96x144x96` posed 3D SDF collision boundary directly in world space.
 *
 * Passing `getLiveSdf` hooks `onBeforeRender` (at `renderOrder = 25`, right
 * after `ClothGarment` updates `finalTarget`) so the bounding box and uniforms
 * are always 100% synced to the exact current frame in world space.
 */
export function createLiveSdfShellOverlay(
  getLiveSdf?: () => LiveSkinnedSdfInstance | null,
): LiveSdfShellOverlay {
  const group = new Group();
  group.name = 'live_sdf_shell_overlay';
  const geo = new BoxGeometry(1, 1, 1);
  const mat = new ShaderMaterial({
    glslVersion: GLSL3,
    vertexShader: LIVE_SDF_VIS_VERT,
    fragmentShader: LIVE_SDF_VIS_FRAG,
    side: BackSide,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    uniforms: {
      uLiveSdf: { value: null },
      uGridMin: { value: new Vector3() },
      uGridMax: { value: new Vector3() },
      uGridInvStep: { value: new Vector3(1, 1, 1) },
      uIsoLevel: { value: 0.0048 },
    },
  });
  const mesh = new Mesh(geo, mat);
  mesh.name = 'live_sdf_shell_box';
  mesh.frustumCulled = false;
  mesh.renderOrder = 25;
  mesh.matrixAutoUpdate = false;
  mesh.visible = false;
  group.add(mesh);

  const syncImpl = (inst: LiveSkinnedSdfInstance | null) => {
    if (!inst || !group.visible) {
      mesh.visible = false;
      return;
    }
    const sx = inst.gridMax.x - inst.gridMin.x;
    const sy = inst.gridMax.y - inst.gridMin.y;
    const sz = inst.gridMax.z - inst.gridMin.z;
    if (sx <= 1e-4 || sy <= 1e-4 || sz <= 1e-4) {
      mesh.visible = false;
      return;
    }
    const cx = 0.5 * (inst.gridMin.x + inst.gridMax.x);
    const cy = 0.5 * (inst.gridMin.y + inst.gridMax.y);
    const cz = 0.5 * (inst.gridMin.z + inst.gridMax.z);
    // Write exact world-space AABB directly into `matrixWorld` so parent
    // transforms on `root` never skew the world-space SDF bounding box.
    mesh.matrixWorld.makeScale(sx, sy, sz);
    mesh.matrixWorld.setPosition(cx, cy, cz);
    mat.uniforms.uLiveSdf.value = inst.finalTarget.texture;
    (mat.uniforms.uGridMin.value as Vector3).copy(inst.gridMin);
    (mat.uniforms.uGridMax.value as Vector3).copy(inst.gridMax);
    (mat.uniforms.uGridInvStep.value as Vector3).copy(inst.gridInvStep);
    // Visualize the exact d = 0.002 m outer skin/garment surface of the Live 3D SDF
    // (tight to the actual mesh, while the solver adds ~3.5 mm cloth half-thickness).
    mat.uniforms.uIsoLevel.value = Math.min(0.0025, inst.margin);
    mesh.visible = true;
  };

  if (getLiveSdf) {
    mesh.onBeforeRender = () => {
      syncImpl(getLiveSdf());
    };
  }

  return {
    group,
    setVisible(visible: boolean) {
      group.visible = visible;
      if (visible && getLiveSdf) {
        // Make sure mesh is visible enough for Three.js to invoke `onBeforeRender`
        // once `LiveSkinnedSdfInstance` has been created by the cloth system.
        syncImpl(getLiveSdf());
        if (!mesh.visible) {
          mesh.visible = Boolean(getLiveSdf());
        }
      } else if (!visible) {
        mesh.visible = false;
      }
    },
    sync: syncImpl,
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
