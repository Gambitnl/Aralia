/**
 * This file implements dynamic Vertex-Triangle (VT) and Edge-Edge (EE)
 * self-contact and multi-layer cloth-cloth collision detection, smooth Coulomb
 * friction, and Incremental DAT (Displacement-based Penetration Truncation).
 *
 * Why it exists: Stacked cloth layers, falling robes, and crumpling armor
 * shells cannot rely solely on character-body SDFs because separate fabric sheets
 * and self-folds would tunnel through each other. A fast 3D spatial-hash broadphase
 * paired with exact triangle/segment closest-point narrowphase keeps layers separated
 * and truncates large step displacements before penetration occurs.
 *
 * Called by: `nedoUniversalSolver.ts`, `nedoUniversal.test.ts`
 * Depends on: Pure math arrays (`positions`, `faces`, `edges`)
 */

// ============================================================================
// Contact Data Structures
// ============================================================================

export interface ActiveDatPair {
  readonly kind: 'vt' | 'ee';
  readonly i0: number;
  readonly i1: number;
  readonly i2: number;
  readonly i3: number;
  /** Weight distribution across `[i0, i1, i2, i3]` (sums to 0, e.g. `[1, -w0, -w1, -w2]`). */
  readonly w0: number;
  readonly w1: number;
  readonly w2: number;
  readonly w3: number;
  /** Outward contact normal from surface toward colliding point/edge. */
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  /** Current signed separation gap before optimizer update. */
  readonly gap: number;
}

export interface ContactEvalResult {
  readonly vtContacts: number;
  readonly eeContacts: number;
  readonly pairs: ActiveDatPair[];
}

export interface ContactOptions {
  /** Barrier contact distance threshold `dHat` in meters (e.g., 0.018). */
  readonly thickness: number;
  /** Quadratic contact barrier stiffness. */
  readonly stiffness: number;
  /** Coulomb tangential friction coefficient. */
  readonly friction: number;
  /** Smooth Coulomb regularization threshold (m). */
  readonly frictionEps: number;
  /** Set true to also run Edge-Edge narrowphase between non-adjacent edges. */
  readonly includeEdgeEdge?: boolean;
}

// ============================================================================
// Edge & Spatial-Hash Extraction Helpers
// ============================================================================

/** Extracts unique undirected edges `[u0, v0, u1, v1, ...]` from a triangle index buffer. */
export function extractUniqueMeshEdges(faces: Uint32Array): Uint32Array {
  const edgeSet = new Set<string>();
  const list: number[] = [];
  const faceCount = Math.floor(faces.length / 3);
  const addEdge = (a: number, b: number) => {
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    const k = `${u}_${v}`;
    if (!edgeSet.has(k)) {
      edgeSet.add(k);
      list.push(u, v);
    }
  };
  for (let f = 0; f < faceCount; f++) {
    const a = faces[f * 3];
    const b = faces[f * 3 + 1];
    const c = faces[f * 3 + 2];
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }
  return new Uint32Array(list);
}

function hashGridCell(ix: number, iy: number, iz: number): number {
  const h = (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) >>> 0;
  return h;
}

// ============================================================================
// Exact Narrowphase Closest-Point Kernels
// ============================================================================

/**
 * Finds barycentric closest point `q = w0*a + w1*b + w2*c` on triangle `(a, b, c)`
 * to query point `p` (Ericson Voronoi region test). Returns barycentric weights.
 */
export function closestPointOnTriangle(
  px: number, py: number, pz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): { w0: number; w1: number; w2: number; qx: number; qy: number; qz: number } {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return { w0: 1, w1: 0, w2: 0, qx: ax, qy: ay, qz: az };
  }

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return { w0: 0, w1: 1, w2: 0, qx: bx, qy: by, qz: bz };
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / Math.max(1e-12, d1 - d3);
    return {
      w0: 1 - v, w1: v, w2: 0,
      qx: ax + v * abx, qy: ay + v * aby, qz: az + v * abz,
    };
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return { w0: 0, w1: 0, w2: 1, qx: cx, qy: cy, qz: cz };
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / Math.max(1e-12, d2 - d6);
    return {
      w0: 1 - w, w1: 0, w2: w,
      qx: ax + w * acx, qy: ay + w * acy, qz: az + w * acz,
    };
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / Math.max(1e-12, (d4 - d3) + (d5 - d6));
    return {
      w0: 0, w1: 1 - w, w2: w,
      qx: bx + w * (cx - bx), qy: by + w * (cy - by), qz: bz + w * (cz - bz),
    };
  }

  const denom = 1.0 / Math.max(1e-12, va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  const w0 = 1.0 - v - w;
  return {
    w0, w1: v, w2: w,
    qx: ax + abx * v + acx * w,
    qy: ay + aby * v + acy * w,
    qz: az + abz * v + acz * w,
  };
}

/**
 * Finds closest parameters `(s, t)` on segments `(p1->q1)` and `(p2->q2)`.
 */
export function closestPointsSegmentSegment(
  p1x: number, p1y: number, p1z: number,
  q1x: number, q1y: number, q1z: number,
  p2x: number, p2y: number, p2z: number,
  q2x: number, q2y: number, q2z: number,
): { s: number; t: number; c1x: number; c1y: number; c1z: number; c2x: number; c2y: number; c2z: number } {
  const d1x = q1x - p1x, d1y = q1y - p1y, d1z = q1z - p1z;
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z;
  const rx = p1x - p2x, ry = p1y - p2y, rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;
  if (a <= 1e-12 && e <= 1e-12) {
    return { s: 0, t: 0, c1x: p1x, c1y: p1y, c1z: p1z, c2x: p2x, c2y: p2y, c2z: p2z };
  }
  if (a <= 1e-12) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-12) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  return {
    s,
    t,
    c1x: p1x + d1x * s, c1y: p1y + d1y * s, c1z: p1z + d1z * s,
    c2x: p2x + d2x * t, c2y: p2y + d2y * t, c2z: p2z + d2z * t,
  };
}

// ============================================================================
// Broadphase + Barrier Contact + Friction Evaluator
// ============================================================================
// Uses a Spatial Hash to find non-incident VT & EE contacts within `thickness`,
// accumulates C1 quadratic barrier gradients + friction into `gradOut`, and
// returns active pairs for Incremental DAT truncation.
// ============================================================================

/** Evaluates dynamic VT and EE self-contact & multi-layer cloth gradients into `gradOut`. */
export function evaluateSelfContactAndFriction(
  positions: Float32Array,
  prevPositions: Float32Array,
  faces: Uint32Array,
  uniqueEdges: Uint32Array,
  options: ContactOptions,
  gradOut: Float32Array,
): ContactEvalResult {
  const vertexCount = Math.floor(positions.length / 3);
  const faceCount = Math.floor(faces.length / 3);
  const edgeCount = Math.floor(uniqueEdges.length / 2);
  const dHat = Math.max(0.004, options.thickness);
  const cellSize = Math.max(dHat * 3.5, 0.07);
  const invCell = 1.0 / cellSize;

  const pairs: ActiveDatPair[] = [];
  let vtContacts = 0;
  let eeContacts = 0;

  // Build spatial hash of triangle bounding boxes expanded by `dHat`.
  const triGrid = new Map<number, number[]>();
  for (let f = 0; f < faceCount; f++) {
    const ia = faces[f * 3] * 3;
    const ib = faces[f * 3 + 1] * 3;
    const ic = faces[f * 3 + 2] * 3;

    const minX = Math.min(positions[ia], positions[ib], positions[ic]) - dHat;
    const minY = Math.min(positions[ia + 1], positions[ib + 1], positions[ic + 1]) - dHat;
    const minZ = Math.min(positions[ia + 2], positions[ib + 2], positions[ic + 2]) - dHat;

    const maxX = Math.max(positions[ia], positions[ib], positions[ic]) + dHat;
    const maxY = Math.max(positions[ia + 1], positions[ib + 1], positions[ic + 1]) + dHat;
    const maxZ = Math.max(positions[ia + 2], positions[ib + 2], positions[ic + 2]) + dHat;

    const gx0 = Math.floor(minX * invCell), gy0 = Math.floor(minY * invCell), gz0 = Math.floor(minZ * invCell);
    const gx1 = Math.floor(maxX * invCell), gy1 = Math.floor(maxY * invCell), gz1 = Math.floor(maxZ * invCell);

    // Guard against degenerate triangles spanning thousands of cells.
    if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) * (gz1 - gz0 + 1) > 512) continue;

    for (let gx = gx0; gx <= gx1; gx++) {
      for (let gy = gy0; gy <= gy1; gy++) {
        for (let gz = gz0; gz <= gz1; gz++) {
          const key = hashGridCell(gx, gy, gz);
          let bucket = triGrid.get(key);
          if (!bucket) {
            bucket = [];
            triGrid.set(key, bucket);
          }
          bucket.push(f);
        }
      }
    }
  }

  // Stamp array avoids checking the same face multiple times if a hash collision occurs.
  const seenFaceStamp = new Int32Array(faceCount);
  let stamp = 0;

  // 1. Vertex-Triangle (VT) narrowphase.
  for (let v = 0; v < vertexCount; v++) {
    const p3 = v * 3;
    const px = positions[p3], py = positions[p3 + 1], pz = positions[p3 + 2];
    const key = hashGridCell(
      Math.floor(px * invCell),
      Math.floor(py * invCell),
      Math.floor(pz * invCell),
    );
    const bucket = triGrid.get(key);
    if (!bucket) continue;

    stamp++;
    for (let bi = 0; bi < bucket.length; bi++) {
      const f = bucket[bi];
      if (seenFaceStamp[f] === stamp) continue;
      seenFaceStamp[f] = stamp;

      const ia = faces[f * 3];
      const ib = faces[f * 3 + 1];
      const ic = faces[f * 3 + 2];
      if (v === ia || v === ib || v === ic) continue;

      const a3 = ia * 3, b3 = ib * 3, c3 = ic * 3;
      const ax = positions[a3], ay = positions[a3 + 1], az = positions[a3 + 2];
      const bx = positions[b3], by = positions[b3 + 1], bz = positions[b3 + 2];
      const cx = positions[c3], cy = positions[c3 + 1], cz = positions[c3 + 2];

      // Quick AABB reject before exact closest point math.
      if (
        px < Math.min(ax, bx, cx) - dHat || px > Math.max(ax, bx, cx) + dHat ||
        py < Math.min(ay, by, cy) - dHat || py > Math.max(ay, by, cy) + dHat ||
        pz < Math.min(az, bz, cz) - dHat || pz > Math.max(az, bz, cz) + dHat
      ) {
        continue;
      }

      const cp = closestPointOnTriangle(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz);
      const dx = px - cp.qx, dy = py - cp.qy, dz = pz - cp.qz;
      const dist = Math.hypot(dx, dy, dz);
      if (dist >= dHat) continue;

      let nx: number; let ny: number; let nz: number;
      if (dist > 1e-6) {
        nx = dx / dist; ny = dy / dist; nz = dz / dist;
      } else {
        const abx = bx - ax, aby = by - ay, abz = bz - az;
        const acx = cx - ax, acy = cy - ay, acz = cz - az;
        const fx = aby * acz - abz * acy;
        const fy = abz * acx - abx * acz;
        const fz = abx * acy - aby * acx;
        const fl = Math.max(1e-7, Math.hypot(fx, fy, fz));
        nx = fx / fl; ny = fy / fl; nz = fz / fl;
      }

      const pen = dHat - dist;
      const load = options.stiffness * pen;
      const fxGrad = -load * nx;
      const fyGrad = -load * ny;
      const fzGrad = -load * nz;

      gradOut[p3] += fxGrad;
      gradOut[p3 + 1] += fyGrad;
      gradOut[p3 + 2] += fzGrad;

      gradOut[a3] -= cp.w0 * fxGrad;
      gradOut[a3 + 1] -= cp.w0 * fyGrad;
      gradOut[a3 + 2] -= cp.w0 * fzGrad;

      gradOut[b3] -= cp.w1 * fxGrad;
      gradOut[b3 + 1] -= cp.w1 * fyGrad;
      gradOut[b3 + 2] -= cp.w1 * fzGrad;

      gradOut[c3] -= cp.w2 * fxGrad;
      gradOut[c3 + 1] -= cp.w2 * fyGrad;
      gradOut[c3 + 2] -= cp.w2 * fzGrad;

      // Smooth tangential friction relative to the contacted triangle's motion.
      const relX =
        (px - prevPositions[p3]) -
        (cp.w0 * (ax - prevPositions[a3]) + cp.w1 * (bx - prevPositions[b3]) + cp.w2 * (cx - prevPositions[c3]));
      const relY =
        (py - prevPositions[p3 + 1]) -
        (cp.w0 * (ay - prevPositions[a3 + 1]) + cp.w1 * (by - prevPositions[b3 + 1]) + cp.w2 * (cy - prevPositions[c3 + 1]));
      const relZ =
        (pz - prevPositions[p3 + 2]) -
        (cp.w0 * (az - prevPositions[a3 + 2]) + cp.w1 * (bz - prevPositions[b3 + 2]) + cp.w2 * (cz - prevPositions[c3 + 2]));

      const relDotN = relX * nx + relY * ny + relZ * nz;
      const tx = relX - relDotN * nx;
      const ty = relY - relDotN * ny;
      const tz = relZ - relDotN * nz;
      const tNorm = Math.hypot(tx, ty, tz);
      if (tNorm > 1e-8) {
        const eps = Math.max(1e-5, options.frictionEps);
        const fScale = (options.friction * load) * (tNorm >= eps ? 1.0 / tNorm : 1.0 / eps);
        const frX = fScale * tx, frY = fScale * ty, frZ = fScale * tz;
        gradOut[p3] += frX; gradOut[p3 + 1] += frY; gradOut[p3 + 2] += frZ;
        gradOut[a3] -= cp.w0 * frX; gradOut[a3 + 1] -= cp.w0 * frY; gradOut[a3 + 2] -= cp.w0 * frZ;
        gradOut[b3] -= cp.w1 * frX; gradOut[b3 + 1] -= cp.w1 * frY; gradOut[b3 + 2] -= cp.w1 * frZ;
        gradOut[c3] -= cp.w2 * frX; gradOut[c3 + 1] -= cp.w2 * frY; gradOut[c3 + 2] -= cp.w2 * frZ;
      }

      vtContacts++;
      pairs.push({
        kind: 'vt',
        i0: v, i1: ia, i2: ib, i3: ic,
        w0: 1, w1: -cp.w0, w2: -cp.w1, w3: -cp.w2,
        nx, ny, nz,
        gap: dist,
      });
    }
  }

  // 2. Edge-Edge (EE) narrowphase for criss-crossing creases & rim self-contact.
  if (options.includeEdgeEdge && edgeCount > 0) {
    const edgeGrid = new Map<number, number[]>();
    for (let e = 0; e < edgeCount; e++) {
      const a = uniqueEdges[e * 2] * 3;
      const b = uniqueEdges[e * 2 + 1] * 3;
      const minX = Math.min(positions[a], positions[b]) - dHat;
      const minY = Math.min(positions[a + 1], positions[b + 1]) - dHat;
      const minZ = Math.min(positions[a + 2], positions[b + 2]) - dHat;
      const maxX = Math.max(positions[a], positions[b]) + dHat;
      const maxY = Math.max(positions[a + 1], positions[b + 1]) + dHat;
      const maxZ = Math.max(positions[a + 2], positions[b + 2]) + dHat;

      const gx0 = Math.floor(minX * invCell), gy0 = Math.floor(minY * invCell), gz0 = Math.floor(minZ * invCell);
      const gx1 = Math.floor(maxX * invCell), gy1 = Math.floor(maxY * invCell), gz1 = Math.floor(maxZ * invCell);
      if ((gx1 - gx0 + 1) * (gy1 - gy0 + 1) * (gz1 - gz0 + 1) > 512) continue;

      for (let gx = gx0; gx <= gx1; gx++) {
        for (let gy = gy0; gy <= gy1; gy++) {
          for (let gz = gz0; gz <= gz1; gz++) {
            const key = hashGridCell(gx, gy, gz);
            let bucket = edgeGrid.get(key);
            if (!bucket) {
              bucket = [];
              edgeGrid.set(key, bucket);
            }
            bucket.push(e);
          }
        }
      }
    }

    // Check every edge pair sharing any spatial-hash cell, deduplicated by `(eA, eB)`.
    const seenEdgePairs = new Set<number>();
    const stride = edgeCount + 1;
    for (const bucket of edgeGrid.values()) {
      if (bucket.length < 2) continue;
      for (let i = 0; i < bucket.length; i++) {
        const rawA = bucket[i];
        for (let j = i + 1; j < bucket.length; j++) {
          const rawB = bucket[j];
          const eA = rawA < rawB ? rawA : rawB;
          const eB = rawA < rawB ? rawB : rawA;
          const pairKey = eA * stride + eB;
          if (seenEdgePairs.has(pairKey)) continue;
          seenEdgePairs.add(pairKey);

          const a0 = uniqueEdges[eA * 2];
          const a1 = uniqueEdges[eA * 2 + 1];
          const b0 = uniqueEdges[eB * 2];
          const b1 = uniqueEdges[eB * 2 + 1];
          if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) continue;

          const a03 = a0 * 3, a13 = a1 * 3;
          const p1x = positions[a03], p1y = positions[a03 + 1], p1z = positions[a03 + 2];
          const q1x = positions[a13], q1y = positions[a13 + 1], q1z = positions[a13 + 2];

          const b03 = b0 * 3, b13 = b1 * 3;
          const p2x = positions[b03], p2y = positions[b03 + 1], p2z = positions[b03 + 2];
          const q2x = positions[b13], q2y = positions[b13 + 1], q2z = positions[b13 + 2];

          const seg = closestPointsSegmentSegment(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z);
          const dx = seg.c1x - seg.c2x, dy = seg.c1y - seg.c2y, dz = seg.c1z - seg.c2z;
          const dist = Math.hypot(dx, dy, dz);
          if (dist >= dHat || dist < 1e-6) continue;

          const nx = dx / dist, ny = dy / dist, nz = dz / dist;
          const pen = dHat - dist;
          const load = 0.65 * options.stiffness * pen;
          const fx = -load * nx, fy = -load * ny, fz = -load * nz;

          const wa0 = 1 - seg.s, wa1 = seg.s;
          const wb0 = 1 - seg.t, wb1 = seg.t;

          gradOut[a03] += wa0 * fx; gradOut[a03 + 1] += wa0 * fy; gradOut[a03 + 2] += wa0 * fz;
          gradOut[a13] += wa1 * fx; gradOut[a13 + 1] += wa1 * fy; gradOut[a13 + 2] += wa1 * fz;
          gradOut[b03] -= wb0 * fx; gradOut[b03 + 1] -= wb0 * fy; gradOut[b03 + 2] -= wb0 * fz;
          gradOut[b13] -= wb1 * fx; gradOut[b13 + 1] -= wb1 * fy; gradOut[b13 + 2] -= wb1 * fz;

          eeContacts++;
          pairs.push({
            kind: 'ee',
            i0: a0, i1: a1, i2: b0, i3: b1,
            w0: wa0, w1: wa1, w2: -wb0, w3: -wb1,
            nx, ny, nz,
            gap: dist,
          });
        }
      }
    }
  }

  return { vtContacts, eeContacts, pairs };
}

// ============================================================================
// Incremental DAT (Displacement-Based Penetration Truncation)
// ============================================================================
// Prevents fast-moving stacked cloth sheets from overshooting past each other
// between optimizer steps: any contact pair whose relative displacement along
// the contact normal would close past `minGap` is symmetrically truncated.
// ============================================================================

/** Clamps inward normal displacement on active VT/EE pairs so sheets cannot tunnel. */
export function applyIncrementalDatClamp(
  prevPositions: Float32Array,
  nextPositions: Float32Array,
  pairs: ReadonlyArray<ActiveDatPair>,
  pinMask: Uint32Array,
  minGap: number,
): number {
  let clampCount = 0;
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    const idxs = [p.i0, p.i1, p.i2, p.i3];
    const ws = [p.w0, p.w1, p.w2, p.w3];

    // Measure current signed gap along contact normal after optimizer update.
    let signedDist = 0;
    let wSq = 0;
    for (let k = 0; k < 4; k++) {
      const o = idxs[k] * 3;
      const w = ws[k];
      signedDist += w * (nextPositions[o] * p.nx + nextPositions[o + 1] * p.ny + nextPositions[o + 2] * p.nz);
      if (pinMask[idxs[k]] === 0) wSq += w * w;
    }

    if (signedDist >= minGap || wSq < 1e-8) continue;

    // Limit total closure per step without letting free vertices lag past prevPositions.
    const correction = (minGap - signedDist) * 0.85;
    for (let k = 0; k < 4; k++) {
      const v = idxs[k];
      if (pinMask[v] !== 0) continue;
      const o = v * 3;
      const scale = (ws[k] / wSq) * correction;
      nextPositions[o] += scale * p.nx;
      nextPositions[o + 1] += scale * p.ny;
      nextPositions[o + 2] += scale * p.nz;

      // Ensure clamp itself stays well-behaved relative to previous step.
      const dx = nextPositions[o] - prevPositions[o];
      const dy = nextPositions[o + 1] - prevPositions[o + 1];
      const dz = nextPositions[o + 2] - prevPositions[o + 2];
      const stepLen = Math.hypot(dx, dy, dz);
      if (stepLen > 0.06) {
        const s = 0.06 / stepLen;
        nextPositions[o] = prevPositions[o] + dx * s;
        nextPositions[o + 1] = prevPositions[o + 1] + dy * s;
        nextPositions[o + 2] = prevPositions[o + 2] + dz * s;
      }
    }
    clampCount++;
  }
  return clampCount;
}
