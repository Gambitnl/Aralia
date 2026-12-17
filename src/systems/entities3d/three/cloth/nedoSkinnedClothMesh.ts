/**
 * @file nedoSkinnedClothMesh.ts — NeDO (WebGPU) Cloth Simulator for Fitted GLB Clothing
 *
 * ============================================================================
 * WHAT THIS FILE DOES:
 *   Wraps an existing rigged/textured Three.js `SkinnedMesh` garment from the
 *   Wildkin MetaHuman GLB (such as `Viking tunic` or `Viking pants`) and drives
 *   its dynamic clothing zones natively on the NeDO WebGPU solver while keeping
 *   100% of original PBR textures, UVs, and materials intact.
 *
 * HOW IT WORKS:
 *   1. Welds duplicate UV-seam vertices by bind position (`origToWeld`) so the
 *      simulated fabric stays watertight without cracks across UV seams.
 *   2. Classifies vertices by role:
 *      - `'tunic'`: upper chainmail bodice, shoulders & sleeves stay rigidly
 *        skinned (`pinMask = 1`), while the tunic skirt below the belt is free
 *        flowing cloth (`pinMask = 0`, zero tether on the lower hem).
 *      - `'pants'`: waistband, boot cuffs & inner pelvis seam stay pinned to
 *        skinning, while thighs/knees/calves simulate with Chaos-style soft
 *        tethering back to animated skin targets and live 3D body SDF collision.
 *   3. Extracts a compact sub-mesh covering only active free vertices + 1-ring
 *      pinned seam border (`~620` verts for tunic, `~1,050` for pants), runs
 *      `NedoWebGpuSolver` + body-only 3D SDF push-out, and scatters positions
 *      and seamless smooth normals back onto the cloned PBR `Mesh`.
 *
 * DEPENDS ON:
 *   - `nedoMath.ts` (`buildNedoMeshTopology`)
 *   - `nedoWebGpuSolver.ts` (`NedoWebGpuSolver`, `loadNedoWeights`)
 *   - `nedoClothGarment.ts` (`sampleNedoExternalForces`, `getNedoClothTuning`)
 *   - `joltSurfaceCollider.ts` (`JoltSurfaceCollider` body-only 3D SDF queries)
 * ============================================================================
 */

import {
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Matrix4,
  Mesh,
  SkinnedMesh,
  Vector3,
  type Material,
} from 'three';
import { JoltSurfaceCollider } from './joltSurfaceCollider';
import {
  DEFAULT_NEDO_MATERIAL,
  buildNedoMeshTopology,
  loadNedoWeights,
  type NedoMaterialConfig,
} from './nedoMath';
import {
  NedoWebGpuSolver,
  type NedoSolverTelemetry,
} from './nedoWebGpuSolver';
import {
  getNedoClothTuning,
  sampleNedoExternalForces,
  type NedoClothTelemetry,
  type NedoWindIntegratorState,
} from './nedoClothGarment';
import type { NedoLiveSdf } from './nedoLiveSdf';
import type { ClothSdfColliderSet } from './sdfColliders';

export type WildkinFittedClothRole = 'tunic' | 'pants';

export interface NedoSkinnedClothOptions {
  readonly role: WildkinFittedClothRole;
  readonly sdfColliders: ClothSdfColliderSet | null;
  readonly liveSdf?: NedoLiveSdf | null;
  readonly beltY?: number;
  readonly bootTopY?: number;
  readonly tunicHemY?: number;
  readonly bootsVisible?: boolean;
  readonly liveMargin?: number;
}

const _tmpSkinMat = new Matrix4();
const _tmpLiveOut = new Float32Array(4);

// ============================================================================
// SECTION 1: WELDED MESH TOPOLOGY & SKINNING DATA BUILDER
// ============================================================================

interface WeldedSkinData {
  readonly origVertCount: number;
  readonly usedOrigVerts: Uint32Array;
  readonly origBindPos: Float32Array;
  readonly origSkinIdx: Uint16Array;
  readonly origSkinW: Float32Array;
  readonly origToWeld: Int32Array;
  readonly weldCount: number;
  readonly weldBindPos: Float32Array;
  readonly weldFaces: Uint32Array;
  readonly weldRepOrig: Uint32Array;
  readonly minY: number;
  readonly maxY: number;
}

/**
 * Extracts bind-space vertex data, 4-bone normalized skin weights, and position-welded
 * triangle connectivity from an arbitrary rigged `SkinnedMesh` without altering UVs.
 */
function buildWeldedSkinData(sourceMesh: SkinnedMesh): WeldedSkinData {
  const geom = sourceMesh.geometry;
  const posAttr = geom.getAttribute('position') as BufferAttribute;
  const siAttr = geom.getAttribute('skinIndex') as BufferAttribute | undefined;
  const swAttr = geom.getAttribute('skinWeight') as BufferAttribute | undefined;
  const idxAttr = geom.getIndex();
  const nBones = sourceMesh.skeleton.bones.length;
  const origVertCount = posAttr.count;
  const bm = sourceMesh.bindMatrix.elements;

  const rawIndices = idxAttr
    ? idxAttr.array
    : Array.from({ length: origVertCount }, (_, i) => i);

  const usedSet = new Set<number>();
  for (let i = 0; i < rawIndices.length; i++) {
    usedSet.add(Number(rawIndices[i]));
  }
  const usedOrigVerts = Uint32Array.from(usedSet).sort((a, b) => a - b);

  const origBindPos = new Float32Array(origVertCount * 3);
  const origSkinIdx = new Uint16Array(origVertCount * 4);
  const origSkinW = new Float32Array(origVertCount * 4);
  const origToWeld = new Int32Array(origVertCount).fill(-1);

  const weldKeyToId = new Map<string, number>();
  const weldRepList: number[] = [];
  const weldPosList: number[] = [];
  let minY = Infinity;
  let maxY = -Infinity;

  for (let u = 0; u < usedOrigVerts.length; u++) {
    const v = usedOrigVerts[u];
    const px = posAttr.getX(v);
    const py = posAttr.getY(v);
    const pz = posAttr.getZ(v);

    // Apply `sourceMesh.bindMatrix` once so per-frame skinning matches Three.js `SkinnedMesh`.
    const bx = bm[0] * px + bm[4] * py + bm[8] * pz + bm[12];
    const by = bm[1] * px + bm[5] * py + bm[9] * pz + bm[13];
    const bz = bm[2] * px + bm[6] * py + bm[10] * pz + bm[14];
    origBindPos[v * 3] = bx;
    origBindPos[v * 3 + 1] = by;
    origBindPos[v * 3 + 2] = bz;
    if (by < minY) minY = by;
    if (by > maxY) maxY = by;

    if (siAttr && swAttr) {
      let wSum = 0;
      for (let k = 0; k < 4; k++) {
        const bi = Math.max(0, Math.min(nBones - 1, Math.round(siAttr.getComponent(v, k))));
        const w = Math.max(0, swAttr.getComponent(v, k));
        origSkinIdx[v * 4 + k] = bi;
        origSkinW[v * 4 + k] = w;
        wSum += w;
      }
      if (wSum > 1e-6 && Math.abs(wSum - 1) > 1e-3) {
        const inv = 1 / wSum;
        for (let k = 0; k < 4; k++) origSkinW[v * 4 + k] *= inv;
      } else if (wSum <= 1e-6) {
        origSkinW[v * 4] = 1;
      }
    } else {
      origSkinIdx[v * 4] = 0;
      origSkinW[v * 4] = 1;
    }

    const qx = Math.round(bx * 10000);
    const qy = Math.round(by * 10000);
    const qz = Math.round(bz * 10000);
    const key = `${qx},${qy},${qz}`;
    let wid = weldKeyToId.get(key);
    if (wid === undefined) {
      wid = weldRepList.length;
      weldKeyToId.set(key, wid);
      weldRepList.push(v);
      weldPosList.push(bx, by, bz);
    }
    origToWeld[v] = wid;
  }

  const weldTris: number[] = [];
  for (let t = 0; t + 2 < rawIndices.length; t += 3) {
    const wa = origToWeld[Number(rawIndices[t])];
    const wb = origToWeld[Number(rawIndices[t + 1])];
    const wc = origToWeld[Number(rawIndices[t + 2])];
    if (wa < 0 || wb < 0 || wc < 0) continue;
    if (wa === wb || wb === wc || wc === wa) continue;
    weldTris.push(wa, wb, wc);
  }

  return {
    origVertCount,
    usedOrigVerts,
    origBindPos,
    origSkinIdx,
    origSkinW,
    origToWeld,
    weldCount: weldRepList.length,
    weldBindPos: new Float32Array(weldPosList),
    weldFaces: new Uint32Array(weldTris),
    weldRepOrig: new Uint32Array(weldRepList),
    minY: Number.isFinite(minY) ? minY : 0,
    maxY: Number.isFinite(maxY) ? maxY : 1,
  };
}

// ============================================================================
// SECTION 2: ROLE-SPECIFIC CLOTH & TETHER CLASSIFICATION
// ============================================================================

interface RoleClassification {
  readonly isFreeWeld: Uint8Array;
  readonly weldTether: Float32Array;
  readonly materialOverride: Partial<NedoMaterialConfig>;
}

function isArmBoneName(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.includes('arm') ||
    lower.includes('clavicle') ||
    lower.includes('shoulder') ||
    lower.includes('hand') ||
    lower.includes('wrist') ||
    lower.includes('thumb') ||
    lower.includes('finger')
  );
}

/**
 * Splits a welded garment mesh into rigidly skinned armor/cuffs vs dynamic NeDO cloth
 * zones based on the garment's role (`tunic` flowing skirt vs `pants` soft-tethered cloth).
 */
function classifyWildkinGarmentRole(
  role: WildkinFittedClothRole,
  skin: WeldedSkinData,
  bones: readonly { name: string }[],
  opts: NedoSkinnedClothOptions,
): RoleClassification {
  const { weldCount, weldBindPos, weldRepOrig, origSkinIdx, origSkinW, minY, maxY } = skin;
  const spanY = Math.max(0.1, maxY - minY);
  const isFreeWeld = new Uint8Array(weldCount);
  const weldTether = new Float32Array(weldCount);

  if (role === 'tunic') {
    const beltCutY = (opts.beltY ?? (minY + 0.35 * spanY)) - 0.038;
    const seamBandH = 0.065;
    for (let w = 0; w < weldCount; w++) {
      const x = weldBindPos[w * 3];
      const y = weldBindPos[w * 3 + 1];
      if (y >= beltCutY || Math.abs(x) > 0.24) continue;

      // Exclude sleeve cuffs that hang below belt level in M5's neutral I-pose.
      const repV = weldRepOrig[w];
      let bestBoneIdx = origSkinIdx[repV * 4];
      let bestWeight = origSkinW[repV * 4];
      for (let k = 1; k < 4; k++) {
        const wk = origSkinW[repV * 4 + k];
        if (wk > bestWeight) {
          bestWeight = wk;
          bestBoneIdx = origSkinIdx[repV * 4 + k];
        }
      }
      const boneName = bones[bestBoneIdx]?.name ?? '';
      if (isArmBoneName(boneName)) continue;

      isFreeWeld[w] = 1;
      // Anchor the 6.5 cm band beneath the belt smoothly so the tunic stays seated cleanly
      // behind the leather belt and its hanging buckle strap, transitioning into free skirt below.
      const distBelowBelt = beltCutY - y;
      weldTether[w] = distBelowBelt < seamBandH
        ? 0.65 * (1 - distBelowBelt / seamBandH)
        : 0.0;
    }
    return {
      isFreeWeld,
      weldTether,
      // Heavy medieval wool/leather tunic: higher bending stiffness (`edgeKe: 0.035`) and
      // crisp membrane stiffness prevent the flimsy "underwater parachute" ballooning.
      materialOverride: { triKe: 32.0, triKa: 48.0, edgeKe: 0.035 },
    };
  }

  // `role === 'pants'`: pin waistband, pelvis seam, trousers tucked beneath a visible tunic skirt,
  // and top boot cuffs; give thighs/knees/calves loose fabric freedom rather than shrink-wrapping
  // them to skinning so they collide cleanly with the legs at touch points.
  const waistPinY = maxY - 0.10 * spanY;
  const topFreeY =
    opts.tunicHemY !== undefined
      ? Math.min(waistPinY, opts.tunicHemY + 0.015)
      : waistPinY;
  const shinPinY =
    opts.bootsVisible && opts.bootTopY !== undefined
      ? opts.bootTopY - 0.015
      : minY + 0.04;
  const kneeY = minY + 0.44 * spanY;

  for (let w = 0; w < weldCount; w++) {
    const x = weldBindPos[w * 3];
    const y = weldBindPos[w * 3 + 1];
    const inPelvisSeam = y > waistPinY - 0.15 && Math.abs(x) < 0.035;
    if (y < topFreeY && y > shinPinY && !inPelvisSeam) {
      isFreeWeld[w] = 1;
      const kneeFactor = Math.exp(-Math.pow((y - kneeY) / 0.10, 2));
      // Keep trouser fabric within ~3.8-4.9 cm of the limb frame (smaller than femur radius)
      // so loose wool folds move dynamically without ever slipping behind the front thigh axis.
      weldTether[w] = 0.78 + 0.10 * kneeFactor;
    }
  }
  return {
    isFreeWeld,
    weldTether,
    materialOverride: { triKe: 24.0, triKa: 38.0, edgeKe: 0.010 },
  };
}

// ============================================================================
// SECTION 3: NEDO SKINNED CLOTH MESH CLASS
// ============================================================================

export class NedoSkinnedClothMesh {
  readonly mesh: Mesh;
  readonly role: WildkinFittedClothRole;

  private readonly sourceMesh: SkinnedMesh;
  private readonly geometry: BufferGeometry;
  private readonly skin: WeldedSkinData;
  private readonly renderPositions: Float32Array;
  private readonly renderNormals: Float32Array;
  private readonly skinnedWeldPos: Float32Array;
  private readonly skinnedWeldNormals: Float32Array;
  private readonly weldNormals: Float32Array;

  // Compact simulation sub-mesh covering all free cloth vertices + 1-ring border pins.
  private readonly subCount: number;
  private readonly subToWeld: Uint32Array;
  private readonly weldToSub: Int32Array;
  private readonly subPinMask: Uint8Array;
  private readonly subTether: Float32Array;
  private readonly nearestPinSub: Int32Array;
  private readonly lraRestDist: Float32Array;
  private readonly lraRestDropY: Float32Array;
  private readonly waistBoneIndex: number;
  private readonly subFaces: Uint32Array;
  private readonly subPinTargets: Float32Array;
  private readonly dispatchSkinnedSubPos: Float32Array;
  private readonly subPositions: Float32Array;
  private readonly preDisplayBuf: Float32Array;
  private readonly triAccDx: Float32Array;
  private readonly triAccDy: Float32Array;
  private readonly triAccDz: Float32Array;
  private readonly triAccW: Float32Array;
  private readonly pinCentroid = new Vector3();
  private readonly prevPinCentroid = new Vector3();
  private readonly dispatchPinCentroid = new Vector3();
  private dispatchAnchorYaw = 0;
  private readonly smoothRefVel = new Vector3();
  private hasAnchorHistory = false;

  private readonly boneMatFloats: Float32Array;
  private readonly surfaceCollider: JoltSurfaceCollider;
  private readonly liveSdf: NedoLiveSdf | null;
  private readonly solver: NedoWebGpuSolver;
  private readonly liveMargin: number;
  private readonly bootTopY: number;

  private readonly sdfOut = new Float64Array(4);
  private readonly meshOut = new Float64Array(7);
  private readonly sdfInfo = new Float64Array(4);
  private readonly windState: NedoWindIntegratorState = { windYawDeg: 0, windWasOn: false };

  private lastStepTimestampMs = 0;
  private disposed = false;
  private skipNextOnBeforeRender = false;

  constructor(
    sourceMesh: SkinnedMesh,
    bodyMesh: SkinnedMesh,
    opts: NedoSkinnedClothOptions,
  ) {
    this.sourceMesh = sourceMesh;
    this.role = opts.role;
    this.liveSdf = opts.liveSdf ?? null;
    this.liveMargin = opts.liveMargin ?? (opts.role === 'tunic' ? 0.0080 : 0.0075);
    this.bootTopY = opts.bootsVisible && opts.bootTopY !== undefined ? opts.bootTopY : -Infinity;

    // 1. Weld UV seams and partition free simulated cloth vs rigidly skinned regions.
    const skin = buildWeldedSkinData(sourceMesh);
    this.skin = skin;
    const { isFreeWeld, weldTether, materialOverride } = classifyWildkinGarmentRole(
      opts.role,
      skin,
      sourceMesh.skeleton.bones,
      opts,
    );

    this.renderPositions = new Float32Array(skin.origVertCount * 3);
    this.renderNormals = new Float32Array(skin.origVertCount * 3);
    this.skinnedWeldPos = new Float32Array(skin.weldCount * 3);
    this.skinnedWeldNormals = new Float32Array(skin.weldCount * 3);
    this.weldNormals = new Float32Array(skin.weldCount * 3);
    this.boneMatFloats = new Float32Array(sourceMesh.skeleton.bones.length * 16);

    // 2. Extract compact active sub-mesh consisting of triangles touching at least 1 free vertex.
    const weldToSub = new Int32Array(skin.weldCount).fill(-1);
    const subToWeldList: number[] = [];
    const subFaceList: number[] = [];
    const addSubVert = (w: number): number => {
      let si = weldToSub[w];
      if (si < 0) {
        si = subToWeldList.length;
        weldToSub[w] = si;
        subToWeldList.push(w);
      }
      return si;
    };

    const wf = skin.weldFaces;
    for (let t = 0; t + 2 < wf.length; t += 3) {
      const a = wf[t];
      const b = wf[t + 1];
      const c = wf[t + 2];
      if (!isFreeWeld[a] && !isFreeWeld[b] && !isFreeWeld[c]) continue;
      subFaceList.push(addSubVert(a), addSubVert(b), addSubVert(c));
    }
    // Guarantee non-empty topology even if a tiny/clipped garment yields zero free faces.
    if (subToWeldList.length === 0 && skin.weldCount > 0) {
      for (let t = 0; t + 2 < Math.min(wf.length, 6); t += 3) {
        subFaceList.push(addSubVert(wf[t]), addSubVert(wf[t + 1]), addSubVert(wf[t + 2]));
      }
    }

    this.weldToSub = weldToSub;
    this.subToWeld = new Uint32Array(subToWeldList);
    this.subCount = this.subToWeld.length;

    const subPinMask = new Uint8Array(this.subCount);
    const subTether = new Float32Array(this.subCount);
    for (let s = 0; s < this.subCount; s++) {
      const w = this.subToWeld[s];
      subPinMask[s] = isFreeWeld[w] ? 0 : 1;
      subTether[s] = weldTether[w];
    }
    this.subPinMask = subPinMask;
    this.subTether = subTether;
    this.nearestPinSub = new Int32Array(this.subCount).fill(-1);
    this.lraRestDist = new Float32Array(this.subCount);
    this.lraRestDropY = new Float32Array(this.subCount);
    this.subPinTargets = new Float32Array(this.subCount * 3);
    this.dispatchSkinnedSubPos = new Float32Array(this.subCount * 3);
    this.subPositions = new Float32Array(this.subCount * 3);
    this.preDisplayBuf = new Float32Array(this.subCount * 3);
    this.triAccDx = new Float32Array(this.subCount);
    this.triAccDy = new Float32Array(this.subCount);
    this.triAccDz = new Float32Array(this.subCount);
    this.triAccW = new Float32Array(this.subCount);

    // Evaluate initial world-space skinned pose for rest elasticity (`Dm⁻¹`, triangle areas),
    // sewn-seam LRA anchor lookup, and initial render positions + seam-free normals.
    this.skinAllUsedVertices();
    const restWorldSub = new Float32Array(this.subCount * 3);
    const pinIndices: number[] = [];
    for (let s = 0; s < this.subCount; s++) {
      const w = this.subToWeld[s];
      restWorldSub[s * 3] = this.skinnedWeldPos[w * 3];
      restWorldSub[s * 3 + 1] = this.skinnedWeldPos[w * 3 + 1];
      restWorldSub[s * 3 + 2] = this.skinnedWeldPos[w * 3 + 2];
      if (subPinMask[s]) pinIndices.push(s);
    }
    // Determine dominant pinned seam bone (`waistBoneIndex`) for rotational yaw carry.
    const boneVotes = new Map<number, number>();
    for (let s = 0; s < this.subCount; s++) {
      if (!subPinMask[s]) continue;
      const repOrig = skin.weldRepOrig[this.subToWeld[s]];
      let bestBone = skin.origSkinIdx[repOrig * 4];
      let bestW = skin.origSkinW[repOrig * 4];
      for (let k = 1; k < 4; k++) {
        const wk = skin.origSkinW[repOrig * 4 + k];
        if (wk > bestW) {
          bestW = wk;
          bestBone = skin.origSkinIdx[repOrig * 4 + k];
        }
      }
      boneVotes.set(bestBone, (boneVotes.get(bestBone) ?? 0) + 1);
    }
    let dominantBone = 0;
    let dominantCount = -1;
    for (const [bIdx, cnt] of boneVotes.entries()) {
      if (cnt > dominantCount) {
        dominantCount = cnt;
        dominantBone = bIdx;
      }
    }
    this.waistBoneIndex = dominantBone;

    if (pinIndices.length > 0) {
      for (let s = 0; s < this.subCount; s++) {
        if (subPinMask[s]) continue;
        const sx = restWorldSub[s * 3], sy = restWorldSub[s * 3 + 1], sz = restWorldSub[s * 3 + 2];
        let bestPin = pinIndices[0];
        let bestD2 = Infinity;
        for (let k = 0; k < pinIndices.length; k++) {
          const pIdx = pinIndices[k];
          const dx = sx - restWorldSub[pIdx * 3];
          const dy = sy - restWorldSub[pIdx * 3 + 1];
          const dz = sz - restWorldSub[pIdx * 3 + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestPin = pIdx;
          }
        }
        this.nearestPinSub[s] = bestPin;
        this.lraRestDist[s] = Math.sqrt(bestD2);
        this.lraRestDropY[s] = Math.max(0, restWorldSub[bestPin * 3 + 1] - sy);
      }
    }
    this.subPinTargets.set(restWorldSub);
    this.dispatchSkinnedSubPos.set(restWorldSub);
    this.subPositions.set(restWorldSub);
    this.scatterSubAndComputeNormals();

    // 3. Build fast body-only 3D SDF collider + NeDO WebGPU compute solver over the sub-mesh.
    const subFaces = new Uint32Array(subFaceList);
    this.subFaces = subFaces;
    this.surfaceCollider = new JoltSurfaceCollider(
      opts.sdfColliders ?? null,
      [bodyMesh],
      sourceMesh.skeleton.bones,
      sourceMesh.skeleton.boneInverses,
      this.subCount,
      Math.max(1, subFaces.length / 3),
    );

    const topo = buildNedoMeshTopology(
      this.subCount,
      subFaces,
      restWorldSub,
      subPinMask,
      materialOverride,
      subTether,
    );
    this.solver = new NedoWebGpuSolver(topo, restWorldSub, subPinMask, materialOverride);
    const tuning = getNedoClothTuning();
    this.solver.setStepConfig(Math.min(6, tuning.iterations), 1);
    void this.solver.init(loadNedoWeights());

    // 4. Clone geometry (keeping UVs/indices/colors) and materials (forcing DoubleSide).
    const srcGeo = sourceMesh.geometry;
    const cloneGeo = new BufferGeometry();
    if (srcGeo.index) cloneGeo.setIndex(srcGeo.index);
    for (const [attrName, attr] of Object.entries(srcGeo.attributes)) {
      if (
        attrName === 'position' ||
        attrName === 'normal' ||
        attrName === 'skinIndex' ||
        attrName === 'skinWeight'
      ) {
        continue;
      }
      cloneGeo.setAttribute(attrName, attr);
    }
    cloneGeo.setAttribute('position', new BufferAttribute(this.renderPositions, 3));
    cloneGeo.setAttribute('normal', new BufferAttribute(this.renderNormals, 3));
    this.geometry = cloneGeo;

    const cloneMatDoubleSide = (m: Material): Material => {
      const c = m.clone();
      c.side = DoubleSide;
      return c;
    };
    const srcMat = sourceMesh.material;
    const clonedMaterial = Array.isArray(srcMat)
      ? srcMat.map(cloneMatDoubleSide)
      : cloneMatDoubleSide(srcMat);

    const mesh = new Mesh(cloneGeo, clonedMaterial);
    mesh.name = `cloth:nedo:${opts.role}`;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldAutoUpdate = false;
    mesh.matrixWorld.identity();
    mesh.castShadow = sourceMesh.castShadow;
    mesh.receiveShadow = sourceMesh.receiveShadow;
    mesh.onBeforeRender = () => {
      if (this.skipNextOnBeforeRender) {
        this.skipNextOnBeforeRender = false;
        return;
      }
      this.stepFrame(false);
    };
    mesh.userData.clothGarment = this;
    this.mesh = mesh;
  }

  /** Evaluates world-space linear blend skinning for every vertex referenced by triangles. */
  private skinAllUsedVertices(): void {
    const { bones, boneInverses } = this.sourceMesh.skeleton;
    const nBones = bones.length;
    for (let b = 0; b < nBones; b++) {
      _tmpSkinMat.multiplyMatrices(bones[b].matrixWorld, boneInverses[b]);
      this.boneMatFloats.set(_tmpSkinMat.elements, b * 16);
    }

    const { usedOrigVerts, origBindPos, origSkinIdx, origSkinW, origToWeld } = this.skin;
    const mats = this.boneMatFloats;
    const rp = this.renderPositions;
    const swp = this.skinnedWeldPos;

    for (let u = 0; u < usedOrigVerts.length; u++) {
      const v = usedOrigVerts[u];
      const bx = origBindPos[v * 3];
      const by = origBindPos[v * 3 + 1];
      const bz = origBindPos[v * 3 + 2];

      let wx = 0;
      let wy = 0;
      let wz = 0;
      for (let k = 0; k < 4; k++) {
        const w = origSkinW[v * 4 + k];
        if (w <= 0) continue;
        const off = origSkinIdx[v * 4 + k] * 16;
        wx += w * (mats[off] * bx + mats[off + 4] * by + mats[off + 8] * bz + mats[off + 12]);
        wy += w * (mats[off + 1] * bx + mats[off + 5] * by + mats[off + 9] * bz + mats[off + 13]);
        wz += w * (mats[off + 2] * bx + mats[off + 6] * by + mats[off + 10] * bz + mats[off + 14]);
      }

      rp[v * 3] = wx;
      rp[v * 3 + 1] = wy;
      rp[v * 3 + 2] = wz;

      const wid = origToWeld[v];
      if (wid >= 0) {
        swp[wid * 3] = wx;
        swp[wid * 3 + 1] = wy;
        swp[wid * 3 + 2] = wz;
      }
    }
  }

  /** Computes smooth area-weighted vertex normals across the welded triangle mesh. */
  private computeWeldedAreaNormals(posArr: Float32Array, outNormals: Float32Array): void {
    const { weldFaces, weldCount } = this.skin;
    outNormals.fill(0);
    for (let t = 0; t + 2 < weldFaces.length; t += 3) {
      const a = weldFaces[t];
      const b = weldFaces[t + 1];
      const c = weldFaces[t + 2];
      const ax = posArr[a * 3], ay = posArr[a * 3 + 1], az = posArr[a * 3 + 2];
      const abx = posArr[b * 3] - ax, aby = posArr[b * 3 + 1] - ay, abz = posArr[b * 3 + 2] - az;
      const acx = posArr[c * 3] - ax, acy = posArr[c * 3 + 1] - ay, acz = posArr[c * 3 + 2] - az;
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      outNormals[a * 3] += nx; outNormals[a * 3 + 1] += ny; outNormals[a * 3 + 2] += nz;
      outNormals[b * 3] += nx; outNormals[b * 3 + 1] += ny; outNormals[b * 3 + 2] += nz;
      outNormals[c * 3] += nx; outNormals[c * 3 + 1] += ny; outNormals[c * 3 + 2] += nz;
    }

    for (let w = 0; w < weldCount; w++) {
      const o = w * 3;
      const len = Math.hypot(outNormals[o], outNormals[o + 1], outNormals[o + 2]);
      if (len > 1e-8) {
        outNormals[o] /= len;
        outNormals[o + 1] /= len;
        outNormals[o + 2] /= len;
      } else {
        outNormals[o] = 0;
        outNormals[o + 1] = 1;
        outNormals[o + 2] = 0;
      }
    }
  }

  /**
   * Scatters solved sub-mesh vertices back to all UV-split original vertices and recomputes
   * smooth area-weighted vertex normals across the welded mesh so boundaries stay seamless.
   */
  private scatterSubAndComputeNormals(): void {
    const { usedOrigVerts, origToWeld } = this.skin;
    const rp = this.renderPositions;
    const rn = this.renderNormals;
    const swp = this.skinnedWeldPos;
    const wn = this.weldNormals;

    for (let u = 0; u < usedOrigVerts.length; u++) {
      const v = usedOrigVerts[u];
      const wid = origToWeld[v];
      if (wid < 0) continue;
      const si = this.weldToSub[wid];
      if (si >= 0) {
        rp[v * 3] = this.subPositions[si * 3];
        rp[v * 3 + 1] = this.subPositions[si * 3 + 1];
        rp[v * 3 + 2] = this.subPositions[si * 3 + 2];
        // Update welded buffer too so face normal accumulation sees simulated vertices.
        swp[wid * 3] = rp[v * 3];
        swp[wid * 3 + 1] = rp[v * 3 + 1];
        swp[wid * 3 + 2] = rp[v * 3 + 2];
      } else {
        // Also scatter updated non-simulated welded positions (such as rigidly skinned
        // trouser upper-thigh/shin cuffs cleared against the body SDF) so skin stays covered.
        rp[v * 3] = swp[wid * 3];
        rp[v * 3 + 1] = swp[wid * 3 + 1];
        rp[v * 3 + 2] = swp[wid * 3 + 2];
      }
    }

    this.computeWeldedAreaNormals(swp, wn);

    for (let u = 0; u < usedOrigVerts.length; u++) {
      const v = usedOrigVerts[u];
      const wid = origToWeld[v];
      if (wid < 0) continue;
      rn[v * 3] = wn[wid * 3];
      rn[v * 3 + 1] = wn[wid * 3 + 1];
      rn[v * 3 + 2] = wn[wid * 3 + 2];
    }
  }

  /**
   * Fast clearance pass on free triangle centroids and edge midpoints so swinging
   * knees and thighs push cloth outward at touch points, using the live-deforming
   * WebGPU SDF snapshot when available (zero CPU triangle-grid rebuild overhead).
   */
  private resolveTriSurfaceClearance(
    guardMargin: number,
    dt: number,
    useLiveMesh: boolean,
    useLiveSdfCpu: boolean,
    currAnchorYaw: number,
  ): void {
    const { subFaces, subPositions, subPinMask, triAccDx, triAccDy, triAccDz, triAccW } = this;
    const faceCount = Math.floor(subFaces.length / 3);
    if (faceCount === 0) return;
    const liveMarginTri = this.liveMargin + 0.001;

    const passCount = useLiveMesh || useLiveSdfCpu ? 2 : 1;
    for (let pass = 0; pass < passCount; pass++) {
      triAccDx.fill(0);
      triAccDy.fill(0);
      triAccDz.fill(0);
      triAccW.fill(0);
      let hitCount = 0;

      for (let f = 0; f < faceCount; f++) {
        const i0 = subFaces[f * 3];
        const i1 = subFaces[f * 3 + 1];
        const i2 = subFaces[f * 3 + 2];
        if (subPinMask[i0] && subPinMask[i1] && subPinMask[i2]) continue;

        const x0 = subPositions[i0 * 3], y0 = subPositions[i0 * 3 + 1], z0 = subPositions[i0 * 3 + 2];
        const x1 = subPositions[i1 * 3], y1 = subPositions[i1 * 3 + 1], z1 = subPositions[i1 * 3 + 2];
        const x2 = subPositions[i2 * 3], y2 = subPositions[i2 * 3 + 1], z2 = subPositions[i2 * 3 + 2];

        // Evaluate triangle centroid + 3 edge midpoints inline (zero per-triangle array allocations).
        const p0x = (x0 + x1 + x2) / 3, p0y = (y0 + y1 + y2) / 3, p0z = (z0 + z1 + z2) / 3;
        const p1x = 0.5 * (x0 + x1), p1y = 0.5 * (y0 + y1), p1z = 0.5 * (z0 + z1);
        const p2x = 0.5 * (x1 + x2), p2y = 0.5 * (y1 + y2), p2z = 0.5 * (z1 + z2);
        const p3x = 0.5 * (x2 + x0), p3y = 0.5 * (y2 + y0), p3z = 0.5 * (z2 + z0);
        let qx = p0x, qy = p0y, qz = p0z;
        let minD = Infinity;
        for (let k = 0; k < 4; k++) {
          const px = k === 0 ? p0x : k === 1 ? p1x : k === 2 ? p2x : p3x;
          const py = k === 0 ? p0y : k === 1 ? p1y : k === 2 ? p2y : p3y;
          const pz = k === 0 ? p0z : k === 1 ? p1z : k === 2 ? p2z : p3z;
          let dk = 1.0;
          if (useLiveSdfCpu) {
            dk = this.liveSdf!.sampleCpu(px, py, pz, _tmpLiveOut)
              ? _tmpLiveOut[0]
              : 1.0;
          } else {
            dk = this.surfaceCollider.quickSdfDistance(px, py, pz);
          }
          if (dk < minD) { minD = dk; qx = px; qy = py; qz = pz; }
        }

        let pushX = 0;
        let pushY = 0;
        let pushZ = 0;
        let maxCap = 0.032;
        if (useLiveSdfCpu) {
          if (
            minD < guardMargin &&
            this.liveSdf!.pushOutCpu(qx, qy, qz, guardMargin, this.sdfOut, 3)
          ) {
            pushX = this.sdfOut[0] - qx;
            pushY = this.sdfOut[1] - qy;
            pushZ = this.sdfOut[2] - qz;
          } else {
            continue;
          }
        } else if (minD < guardMargin && this.surfaceCollider.pushOutSdf(qx, qy, qz, guardMargin, this.sdfOut, 3)) {
          pushX = this.sdfOut[0] - qx;
          pushY = this.sdfOut[1] - qy;
          pushZ = this.sdfOut[2] - qz;
        } else if (
          useLiveMesh &&
          minD < guardMargin + 0.016 &&
          this.surfaceCollider.pushOutLiveMesh(qx, qy, qz, liveMarginTri, dt, this.meshOut, 1)
        ) {
          pushX = this.meshOut[0] - qx;
          pushY = this.meshOut[1] - qy;
          pushZ = this.meshOut[2] - qz;
          maxCap = 0.025;
        } else {
          continue;
        }

        const pLen = Math.hypot(pushX, pushY, pushZ);
        if (pLen < 1e-5) continue;
        const cap = Math.min(pLen, maxCap) / pLen;
        const dx = pushX * cap;
        const dy = pushY * cap;
        const dz = pushZ * cap;
        hitCount++;
        if (!subPinMask[i0]) { triAccDx[i0] += dx; triAccDy[i0] += dy; triAccDz[i0] += dz; triAccW[i0] += 1; }
        if (!subPinMask[i1]) { triAccDx[i1] += dx; triAccDy[i1] += dy; triAccDz[i1] += dz; triAccW[i1] += 1; }
        if (!subPinMask[i2]) { triAccDx[i2] += dx; triAccDy[i2] += dy; triAccDz[i2] += dz; triAccW[i2] += 1; }
      }

      if (hitCount === 0) break;
      for (let s = 0; s < this.subCount; s++) {
        const w = triAccW[s];
        if (w <= 0) continue;
        subPositions[s * 3] += triAccDx[s] / w;
        subPositions[s * 3 + 1] = Math.max(0.015, subPositions[s * 3 + 1] + triAccDy[s] / w);
        subPositions[s * 3 + 2] += triAccDz[s] / w;
      }
    }
  }

  /**
   * Steps cloth and updates vertex buffers BEFORE Three.js uploads VBOs in `projectObject`
   * so skinned seams and simulated fabric render on the exact same frame as the body.
   */
  stepBeforeRender(): void {
    this.stepFrame(true);
    this.skipNextOnBeforeRender = true;
  }

  /** Executes one asynchronous NeDO simulation + body SDF step right before drawing. */
  private stepFrame(fromPreRender = false): void {
    if (this.disposed || this.subCount === 0) return;

    const now = performance.now();
    // Skip duplicate same-frame shadow/main render calls cleanly when invoked from onBeforeRender.
    if (!fromPreRender && this.lastStepTimestampMs > 0 && now - this.lastStepTimestampMs < 4) return;
    const dt = this.lastStepTimestampMs > 0
      ? Math.max(1 / 120, Math.min(1 / 30, (now - this.lastStepTimestampMs) / 1000))
      : 1 / 60;
    this.lastStepTimestampMs = now;

    this.skinAllUsedVertices();
    this.computeWeldedAreaNormals(this.skinnedWeldPos, this.skinnedWeldNormals);
    const wbOff = this.waistBoneIndex * 16;
    const xLenH = Math.hypot(this.boneMatFloats[wbOff], this.boneMatFloats[wbOff + 2]);
    const currAnchorYaw =
      xLenH > 0.35
        ? Math.atan2(-this.boneMatFloats[wbOff + 2], this.boneMatFloats[wbOff])
        : this.dispatchAnchorYaw;
    let pinSumX = 0, pinSumY = 0, pinSumZ = 0, pinCnt = 0;
    for (let s = 0; s < this.subCount; s++) {
      const w = this.subToWeld[s];
      const tx = this.skinnedWeldPos[w * 3];
      const ty = this.skinnedWeldPos[w * 3 + 1];
      const tz = this.skinnedWeldPos[w * 3 + 2];
      this.subPinTargets[s * 3] = tx;
      this.subPinTargets[s * 3 + 1] = ty;
      this.subPinTargets[s * 3 + 2] = tz;
      if (this.subPinMask[s]) {
        pinSumX += tx; pinSumY += ty; pinSumZ += tz;
        pinCnt++;
      }
    }
    const currAnchorX = pinCnt > 0 ? pinSumX / pinCnt : this.subPinTargets[0];
    const currAnchorY = pinCnt > 0 ? pinSumY / pinCnt : this.subPinTargets[1];
    const currAnchorZ = pinCnt > 0 ? pinSumZ / pinCnt : this.subPinTargets[2];
    this.pinCentroid.set(currAnchorX, currAnchorY, currAnchorZ);

    const anchorJump = this.hasAnchorHistory ? this.pinCentroid.distanceTo(this.prevPinCentroid) : Infinity;
    const telemetry = this.solver.getTelemetry();
    if (!telemetry.ready || !this.hasAnchorHistory || anchorJump > 1.2) {
      this.subPositions.set(this.subPinTargets);
      this.dispatchSkinnedSubPos.set(this.subPinTargets);
      this.solver.resetState(this.subPinTargets);
      this.prevPinCentroid.copy(this.pinCentroid);
      this.dispatchPinCentroid.copy(this.pinCentroid);
      this.dispatchAnchorYaw = currAnchorYaw;
      this.smoothRefVel.set(0, 0, 0);
      this.hasAnchorHistory = true;
      this.scatterSubAndComputeNormals();
      (this.geometry.attributes.position as BufferAttribute).needsUpdate = true;
      (this.geometry.attributes.normal as BufferAttribute).needsUpdate = true;
      return;
    }

    const frameAnchorDx = currAnchorX - this.prevPinCentroid.x;
    const frameAnchorDy = currAnchorY - this.prevPinCentroid.y;
    const frameAnchorDz = currAnchorZ - this.prevPinCentroid.z;
    this.prevPinCentroid.copy(this.pinCentroid);
    const invDt = 1 / Math.max(1e-4, dt);
    const instVx = frameAnchorDx * invDt;
    const instVy = frameAnchorDy * invDt;
    const instVz = frameAnchorDz * invDt;
    const instSpd = Math.hypot(instVx, instVy, instVz);
    const vCap = instSpd > 6.5 ? 6.5 / instSpd : 1.0;
    this.smoothRefVel.x += (instVx * vCap - this.smoothRefVel.x) * 0.65;
    this.smoothRefVel.y += (instVy * vCap - this.smoothRefVel.y) * 0.65;
    this.smoothRefVel.z += (instVz * vCap - this.smoothRefVel.z) * 0.65;

    // Rebuild shared WebGPU live-skinned 3D SDF once per frame and use it as the
    // primary live body/pants collision field when ready (zero CPU mesh-grid rebuild).
    this.liveSdf?.updateForFrame(now);
    this.solver.setLiveSdf(this.liveSdf, this.liveMargin + 0.0015, 0.010, 240.0);
    const useLiveSdfCpu = Boolean(this.liveSdf?.hasCpuSnapshot());
    const liveSdfGpuActive = Boolean(this.liveSdf?.isReady());

    if (!useLiveSdfCpu) {
      this.surfaceCollider.beginFrame(
        this.sourceMesh.skeleton.bones,
        this.sourceMesh.skeleton.boneInverses,
      );
    }

    // Raw GLB trouser skinning sinks up to ~40 mm inside the flexing glute, rear thigh,
    // and front shin during deep strides in rigidly skinned (`nonSub`) and seam-pinned zones.
    // Push those non-free trouser vertices cleanly outside the live 3D body SDF (keeping a
    // tight 2.5 mm clearance inside the boot zone so cuffs do not bulge outside rigid leather).
    if (this.role === 'pants') {
      const hasBoots = this.bootTopY > -Infinity;
      const weldCount = this.skin.weldCount;
      const bindPos = this.skin.weldBindPos;
      for (let w = 0; w < weldCount; w++) {
        const si = this.weldToSub[w];
        if (si >= 0 && this.subPinMask[si] === 0) continue;
        const wo = w * 3;
        const x = this.skinnedWeldPos[wo];
        const y = this.skinnedWeldPos[wo + 1];
        const z = this.skinnedWeldPos[wo + 2];
        const m = hasBoots && bindPos[wo + 1] < this.bootTopY - 0.02 ? 0.0025 : 0.0065;
        const pushed = useLiveSdfCpu
          ? this.liveSdf!.pushOutCpu(x, y, z, m, this.sdfOut, 4)
          : (
              this.surfaceCollider.quickSdfDistance(x, y, z) < m &&
              this.surfaceCollider.pushOutSdf(x, y, z, m, this.sdfOut, 4)
            );
        if (pushed) {
          this.skinnedWeldPos[wo] = this.sdfOut[0];
          this.skinnedWeldPos[wo + 1] = this.sdfOut[1];
          this.skinnedWeldPos[wo + 2] = this.sdfOut[2];
          if (si >= 0) {
            const so = si * 3;
            this.subPinTargets[so] = this.sdfOut[0];
            this.subPinTargets[so + 1] = this.sdfOut[1];
            this.subPinTargets[so + 2] = this.sdfOut[2];
          }
        }
      }
    }
    const latest = this.solver.getLatestPositions();
    const dispX = this.dispatchPinCentroid.x;
    const dispY = this.dispatchPinCentroid.y;
    const dispZ = this.dispatchPinCentroid.z;
    const rawCarryX = currAnchorX - dispX;
    const rawCarryY = currAnchorY - dispY;
    const rawCarryZ = currAnchorZ - dispZ;
    const carryDx = rawCarryX;
    const carryDy = rawCarryY;
    const carryDz = rawCarryZ;
    let rawDeltaYaw = currAnchorYaw - this.dispatchAnchorYaw;
    while (rawDeltaYaw > Math.PI) rawDeltaYaw -= Math.PI * 2;
    while (rawDeltaYaw < -Math.PI) rawDeltaYaw += Math.PI * 2;
    const tunicYawStep = rawDeltaYaw * 0.90;
    const cosTunicY = Math.cos(tunicYawStep);
    const sinTunicY = Math.sin(tunicYawStep);

    const backstop = this.solver.getBackstopBuffer();
    const isPants = this.role === 'pants';
    for (let s = 0; s < this.subCount; s++) {
      const o = s * 3;
      const bIdx = s * 8;
      if (this.subPinMask[s]) {
        backstop[bIdx + 4] = 0;
        backstop[bIdx + 5] = 0;
        backstop[bIdx + 6] = 0;
        backstop[bIdx + 7] = 0;
        const px = this.subPinTargets[o];
        const py = this.subPinTargets[o + 1];
        const pz = this.subPinTargets[o + 2];
        this.preDisplayBuf[o] = px;
        this.preDisplayBuf[o + 1] = py;
        this.preDisplayBuf[o + 2] = pz;
        this.subPositions[o] = px;
        this.subPositions[o + 1] = py;
        this.subPositions[o + 2] = pz;
      } else {
        const lx = latest[o];
        const ly = latest[o + 1];
        const lz = latest[o + 2];
        // Carry trousers inside the swinging leg frame, and co-rotate free tunic skirts
        // with the waist bone (`0.9x` yaw) so 180-degree skipping spins never wring cloth.
        let x = this.subPinTargets[o];
        let y = this.subPinTargets[o + 1];
        let z = this.subPinTargets[o + 2];
        if (Number.isFinite(lx) && Number.isFinite(ly) && Number.isFinite(lz)) {
          if (isPants) {
            const relLegDx = (this.subPinTargets[o] - this.dispatchSkinnedSubPos[o]) - rawCarryX;
            const relLegDy = (this.subPinTargets[o + 1] - this.dispatchSkinnedSubPos[o + 1]) - rawCarryY;
            const relLegDz = (this.subPinTargets[o + 2] - this.dispatchSkinnedSubPos[o + 2]) - rawCarryZ;
            x = lx + carryDx + relLegDx;
            y = Math.max(0.015, ly + carryDy + relLegDy);
            z = lz + carryDz + relLegDz;
          } else {
            const relX = lx - dispX;
            const relZ = lz - dispZ;
            x = currAnchorX + relX * cosTunicY + relZ * sinTunicY;
            y = Math.max(0.015, ly + carryDy);
            z = currAnchorZ - relX * sinTunicY + relZ * cosTunicY;
          }
        }
        this.preDisplayBuf[o] = x;
        this.preDisplayBuf[o + 1] = y;
        this.preDisplayBuf[o + 2] = z;

        // Enforce inextensible woven LRA from the nearest sewn belt/waist seam pin vertex
        // plus an anti-inversion ceiling so raised skipping knees cannot flip the tunic upward.
        const pinIdx = this.nearestPinSub[s];
        if (pinIdx >= 0) {
          const po = pinIdx * 3;
          const ax = this.subPinTargets[po];
          const ay = this.subPinTargets[po + 1];
          const az = this.subPinTargets[po + 2];
          const ldx = x - ax, ldy = y - ay, ldz = z - az;
          const lLen = Math.hypot(ldx, ldy, ldz);
          const lraScale = isPants ? 1.12 : 1.07;
          const maxLra = Math.max(0.03, this.lraRestDist[s] * lraScale);
          if (lLen > maxLra && lLen > 1e-6) {
            const ls = maxLra / lLen;
            x = ax + ldx * ls;
            y = ay + ldy * ls;
            z = az + ldz * ls;
          }
          if (!isPants && this.lraRestDropY[s] > 0.015) {
            const maxSkirtY = ay - Math.min(0.045, this.lraRestDropY[s] * 0.30);
            if (y > maxSkirtY) y = maxSkirtY;
          }
        }

        // Populate UE5 Chaos-style Backstops + MaxDistance:
        //   - Pants: refPos + 2 mm outward along live-skinned normal + 8-15 mm wool-hose sway.
        //   - Tunic: smooth belt-seam transition tether above, zero backstop on lower free skirt.
        const tether = this.subTether[s];
        const tx = this.subPinTargets[o];
        const ty = this.subPinTargets[o + 1];
        const tz = this.subPinTargets[o + 2];
        if (isPants) {
          const wId = this.subToWeld[s];
          const nrx = this.skinnedWeldNormals[wId * 3];
          const nry = this.skinnedWeldNormals[wId * 3 + 1];
          const nrz = this.skinnedWeldNormals[wId * 3 + 2];
          const backOff = 0.002;
          const maxDist = Math.max(0.008, 0.015 - Math.max(0, (tether - 0.78) / 0.10) * 0.007);
          backstop[bIdx] = tx;
          backstop[bIdx + 1] = ty;
          backstop[bIdx + 2] = tz;
          backstop[bIdx + 3] = backOff;
          backstop[bIdx + 4] = nrx;
          backstop[bIdx + 5] = nry;
          backstop[bIdx + 6] = nrz;
          backstop[bIdx + 7] = maxDist;

          const dBack = (x - tx) * nrx + (y - ty) * nry + (z - tz) * nrz;
          if (dBack < backOff) {
            const push = backOff - dBack;
            x += nrx * push;
            y += nry * push;
            z += nrz * push;
          }
          const dx = x - tx, dy = y - ty, dz = z - tz;
          const dLen = Math.hypot(dx, dy, dz);
          if (dLen > maxDist && dLen > 1e-6) {
            const sc = maxDist / dLen;
            x = tx + dx * sc;
            y = ty + dy * sc;
            z = tz + dz * sc;
          }
        } else {
          // Smooth Chaos-style MaxDistance envelope on the tunic skirt (0.6 cm right under the
          // belt/buckle strap -> 3.6 cm at the bottom hem): keeps the tunic seated cleanly behind
          // the hanging leather belt tongue while letting the lower hem swing naturally on walks/runs.
          const dropFrac = Math.min(1, this.lraRestDropY[s] / 0.28);
          const maxDist = tether > 0
            ? 0.006 + (0.016 - 0.006) * (1 - tether)
            : 0.014 + 0.022 * dropFrac;
          backstop[bIdx] = tx;
          backstop[bIdx + 1] = ty;
          backstop[bIdx + 2] = tz;
          backstop[bIdx + 3] = 0;
          backstop[bIdx + 4] = 0;
          backstop[bIdx + 5] = 0;
          backstop[bIdx + 6] = 0;
          backstop[bIdx + 7] = maxDist;
          const dx = x - tx, dy = y - ty, dz = z - tz;
          const dLen = Math.hypot(dx, dy, dz);
          if (dLen > maxDist && dLen > 1e-6) {
            const sc = maxDist / dLen;
            x = tx + dx * sc;
            y = ty + dy * sc;
            z = tz + dz * sc;
          }
        }
        this.subPositions[o] = x;
        this.subPositions[o + 1] = y;
        this.subPositions[o + 2] = z;
      }
    }

    const bodyContact = this.solver.getBodyContactBuffer();
    const contactRadius = isPants ? 0.010 : 0.006;
    const guardMargin = isPants ? this.liveMargin + 0.003 : Math.max(0.0075, this.liveMargin);

    for (let s = 0; s < this.subCount; s++) {
      const o = s * 3;
      const bOff = s * 12;
      if (this.subPinMask[s]) {
        bodyContact[bOff + 7] = 0;
        continue;
      }

      let x = this.subPositions[o];
      let y = this.subPositions[o + 1];
      let z = this.subPositions[o + 2];

      if (useLiveSdfCpu) {
        if (this.liveSdf!.pushOutCpu(x, y, z, guardMargin, this.sdfOut, 5)) {
          x = this.sdfOut[0];
          y = this.sdfOut[1];
          z = this.sdfOut[2];
        }
      } else {
        if (this.surfaceCollider.pushOutSdf(x, y, z, guardMargin, this.sdfOut, 5)) {
          x = this.sdfOut[0];
          y = this.sdfOut[1];
          z = this.sdfOut[2];
        }
      }
      y = Math.max(0.015, y);
      this.subPositions[o] = x;
      this.subPositions[o + 1] = y;
      this.subPositions[o + 2] = z;

      if (liveSdfGpuActive) {
        bodyContact[bOff + 7] = 0;
      } else if (this.surfaceCollider.sampleOutwardSdf(x, y, z, this.sdfInfo)) {
        const sd = this.sdfInfo[0];
        const nx = this.sdfInfo[1];
        const ny = this.sdfInfo[2];
        const nz = this.sdfInfo[3];
        const shift = sd - (isPants ? this.liveMargin + 0.0015 : 0.0035);
        bodyContact[bOff] = x - nx * shift;
        bodyContact[bOff + 1] = y - ny * shift;
        bodyContact[bOff + 2] = z - nz * shift;
        bodyContact[bOff + 3] = contactRadius;
        bodyContact[bOff + 4] = nx;
        bodyContact[bOff + 5] = ny;
        bodyContact[bOff + 6] = nz;
        // Activate barrier contact only near true surface touch points (tighter ~1.0 cm
        // band on tunic so the baked pants voxel shell never inflates the skirt outward).
        const touchBand = isPants ? this.liveMargin + contactRadius + 0.008 : 0.010;
        bodyContact[bOff + 7] = sd < touchBand ? 1.0 : 0.0;
        bodyContact[bOff + 8] = 0;
        bodyContact[bOff + 9] = 0;
        bodyContact[bOff + 10] = 0;
        bodyContact[bOff + 11] = 220.0;
      } else {
        bodyContact[bOff + 7] = 0;
      }
    }

    // Resolve mid-triangle skin penetrations across swinging knees and calves,
    // then run one final vertex SDF guard so no point sits inside.
    this.resolveTriSurfaceClearance(guardMargin, dt, false, useLiveSdfCpu, currAnchorYaw);
    for (let s = 0; s < this.subCount; s++) {
      if (this.subPinMask[s]) continue;
      const o = s * 3;
      let x = this.subPositions[o];
      let y = this.subPositions[o + 1];
      let z = this.subPositions[o + 2];
      if (useLiveSdfCpu) {
        if (
          this.liveSdf!.sampleCpu(x, y, z, _tmpLiveOut) &&
          _tmpLiveOut[0] < guardMargin &&
          this.liveSdf!.pushOutCpu(x, y, z, guardMargin, this.sdfOut, 4)
        ) {
          x = this.sdfOut[0];
          y = this.sdfOut[1];
          z = this.sdfOut[2];
        }
      } else {
        const sdApprox = this.surfaceCollider.quickSdfDistance(x, y, z);
        if (sdApprox < guardMargin && this.surfaceCollider.pushOutSdf(x, y, z, guardMargin, this.sdfOut, 3)) {
          x = this.sdfOut[0];
          y = this.sdfOut[1];
          z = this.sdfOut[2];
        }
      }
      if (!isPants && this.lraRestDropY[s] > 0.015) {
        const pinIdx = this.nearestPinSub[s];
        if (pinIdx >= 0) {
          const ay = this.subPinTargets[pinIdx * 3 + 1];
          const maxSkirtY = ay - Math.min(0.045, this.lraRestDropY[s] * 0.30);
          if (y > maxSkirtY) y = maxSkirtY;
        }
      }
      this.subPositions[o] = x;
      this.subPositions[o + 1] = Math.max(0.015, y);
      this.subPositions[o + 2] = z;
    }

    const movedSinceDispatch =
      Math.hypot(carryDx, carryDy, carryDz) > 5e-4 || Math.abs(rawDeltaYaw) > 2e-3;
    let anyCorrection = false;
    for (let s = 0; s < this.subCount && !anyCorrection; s++) {
      const o = s * 3;
      if (
        Math.abs(this.subPositions[o] - this.preDisplayBuf[o]) > 5e-4 ||
        Math.abs(this.subPositions[o + 1] - this.preDisplayBuf[o + 1]) > 5e-4 ||
        Math.abs(this.subPositions[o + 2] - this.preDisplayBuf[o + 2]) > 5e-4
      ) {
        anyCorrection = true;
      }
    }

    this.scatterSubAndComputeNormals();
    (this.geometry.attributes.position as BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.normal as BufferAttribute).needsUpdate = true;

    // Low sprint air drag on fitted trousers keeps closed tubes from blowing back across
    // the front quadriceps while preserving 0.85 drag on the free-flowing tunic skirt.
    const ext = sampleNedoExternalForces(
      now,
      dt,
      this.windState,
      220.0,
      this.smoothRefVel.x,
      this.smoothRefVel.y,
      this.smoothRefVel.z,
      isPants ? 0.18 : 0.85,
      true,
    );
    const tuning = getNedoClothTuning();
    // 4 fast iterations at 1 substep keeps all 3 simultaneous WebGPU garments silky smooth
    // while co-moving local coordinates eliminate any stride or sprint lag.
    this.solver.setStepConfig(Math.min(4, tuning.iterations), 1);
    if (!this.solver.isBusy()) {
      if (anyCorrection || movedSinceDispatch || this.role === 'pants') {
        this.solver.syncPositionsFromCpu(this.subPositions);
      }
      this.dispatchPinCentroid.copy(this.pinCentroid);
      this.dispatchAnchorYaw = currAnchorYaw;
      this.dispatchSkinnedSubPos.set(this.subPinTargets);
    }
    this.solver.stepFrame(
      dt,
      (isPants ? 9.81 : 12.5) * tuning.gravityScale,
      tuning.damping,
      tuning.stiffnessScale,
      this.subPinTargets,
      ext,
      [frameAnchorDx, frameAnchorDy, frameAnchorDz],
    );
  }

  /** Re-seeds solver positions cleanly onto the current skinned pose. */
  reset(): void {
    if (this.disposed || this.subCount === 0) return;
    this.skinAllUsedVertices();
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    for (let s = 0; s < this.subCount; s++) {
      const w = this.subToWeld[s];
      const tx = this.skinnedWeldPos[w * 3];
      const ty = this.skinnedWeldPos[w * 3 + 1];
      const tz = this.skinnedWeldPos[w * 3 + 2];
      this.subPinTargets[s * 3] = tx;
      this.subPinTargets[s * 3 + 1] = ty;
      this.subPinTargets[s * 3 + 2] = tz;
      if (this.subPinMask[s]) { sx += tx; sy += ty; sz += tz; cnt++; }
    }
    const wbOffR = this.waistBoneIndex * 16;
    const xLenHR = Math.hypot(this.boneMatFloats[wbOffR], this.boneMatFloats[wbOffR + 2]);
    this.dispatchAnchorYaw =
      xLenHR > 0.35
        ? Math.atan2(-this.boneMatFloats[wbOffR + 2], this.boneMatFloats[wbOffR])
        : 0;
    this.pinCentroid.set(cnt > 0 ? sx / cnt : 0, cnt > 0 ? sy / cnt : 0, cnt > 0 ? sz / cnt : 0);
    this.prevPinCentroid.copy(this.pinCentroid);
    this.dispatchPinCentroid.copy(this.pinCentroid);
    this.dispatchSkinnedSubPos.set(this.subPinTargets);
    this.smoothRefVel.set(0, 0, 0);
    this.hasAnchorHistory = cnt > 0;
    this.subPositions.set(this.subPinTargets);
    this.solver.resetState(this.subPinTargets);
    this.scatterSubAndComputeNormals();
    (this.geometry.attributes.position as BufferAttribute).needsUpdate = true;
    (this.geometry.attributes.normal as BufferAttribute).needsUpdate = true;
  }

  getTelemetry(): NedoSolverTelemetry {
    return this.solver.getTelemetry();
  }

  readPositions(): Float32Array {
    return new Float32Array(this.subPositions);
  }

  dispose(): void {
    this.disposed = true;
    this.solver.dispose();
    this.geometry.dispose();
    const mat = this.mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
    else mat.dispose();
  }
}

export type { NedoClothTelemetry };
