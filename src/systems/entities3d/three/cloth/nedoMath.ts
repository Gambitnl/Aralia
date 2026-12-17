/**
 * This file implements the core math, mesh-topology preparation, neural-network
 * weights loader, analytical cloth physics gradients, and CPU reference optimizer
 * for the Apache-2.0 Neural Deformable Optimizer (NeDO) solver.
 *
 * Why it exists: NeDO runs as an iterative learned optimizer rather than a simple
 * spring loop. To make it run inside Aralia on both WebGPU compute shaders and
 * an automatic CPU fallback, this file converts any Aralia `ClothPanel` grid into
 * NeDO's rest triangles, dihedral bending hinges, and 1-ring neighbor graph, loads
 * the pretrained 113,574-float checkpoint weights, and computes the exact forces
 * (inertia, gravity, membrane stretch, bending, body contact, friction, wind, and
 * 3D cloth-tug springs) using the exact energy derivatives from `zhojyu/nedo`.
 *
 * Called by: `nedoWebGpuSolver.ts` (GPU/CPU stepping), `nedoClothGarment.ts`, and
 * `nedoCloth.test.ts` (finite-difference gradient & convergence unit tests).
 * Depends on: `garmentPanels.ts` (`ClothPanel` shape and pin list).
 */

import type { ClothPanel } from './garmentPanels';

// ============================================================================
// Constants & Weight Binary Specification
// ============================================================================
// Defines the exact memory layout of `public/models/cloth/nedo_weights_9d.bin`.
// The network architecture matches `LearnedOptimizer(width=96, depth=1)` with
// 9 per-vertex input channels, 1 mean-aggregation graph block, and two output
// heads for step direction and global step scale.
// ============================================================================

export const NEDO_WIDTH = 96;
export const NEDO_MLP_HIDDEN = 384;
export const NEDO_INPUT_CHANNELS = 9;
export const NEDO_INITIAL_SCALE = 1e-4;
export const NEDO_TOTAL_FLOATS = 113574;

export interface NedoWeightOffsets {
  readonly inputEncW0: number;
  readonly inputEncB0: number;
  readonly inputEncW2: number;
  readonly inputEncB2: number;
  readonly norm1W: number;
  readonly norm1B: number;
  readonly projW: number;
  readonly projB: number;
  readonly norm2W: number;
  readonly norm2B: number;
  readonly mlpW0: number;
  readonly mlpB0: number;
  readonly mlpW2: number;
  readonly mlpB2: number;
  readonly outNormW: number;
  readonly outNormB: number;
  readonly dirW0: number;
  readonly dirB0: number;
  readonly dirW2: number;
  readonly dirB2: number;
  readonly scaleW0: number;
  readonly scaleB0: number;
  readonly scaleW2: number;
  readonly scaleB2: number;
}

const TENSOR_SPECS: ReadonlyArray<{ key: keyof NedoWeightOffsets; floats: number }> = [
  { key: 'inputEncW0', floats: NEDO_WIDTH * NEDO_INPUT_CHANNELS },
  { key: 'inputEncB0', floats: NEDO_WIDTH },
  { key: 'inputEncW2', floats: NEDO_WIDTH * NEDO_WIDTH },
  { key: 'inputEncB2', floats: NEDO_WIDTH },
  { key: 'norm1W', floats: NEDO_WIDTH },
  { key: 'norm1B', floats: NEDO_WIDTH },
  { key: 'projW', floats: NEDO_WIDTH * NEDO_WIDTH },
  { key: 'projB', floats: NEDO_WIDTH },
  { key: 'norm2W', floats: NEDO_WIDTH },
  { key: 'norm2B', floats: NEDO_WIDTH },
  { key: 'mlpW0', floats: NEDO_MLP_HIDDEN * NEDO_WIDTH },
  { key: 'mlpB0', floats: NEDO_MLP_HIDDEN },
  { key: 'mlpW2', floats: NEDO_WIDTH * NEDO_MLP_HIDDEN },
  { key: 'mlpB2', floats: NEDO_WIDTH },
  { key: 'outNormW', floats: NEDO_WIDTH },
  { key: 'outNormB', floats: NEDO_WIDTH },
  { key: 'dirW0', floats: NEDO_WIDTH * NEDO_WIDTH },
  { key: 'dirB0', floats: NEDO_WIDTH },
  { key: 'dirW2', floats: 3 * NEDO_WIDTH },
  { key: 'dirB2', floats: 3 },
  { key: 'scaleW0', floats: NEDO_WIDTH * NEDO_WIDTH },
  { key: 'scaleB0', floats: NEDO_WIDTH },
  { key: 'scaleW2', floats: 3 * NEDO_WIDTH },
  { key: 'scaleB2', floats: 3 },
];

export const NEDO_OFFSETS: NedoWeightOffsets = (() => {
  const map: Partial<Record<keyof NedoWeightOffsets, number>> = {};
  let cursor = 0;
  for (const spec of TENSOR_SPECS) {
    map[spec.key] = cursor;
    cursor += spec.floats;
  }
  return map as NedoWeightOffsets;
})();

export interface NedoWeights {
  readonly width: number;
  readonly depth: number;
  readonly data: Float32Array;
  readonly offsets: NedoWeightOffsets;
}

// Cache the in-flight weight download so toggling solvers or rebuilding a cape
// never re-downloads the 454 KB weight file.
let cachedWeightsPromise: Promise<NedoWeights> | null = null;

// ============================================================================
// Weight Parsing & Loading
// ============================================================================
// Validates the 16-byte binary header ('NEDO', v1, width=96, depth=1) and wraps
// the 113,574 weight floats in a flat Float32Array ready for WebGPU upload.
// ============================================================================

/** Parses a `nedo_weights_9d.bin` ArrayBuffer after validating header magic and length. */
export function parseNedoWeights(buffer: ArrayBuffer): NedoWeights {
  if (buffer.byteLength < 16 + NEDO_TOTAL_FLOATS * 4) {
    throw new Error(
      `nedoMath: weights buffer too small (${buffer.byteLength} bytes, expected ${16 + NEDO_TOTAL_FLOATS * 4})`,
    );
  }
  const view = new DataView(buffer);
  const magic =
    String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== 'NEDO') {
    throw new Error(`nedoMath: invalid weights header magic "${magic}"`);
  }
  const version = view.getUint32(4, true);
  const width = view.getUint32(8, true);
  const depth = view.getUint32(12, true);
  if (version !== 1 || width !== NEDO_WIDTH || depth !== 1) {
    throw new Error(`nedoMath: unsupported weights version/shape v=${version} width=${width} depth=${depth}`);
  }

  // Copy slice from offset 16 so Float32Array has safe 4-byte alignment everywhere.
  const data = new Float32Array(buffer.slice(16, 16 + NEDO_TOTAL_FLOATS * 4));
  return { width, depth, data, offsets: NEDO_OFFSETS };
}

/** Fetches and caches the pretrained Apache-2.0 NeDO model weights for the browser. */
export function loadNedoWeights(explicitUrl?: string): Promise<NedoWeights> {
  if (explicitUrl) {
    return fetch(explicitUrl).then((resp) => {
      if (!resp.ok) throw new Error(`nedoMath: HTTP ${resp.status} loading weights from ${explicitUrl}`);
      return resp.arrayBuffer().then(parseNedoWeights);
    });
  }
  if (!cachedWeightsPromise) {
    const base = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? import.meta.env.BASE_URL
      : '/';
    const url = `${base.replace(/\/+$/, '/') }models/cloth/nedo_weights_9d.bin`;
    cachedWeightsPromise = fetch(url).then((resp) => {
      if (!resp.ok) throw new Error(`nedoMath: HTTP ${resp.status} loading weights from ${url}`);
      return resp.arrayBuffer().then(parseNedoWeights);
    });
  }
  return cachedWeightsPromise;
}

// ============================================================================
// Cloth Material Config & Rest Topology Builder
// ============================================================================
// Converts Aralia's rectangular or tube cloth grid (`rows x cols`) into triangles,
// rest deformation inverses, dihedral bending hinges, and atomic-free per-vertex
// lookup tables so GPU vertex threads can sum forces without write contention.
// ============================================================================

export interface NedoMaterialConfig {
  readonly density: number;
  readonly triKe: number;
  readonly triKa: number;
  readonly edgeKe: number;
  readonly friction: number;
  readonly frictionEps: number;
}

export const DEFAULT_NEDO_MATERIAL: NedoMaterialConfig = {
  density: 0.24,
  triKe: 18.0,
  triKa: 32.0,
  edgeKe: 0.006,
  friction: 0.55,
  frictionEps: 0.02,
};

export interface NedoTopology {
  readonly vertexCount: number;
  readonly faceCount: number;
  readonly hingeCount: number;
  readonly graphEdgeCount: number;
  readonly material: NedoMaterialConfig;
  /** Triangle vertex indices [i0, j0, k0, ...] (length 3 * faceCount). */
  readonly faces: Uint32Array;
  /** Per-triangle rest inverse Jacobian [dm00, dm10, dm01, dm11] (length 4 * faceCount). */
  readonly dmInverse: Float32Array;
  /** Per-triangle rest area (length faceCount). */
  readonly faceArea: Float32Array;
  /** Per-vertex lumped mass (length vertexCount). */
  readonly vertexMass: Float32Array;
  /** Dihedral hinge vertex indices [opp0, opp1, shared0, shared1] (length 4 * hingeCount). */
  readonly hinges: Uint32Array;
  /** Per-hinge bending weight = edgeKe * hingeLength (length hingeCount). */
  readonly hingeWeight: Float32Array;
  /** Binary pin mask: 1 = fixed to animated pin target, 0 = simulated free vertex. */
  readonly pinMask: Uint32Array;
  /** Per-vertex soft-tether stiffness quantized 0..65535 (0 = unconstrained, 65535 = tight skin leash). */
  readonly tetherFixed: Uint32Array;
  /** CSR offsets for GNN 1-ring neighbor averaging (length vertexCount + 1). */
  readonly graphRowPtr: Uint32Array;
  /** Flattened 1-ring neighbor indices + self-loop per vertex (length graphEdgeCount). */
  readonly graphNeighbors: Uint32Array;
  /** Atomic-free CSR offsets mapping each vertex -> incident triangle records. */
  readonly vFacePtr: Uint32Array;
  readonly vFaceIdx: Uint32Array;
  /** Which corner (0, 1, or 2) the vertex occupies inside that incident triangle. */
  readonly vFaceCorner: Uint32Array;
  /** Atomic-free CSR offsets mapping each vertex -> incident dihedral hinge records. */
  readonly vHingePtr: Uint32Array;
  readonly vHingeIdx: Uint32Array;
  /** Which hinge slot (0..3) the vertex occupies inside that incident hinge. */
  readonly vHingeCorner: Uint32Array;
}

/** Builds rest elasticity, bending hinges, and atomic-free CSR tables from any indexed triangle mesh. */
export function buildNedoMeshTopology(
  vertexCount: number,
  rawFaces: Uint32Array,
  restPositions: Float32Array,
  pinMaskBytes: Uint8Array,
  materialOverride?: Partial<NedoMaterialConfig>,
  tetherWeights?: Float32Array,
): NedoTopology {
  const material: NedoMaterialConfig = { ...DEFAULT_NEDO_MATERIAL, ...materialOverride };
  const cleanTris: number[] = [];
  for (let t = 0; t + 2 < rawFaces.length; t += 3) {
    const i = rawFaces[t];
    const j = rawFaces[t + 1];
    const k = rawFaces[t + 2];
    if (i === j || j === k || k === i) continue;
    if (i >= vertexCount || j >= vertexCount || k >= vertexCount) continue;
    cleanTris.push(i, j, k);
  }

  const faceCount = cleanTris.length / 3;
  const faces = new Uint32Array(cleanTris);
  const dmInverse = new Float32Array(faceCount * 4);
  const faceArea = new Float32Array(faceCount);
  const vertexArea = new Float32Array(vertexCount);

  // Track undirected mesh edges -> incident faces so interior edges produce
  // exact dihedral bending hinges matching `nedo/model.py`'s `mesh_topology`.
  const edgeMap = new Map<string, { a: number; b: number; faces: number[] }>();
  const registerEdge = (u: number, v: number, faceIdx: number) => {
    const a = u < v ? u : v;
    const b = u < v ? v : u;
    const key = `${a}_${b}`;
    let rec = edgeMap.get(key);
    if (!rec) {
      rec = { a, b, faces: [] };
      edgeMap.set(key, rec);
    }
    rec.faces.push(faceIdx);
  };

  for (let f = 0; f < faceCount; f++) {
    const i = faces[f * 3];
    const j = faces[f * 3 + 1];
    const k = faces[f * 3 + 2];
    registerEdge(i, j, f);
    registerEdge(j, k, f);
    registerEdge(k, i, f);

    const ax = restPositions[j * 3] - restPositions[i * 3];
    const ay = restPositions[j * 3 + 1] - restPositions[i * 3 + 1];
    const az = restPositions[j * 3 + 2] - restPositions[i * 3 + 2];

    const bx = restPositions[k * 3] - restPositions[i * 3];
    const by = restPositions[k * 3 + 1] - restPositions[i * 3 + 1];
    const bz = restPositions[k * 3 + 2] - restPositions[i * 3 + 2];

    const cx = ay * bz - az * by;
    const cy = az * bx - ax * bz;
    const cz = ax * by - ay * bx;
    const crossLen = Math.hypot(cx, cy, cz);
    const area = Math.max(1e-7, 0.5 * crossLen);
    faceArea[f] = area;

    vertexArea[i] += area / 3;
    vertexArea[j] += area / 3;
    vertexArea[k] += area / 3;

    // Project 3D triangle edges into an orthonormal 2D rest basis `(basis0, basis1)`
    // and invert the resulting 2x2 rest frame `Dm`.
    const aLen = Math.max(1e-7, Math.hypot(ax, ay, az));
    const b0x = ax / aLen;
    const b0y = ay / aLen;
    const b0z = az / aLen;
    const invCross = crossLen > 1e-12 ? 1 / crossLen : 0;
    const nx = cx * invCross;
    const ny = cy * invCross;
    const nz = cz * invCross;
    const rawB1x = ny * b0z - nz * b0y;
    const rawB1y = nz * b0x - nx * b0z;
    const rawB1z = nx * b0y - ny * b0x;
    const b1Len = Math.max(1e-7, Math.hypot(rawB1x, rawB1y, rawB1z));
    const b1x = rawB1x / b1Len;
    const b1y = rawB1y / b1Len;
    const b1z = rawB1z / b1Len;

    const dm00 = b0x * ax + b0y * ay + b0z * az;
    const dm01 = b0x * bx + b0y * by + b0z * bz;
    const dm10 = b1x * ax + b1y * ay + b1z * az;
    const dm11 = b1x * bx + b1y * by + b1z * bz;
    const det = dm00 * dm11 - dm01 * dm10;
    if (Math.abs(det) > 1e-12) {
      const invDet = 1 / det;
      dmInverse[f * 4] = dm11 * invDet;
      dmInverse[f * 4 + 1] = -dm10 * invDet;
      dmInverse[f * 4 + 2] = -dm01 * invDet;
      dmInverse[f * 4 + 3] = dm00 * invDet;
      // Condition irregular GLB sliver triangles whose Frobenius norm exceeds uniform cloth bounds.
      const d0 = dmInverse[f * 4], d1 = dmInverse[f * 4 + 1];
      const d2 = dmInverse[f * 4 + 2], d3 = dmInverse[f * 4 + 3];
      const dmNorm = Math.hypot(d0, d1, d2, d3);
      if (dmNorm > 65.0) {
        const sc = 65.0 / dmNorm;
        dmInverse[f * 4] = d0 * sc;
        dmInverse[f * 4 + 1] = d1 * sc;
        dmInverse[f * 4 + 2] = d2 * sc;
        dmInverse[f * 4 + 3] = d3 * sc;
      }
    } else {
      dmInverse[f * 4] = 1;
      dmInverse[f * 4 + 3] = 1;
    }
  }

  // Convert vertex area to mass with a proportional floor so millimeter trim slivers
  // cannot destabilize implicit Euler gradients against normal vertices.
  // Quantize optional per-vertex Chaos-style tether weights to `[0..65535]`.
  let totalVertexArea = 0;
  for (let v = 0; v < vertexCount; v++) totalVertexArea += vertexArea[v];
  const meanArea = totalVertexArea / Math.max(1, vertexCount);
  const massFloor = Math.max(1e-5, 0.25 * meanArea * material.density);

  const vertexMass = new Float32Array(vertexCount);
  const pinMask = new Uint32Array(vertexCount);
  const tetherFixed = new Uint32Array(vertexCount);
  for (let v = 0; v < vertexCount; v++) {
    vertexMass[v] = Math.max(massFloor, vertexArea[v] * material.density);
    pinMask[v] = pinMaskBytes[v] ? 1 : 0;
    if (tetherWeights) {
      const clamped = Math.max(0, Math.min(1, tetherWeights[v] ?? 0));
      tetherFixed[v] = Math.round(clamped * 65535);
    }
  }

  // Extract interior dihedral hinges: `[opp0, opp1, shared0, shared1]`.
  const hingeList: number[] = [];
  const hingeWeightList: number[] = [];
  const adjSets: Array<Set<number>> = Array.from({ length: vertexCount }, (_, i) => new Set([i]));

  for (const edge of edgeMap.values()) {
    adjSets[edge.a].add(edge.b);
    adjSets[edge.b].add(edge.a);
    if (edge.faces.length !== 2) continue;

    const f0 = edge.faces[0];
    const f1 = edge.faces[1];
    let opp0 = -1;
    for (let c = 0; c < 3; c++) {
      const vv = faces[f0 * 3 + c];
      if (vv !== edge.a && vv !== edge.b) {
        opp0 = vv;
        break;
      }
    }
    let opp1 = -1;
    for (let c = 0; c < 3; c++) {
      const vv = faces[f1 * 3 + c];
      if (vv !== edge.a && vv !== edge.b) {
        opp1 = vv;
        break;
      }
    }
    if (opp0 < 0 || opp1 < 0 || opp0 === opp1) continue;

    const dx = restPositions[edge.b * 3] - restPositions[edge.a * 3];
    const dy = restPositions[edge.b * 3 + 1] - restPositions[edge.a * 3 + 1];
    const dz = restPositions[edge.b * 3 + 2] - restPositions[edge.a * 3 + 2];
    const edgeLen = Math.hypot(dx, dy, dz);
    hingeList.push(opp0, opp1, edge.a, edge.b);
    hingeWeightList.push(material.edgeKe * edgeLen);
  }

  const hingeCount = hingeWeightList.length;
  const hinges = new Uint32Array(hingeList);
  const hingeWeight = new Float32Array(hingeWeightList);

  // Build 1-ring graph CSR including self-loops (matching `nedo/solver/solver.py`).
  const graphRowPtr = new Uint32Array(vertexCount + 1);
  let totalEdges = 0;
  for (let v = 0; v < vertexCount; v++) {
    graphRowPtr[v] = totalEdges;
    totalEdges += adjSets[v].size;
  }
  graphRowPtr[vertexCount] = totalEdges;
  const graphNeighbors = new Uint32Array(totalEdges);
  let gWrite = 0;
  for (let v = 0; v < vertexCount; v++) {
    const sorted = Array.from(adjSets[v]).sort((x, y) => x - y);
    for (const nb of sorted) graphNeighbors[gWrite++] = nb;
  }

  // Build atomic-free vertex -> incident face CSR lists.
  const vFaceBuckets: Array<Array<{ idx: number; corner: number }>> = Array.from(
    { length: vertexCount },
    () => [],
  );
  for (let f = 0; f < faceCount; f++) {
    for (let corner = 0; corner < 3; corner++) {
      vFaceBuckets[faces[f * 3 + corner]].push({ idx: f, corner });
    }
  }
  const vFacePtr = new Uint32Array(vertexCount + 1);
  let vfTotal = 0;
  for (let v = 0; v < vertexCount; v++) {
    vFacePtr[v] = vfTotal;
    vfTotal += vFaceBuckets[v].length;
  }
  vFacePtr[vertexCount] = vfTotal;
  const vFaceIdx = new Uint32Array(vfTotal);
  const vFaceCorner = new Uint32Array(vfTotal);
  let vfWrite = 0;
  for (let v = 0; v < vertexCount; v++) {
    for (const rec of vFaceBuckets[v]) {
      vFaceIdx[vfWrite] = rec.idx;
      vFaceCorner[vfWrite] = rec.corner;
      vfWrite++;
    }
  }

  // Build atomic-free vertex -> incident dihedral hinge CSR lists.
  const vHingeBuckets: Array<Array<{ idx: number; corner: number }>> = Array.from(
    { length: vertexCount },
    () => [],
  );
  for (let h = 0; h < hingeCount; h++) {
    for (let corner = 0; corner < 4; corner++) {
      vHingeBuckets[hinges[h * 4 + corner]].push({ idx: h, corner });
    }
  }
  const vHingePtr = new Uint32Array(vertexCount + 1);
  let vhTotal = 0;
  for (let v = 0; v < vertexCount; v++) {
    vHingePtr[v] = vhTotal;
    vhTotal += vHingeBuckets[v].length;
  }
  vHingePtr[vertexCount] = vhTotal;
  const vHingeIdx = new Uint32Array(vhTotal);
  const vHingeCorner = new Uint32Array(vhTotal);
  let vhWrite = 0;
  for (let v = 0; v < vertexCount; v++) {
    for (const rec of vHingeBuckets[v]) {
      vHingeIdx[vhWrite] = rec.idx;
      vHingeCorner[vhWrite] = rec.corner;
      vhWrite++;
    }
  }

  return {
    vertexCount,
    faceCount,
    hingeCount,
    graphEdgeCount: totalEdges,
    material,
    faces,
    dmInverse,
    faceArea,
    vertexMass,
    hinges,
    hingeWeight,
    pinMask,
    tetherFixed,
    graphRowPtr,
    graphNeighbors,
    vFacePtr,
    vFaceIdx,
    vFaceCorner,
    vHingePtr,
    vHingeIdx,
    vHingeCorner,
  };
}

/** Builds rest elasticity, bending hinges, and atomic-free CSR tables from any structured `ClothPanel`. */
export function buildNedoClothTopology(
  panel: ClothPanel,
  restPositions: Float32Array,
  pinMaskBytes: Uint8Array,
  materialOverride?: Partial<NedoMaterialConfig>,
): NedoTopology {
  const { rows, cols, wrap } = panel;
  const vertexCount = rows * cols;
  const quadCols = wrap ? cols : cols - 1;
  const triList: number[] = [];

  // Build consistent counter-clockwise quad splits matching `garmentPanels.ts`.
  // Keeping triangles small and alternating diagonal orientation reduces shear bias.
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < quadCols; c++) {
      const cNext = wrap && c === cols - 1 ? 0 : c + 1;
      const v00 = r * cols + c;
      const v10 = r * cols + cNext;
      const v01 = (r + 1) * cols + c;
      const v11 = (r + 1) * cols + cNext;
      if (((r + c) & 1) === 0) {
        triList.push(v00, v01, v11);
        triList.push(v00, v11, v10);
      } else {
        triList.push(v00, v01, v10);
        triList.push(v10, v01, v11);
      }
    }
  }

  return buildNedoMeshTopology(
    vertexCount,
    new Uint32Array(triList),
    restPositions,
    pinMaskBytes,
    materialOverride,
  );
}

// ============================================================================
// Analytical Energy & Gradient Kernels (CPU Reference)
// ============================================================================
// Direct TypeScript implementation of NeDO's physical incremental potential
// terms (`nedo/energy/kernels.py` & `nedo/energy/contact.py`): C1-smooth
// stretching elasticity, exact dihedral hinge bending, quadratic barrier body
// contact, smoothed Coulomb friction, wind drag, and 3D grab spring potential.
// Both unit finite-difference checks and the WebGPU fallback use these exact functions.
// ============================================================================

export interface Vec3Out {
  x: number;
  y: number;
  z: number;
}

/** Evaluates stretching potential energy and optional gradients wrt `(x_j - x_i, x_k - x_i)`. */
export function computeStretchingEnergyAndGrad(
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  dm00: number, dm10: number, dm01: number, dm11: number,
  area: number,
  mu: number,
  ka: number,
  g1Out?: Vec3Out,
  g2Out?: Vec3Out,
): number {
  const bulk = ka + mu;
  const slope = (bulk * (1e-10 - 1.0) - mu) / 2e-10;

  const f0x = ax * dm00 + bx * dm10;
  const f0y = ay * dm00 + by * dm10;
  const f0z = az * dm00 + bz * dm10;

  const f1x = ax * dm01 + bx * dm11;
  const f1y = ay * dm01 + by * dm11;
  const f1z = az * dm01 + bz * dm11;

  const cx = f0y * f1z - f0z * f1y;
  const cy = f0z * f1x - f0x * f1z;
  const cz = f0x * f1y - f0y * f1x;
  const det = cx * cx + cy * cy + cz * cz;
  const ratio = Math.sqrt(Math.max(det, 1e-20));

  const inv = f0x * f0x + f0y * f0y + f0z * f0z + f1x * f1x + f1y * f1y + f1z * f1z;
  let density = 0.5 * mu * (inv - 2.0 * ratio) + 0.5 * bulk * (ratio - 1.0) * (ratio - 1.0);
  if (det < 1e-20) {
    density += slope * (det - 1e-20);
  }

  if (g1Out && g2Out) {
    const deriv = det < 1e-20 ? slope : (bulk * (ratio - 1.0) - mu) / (2.0 * ratio);
    const f1cx = f1y * cz - f1z * cy;
    const f1cy = f1z * cx - f1x * cz;
    const f1cz = f1x * cy - f1y * cx;

    const cf0x = cy * f0z - cz * f0y;
    const cf0y = cz * f0x - cx * f0z;
    const cf0z = cx * f0y - cy * f0x;

    const p0x = area * (mu * f0x + 2.0 * deriv * f1cx);
    const p0y = area * (mu * f0y + 2.0 * deriv * f1cy);
    const p0z = area * (mu * f0z + 2.0 * deriv * f1cz);

    const p1x = area * (mu * f1x + 2.0 * deriv * cf0x);
    const p1y = area * (mu * f1y + 2.0 * deriv * cf0y);
    const p1z = area * (mu * f1z + 2.0 * deriv * cf0z);

    g1Out.x = p0x * dm00 + p1x * dm01;
    g1Out.y = p0y * dm00 + p1y * dm01;
    g1Out.z = p0z * dm00 + p1z * dm01;

    g2Out.x = p0x * dm10 + p1x * dm11;
    g2Out.y = p0y * dm10 + p1y * dm11;
    g2Out.z = p0z * dm10 + p1z * dm11;
  }

  return area * density;
}

/** Helper computing `(grad - dot(n, grad) * n) / len` for dihedral normal derivatives. */
function normalDerivative(
  nx: number, ny: number, nz: number,
  len: number,
  gx: number, gy: number, gz: number,
  out: Vec3Out,
): void {
  const dot = nx * gx + ny * gy + nz * gz;
  const invLen = 1 / len;
  out.x = (gx - nx * dot) * invLen;
  out.y = (gy - ny * dot) * invLen;
  out.z = (gz - nz * dot) * invLen;
}

/** Evaluates quadratic dihedral bending energy and 4 vertex gradients `(opp0, opp1, shared0, shared1)`. */
export function computeBendingEnergyAndGrad(
  x0x: number, x0y: number, x0z: number,
  x1x: number, x1y: number, x1z: number,
  x2x: number, x2y: number, x2z: number,
  x3x: number, x3y: number, x3z: number,
  weight: number,
  outGrads?: [Vec3Out, Vec3Out, Vec3Out, Vec3Out],
): number {
  const ax = x2x - x0x, ay = x2y - x0y, az = x2z - x0z;
  const bx = x3x - x0x, by = x3y - x0y, bz = x3z - x0z;
  const cx = x3x - x1x, cy = x3y - x1y, cz = x3z - x1z;
  const dx = x2x - x1x, dy = x2y - x1y, dz = x2z - x1z;
  const ex = x3x - x2x, ey = x3y - x2y, ez = x3z - x2z;

  const f1x = ay * bz - az * by, f1y = az * bx - ax * bz, f1z = ax * by - ay * bx;
  const f2x = cy * dz - cz * dy, f2y = cz * dx - cx * dz, f2z = cx * dy - cy * dx;

  const al = Math.hypot(f1x, f1y, f1z);
  const bl = Math.hypot(f2x, f2y, f2z);
  const el = Math.hypot(ex, ey, ez);

  if (al < 1e-6 || bl < 1e-6 || el < 1e-6 || weight === 0) {
    if (outGrads) {
      for (const g of outGrads) { g.x = 0; g.y = 0; g.z = 0; }
    }
    return 0;
  }

  const n1x = f1x / al, n1y = f1y / al, n1z = f1z / al;
  const n2x = f2x / bl, n2y = f2y / bl, n2z = f2z / bl;
  const tx = ex / el, ty = ey / el, tz = ez / el;

  const crx = n1y * n2z - n1z * n2y;
  const cry = n1z * n2x - n1x * n2z;
  const crz = n1x * n2y - n1y * n2x;

  const cosine = n1x * n2x + n1y * n2y + n1z * n2z;
  const sine = tx * crx + ty * cry + tz * crz;
  const angle = Math.atan2(sine, cosine);
  const value = 0.5 * weight * angle * angle;

  if (outGrads) {
    const denom = Math.max(1e-12, cosine * cosine + sine * sine);
    const scale = (weight * angle) / denom;
    const dc = -sine * scale;
    const ds = cosine * scale;

    const n2tx = n2y * tz - n2z * ty, n2ty = n2z * tx - n2x * tz, n2tz = n2x * ty - n2y * tx;
    const tn1x = ty * n1z - tz * n1y, tn1y = tz * n1x - tx * n1z, tn1z = tx * n1y - ty * n1x;

    const g1: Vec3Out = { x: 0, y: 0, z: 0 };
    const g2: Vec3Out = { x: 0, y: 0, z: 0 };
    const ge: Vec3Out = { x: 0, y: 0, z: 0 };
    normalDerivative(n1x, n1y, n1z, al, dc * n2x + ds * n2tx, dc * n2y + ds * n2ty, dc * n2z + ds * n2tz, g1);
    normalDerivative(n2x, n2y, n2z, bl, dc * n1x + ds * tn1x, dc * n1y + ds * tn1y, dc * n1z + ds * tn1z, g2);
    normalDerivative(tx, ty, tz, el, ds * crx, ds * cry, ds * crz, ge);

    const gax = by * g1.z - bz * g1.y, gay = bz * g1.x - bx * g1.z, gaz = bx * g1.y - by * g1.x;
    const gbx = g1.y * az - g1.z * ay, gby = g1.z * ax - g1.x * az, gbz = g1.x * ay - g1.y * ax;
    const gcx = dy * g2.z - dz * g2.y, gcy = dz * g2.x - dx * g2.z, gcz = dx * g2.y - dy * g2.x;
    const gdx = g2.y * cz - g2.z * cy, gdy = g2.z * cx - g2.x * cz, gdz = g2.x * cy - g2.y * cx;

    outGrads[0].x = -gax - gbx; outGrads[0].y = -gay - gby; outGrads[0].z = -gaz - gbz;
    outGrads[1].x = -gcx - gdx; outGrads[1].y = -gcy - gdy; outGrads[1].z = -gcz - gdz;
    outGrads[2].x = gax + gdx - ge.x; outGrads[2].y = gay + gdy - ge.y; outGrads[2].z = gaz + gdz - ge.z;
    outGrads[3].x = gbx + gcx + ge.x; outGrads[3].y = gby + gcx * 0 + gcy + ge.y; outGrads[3].z = gbz + gcz + ge.z;
  }

  return value;
}

/** Cubic-barrier contact potential matching `nedo/energy/contact.py`: returns `{ energy, load }`. */
export function computeContactPotential(
  distance: number,
  radius: number,
  stiffness: number,
): { energy: number; load: number } {
  const penetration = Math.max(radius - distance, 0.0);
  if (penetration <= 0 || radius <= 1e-8) return { energy: 0, load: 0 };
  const load = stiffness * (penetration / radius) * penetration;
  return { energy: (load * penetration) / 3.0, load };
}

/** C1-smoothed Coulomb friction energy and tangent gradient matching `nedo/energy/contact.py`. */
export function computeFrictionWork(
  rx: number, ry: number, rz: number,
  nx: number, ny: number, nz: number,
  frictionLoad: number,
  eps: number,
  gradOut: Vec3Out,
): number {
  const dot = rx * nx + ry * ny + rz * nz;
  const tx = rx - dot * nx;
  const ty = ry - dot * ny;
  const tz = rz - dot * nz;
  const dist = Math.hypot(tx, ty, tz);
  if (dist <= 1e-12 || frictionLoad <= 0 || eps <= 1e-12) {
    gradOut.x = 0; gradOut.y = 0; gradOut.z = 0;
    return 0;
  }

  const ratio = Math.min(dist / eps, 1.0);
  let value = frictionLoad * (dist - eps / 3.0);
  let deriv = frictionLoad;
  if (dist < eps) {
    value = frictionLoad * dist * ratio * (1.0 - ratio / 3.0);
    deriv = frictionLoad * ratio * (2.0 - ratio);
  }

  const invD = 1.0 / dist;
  let gx = deriv * tx * invD;
  let gy = deriv * ty * invD;
  let gz = deriv * tz * invD;
  const gDot = gx * nx + gy * ny + gz * nz;
  gx -= gDot * nx;
  gy -= gDot * ny;
  gz -= gDot * nz;
  gradOut.x = gx; gradOut.y = gy; gradOut.z = gz;
  return value;
}

export interface NedoExternalForces {
  readonly windX: number;
  readonly windY: number;
  readonly windZ: number;
  readonly grabActive: boolean;
  readonly grabAnchorX: number;
  readonly grabAnchorY: number;
  readonly grabAnchorZ: number;
  readonly grabTargetX: number;
  readonly grabTargetY: number;
  readonly grabTargetZ: number;
  readonly grabRadius: number;
  readonly grabStiffness: number;
  /** World linear velocity (m/s) of the garment's anatomical anchor bone so internal
   * damping stabilizes relative cloth motion instead of dragging moving cloth backward. */
  readonly refVelX?: number;
  readonly refVelY?: number;
  readonly refVelZ?: number;
  /** World aerodynamic air-drag rate (1/s); lighter in still air than strong wind. */
  readonly airDrag?: number;
  /** When true, positions are carried by the caller into the character's moving frame
   * each frame so solver velocity stays relative to the anchor (zero lag or overshoot). */
  readonly localFrame?: boolean;
}

export interface NedoCpuStepState {
  readonly positions: Float32Array;
  readonly velocity: Float32Array;
  readonly inertial: Float32Array;
  readonly candidate: Float32Array;
  readonly gradient: Float32Array;
  readonly lastGrad: Float32Array;
  readonly lastUpdate: Float32Array;
  readonly logScale: Float32Array; // 3 floats
  readonly scratchNorm: Float32Array; // vertexCount * 96 floats
  readonly scratchHiddenA: Float32Array; // vertexCount * 96 floats
  readonly scratchHiddenB: Float32Array; // vertexCount * 96 floats
  readonly scratchDir: Float32Array; // vertexCount * 3 floats
}

/** Allocates persistent optimizer state buffers for CPU fallback and reference tests. */
export function createNedoCpuState(restPositions: Float32Array): NedoCpuStepState {
  const n = restPositions.length / 3;
  const logInit = Math.log(NEDO_INITIAL_SCALE);
  return {
    positions: new Float32Array(restPositions),
    velocity: new Float32Array(n * 3),
    inertial: new Float32Array(restPositions),
    candidate: new Float32Array(restPositions),
    gradient: new Float32Array(n * 3),
    lastGrad: new Float32Array(n * 3),
    lastUpdate: new Float32Array(n * 3),
    logScale: new Float32Array([logInit, logInit, logInit]),
    scratchNorm: new Float32Array(n * NEDO_WIDTH),
    scratchHiddenA: new Float32Array(n * NEDO_WIDTH),
    scratchHiddenB: new Float32Array(n * NEDO_WIDTH),
    scratchDir: new Float32Array(n * 3),
  };
}

/** Evaluates full analytical gradient & incremental potential energy on the CPU. */
export function evaluateNedoGradientCpu(
  topo: NedoTopology,
  candidate: Float32Array,
  inertial: Float32Array,
  prevPositions: Float32Array,
  dt: number,
  gravity: number,
  stiffnessScale: number,
  gradOut: Float32Array,
  bodyContactPointRadius?: Float32Array,
  bodyContactNormalValid?: Float32Array,
  bodyContactDispStiff?: Float32Array,
  ext?: NedoExternalForces,
): number {
  const { vertexCount, faceCount, hingeCount, faces, dmInverse, faceArea, vertexMass, hinges, hingeWeight, pinMask, material } = topo;
  gradOut.fill(0);
  const invDt2 = 1.0 / (dt * dt);
  const frictionEps = material.frictionEps * dt;
  let totalEnergy = 0;

  // 1. Per-vertex inertia, gravity, aerodynamic wind, 3D grab spring, and body barrier contact.
  const fVec: Vec3Out = { x: 0, y: 0, z: 0 };
  for (let v = 0; v < vertexCount; v++) {
    const o = v * 3;
    const x = candidate[o], y = candidate[o + 1], z = candidate[o + 2];
    const m = vertexMass[v];
    const dx = x - inertial[o], dy = y - inertial[o + 1], dz = z - inertial[o + 2];
    totalEnergy += 0.5 * m * (dx * dx + dy * dy + dz * dz) * invDt2 + gravity * m * y;

    let gx = m * dx * invDt2;
    let gy = m * dy * invDt2 + gravity * m;
    let gz = m * dz * invDt2;

    if (ext) {
      // Smooth aerodynamic air-drag force scaled by vertex mass. When running in local
      // co-moving coordinates, reconstruct true world velocity by adding `refVel`.
      const rvx = ext.localFrame ? (ext.refVelX ?? 0) : 0;
      const rvy = ext.localFrame ? (ext.refVelY ?? 0) : 0;
      const rvz = ext.localFrame ? (ext.refVelZ ?? 0) : 0;
      const vxEst = Math.max(-16.0, Math.min(16.0, rvx + (x - prevPositions[o]) / dt));
      const vyEst = Math.max(-16.0, Math.min(16.0, rvy + (y - prevPositions[o + 1]) / dt));
      const vzEst = Math.max(-16.0, Math.min(16.0, rvz + (z - prevPositions[o + 2]) / dt));
      const dragK = m * (ext.airDrag ?? 0.55);
      gx -= dragK * (ext.windX - vxEst);
      gy -= dragK * (ext.windY - vyEst);
      gz -= dragK * (ext.windZ - vzEst);

      if (ext.grabActive) {
        const abx = ext.grabTargetX - ext.grabAnchorX;
        const aby = ext.grabTargetY - ext.grabAnchorY;
        const abz = ext.grabTargetZ - ext.grabAnchorZ;
        const abLenSq = abx * abx + aby * aby + abz * abz;
        const tSeg = abLenSq > 1e-6
          ? Math.max(
              0,
              Math.min(
                1,
                ((x - ext.grabAnchorX) * abx + (y - ext.grabAnchorY) * aby + (z - ext.grabAnchorZ) * abz) / abLenSq,
              ),
            )
          : 0;
        const cx = ext.grabAnchorX + abx * tSeg;
        const cy = ext.grabAnchorY + aby * tSeg;
        const cz = ext.grabAnchorZ + abz * tSeg;
        const gd = Math.hypot(x - cx, y - cy, z - cz);
        if (gd < ext.grabRadius) {
          const u = 1.0 - gd / Math.max(1e-4, ext.grabRadius);
          const rem = Math.max(0, 1 - tSeg);
          const fall = u * u * (3.0 - 2.0 * u) * m * ext.grabStiffness * rem;
          gx -= fall * abx;
          gy -= fall * aby;
          gz -= fall * abz;
        }
      }
    }

    if (bodyContactNormalValid && bodyContactPointRadius && bodyContactDispStiff) {
      const o4 = v * 4;
      const valid = bodyContactNormalValid[o4 + 3];
      if (valid > 0.5) {
        const px = bodyContactPointRadius[o4], py = bodyContactPointRadius[o4 + 1], pz = bodyContactPointRadius[o4 + 2];
        const radius = bodyContactPointRadius[o4 + 3];
        const nx = bodyContactNormalValid[o4], ny = bodyContactNormalValid[o4 + 1], nz = bodyContactNormalValid[o4 + 2];
        const bdx = bodyContactDispStiff[o4], bdy = bodyContactDispStiff[o4 + 1], bdz = bodyContactDispStiff[o4 + 2];
        const stiff = bodyContactDispStiff[o4 + 3];
        const gap = (x - px) * nx + (y - py) * ny + (z - pz) * nz;
        const { energy, load } = computeContactPotential(gap, radius, stiff);
        if (load > 0) {
          totalEnergy += energy;
          gx -= load * nx;
          gy -= load * ny;
          gz -= load * nz;
          const relX = x - prevPositions[o] - bdx;
          const relY = y - prevPositions[o + 1] - bdy;
          const relZ = z - prevPositions[o + 2] - bdz;
          totalEnergy += computeFrictionWork(relX, relY, relZ, nx, ny, nz, material.friction * load, frictionEps, fVec);
          gx += fVec.x; gy += fVec.y; gz += fVec.z;
        }
      }
    }

    gradOut[o] = gx;
    gradOut[o + 1] = gy;
    gradOut[o + 2] = gz;
  }

  // 2. Membrane stretching energy and gradients across all triangles.
  const mu = material.triKe * stiffnessScale;
  const ka = material.triKa * stiffnessScale;
  const g1: Vec3Out = { x: 0, y: 0, z: 0 };
  const g2: Vec3Out = { x: 0, y: 0, z: 0 };
  for (let f = 0; f < faceCount; f++) {
    const i = faces[f * 3], j = faces[f * 3 + 1], k = faces[f * 3 + 2];
    const ax = candidate[j * 3] - candidate[i * 3];
    const ay = candidate[j * 3 + 1] - candidate[i * 3 + 1];
    const az = candidate[j * 3 + 2] - candidate[i * 3 + 2];
    const bx = candidate[k * 3] - candidate[i * 3];
    const by = candidate[k * 3 + 1] - candidate[i * 3 + 1];
    const bz = candidate[k * 3 + 2] - candidate[i * 3 + 2];
    const f4 = f * 4;
    totalEnergy += computeStretchingEnergyAndGrad(
      ax, ay, az, bx, by, bz,
      dmInverse[f4], dmInverse[f4 + 1], dmInverse[f4 + 2], dmInverse[f4 + 3],
      faceArea[f], mu, ka, g1, g2,
    );
    gradOut[j * 3] += g1.x; gradOut[j * 3 + 1] += g1.y; gradOut[j * 3 + 2] += g1.z;
    gradOut[k * 3] += g2.x; gradOut[k * 3 + 1] += g2.y; gradOut[k * 3 + 2] += g2.z;
    gradOut[i * 3] -= g1.x + g2.x; gradOut[i * 3 + 1] -= g1.y + g2.y; gradOut[i * 3 + 2] -= g1.z + g2.z;
  }

  // 3. Interior dihedral hinge bending energy and gradients.
  const bGrads: [Vec3Out, Vec3Out, Vec3Out, Vec3Out] = [
    { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
  ];
  for (let h = 0; h < hingeCount; h++) {
    const w = hingeWeight[h] * stiffnessScale;
    const i0 = hinges[h * 4], i1 = hinges[h * 4 + 1], i2 = hinges[h * 4 + 2], i3 = hinges[h * 4 + 3];
    totalEnergy += computeBendingEnergyAndGrad(
      candidate[i0 * 3], candidate[i0 * 3 + 1], candidate[i0 * 3 + 2],
      candidate[i1 * 3], candidate[i1 * 3 + 1], candidate[i1 * 3 + 2],
      candidate[i2 * 3], candidate[i2 * 3 + 1], candidate[i2 * 3 + 2],
      candidate[i3 * 3], candidate[i3 * 3 + 1], candidate[i3 * 3 + 2],
      w, bGrads,
    );
    for (let c = 0; c < 4; c++) {
      const vi = hinges[h * 4 + c] * 3;
      gradOut[vi] += bGrads[c].x;
      gradOut[vi + 1] += bGrads[c].y;
      gradOut[vi + 2] += bGrads[c].z;
    }
  }

  // Zero out pinned vertex gradients so fixed anchors never influence RMS scaling.
  for (let v = 0; v < vertexCount; v++) {
    if (pinMask[v]) {
      gradOut[v * 3] = 0;
      gradOut[v * 3 + 1] = 0;
      gradOut[v * 3 + 2] = 0;
    }
  }
  return totalEnergy;
}

// ============================================================================
// Neural Network Reference Forward Pass (CPU Fallback)
// ============================================================================
// Exact CPU translation of `LearnedOptimizer.forward()` from `nedo/nn/network.py`.
// Used automatically if WebGPU is unavailable and in automated unit tests.
// ============================================================================

function silu(x: number): number {
  return x / (1.0 + Math.exp(-Math.max(-60, Math.min(60, x))));
}

function geluTanh(x: number): number {
  const c = 0.7978845608028654; // sqrt(2 / pi)
  return 0.5 * x * (1.0 + Math.tanh(c * (x + 0.044715 * x * x * x)));
}

function linearLayer(
  weights: Float32Array,
  wOff: number,
  bOff: number,
  inDim: number,
  outDim: number,
  input: Float32Array,
  inBase: number,
  out: Float32Array,
  outBase: number,
  act: 'none' | 'silu' | 'gelu',
): void {
  for (let o = 0; o < outDim; o++) {
    let sum = weights[bOff + o];
    const rowOff = wOff + o * inDim;
    for (let i = 0; i < inDim; i++) {
      sum += weights[rowOff + i] * input[inBase + i];
    }
    if (act === 'silu') sum = silu(sum);
    else if (act === 'gelu') sum = geluTanh(sum);
    out[outBase + o] = sum;
  }
}

function layerNorm96(
  weights: Float32Array,
  wOff: number,
  bOff: number,
  input: Float32Array,
  inBase: number,
  out: Float32Array,
  outBase: number,
): void {
  let mean = 0;
  for (let i = 0; i < NEDO_WIDTH; i++) mean += input[inBase + i];
  mean /= NEDO_WIDTH;
  let variance = 0;
  for (let i = 0; i < NEDO_WIDTH; i++) {
    const d = input[inBase + i] - mean;
    variance += d * d;
  }
  const invStd = 1.0 / Math.sqrt(variance / NEDO_WIDTH + 1e-5);
  for (let i = 0; i < NEDO_WIDTH; i++) {
    out[outBase + i] = (input[inBase + i] - mean) * invStd * weights[wOff + i] + weights[bOff + i];
  }
}

/** Runs 1 GNN iteration (`LearnedOptimizer`) on CPU and returns `{ gradRms }`. */
export function stepNedoGnnCpu(
  topo: NedoTopology,
  weights: NedoWeights,
  state: NedoCpuStepState,
  pinTargets: Float32Array,
): { gradRms: number } {
  const { vertexCount, pinMask, graphRowPtr, graphNeighbors } = topo;
  const W = weights.data;
  const O = weights.offsets;
  const { gradient, lastGrad, lastUpdate, logScale, scratchNorm, scratchHiddenA, scratchHiddenB, scratchDir } = state;

  // 1. Scale-invariant free-vertex gradient RMS (`free_rms`).
  let freeCount = 0;
  let peak = 0;
  for (let v = 0; v < vertexCount; v++) {
    if (pinMask[v]) continue;
    freeCount += 3;
    const o = v * 3;
    peak = Math.max(peak, Math.abs(gradient[o]), Math.abs(gradient[o + 1]), Math.abs(gradient[o + 2]));
  }
  const safePeak = peak > 0 ? peak : 1.0;
  let meanSq = 0;
  for (let v = 0; v < vertexCount; v++) {
    if (pinMask[v]) continue;
    const o = v * 3;
    const x0 = gradient[o] / safePeak;
    const x1 = gradient[o + 1] / safePeak;
    const x2 = gradient[o + 2] / safePeak;
    meanSq += x0 * x0 + x1 * x1 + x2 * x2;
  }
  const gradRms = Math.max(1e-12, (peak > 0 ? peak : 0) * Math.sqrt(Math.max(1e-30, meanSq / Math.max(1, freeCount))) || 1e-12);
  const invGradRms = 1.0 / gradRms;
  const s0 = Math.max(1e-12, Math.exp(logScale[0]));
  const s1 = Math.max(1e-12, Math.exp(logScale[1]));
  const s2 = Math.max(1e-12, Math.exp(logScale[2]));

  const feat9 = new Float32Array(9);
  const tmp96 = new Float32Array(NEDO_WIDTH);
  const tmp384 = new Float32Array(NEDO_MLP_HIDDEN);

  // 2. Encode 9D features -> blocks.0.norm1.
  for (let v = 0; v < vertexCount; v++) {
    const o3 = v * 3;
    const masked = pinMask[v] === 1;
    const g0 = masked ? 0 : gradient[o3];
    const g1 = masked ? 0 : gradient[o3 + 1];
    const g2 = masked ? 0 : gradient[o3 + 2];
    const lg0 = masked ? 0 : lastGrad[o3];
    const lg1 = masked ? 0 : lastGrad[o3 + 1];
    const lg2 = masked ? 0 : lastGrad[o3 + 2];
    const lu0 = masked ? 0 : lastUpdate[o3];
    const lu1 = masked ? 0 : lastUpdate[o3 + 1];
    const lu2 = masked ? 0 : lastUpdate[o3 + 2];

    feat9[0] = 10.0 * Math.tanh((g0 * invGradRms) * 0.1);
    feat9[1] = 10.0 * Math.tanh((g1 * invGradRms) * 0.1);
    feat9[2] = 10.0 * Math.tanh((g2 * invGradRms) * 0.1);
    feat9[3] = 10.0 * Math.tanh((lg0 * invGradRms) * 0.1);
    feat9[4] = 10.0 * Math.tanh((lg1 * invGradRms) * 0.1);
    feat9[5] = 10.0 * Math.tanh((lg2 * invGradRms) * 0.1);
    feat9[6] = 10.0 * Math.tanh((lu0 / s0) * 0.1);
    feat9[7] = 10.0 * Math.tanh((lu1 / s1) * 0.1);
    feat9[8] = 10.0 * Math.tanh((lu2 / s2) * 0.1);

    const vBase = v * NEDO_WIDTH;
    linearLayer(W, O.inputEncW0, O.inputEncB0, 9, NEDO_WIDTH, feat9, 0, tmp96, 0, 'silu');
    linearLayer(W, O.inputEncW2, O.inputEncB2, NEDO_WIDTH, NEDO_WIDTH, tmp96, 0, scratchHiddenA, vBase, 'none');
    layerNorm96(W, O.norm1W, O.norm1B, scratchHiddenA, vBase, scratchNorm, vBase);
  }

  // 3. Single CSR neighbor-mean graph block + MLP + output_norm + direction_head + global mean.
  const globalMeanHidden = new Float32Array(NEDO_WIDTH);
  const meanFeat = new Float32Array(NEDO_WIDTH);
  for (let v = 0; v < vertexCount; v++) {
    const start = graphRowPtr[v];
    const end = graphRowPtr[v + 1];
    const deg = Math.max(1, end - start);
    meanFeat.fill(0);
    for (let e = start; e < end; e++) {
      const nbBase = graphNeighbors[e] * NEDO_WIDTH;
      for (let d = 0; d < NEDO_WIDTH; d++) meanFeat[d] += scratchNorm[nbBase + d];
    }
    const invDeg = 1.0 / deg;
    for (let d = 0; d < NEDO_WIDTH; d++) meanFeat[d] *= invDeg;

    const vBase = v * NEDO_WIDTH;
    linearLayer(W, O.projW, O.projB, NEDO_WIDTH, NEDO_WIDTH, meanFeat, 0, tmp96, 0, 'none');
    for (let d = 0; d < NEDO_WIDTH; d++) {
      scratchHiddenA[vBase + d] += tmp96[d];
    }

    layerNorm96(W, O.norm2W, O.norm2B, scratchHiddenA, vBase, tmp96, 0);
    linearLayer(W, O.mlpW0, O.mlpB0, NEDO_WIDTH, NEDO_MLP_HIDDEN, tmp96, 0, tmp384, 0, 'gelu');
    linearLayer(W, O.mlpW2, O.mlpB2, NEDO_MLP_HIDDEN, NEDO_WIDTH, tmp384, 0, tmp96, 0, 'none');
    for (let d = 0; d < NEDO_WIDTH; d++) {
      scratchHiddenA[vBase + d] += tmp96[d];
    }

    layerNorm96(W, O.outNormW, O.outNormB, scratchHiddenA, vBase, scratchHiddenB, vBase);
    for (let d = 0; d < NEDO_WIDTH; d++) globalMeanHidden[d] += scratchHiddenB[vBase + d];

    linearLayer(W, O.dirW0, O.dirB0, NEDO_WIDTH, NEDO_WIDTH, scratchHiddenB, vBase, tmp96, 0, 'silu');
    linearLayer(W, O.dirW2, O.dirB2, NEDO_WIDTH, 3, tmp96, 0, scratchDir, v * 3, 'none');
    scratchDir[v * 3] = Math.tanh(scratchDir[v * 3]);
    scratchDir[v * 3 + 1] = Math.tanh(scratchDir[v * 3 + 1]);
    scratchDir[v * 3 + 2] = Math.tanh(scratchDir[v * 3 + 2]);
  }

  for (let d = 0; d < NEDO_WIDTH; d++) globalMeanHidden[d] /= vertexCount;

  // 4. Global adaptive step-scale controller (`scale_head`) + update candidate positions.
  const rawCtrl = new Float32Array(3);
  linearLayer(W, O.scaleW0, O.scaleB0, NEDO_WIDTH, NEDO_WIDTH, globalMeanHidden, 0, tmp96, 0, 'silu');
  linearLayer(W, O.scaleW2, O.scaleB2, NEDO_WIDTH, 3, tmp96, 0, rawCtrl, 0, 'none');

  for (let axis = 0; axis < 3; axis++) {
    const ctrl = 2.0 * Math.tanh(rawCtrl[axis] * 0.5) - 1.0;
    logScale[axis] = Math.max(-18.0, Math.min(-1.5, logScale[axis] + ctrl));
  }
  const stepX = Math.exp(logScale[0]);
  const stepY = Math.exp(logScale[1]);
  const stepZ = Math.exp(logScale[2]);

  for (let v = 0; v < vertexCount; v++) {
    const o3 = v * 3;
    if (pinMask[v]) {
      lastGrad[o3] = 0; lastGrad[o3 + 1] = 0; lastGrad[o3 + 2] = 0;
      lastUpdate[o3] = 0; lastUpdate[o3 + 1] = 0; lastUpdate[o3 + 2] = 0;
      state.candidate[o3] = pinTargets[o3];
      state.candidate[o3 + 1] = pinTargets[o3 + 1];
      state.candidate[o3 + 2] = pinTargets[o3 + 2];
    } else {
      let ux = Math.max(-0.04, Math.min(0.04, stepX * scratchDir[o3]));
      let uy = Math.max(-0.04, Math.min(0.04, stepY * scratchDir[o3 + 1]));
      let uz = Math.max(-0.04, Math.min(0.04, stepZ * scratchDir[o3 + 2]));
      let cx = state.candidate[o3] + ux;
      let cy = state.candidate[o3 + 1] + uy;
      let cz = state.candidate[o3 + 2] + uz;
      // Optional Chaos-style max-distance leash back to the live skinned surface target.
      const tether = topo.tetherFixed[v] / 65535.0;
      if (tether > 0) {
        const tx = pinTargets[o3];
        const ty = pinTargets[o3 + 1];
        const tz = pinTargets[o3 + 2];
        const maxDist = 0.14 + (0.014 - 0.14) * tether;
        const dx = cx - tx;
        const dy = cy - ty;
        const dz = cz - tz;
        const dLen = Math.hypot(dx, dy, dz);
        if (dLen > maxDist) {
          const s = maxDist / dLen;
          const clx = tx + dx * s;
          const cly = ty + dy * s;
          const clz = tz + dz * s;
          ux += clx - cx;
          uy += cly - cy;
          uz += clz - cz;
          cx = clx;
          cy = cly;
          cz = clz;
        }
      }
      lastGrad[o3] = gradient[o3];
      lastGrad[o3 + 1] = gradient[o3 + 1];
      lastGrad[o3 + 2] = gradient[o3 + 2];
      lastUpdate[o3] = ux;
      lastUpdate[o3 + 1] = uy;
      lastUpdate[o3 + 2] = uz;
      state.candidate[o3] = cx;
      state.candidate[o3 + 1] = cy;
      state.candidate[o3 + 2] = cz;
    }
  }

  return { gradRms };
}
