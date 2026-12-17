/**
 * This file implements live topological fracturing for cloth meshes — tearing
 * along over-stressed interior edges and puncturing when a spike or fireball
 * projectile drives through the fabric.
 *
 * Why it exists: Standard GPU cloth allocators treat mesh connectivity as frozen.
 * Splitting an over-stressed interior vertex into two cleanly separated boundary
 * vertices mid-simulation lets cloth rip organically in real time and then be
 * solved seamlessly on the very next frame by the same 114K-parameter NeDO GNN.
 *
 * Called by: `PreviewNedoLab.tsx`, `nedoUniversal.test.ts`
 * Depends on: `nedoMath.ts` (`buildNedoMeshTopology`), `nedoUniversalMath.ts`
 */

import { buildNedoMeshTopology, type NedoMaterialConfig, type NedoTopology } from './nedoMath';
import { buildRestHingeAngles } from './nedoUniversalMath';

// ============================================================================
// Live Cloth Tearing State & Types
// ============================================================================

export interface MutableTearClothMesh {
  vertexCount: number;
  positions: Float32Array;
  prevPositions: Float32Array;
  velocities: Float32Array;
  restPositions: Float32Array;
  pinMask: Uint8Array;
  faces: Uint32Array;
  topo: NedoTopology;
  hingeRestAngles: Float32Array;
  tornEdges: number;
}

export interface PunctureEffector {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
}

export interface TearStepOptions {
  /** Stretch ratio `currentLen / restLen` required to tear an edge (e.g., 1.48). */
  readonly tearStretchRatio: number;
  /** Active spike or projectile sphere(s) that puncture triangles on contact. */
  readonly punctureEffectors?: ReadonlyArray<PunctureEffector>;
  /** Maximum vertex splits allowed per frame to keep topology changes smooth. */
  readonly maxSplitsPerFrame?: number;
  /** Safety ceiling on vertex count so runaway tearing never exhausts memory. */
  readonly maxVertices?: number;
  /** Preserve existing material parameters when rebuilding CSR tables. */
  readonly materialOverride?: Partial<NedoMaterialConfig>;
}

// ============================================================================
// Interior Vertex Splitting & Topology Rebuild
// ============================================================================
// Finds the most over-stressed or punctured interior edge `(u, v)`, chooses a
// clean orthogonal cut plane through vertex `u`, duplicates `u` into `uNew`,
// reassigns one half of `u`'s triangles to `uNew`, and rebuilds NeDO CSRs.
// ============================================================================

/** Performs up to `maxSplitsPerFrame` tear/puncture splits and returns how many occurred. */
export function stepClothTearing(
  mesh: MutableTearClothMesh,
  opts: TearStepOptions,
): number {
  const maxSplits = opts.maxSplitsPerFrame ?? 2;
  const maxVertices = opts.maxVertices ?? mesh.vertexCount + 128;
  let splitsDone = 0;

  for (let pass = 0; pass < maxSplits; pass++) {
    if (mesh.vertexCount >= maxVertices) break;

    const faceCount = Math.floor(mesh.faces.length / 3);
    // Count how many faces touch each undirected edge and find the highest-strain split candidate.
    const edgeFaces = new Map<string, { a: number; b: number; faces: number[] }>();
    for (let f = 0; f < faceCount; f++) {
      const ia = mesh.faces[f * 3];
      const ib = mesh.faces[f * 3 + 1];
      const ic = mesh.faces[f * 3 + 2];
      const pairs = [[ia, ib], [ib, ic], [ic, ia]];
      for (let p = 0; p < 3; p++) {
        const u = pairs[p][0] < pairs[p][1] ? pairs[p][0] : pairs[p][1];
        const v = pairs[p][0] < pairs[p][1] ? pairs[p][1] : pairs[p][0];
        const key = `${u}_${v}`;
        let entry = edgeFaces.get(key);
        if (!entry) {
          entry = { a: u, b: v, faces: [] };
          edgeFaces.set(key, entry);
        }
        entry.faces.push(f);
      }
    }

    let bestEdge: { a: number; b: number; score: number } | null = null;
    for (const rec of edgeFaces.values()) {
      // Only interior shared edges can open a fresh split cleanly.
      if (rec.faces.length < 2) continue;

      const a3 = rec.a * 3;
      const b3 = rec.b * 3;
      const restLen = Math.hypot(
        mesh.restPositions[a3] - mesh.restPositions[b3],
        mesh.restPositions[a3 + 1] - mesh.restPositions[b3 + 1],
        mesh.restPositions[a3 + 2] - mesh.restPositions[b3 + 2],
      );
      if (restLen < 1e-5) continue;

      const curLen = Math.hypot(
        mesh.positions[a3] - mesh.positions[b3],
        mesh.positions[a3 + 1] - mesh.positions[b3 + 1],
        mesh.positions[a3 + 2] - mesh.positions[b3 + 2],
      );
      const ratio = curLen / restLen;
      let score = ratio >= opts.tearStretchRatio ? ratio - opts.tearStretchRatio : -1;

      if (opts.punctureEffectors && opts.punctureEffectors.length > 0) {
        const mx = 0.5 * (mesh.positions[a3] + mesh.positions[b3]);
        const my = 0.5 * (mesh.positions[a3 + 1] + mesh.positions[b3 + 1]);
        const mz = 0.5 * (mesh.positions[a3 + 2] + mesh.positions[b3 + 2]);
        for (let k = 0; k < opts.punctureEffectors.length; k++) {
          const eff = opts.punctureEffectors[k];
          const d = Math.hypot(mx - eff.x, my - eff.y, mz - eff.z);
          if (d < eff.radius) {
            const pScore = (eff.radius - d) / Math.max(1e-4, eff.radius) + 0.5;
            if (pScore > score) score = pScore;
          }
        }
      }

      if (score > 0 && (!bestEdge || score > bestEdge.score)) {
        bestEdge = { a: rec.a, b: rec.b, score };
      }
    }

    if (!bestEdge) break;

    // Prefer splitting an unpinned vertex of the candidate edge with >= 3 incident faces.
    const candidates = [bestEdge.a, bestEdge.b];
    let splitExecuted = false;

    for (let ci = 0; ci < candidates.length; ci++) {
      const pivot = candidates[ci];
      const other = pivot === bestEdge.a ? bestEdge.b : bestEdge.a;
      if (mesh.pinMask[pivot]) continue;

      const incidentFaces: number[] = [];
      for (let f = 0; f < faceCount; f++) {
        if (
          mesh.faces[f * 3] === pivot ||
          mesh.faces[f * 3 + 1] === pivot ||
          mesh.faces[f * 3 + 2] === pivot
        ) {
          incidentFaces.push(f);
        }
      }
      if (incidentFaces.length < 3) continue;

      // Construct cut-plane normal `cutN = normalize((pos[other] - pos[pivot]) x avgNormal)`
      // so triangles lying across the torn edge separate onto Side A vs Side B.
      const p3 = pivot * 3;
      const o3 = other * 3;
      let ex = mesh.positions[o3] - mesh.positions[p3];
      let ey = mesh.positions[o3 + 1] - mesh.positions[p3 + 1];
      let ez = mesh.positions[o3 + 2] - mesh.positions[p3 + 2];
      const eLen = Math.hypot(ex, ey, ez);
      if (eLen < 1e-6) continue;
      ex /= eLen; ey /= eLen; ez /= eLen;

      let nx = 0, ny = 0, nz = 0;
      for (let fi = 0; fi < incidentFaces.length; fi++) {
        const f = incidentFaces[fi];
        const ia = mesh.faces[f * 3] * 3;
        const ib = mesh.faces[f * 3 + 1] * 3;
        const ic = mesh.faces[f * 3 + 2] * 3;
        const abx = mesh.positions[ib] - mesh.positions[ia];
        const aby = mesh.positions[ib + 1] - mesh.positions[ia + 1];
        const abz = mesh.positions[ib + 2] - mesh.positions[ia + 2];
        const acx = mesh.positions[ic] - mesh.positions[ia];
        const acy = mesh.positions[ic + 1] - mesh.positions[ia + 1];
        const acz = mesh.positions[ic + 2] - mesh.positions[ia + 2];
        nx += aby * acz - abz * acy;
        ny += abz * acx - abx * acz;
        nz += abx * acy - aby * acx;
      }
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-6) {
        nx = 0; ny = 0; nz = 1;
      } else {
        nx /= nLen; ny /= nLen; nz /= nLen;
      }

      let cutX = ey * nz - ez * ny;
      let cutY = ez * nx - ex * nz;
      let cutZ = ex * ny - ey * nx;
      const cutLen = Math.hypot(cutX, cutY, cutZ);
      if (cutLen < 1e-6) continue;
      cutX /= cutLen; cutY /= cutLen; cutZ /= cutLen;

      const sideA: number[] = [];
      const sideB: number[] = [];
      for (let fi = 0; fi < incidentFaces.length; fi++) {
        const f = incidentFaces[fi];
        const ia = mesh.faces[f * 3];
        const ib = mesh.faces[f * 3 + 1];
        const ic = mesh.faces[f * 3 + 2];
        const cx = (mesh.positions[ia * 3] + mesh.positions[ib * 3] + mesh.positions[ic * 3]) / 3.0 - mesh.positions[p3];
        const cy = (mesh.positions[ia * 3 + 1] + mesh.positions[ib * 3 + 1] + mesh.positions[ic * 3 + 1]) / 3.0 - mesh.positions[p3 + 1];
        const cz = (mesh.positions[ia * 3 + 2] + mesh.positions[ib * 3 + 2] + mesh.positions[ic * 3 + 2]) / 3.0 - mesh.positions[p3 + 2];
        if (cx * cutX + cy * cutY + cz * cutZ >= 0) {
          sideA.push(f);
        } else {
          sideB.push(f);
        }
      }

      if (sideA.length === 0 || sideB.length === 0) continue;

      // Append cloned vertex `vNew` and rewire all triangles on `sideB` to `vNew`.
      const newCount = mesh.vertexCount + 1;
      const newPos = new Float32Array(newCount * 3);
      newPos.set(mesh.positions);
      const newPrev = new Float32Array(newCount * 3);
      newPrev.set(mesh.prevPositions);
      const newVel = new Float32Array(newCount * 3);
      newVel.set(mesh.velocities);
      const newRest = new Float32Array(newCount * 3);
      newRest.set(mesh.restPositions);
      const newPin = new Uint8Array(newCount);
      newPin.set(mesh.pinMask);

      const n3 = mesh.vertexCount * 3;
      const openOffset = 0.0022;
      newPos[n3] = mesh.positions[p3] - cutX * openOffset;
      newPos[n3 + 1] = mesh.positions[p3 + 1] - cutY * openOffset;
      newPos[n3 + 2] = mesh.positions[p3 + 2] - cutZ * openOffset;
      newPos[p3] += cutX * openOffset;
      newPos[p3 + 1] += cutY * openOffset;
      newPos[p3 + 2] += cutZ * openOffset;

      newPrev[n3] = newPos[n3];
      newPrev[n3 + 1] = newPos[n3 + 1];
      newPrev[n3 + 2] = newPos[n3 + 2];
      newVel[n3] = mesh.velocities[p3];
      newVel[n3 + 1] = mesh.velocities[p3 + 1];
      newVel[n3 + 2] = mesh.velocities[p3 + 2];

      newRest[n3] = mesh.restPositions[p3];
      newRest[n3 + 1] = mesh.restPositions[p3 + 1];
      newRest[n3 + 2] = mesh.restPositions[p3 + 2];
      newPin[mesh.vertexCount] = 0;

      for (let bi = 0; bi < sideB.length; bi++) {
        const f = sideB[bi];
        for (let c = 0; c < 3; c++) {
          if (mesh.faces[f * 3 + c] === pivot) {
            mesh.faces[f * 3 + c] = mesh.vertexCount;
          }
        }
      }

      mesh.vertexCount = newCount;
      mesh.positions = newPos;
      mesh.prevPositions = newPrev;
      mesh.velocities = newVel;
      mesh.restPositions = newRest;
      mesh.pinMask = newPin;
      mesh.tornEdges += 1;

      splitExecuted = true;
      splitsDone += 1;
      break;
    }

    if (!splitExecuted) break;

    mesh.topo = buildNedoMeshTopology(
      mesh.vertexCount,
      mesh.faces,
      mesh.restPositions,
      mesh.pinMask,
      opts.materialOverride ?? mesh.topo.material,
    );
    mesh.hingeRestAngles = buildRestHingeAngles(mesh.topo, mesh.restPositions);
  }

  return splitsDone;
}
