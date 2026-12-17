/**
 * This file extends the Neural Deformable Optimizer (NeDO) physics core beyond
 * flat single-layer cloth to support the full universal soft-body & shell suite:
 *   1. Volumetric 3D tetrahedral meshes with Stable Neo-Hookean elasticity
 *      (for Gelatinous Cubes, Slimes, and Squishy Balls) plus inverted-tet tracking.
 *   2. Curved-rest signed dihedral bending for 3D shells that remember their
 *      sculpted 3D rest curvature (extreme recovery from flat/tangled starts).
 *   3. Elastoplastic yield on dihedral hinges so struck armor or metal shells
 *      keep permanent dents and buckles.
 *   4. Stitch seams & breakable cohesive bonds so separate panels sew together
 *      or brittle crystal/potion vessels shatter into tumbling shards on impact.
 *
 * Why it exists: Keeps all CPU mathematical kernels, gradient accumulators,
 * and volumetric topology builders in one pure TypeScript module that mirrors
 * the exact GPU compute formulation and is verified via finite-difference tests.
 *
 * Called by: `nedoUniversalSolver.ts`, `nedoLabScenes.ts`, `nedoUniversal.test.ts`
 * Depends on: `nedoMath.ts` (CSR helpers & `NedoTopology` types)
 */

import type { NedoTopology, Vec3Out } from './nedoMath';

// ============================================================================
// Volumetric 3D Tetrahedral FEM Types & Constants
// ============================================================================
// Volumetric objects (Gelatinous Cubes, Slimes, Squishy Balls) are decomposed
// into water-tight 3D tetrahedra. Each vertex keeps a list of all tetrahedra it
// touches so both CPU and WebGPU kernels can accumulate forces without atomics.
// ============================================================================

export interface NedoTetMaterial {
  /** Young's modulus in Pascals (e.g., 30_000 soft slime, 100_000 gel, 300_000 firm). */
  readonly youngModulus: number;
  /** Poisson's ratio in (0, 0.48), controlling volume preservation (0.4 typical). */
  readonly poissonRatio: number;
  /** Volumetric mass density in kg/m^3 (e.g., 900–1200). */
  readonly density: number;
  /** Ground/collider Coulomb friction coefficient. */
  readonly friction: number;
  /** Velocity threshold for smoothed Coulomb stick-slip friction (m/s). */
  readonly frictionEps: number;
}

export const DEFAULT_TET_MATERIAL: NedoTetMaterial = {
  youngModulus: 90_000,
  poissonRatio: 0.4,
  density: 850,
  friction: 0.55,
  frictionEps: 0.02,
};

export interface NedoTetTopology {
  readonly vertexCount: number;
  readonly tetCount: number;
  readonly graphEdgeCount: number;
  readonly material: NedoTetMaterial;
  /** Flattened 4 vertex indices per tetrahedron (v0, v1, v2, v3). */
  readonly tets: Uint32Array;
  /** Column-major 3x3 rest inverse `Dm^-1` per tetrahedron (9 floats each). */
  readonly dmInverse: Float32Array;
  /** Positive rest volume `V_e` per tetrahedron (m^3). */
  readonly tetVolume: Float32Array;
  /** Lumped vertex mass in kg (with proportional floor for stability). */
  readonly vertexMass: Float32Array;
  /** `1` if pinned at current target coordinate, `0` if free. */
  readonly pinMask: Uint32Array;
  /** 1-ring graph CSR row pointers (length vertexCount + 1). */
  readonly graphRowPtr: Uint32Array;
  /** 1-ring neighbor vertex indices (length graphEdgeCount). */
  readonly graphNeighbors: Uint32Array;
  /** Atomic-free vertex-to-tet CSR pointers (length vertexCount + 1). */
  readonly vTetPtr: Uint32Array;
  /** Incident tet index per CSR entry. */
  readonly vTetIdx: Uint32Array;
  /** Local corner index (0..3) of that vertex inside `vTetIdx[e]`. */
  readonly vTetCorner: Uint32Array;
}

export interface NedoStitchBond {
  readonly vA: number;
  readonly vB: number;
  readonly restLen: number;
  readonly stiffness: number;
  /** Strain ratio `(dist - restLen) / max(1e-4, restLen)` above which bond snaps. */
  readonly breakStretch: number;
  broken: boolean;
}

// ============================================================================
// Volumetric 3D Tetrahedral Topology Builder
// ============================================================================
// Converts raw `(restPositions, tetIndices)` into well-conditioned `Dm^-1`
// frames, guaranteed-positive volumes, lumped masses, and both CSR graphs
// required by NeDO's GNN and atomic-free force accumulation.
// ============================================================================

/** Computes Lame parameters and Frobenius-safe 3x3 inverse rest shapes for 3D tetrahedra. */
export function buildNedoTetTopology(
  vertexCount: number,
  tetIndices: Uint32Array,
  restPositions: Float32Array,
  pinMaskBytes: Uint8Array,
  materialOverride?: Partial<NedoTetMaterial>,
): NedoTetTopology {
  const material: NedoTetMaterial = { ...DEFAULT_TET_MATERIAL, ...materialOverride };
  const tetCount = Math.floor(tetIndices.length / 4);
  const tets = new Uint32Array(tetIndices);
  const dmInverse = new Float32Array(tetCount * 9);
  const tetVolume = new Float32Array(tetCount);
  const vertexMass = new Float32Array(vertexCount);

  // Build 1-ring edge sets across every tetrahedron so the shared 114K GNN
  // passes messages over true volumetric neighborhoods.
  const adjSets: Array<Set<number>> = Array.from({ length: vertexCount }, (_, i) => new Set([i]));

  for (let t = 0; t < tetCount; t++) {
    let v0 = tets[t * 4];
    let v1 = tets[t * 4 + 1];
    let v2 = tets[t * 4 + 2];
    let v3 = tets[t * 4 + 3];

    // Measure `det(Dm)` from rest edges `[x1 - x0, x2 - x0, x3 - x0]`. If a
    // tetrahedron has negative orientation, swap `v2` and `v3` so volume stays positive.
    const r0x = restPositions[v0 * 3];
    const r0y = restPositions[v0 * 3 + 1];
    const r0z = restPositions[v0 * 3 + 2];

    let ax = restPositions[v1 * 3] - r0x;
    let ay = restPositions[v1 * 3 + 1] - r0y;
    let az = restPositions[v1 * 3 + 2] - r0z;

    let bx = restPositions[v2 * 3] - r0x;
    let by = restPositions[v2 * 3 + 1] - r0y;
    let bz = restPositions[v2 * 3 + 2] - r0z;

    let cx = restPositions[v3 * 3] - r0x;
    let cy = restPositions[v3 * 3 + 1] - r0y;
    let cz = restPositions[v3 * 3 + 2] - r0z;

    let bCrossCx = by * cz - bz * cy;
    let bCrossCy = bz * cx - bx * cz;
    let bCrossCz = bx * cy - by * cx;
    let det = ax * bCrossCx + ay * bCrossCy + az * bCrossCz;

    if (det < 0) {
      const tmp = v2;
      v2 = v3;
      v3 = tmp;
      tets[t * 4 + 2] = v2;
      tets[t * 4 + 3] = v3;
      bx = restPositions[v2 * 3] - r0x;
      by = restPositions[v2 * 3 + 1] - r0y;
      bz = restPositions[v2 * 3 + 2] - r0z;
      cx = restPositions[v3 * 3] - r0x;
      cy = restPositions[v3 * 3 + 1] - r0y;
      cz = restPositions[v3 * 3 + 2] - r0z;
      bCrossCx = by * cz - bz * cy;
      bCrossCy = bz * cx - bx * cz;
      bCrossCz = bx * cy - by * cx;
      det = ax * bCrossCx + ay * bCrossCy + az * bCrossCz;
    }

    const vol = Math.max(1e-8, Math.abs(det) / 6.0);
    tetVolume[t] = vol;

    const quarterMass = 0.25 * vol * material.density;
    vertexMass[v0] += quarterMass;
    vertexMass[v1] += quarterMass;
    vertexMass[v2] += quarterMass;
    vertexMass[v3] += quarterMass;

    // Invert 3x3 column-major `Dm = [a, b, c]` into `dmInverse[t * 9 .. t * 9 + 8]`.
    // Each column of `Dm^-1` equals `cofactor_row / det`.
    const cCrossAx = cy * az - cz * ay;
    const cCrossAy = cz * ax - cx * az;
    const cCrossAz = cx * ay - cy * ax;

    const aCrossBx = ay * bz - az * by;
    const aCrossBy = az * bx - ax * bz;
    const aCrossBz = ax * by - ay * bx;

    const base = t * 9;
    if (Math.abs(det) > 1e-12) {
      const invDet = 1.0 / det;
      // Row 0 of Dm^-1: (b x c)^T / det -> col0.x, col1.x, col2.x
      // Row 1 of Dm^-1: (c x a)^T / det -> col0.y, col1.y, col2.y
      // Row 2 of Dm^-1: (a x b)^T / det -> col0.z, col1.z, col2.z
      dmInverse[base + 0] = bCrossCx * invDet;
      dmInverse[base + 1] = cCrossAx * invDet;
      dmInverse[base + 2] = aCrossBx * invDet;

      dmInverse[base + 3] = bCrossCy * invDet;
      dmInverse[base + 4] = cCrossAy * invDet;
      dmInverse[base + 5] = aCrossBy * invDet;

      dmInverse[base + 6] = bCrossCz * invDet;
      dmInverse[base + 7] = cCrossAz * invDet;
      dmInverse[base + 8] = aCrossBz * invDet;

      // Condition extreme sliver tetrahedra so inverse deformation never blows up.
      let sqSum = 0;
      for (let m = 0; m < 9; m++) sqSum += dmInverse[base + m] * dmInverse[base + m];
      const normF = Math.sqrt(sqSum);
      if (normF > 65.0) {
        const sc = 65.0 / normF;
        for (let m = 0; m < 9; m++) dmInverse[base + m] *= sc;
      }
    } else {
      dmInverse[base + 0] = 1;
      dmInverse[base + 4] = 1;
      dmInverse[base + 8] = 1;
    }

    const vs = [v0, v1, v2, v3];
    for (let i = 0; i < 4; i++) {
      for (let j = i + 1; j < 4; j++) {
        adjSets[vs[i]].add(vs[j]);
        adjSets[vs[j]].add(vs[i]);
      }
    }
  }

  // Enforce proportional minimum lumped mass so corner vertices keep clean conditioning.
  let sumMass = 0;
  for (let v = 0; v < vertexCount; v++) sumMass += vertexMass[v];
  const meanMass = sumMass / Math.max(1, vertexCount);
  const massFloor = Math.max(1e-5, 0.25 * meanMass);
  const pinMask = new Uint32Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    vertexMass[v] = Math.max(massFloor, vertexMass[v]);
    pinMask[v] = pinMaskBytes[v] ? 1 : 0;
  }

  // Build 1-ring graph CSR.
  const graphRowPtr = new Uint32Array(vertexCount + 1);
  let totalEdges = 0;
  for (let v = 0; v < vertexCount; v++) {
    graphRowPtr[v] = totalEdges;
    totalEdges += adjSets[v].size;
  }
  graphRowPtr[vertexCount] = totalEdges;
  const graphNeighbors = new Uint32Array(totalEdges);
  let writeEdge = 0;
  for (let v = 0; v < vertexCount; v++) {
    const sorted = Array.from(adjSets[v]).sort((a, b) => a - b);
    for (const nb of sorted) graphNeighbors[writeEdge++] = nb;
  }

  // Build atomic-free vertex-to-tet incidence CSR.
  const vTetBuckets: Array<Array<{ idx: number; corner: number }>> = Array.from(
    { length: vertexCount },
    () => [],
  );
  for (let t = 0; t < tetCount; t++) {
    for (let corner = 0; corner < 4; corner++) {
      vTetBuckets[tets[t * 4 + corner]].push({ idx: t, corner });
    }
  }
  const vTetPtr = new Uint32Array(vertexCount + 1);
  let vtTotal = 0;
  for (let v = 0; v < vertexCount; v++) {
    vTetPtr[v] = vtTotal;
    vtTotal += vTetBuckets[v].length;
  }
  vTetPtr[vertexCount] = vtTotal;
  const vTetIdx = new Uint32Array(vtTotal);
  const vTetCorner = new Uint32Array(vtTotal);
  let vtWrite = 0;
  for (let v = 0; v < vertexCount; v++) {
    for (const rec of vTetBuckets[v]) {
      vTetIdx[vtWrite] = rec.idx;
      vTetCorner[vtWrite] = rec.corner;
      vtWrite++;
    }
  }

  return {
    vertexCount,
    tetCount,
    graphEdgeCount: totalEdges,
    material,
    tets,
    dmInverse,
    tetVolume,
    vertexMass,
    pinMask,
    graphRowPtr,
    graphNeighbors,
    vTetPtr,
    vTetIdx,
    vTetCorner,
  };
}

// ============================================================================
// Stable Neo-Hookean Volumetric Elasticity & Inversion Diagnostics
// ============================================================================
// Implements Smith et al. (SIGGRAPH 2018) Stable Neo-Hookean elasticity:
// zero rest stress at F = I, well-behaved restoring forces even through near-zero
// volume collapse, and exact analytical gradients matching finite differences.
// ============================================================================

/** Converts `(E, nu)` into Lame constants `(mu, lambda, alpha)` for Stable Neo-Hookean FEM. */
export function computeStableNeoHookeanParams(
  youngModulus: number,
  poissonRatio: number,
): { mu: number; lambda: number; alpha: number } {
  const nu = Math.max(0.01, Math.min(0.47, poissonRatio));
  const mu = youngModulus / (2.0 * (1.0 + nu));
  const lambda = (youngModulus * nu) / ((1.0 + nu) * (1.0 - 2.0 * nu));
  const alpha = 1.0 + mu / Math.max(1e-6, lambda);
  return { mu, lambda, alpha };
}

/**
 * Evaluates Stable Neo-Hookean elastic potential energy for one tetrahedron and
 * optionally writes gradients wrt `(x0, x1, x2, x3)` into `gradsOut[0..3]`.
 */
export function computeStableNeoHookeanTetEnergyAndGrad(
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  p2x: number, p2y: number, p2z: number,
  p3x: number, p3y: number, p3z: number,
  dmInv: Float32Array,
  dmOffset: number,
  volume: number,
  mu: number,
  lambda: number,
  gradsOut?: [Vec3Out, Vec3Out, Vec3Out, Vec3Out],
): number {
  const c0x = p1x - p0x, c0y = p1y - p0y, c0z = p1z - p0z;
  const c1x = p2x - p0x, c1y = p2y - p0y, c1z = p2z - p0z;
  const c2x = p3x - p0x, c2y = p3y - p0y, c2z = p3z - p0z;

  const d00 = dmInv[dmOffset], d10 = dmInv[dmOffset + 1], d20 = dmInv[dmOffset + 2];
  const d01 = dmInv[dmOffset + 3], d11 = dmInv[dmOffset + 4], d21 = dmInv[dmOffset + 5];
  const d02 = dmInv[dmOffset + 6], d12 = dmInv[dmOffset + 7], d22 = dmInv[dmOffset + 8];

  // Deformation gradient F = Ds * Dm^-1 (columns f0, f1, f2).
  const f0x = c0x * d00 + c1x * d10 + c2x * d20;
  const f0y = c0y * d00 + c1y * d10 + c2y * d20;
  const f0z = c0z * d00 + c1z * d10 + c2z * d20;

  const f1x = c0x * d01 + c1x * d11 + c2x * d21;
  const f1y = c0y * d01 + c1y * d11 + c2y * d21;
  const f1z = c0z * d01 + c1z * d11 + c2z * d21;

  const f2x = c0x * d02 + c1x * d12 + c2x * d22;
  const f2y = c0y * d02 + c1y * d12 + c2y * d22;
  const f2z = c0z * d02 + c1z * d12 + c2z * d22;

  // Cofactor columns dJ/df0 = f1 x f2, dJ/df1 = f2 x f0, dJ/df2 = f0 x f1.
  const cof0x = f1y * f2z - f1z * f2y;
  const cof0y = f1z * f2x - f1x * f2z;
  const cof0z = f1x * f2y - f1y * f2x;

  const J = f0x * cof0x + f0y * cof0y + f0z * cof0z;
  const ic =
    f0x * f0x + f0y * f0y + f0z * f0z +
    f1x * f1x + f1y * f1y + f1z * f1z +
    f2x * f2x + f2y * f2y + f2z * f2z;

  const alpha = 1.0 + mu / Math.max(1e-6, lambda);
  const jMinusAlpha = J - alpha;
  const psi =
    0.5 * mu * (ic - 3.0) +
    0.5 * lambda * jMinusAlpha * jMinusAlpha -
    (mu * mu) / (2.0 * Math.max(1e-6, lambda));

  if (gradsOut) {
    const cof1x = f2y * f0z - f2z * f0y;
    const cof1y = f2z * f0x - f2x * f0z;
    const cof1z = f2x * f0y - f2y * f0x;

    const cof2x = f0y * f1z - f0z * f1y;
    const cof2y = f0z * f1x - f0x * f1z;
    const cof2z = f0x * f1y - f0y * f1x;

    const scaleJ = lambda * jMinusAlpha;
    const pCol0x = mu * f0x + scaleJ * cof0x;
    const pCol0y = mu * f0y + scaleJ * cof0y;
    const pCol0z = mu * f0z + scaleJ * cof0z;

    const pCol1x = mu * f1x + scaleJ * cof1x;
    const pCol1y = mu * f1y + scaleJ * cof1y;
    const pCol1z = mu * f1z + scaleJ * cof1z;

    const pCol2x = mu * f2x + scaleJ * cof2x;
    const pCol2y = mu * f2y + scaleJ * cof2y;
    const pCol2z = mu * f2z + scaleJ * cof2z;

    // Grad wrt [x1, x2, x3] = V_e * P * Dm^-T.
    const g1x = volume * (pCol0x * d00 + pCol1x * d01 + pCol2x * d02);
    const g1y = volume * (pCol0y * d00 + pCol1y * d01 + pCol2y * d02);
    const g1z = volume * (pCol0z * d00 + pCol1z * d01 + pCol2z * d02);

    const g2x = volume * (pCol0x * d10 + pCol1x * d11 + pCol2x * d12);
    const g2y = volume * (pCol0y * d10 + pCol1y * d11 + pCol2y * d12);
    const g2z = volume * (pCol0z * d10 + pCol1z * d11 + pCol2z * d12);

    const g3x = volume * (pCol0x * d20 + pCol1x * d21 + pCol2x * d22);
    const g3y = volume * (pCol0y * d20 + pCol1y * d21 + pCol2y * d22);
    const g3z = volume * (pCol0z * d20 + pCol1z * d21 + pCol2z * d22);

    gradsOut[1].x = g1x; gradsOut[1].y = g1y; gradsOut[1].z = g1z;
    gradsOut[2].x = g2x; gradsOut[2].y = g2y; gradsOut[2].z = g2z;
    gradsOut[3].x = g3x; gradsOut[3].y = g3y; gradsOut[3].z = g3z;
    gradsOut[0].x = -(g1x + g2x + g3x);
    gradsOut[0].y = -(g1y + g2y + g3y);
    gradsOut[0].z = -(g1z + g2z + g3z);
  }

  return volume * psi;
}

/** Counts how many tetrahedra currently have non-positive signed volume (`det(Ds) <= 0`). */
export function countInvertedTets(positions: Float32Array, tets: Uint32Array): number {
  const tetCount = Math.floor(tets.length / 4);
  let inverted = 0;
  for (let t = 0; t < tetCount; t++) {
    const v0 = tets[t * 4] * 3;
    const v1 = tets[t * 4 + 1] * 3;
    const v2 = tets[t * 4 + 2] * 3;
    const v3 = tets[t * 4 + 3] * 3;

    const ax = positions[v1] - positions[v0];
    const ay = positions[v1 + 1] - positions[v0 + 1];
    const az = positions[v1 + 2] - positions[v0 + 2];

    const bx = positions[v2] - positions[v0];
    const by = positions[v2 + 1] - positions[v0 + 1];
    const bz = positions[v2 + 2] - positions[v0 + 2];

    const cx = positions[v3] - positions[v0];
    const cy = positions[v3 + 1] - positions[v0 + 1];
    const cz = positions[v3 + 2] - positions[v0 + 2];

    const det =
      ax * (by * cz - bz * cy) +
      ay * (bz * cx - bx * cz) +
      az * (bx * cy - by * cx);
    if (det <= 0) inverted++;
  }
  return inverted;
}

// ============================================================================
// Curved-Rest Dihedral Bending & Elastoplastic Yield
// ============================================================================
// Standard cloth assumes a flat rest shape (rest dihedral angle = 0).
// Sculpted 3D shells (Bronze Shields, Potion Flasks, Recovery Relics) need each
// interior hinge to remember its curved 3D rest angle, and optionally yield
// plastically when bent past an elastic threshold so dents stay in the metal.
// ============================================================================

/** Computes signed dihedral angle `theta` in `[-pi, pi]` for hinge `(opp0, opp1, shared0, shared1)`. */
export function computeSignedDihedralAngle(
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number,
  x3: number, y3: number, z3: number,
): number {
  const ex = x3 - x2, ey = y3 - y2, ez = z3 - z2;
  const eLen = Math.hypot(ex, ey, ez);
  if (eLen < 1e-8) return 0;
  const eHatX = ex / eLen, eHatY = ey / eLen, eHatZ = ez / eLen;

  const r0x = x0 - x2, r0y = y0 - y2, r0z = z0 - z2;
  const r1x = x1 - x2, r1y = y1 - y2, r1z = z1 - z2;

  // u1 = e x r0, u2 = r1 x e
  const u1x = ey * r0z - ez * r0y;
  const u1y = ez * r0x - ex * r0z;
  const u1z = ex * r0y - ey * r0x;

  const u2x = r1y * ez - r1z * ey;
  const u2y = r1z * ex - r1x * ez;
  const u2z = r1x * ey - r1y * ex;

  const l1 = Math.hypot(u1x, u1y, u1z);
  const l2 = Math.hypot(u2x, u2y, u2z);
  if (l1 < 1e-9 || l2 < 1e-9) return 0;

  const n1x = u1x / l1, n1y = u1y / l1, n1z = u1z / l1;
  const n2x = u2x / l2, n2y = u2y / l2, n2z = u2z / l2;

  const cx = n1y * n2z - n1z * n2y;
  const cy = n1z * n2x - n1x * n2z;
  const cz = n1x * n2y - n1y * n2x;

  const sinTheta = cx * eHatX + cy * eHatY + cz * eHatZ;
  const cosTheta = n1x * n2x + n1y * n2y + n1z * n2z;
  return Math.atan2(sinTheta, cosTheta);
}

/** Extracts an array of rest signed dihedral angles matching `topo.hinges`. */
export function buildRestHingeAngles(
  topo: NedoTopology,
  restPositions: Float32Array,
): Float32Array {
  const angles = new Float32Array(topo.hingeCount);
  for (let h = 0; h < topo.hingeCount; h++) {
    const i0 = topo.hinges[h * 4] * 3;
    const i1 = topo.hinges[h * 4 + 1] * 3;
    const i2 = topo.hinges[h * 4 + 2] * 3;
    const i3 = topo.hinges[h * 4 + 3] * 3;
    angles[h] = computeSignedDihedralAngle(
      restPositions[i0], restPositions[i0 + 1], restPositions[i0 + 2],
      restPositions[i1], restPositions[i1 + 1], restPositions[i1 + 2],
      restPositions[i2], restPositions[i2 + 1], restPositions[i2 + 2],
      restPositions[i3], restPositions[i3 + 1], restPositions[i3 + 2],
    );
  }
  return angles;
}

/** Wraps an angle difference cleanly onto `[-pi, pi]` so curved bends take the short path. */
export function wrapAngleDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= 2.0 * Math.PI;
  while (d < -Math.PI) d += 2.0 * Math.PI;
  return d;
}

/**
 * Evaluates curved-rest dihedral bending energy `0.5 * weight * (theta - restAngle)^2`
 * and exact Bridson discrete-shell gradients wrt `(p0, p1, p2, p3)`.
 */
export function computeCurvedDihedralEnergyAndGrad(
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  x2: number, y2: number, z2: number,
  x3: number, y3: number, z3: number,
  restAngle: number,
  weight: number,
  gradsOut?: [Vec3Out, Vec3Out, Vec3Out, Vec3Out],
): number {
  const ex = x3 - x2, ey = y3 - y2, ez = z3 - z2;
  const eSq = ex * ex + ey * ey + ez * ez;
  const eLen = Math.sqrt(eSq);
  if (eLen < 1e-7) {
    if (gradsOut) {
      for (let i = 0; i < 4; i++) {
        gradsOut[i].x = 0; gradsOut[i].y = 0; gradsOut[i].z = 0;
      }
    }
    return 0;
  }
  const eHatX = ex / eLen, eHatY = ey / eLen, eHatZ = ez / eLen;

  const r0x = x0 - x2, r0y = y0 - y2, r0z = z0 - z2;
  const r1x = x1 - x2, r1y = y1 - y2, r1z = z1 - z2;

  const u1x = ey * r0z - ez * r0y;
  const u1y = ez * r0x - ex * r0z;
  const u1z = ex * r0y - ey * r0x;

  const u2x = r1y * ez - r1z * ey;
  const u2y = r1z * ex - r1x * ez;
  const u2z = r1x * ey - r1y * ex;

  const l1 = Math.hypot(u1x, u1y, u1z);
  const l2 = Math.hypot(u2x, u2y, u2z);
  if (l1 < 1e-8 || l2 < 1e-8) {
    if (gradsOut) {
      for (let i = 0; i < 4; i++) {
        gradsOut[i].x = 0; gradsOut[i].y = 0; gradsOut[i].z = 0;
      }
    }
    return 0;
  }

  const n1x = u1x / l1, n1y = u1y / l1, n1z = u1z / l1;
  const n2x = u2x / l2, n2y = u2y / l2, n2z = u2z / l2;

  const cx = n1y * n2z - n1z * n2y;
  const cy = n1z * n2x - n1x * n2z;
  const cz = n1x * n2y - n1y * n2x;

  const sinTheta = cx * eHatX + cy * eHatY + cz * eHatZ;
  const cosTheta = n1x * n2x + n1y * n2y + n1z * n2z;
  const theta = Math.atan2(sinTheta, cosTheta);
  const diff = wrapAngleDelta(theta - restAngle);

  if (gradsOut) {
    const coeff = weight * diff;
    const s0 = -(eLen / l1) * coeff;
    const s1 = -(eLen / l2) * coeff;

    const g0x = s0 * n1x, g0y = s0 * n1y, g0z = s0 * n1z;
    const g1x = s1 * n2x, g1y = s1 * n2y, g1z = s1 * n2z;

    const w21 = ((x3 - x0) * ex + (y3 - y0) * ey + (z3 - z0) * ez) / eSq;
    const w31 = 1.0 - w21;
    const w22 = ((x3 - x1) * ex + (y3 - y1) * ey + (z3 - z1) * ez) / eSq;
    const w32 = 1.0 - w22;

    gradsOut[0].x = g0x; gradsOut[0].y = g0y; gradsOut[0].z = g0z;
    gradsOut[1].x = g1x; gradsOut[1].y = g1y; gradsOut[1].z = g1z;
    gradsOut[2].x = -(w21 * g0x + w22 * g1x);
    gradsOut[2].y = -(w21 * g0y + w22 * g1y);
    gradsOut[2].z = -(w21 * g0z + w22 * g1z);
    gradsOut[3].x = -(w31 * g0x + w32 * g1x);
    gradsOut[3].y = -(w31 * g0y + w32 * g1y);
    gradsOut[3].z = -(w31 * g0z + w32 * g1z);
  }

  return 0.5 * weight * diff * diff;
}

/**
 * Updates rest dihedral angles plastically whenever bending exceeds `yieldAngle`.
 * Returns cumulative absolute plastic strain accrued during this step.
 */
export function applyElastoplasticYield(
  positions: Float32Array,
  topo: NedoTopology,
  hingeRestAngles: Float32Array,
  yieldAngle: number,
  flowRate: number,
): number {
  let stepPlasticStrain = 0;
  for (let h = 0; h < topo.hingeCount; h++) {
    const i0 = topo.hinges[h * 4] * 3;
    const i1 = topo.hinges[h * 4 + 1] * 3;
    const i2 = topo.hinges[h * 4 + 2] * 3;
    const i3 = topo.hinges[h * 4 + 3] * 3;

    const currentAngle = computeSignedDihedralAngle(
      positions[i0], positions[i0 + 1], positions[i0 + 2],
      positions[i1], positions[i1 + 1], positions[i1 + 2],
      positions[i2], positions[i2 + 1], positions[i2 + 2],
      positions[i3], positions[i3 + 1], positions[i3 + 2],
    );
    const delta = wrapAngleDelta(currentAngle - hingeRestAngles[h]);
    const excess = Math.abs(delta) - yieldAngle;
    if (excess > 0) {
      const shift = Math.sign(delta) * excess * flowRate;
      const updated = Math.max(-2.35, Math.min(2.35, hingeRestAngles[h] + shift));
      stepPlasticStrain += Math.abs(updated - hingeRestAngles[h]);
      hingeRestAngles[h] = updated;
    }
  }
  return stepPlasticStrain;
}

// ============================================================================
// Stitching Seams & Breakable Cohesive Bonds
// ============================================================================
// Lets separate cloth panels be sewn together cleanly, OR lets brittle crystal
// vessels be glued from pre-partitioned shard clusters whose seams snap once
// tensile stretch or high-velocity impact exceeds the fracture threshold.
// ============================================================================

/** Accumulates stitching/cohesive spring forces into `gradOut` and returns total bond energy. */
export function accumulateStitchBondGradients(
  positions: Float32Array,
  bonds: ReadonlyArray<NedoStitchBond>,
  gradOut: Float32Array,
): number {
  let energy = 0;
  for (let i = 0; i < bonds.length; i++) {
    const b = bonds[i];
    if (b.broken) continue;
    const a3 = b.vA * 3;
    const b3 = b.vB * 3;
    const dx = positions[a3] - positions[b3];
    const dy = positions[a3 + 1] - positions[b3 + 1];
    const dz = positions[a3 + 2] - positions[b3 + 2];
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 1e-8) continue;
    const diff = dist - b.restLen;
    energy += 0.5 * b.stiffness * diff * diff;
    const f = (b.stiffness * diff) / dist;
    const gx = f * dx, gy = f * dy, gz = f * dz;
    gradOut[a3] += gx;
    gradOut[a3 + 1] += gy;
    gradOut[a3 + 2] += gz;
    gradOut[b3] -= gx;
    gradOut[b3 + 1] -= gy;
    gradOut[b3 + 2] -= gz;
  }
  return energy;
}

/** Breaks cohesive bonds exceeding `breakStretch` or struck directly by an impactor sphere. */
export function evaluateBondBreakage(
  positions: Float32Array,
  bonds: NedoStitchBond[],
  impactors?: ReadonlyArray<{ x: number; y: number; z: number; radius: number }>,
): { newlyBroken: number; totalBroken: number; totalBonds: number } {
  let newlyBroken = 0;
  let totalBroken = 0;

  for (let i = 0; i < bonds.length; i++) {
    const b = bonds[i];
    if (b.broken) {
      totalBroken++;
      continue;
    }

    const a3 = b.vA * 3;
    const b3 = b.vB * 3;
    const ax = positions[a3], ay = positions[a3 + 1], az = positions[a3 + 2];
    const bx = positions[b3], by = positions[b3 + 1], bz = positions[b3 + 2];
    const dist = Math.hypot(ax - bx, ay - by, az - bz);
    // Zero-rest-length cohesive seams measure crack opening normalized by a 1 cm gauge length.
    const refLen = b.restLen > 1e-3 ? b.restLen : 0.01;
    const stretch = (dist - b.restLen) / refLen;

    let hitByImpactor = false;
    if (impactors && impactors.length > 0) {
      const mx = 0.5 * (ax + bx);
      const my = 0.5 * (ay + by);
      const mz = 0.5 * (az + bz);
      for (let k = 0; k < impactors.length; k++) {
        const imp = impactors[k];
        if (Math.hypot(mx - imp.x, my - imp.y, mz - imp.z) <= imp.radius) {
          hitByImpactor = true;
          break;
        }
      }
    }

    if (stretch > b.breakStretch || hitByImpactor) {
      b.broken = true;
      newlyBroken++;
      totalBroken++;
    }
  }

  return { newlyBroken, totalBroken, totalBonds: bonds.length };
}
