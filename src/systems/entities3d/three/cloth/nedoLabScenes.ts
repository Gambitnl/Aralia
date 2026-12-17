/**
 * This file constructs the 6 interactive procedural physics scenes for the
 * Aralia NeDO Physics Lab (`?step=nedolab`):
 *   1. `layered-cloth`: 3 stacked cloth layers with VT/EE self-contact & Incremental DAT
 *   2. `soft-bodies`: Volumetric Stable Neo-Hookean tetrahedral presets
 *      (Gelatinous Cube with floating interior props, Slime Ooze, Squishy Ball)
 *   3. `tearing`: Woven Aralia banner with live Fireball Punch, Rising Spike Puncture,
 *      and Pull-to-Tear edge/vertex splitting
 *   4. `shatter`: Pre-partitioned hollow Crystal Potion Vessel held by breakable
 *      cohesive bonds that fracture into tumbling shards on impact
 *   5. `plasticity`: Curved Bronze Shield dome with elastoplastic dihedral yield
 *      leaving permanent hammered dents
 *   6. `recovery`: Sculpted 3D Relic Vessel able to recover cleanly from flattened
 *      planes or chaotic random tangles
 *
 * Why it exists: Separates procedural mesh construction (water-tight 5-tet
 * decompositions, exterior boundary surface extraction, shard clustering) from
 * React/Three.js rendering so both `PreviewNedoLab.tsx` and headless unit tests
 * exercise the exact same scene topologies.
 *
 * Called by: `PreviewNedoLab.tsx`, `nedoUniversal.test.ts`
 * Depends on: `nedoMath.ts`, `nedoUniversalMath.ts`, `nedoTopologyOps.ts`
 */

import { buildNedoMeshTopology, type NedoTopology } from './nedoMath';
import {
  buildNedoTetTopology,
  buildRestHingeAngles,
  type NedoStitchBond,
  type NedoTetTopology,
} from './nedoUniversalMath';

// ============================================================================
// Scene Metadata & Shared Types
// ============================================================================

export type NedoLabSceneId =
  | 'layered-cloth'
  | 'multi-wrap'
  | 'soft-bodies'
  | 'tearing'
  | 'shatter'
  | 'plasticity'
  | 'recovery';

export type SoftBodyPresetId = 'gelatinous-cube' | 'slime' | 'squishy-ball';

export interface NedoLabSceneMeta {
  readonly id: NedoLabSceneId;
  readonly label: string;
  readonly subtitle: string;
}

export const NEDO_LAB_SCENES: ReadonlyArray<NedoLabSceneMeta> = [
  {
    id: 'layered-cloth',
    label: 'Layered Cloth',
    subtitle: '3 stacked silk sheets draping onto a rotating sphere with live VT/EE self-contact & Incremental DAT.',
  },
  {
    id: 'multi-wrap',
    label: 'Multi-Wrap',
    subtitle: '4 overlapping helical linen bandage strips wrapped around a swaying column to stress-test Spatial Hash vs ST-kNN.',
  },
  {
    id: 'soft-bodies',
    label: 'Soft Bodies',
    subtitle: 'Volumetric 3D Stable Neo-Hookean tetrahedra (Gelatinous Cube, Slime, Squishy Ball) with E stiffness.',
  },
  {
    id: 'tearing',
    label: 'Tear & Puncture',
    subtitle: 'Live topological vertex splitting along over-stressed seams, rising spikes, and fireball impacts.',
  },
  {
    id: 'shatter',
    label: 'Brittle Shatter',
    subtitle: 'Faceted Crystal Potion Vessel joined by breakable cohesive seams that fracture into tumbling shards.',
  },
  {
    id: 'plasticity',
    label: 'Elastoplastic',
    subtitle: 'Forged bronze dome with dihedral plastic yield retaining permanent hammer dents and buckles.',
  },
  {
    id: 'recovery',
    label: 'Extreme Recovery',
    subtitle: 'Flatten a sculpted 3D chalice to a pancake or scramble vertices into chaos and watch NeDO recover it.',
  },
];

// ============================================================================
// Scene Mesh Data Builders
// ============================================================================

export interface ShellSceneData {
  readonly kind: 'shell';
  readonly restPositions: Float32Array;
  readonly faces: Uint32Array;
  readonly pinMask: Uint8Array;
  readonly topo: NedoTopology;
  readonly hingeRestAngles: Float32Array;
  readonly uvs: Float32Array;
  /** Optional material sub-ranges `[startTri, triCount, hexColor]` for multi-layer coloring. */
  readonly materialGroups: ReadonlyArray<{ readonly startIndex: number; readonly count: number; readonly colorHex: number; readonly label: string }>;
  readonly stitchBonds: NedoStitchBond[];
}

export interface EmbeddedTetAnchor {
  /** Index of an interior tetrahedron whose corners drive the floating prop transform. */
  readonly tetIndex: number;
  readonly propKind: 'gem' | 'coin' | 'bone';
  readonly colorHex: number;
}

export interface TetSceneData {
  readonly kind: 'tet';
  readonly restPositions: Float32Array;
  readonly pinMask: Uint8Array;
  readonly tetTopo: NedoTetTopology;
  /** Outward-oriented exterior boundary triangle index buffer for smooth PBR rendering. */
  readonly surfaceFaces: Uint32Array;
  readonly uvs: Float32Array;
  readonly embeddedAnchors: ReadonlyArray<EmbeddedTetAnchor>;
}

/** Helper building a grid patch with alternating diagonals for isotropic bending. */
function appendGridPatch(
  rows: number,
  cols: number,
  width: number,
  depth: number,
  centerX: number,
  centerY: number,
  centerZ: number,
  yawRad: number,
  posList: number[],
  uvList: number[],
  faceList: number[],
): { startVert: number; vertCount: number; startIndex: number; indexCount: number } {
  const startVert = posList.length / 3;
  const startIndex = faceList.length;
  const cYaw = Math.cos(yawRad);
  const sYaw = Math.sin(yawRad);

  for (let r = 0; r < rows; r++) {
    const v = r / Math.max(1, rows - 1);
    const lz = (v - 0.5) * depth;
    for (let c = 0; c < cols; c++) {
      const u = c / Math.max(1, cols - 1);
      const lx = (u - 0.5) * width;
      const wx = centerX + lx * cYaw - lz * sYaw;
      const wz = centerZ + lx * sYaw + lz * cYaw;
      posList.push(wx, centerY, wz);
      uvList.push(u, 1 - v);
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const v00 = startVert + r * cols + c;
      const v10 = startVert + r * cols + (c + 1);
      const v01 = startVert + (r + 1) * cols + c;
      const v11 = startVert + (r + 1) * cols + (c + 1);
      if (((r + c) & 1) === 0) {
        faceList.push(v00, v01, v11, v00, v11, v10);
      } else {
        faceList.push(v00, v01, v10, v10, v01, v11);
      }
    }
  }

  return {
    startVert,
    vertCount: rows * cols,
    startIndex,
    indexCount: faceList.length - startIndex,
  };
}

/** 1. Multi-Layer Cloth & Self-Contact: 3 stacked colored silk sheets above a rotating sphere. */
export function buildLayeredClothScene(): ShellSceneData {
  const posList: number[] = [];
  const uvList: number[] = [];
  const faceList: number[] = [];

  const layers = [
    { rows: 14, cols: 14, w: 0.90, d: 0.90, x: 0.0, y: 0.72, z: 0.0, yaw: 0.04, colorHex: 0xb91c1c, label: 'Crimson Bottom' },
    { rows: 14, cols: 14, w: 0.86, d: 0.86, x: 0.015, y: 0.80, z: -0.01, yaw: 0.22, colorHex: 0x0f766e, label: 'Emerald Middle' },
    { rows: 14, cols: 14, w: 0.82, d: 0.82, x: -0.015, y: 0.88, z: 0.015, yaw: -0.18, colorHex: 0xd97706, label: 'Gold Top' },
  ];

  const materialGroups: Array<{ startIndex: number; count: number; colorHex: number; label: string }> = [];
  for (const l of layers) {
    const patch = appendGridPatch(l.rows, l.cols, l.w, l.d, l.x, l.y, l.z, l.yaw, posList, uvList, faceList);
    materialGroups.push({
      startIndex: patch.startIndex,
      count: patch.indexCount,
      colorHex: l.colorHex,
      label: l.label,
    });
  }

  const restPositions = new Float32Array(posList);
  const faces = new Uint32Array(faceList);
  const vertexCount = restPositions.length / 3;
  const pinMask = new Uint8Array(vertexCount);

  const topo = buildNedoMeshTopology(vertexCount, faces, restPositions, pinMask, {
    triKe: 24,
    triKa: 42,
    density: 0.24,
    edgeKe: 0.008,
    friction: 0.45,
    frictionEps: 0.015,
  });
  const hingeRestAngles = new Float32Array(topo.hingeCount); // Flat rest angle = 0

  return {
    kind: 'shell',
    restPositions,
    faces,
    pinMask,
    topo,
    hingeRestAngles,
    uvs: new Float32Array(uvList),
    materialGroups,
    stitchBonds: [],
  };
}

/**
 * 1b. Multi-Wrap Bandage Stress Test: 4 overlapping helical linen strips wrapped
 * around a central torso column in alternating winding directions so the layers
 * cross, rub, and generate dense VT + EE cloth-on-cloth self-contacts (inspired
 * by the mummy stress test in `LuckyIYI/fast-collision-detection`).
 */
export function buildMultiWrapScene(): ShellSceneData {
  const posList: number[] = [];
  const uvList: number[] = [];
  const faceList: number[] = [];
  const pinList: number[] = [];
  const materialGroups: Array<{ startIndex: number; count: number; colorHex: number; label: string }> = [];

  const strips = [
    { radius: 0.232, yTop: 0.88, yBot: 0.24, angle0: 0.0, turns: 1.55, dir: 1, colorHex: 0xe7dcc6, label: 'Inner Linen' },
    { radius: 0.248, yTop: 0.90, yBot: 0.22, angle0: Math.PI * 0.55, turns: 1.50, dir: -1, colorHex: 0xd2be99, label: 'Cross Wrap A' },
    { radius: 0.264, yTop: 0.86, yBot: 0.26, angle0: Math.PI * 1.10, turns: 1.45, dir: 1, colorHex: 0xc2ab82, label: 'Cross Wrap B' },
    { radius: 0.280, yTop: 0.92, yBot: 0.28, angle0: Math.PI * 1.65, turns: 1.35, dir: -1, colorHex: 0xefe5d1, label: 'Outer Bandage' },
  ];

  const lenSegs = 26;
  const widSegs = 3;
  const ribbonHalfWidth = 0.044;

  for (const s of strips) {
    const startVert = posList.length / 3;
    const startIndex = faceList.length;
    const rows = lenSegs + 1;
    const cols = widSegs + 1;

    for (let r = 0; r < rows; r++) {
      const t = r / lenSegs;
      const theta = s.angle0 + s.dir * t * s.turns * Math.PI * 2;
      const yCenter = s.yTop + (s.yBot - s.yTop) * t;
      // Gently flare the last 20% of each strip outward so loose bandage tails hang & swing freely.
      const tailFlare = t > 0.8 ? (t - 0.8) * 0.14 : 0;
      const rad = s.radius + tailFlare;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      for (let c = 0; c < cols; c++) {
        const u = c / widSegs;
        const wOff = (u - 0.5) * 2 * ribbonHalfWidth;
        posList.push(rad * cosT, yCenter + wOff, rad * sinT);
        uvList.push(u, 1 - t);
        // Pin only the very top anchor edge of each strip so the rest drapes and collides freely.
        pinList.push(r === 0 ? 1 : 0);
      }
    }

    for (let r = 0; r < lenSegs; r++) {
      for (let c = 0; c < widSegs; c++) {
        const v00 = startVert + r * cols + c;
        const v10 = startVert + r * cols + (c + 1);
        const v01 = startVert + (r + 1) * cols + c;
        const v11 = startVert + (r + 1) * cols + (c + 1);
        if (((r + c) & 1) === 0) {
          faceList.push(v00, v01, v11, v00, v11, v10);
        } else {
          faceList.push(v00, v01, v10, v10, v01, v11);
        }
      }
    }

    materialGroups.push({
      startIndex,
      count: faceList.length - startIndex,
      colorHex: s.colorHex,
      label: s.label,
    });
  }

  const restPositions = new Float32Array(posList);
  const faces = new Uint32Array(faceList);
  const vertexCount = restPositions.length / 3;
  const pinMask = new Uint8Array(pinList);

  const topo = buildNedoMeshTopology(vertexCount, faces, restPositions, pinMask, {
    triKe: 22,
    triKa: 38,
    density: 0.18,
    edgeKe: 0.004,
    friction: 0.5,
    frictionEps: 0.015,
  });
  const hingeRestAngles = new Float32Array(topo.hingeCount);

  return {
    kind: 'shell',
    restPositions,
    faces,
    pinMask,
    topo,
    hingeRestAngles,
    uvs: new Float32Array(uvList),
    materialGroups,
    stitchBonds: [],
  };
}

/**
 * 2. Volumetric 3D Tetrahedral FEM Presets (Gelatinous Cube, Slime, Squishy Ball).
 * Uses alternating 5-tet Kuhn cell decomposition so adjacent cells match seamlessly
 * with positive tet volumes and zero internal T-junctions.
 */
export function buildSoftBodyScene(preset: SoftBodyPresetId, youngModulus = 90_000): TetSceneData {
  const nx = 6, ny = 6, nz = 6;
  const vxCount = (nx + 1) * (ny + 1) * (nz + 1);
  const idx = (i: number, j: number, k: number) => (i * (ny + 1) + j) * (nz + 1) + k;

  const restPositions = new Float32Array(vxCount * 3);
  const uvs = new Float32Array(vxCount * 2);

  for (let i = 0; i <= nx; i++) {
    const u = (i / nx) * 2 - 1;
    for (let j = 0; j <= ny; j++) {
      const v = (j / ny) * 2 - 1;
      for (let k = 0; k <= nz; k++) {
        const w = (k / nz) * 2 - 1;
        const vid = idx(i, j, k);
        uvs[vid * 2] = i / nx;
        uvs[vid * 2 + 1] = j / ny;

        let x = u * 0.28;
        let y = v * 0.28;
        let z = w * 0.28;

        if (preset === 'gelatinous-cube') {
          // Slight bevel/cushion rounding on the cube corners gives rich specular rims.
          const r2 = u * u + v * v + w * w;
          const cushion = 1.0 - 0.045 * Math.max(0, r2 - 1.2);
          x = u * 0.28 * cushion;
          y = v * 0.28 * cushion + 0.85;
          z = w * 0.28 * cushion;
        } else if (preset === 'squishy-ball') {
          // Smooth cube-to-sphere projection blended 80/20 to keep corner tets thick and non-inverting.
          const x2 = u * u, y2 = v * v, z2 = w * w;
          const sx = u * Math.sqrt(Math.max(0, 1 - 0.5 * (y2 + z2) + (y2 * z2) / 3));
          const sy = v * Math.sqrt(Math.max(0, 1 - 0.5 * (z2 + x2) + (z2 * x2) / 3));
          const sz = w * Math.sqrt(Math.max(0, 1 - 0.5 * (x2 + y2) + (x2 * y2) / 3));
          const bx = sx * 0.80 + u * 0.20;
          const by = sy * 0.80 + v * 0.20;
          const bz = sz * 0.80 + w * 0.20;
          const rad = Math.hypot(bx, by, bz);
          const spike = rad > 1e-4 ? 1.0 + 0.08 * Math.sin((bx / rad) * 4.5) * Math.cos((by / rad) * 4.5) : 1.0;
          x = bx * 0.29 * spike;
          y = by * 0.29 * spike + 0.86;
          z = bz * 0.29 * spike;
        } else {
          // Plump fantasy Slime / Ooze: dome top tapering softly outward at the base.
          const x2 = u * u, y2 = v * v, z2 = w * w;
          const sx = u * Math.sqrt(Math.max(0, 1 - 0.5 * (y2 + z2) + (y2 * z2) / 3));
          const sy = v * Math.sqrt(Math.max(0, 1 - 0.5 * (z2 + x2) + (z2 * x2) / 3));
          const sz = w * Math.sqrt(Math.max(0, 1 - 0.5 * (x2 + y2) + (x2 * y2) / 3));
          const baseFlare = 1.15 - 0.32 * ((sy + 1) * 0.5);
          x = sx * 0.32 * baseFlare;
          y = (sy * 0.25 + 0.04 * (1 - sy * sy)) + 0.84;
          z = sz * 0.32 * baseFlare;
        }

        restPositions[vid * 3] = x;
        restPositions[vid * 3 + 1] = y;
        restPositions[vid * 3 + 2] = z;
      }
    }
  }

  // Alternating 5-tet decomposition of every voxel cell (water-tight, zero cracks).
  const tetList: number[] = [];
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      for (let k = 0; k < nz; k++) {
        const c000 = idx(i, j, k);
        const c100 = idx(i + 1, j, k);
        const c010 = idx(i, j + 1, k);
        const c110 = idx(i + 1, j + 1, k);
        const c001 = idx(i, j, k + 1);
        const c101 = idx(i + 1, j, k + 1);
        const c011 = idx(i, j + 1, k + 1);
        const c111 = idx(i + 1, j + 1, k + 1);

        if (((i + j + k) & 1) === 0) {
          tetList.push(c000, c100, c110, c101);
          tetList.push(c000, c110, c010, c011);
          tetList.push(c000, c011, c001, c101);
          tetList.push(c111, c110, c101, c011);
          tetList.push(c000, c110, c101, c011);
        } else {
          tetList.push(c100, c110, c010, c111);
          tetList.push(c000, c100, c010, c001);
          tetList.push(c100, c111, c001, c101);
          tetList.push(c010, c011, c111, c001);
          tetList.push(c100, c010, c001, c111);
        }
      }
    }
  }

  const tets = new Uint32Array(tetList);
  const pinMask = new Uint8Array(vxCount);
  const tetTopo = buildNedoTetTopology(vxCount, tets, restPositions, pinMask, {
    youngModulus,
    poissonRatio: 0.4,
    density: preset === 'gelatinous-cube' ? 750 : 880,
    friction: 0.55,
    frictionEps: 0.02,
  });

  // Extract boundary surface triangles (appear in exactly 1 tet) and orient outward
  // by checking against opposite corner of the owning tet.
  const triCounts = new Map<string, { a: number; b: number; c: number; opp: number; count: number }>();
  const faceCorners: ReadonlyArray<[number, number, number, number]> = [
    [0, 1, 2, 3],
    [0, 1, 3, 2],
    [0, 2, 3, 1],
    [1, 2, 3, 0],
  ];
  for (let t = 0; t < tetTopo.tetCount; t++) {
    const tv = [
      tetTopo.tets[t * 4],
      tetTopo.tets[t * 4 + 1],
      tetTopo.tets[t * 4 + 2],
      tetTopo.tets[t * 4 + 3],
    ];
    for (let fc = 0; fc < 4; fc++) {
      const [i0, i1, i2, iOpp] = faceCorners[fc];
      const a = tv[i0], b = tv[i1], c = tv[i2], opp = tv[iOpp];
      const sorted = [a, b, c].sort((x, y) => x - y);
      const key = `${sorted[0]}_${sorted[1]}_${sorted[2]}`;
      const existing = triCounts.get(key);
      if (existing) {
        existing.count++;
      } else {
        triCounts.set(key, { a, b, c, opp, count: 1 });
      }
    }
  }

  const surfList: number[] = [];
  for (const rec of triCounts.values()) {
    if (rec.count !== 1) continue;
    const a3 = rec.a * 3, b3 = rec.b * 3, c3 = rec.c * 3, o3 = rec.opp * 3;
    const abx = restPositions[b3] - restPositions[a3];
    const aby = restPositions[b3 + 1] - restPositions[a3 + 1];
    const abz = restPositions[b3 + 2] - restPositions[a3 + 2];
    const acx = restPositions[c3] - restPositions[a3];
    const acy = restPositions[c3 + 1] - restPositions[a3 + 1];
    const acz = restPositions[c3 + 2] - restPositions[a3 + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const toOppX = restPositions[o3] - restPositions[a3];
    const toOppY = restPositions[o3 + 1] - restPositions[a3 + 1];
    const toOppZ = restPositions[o3 + 2] - restPositions[a3 + 2];
    // Outward normal points away from interior corner `opp`.
    if (nx * toOppX + ny * toOppY + nz * toOppZ > 0) {
      surfList.push(rec.a, rec.c, rec.b);
    } else {
      surfList.push(rec.a, rec.b, rec.c);
    }
  }

  // Interior tets inside center cells anchor floating fantasy loot inside Gelatinous Cube.
  const embeddedAnchors: EmbeddedTetAnchor[] = [];
  if (preset === 'gelatinous-cube') {
    const centerCell = (2 * (ny * nz) + 3 * nz + 2) * 5;
    embeddedAnchors.push(
      { tetIndex: Math.min(tetTopo.tetCount - 1, centerCell), propKind: 'gem', colorHex: 0x38bdf8 },
      { tetIndex: Math.min(tetTopo.tetCount - 1, centerCell + 34), propKind: 'coin', colorHex: 0xfbbf24 },
      { tetIndex: Math.min(tetTopo.tetCount - 1, Math.max(0, centerCell - 27)), propKind: 'bone', colorHex: 0xf1f5f9 },
    );
  }

  return {
    kind: 'tet',
    restPositions,
    pinMask,
    tetTopo,
    surfaceFaces: new Uint32Array(surfList),
    uvs,
    embeddedAnchors,
  };
}

/** 3. Cloth Tearing & Puncturing: vertical banner (or horizontal tarp for rising spike). */
export function buildTearingScene(layout: 'banner' | 'tarp' = 'banner'): ShellSceneData {
  const rows = 17, cols = 17;
  const width = 0.86, height = 0.86;
  const vertexCount = rows * cols;
  const restPositions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const pinMask = new Uint8Array(vertexCount);

  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const vid = r * cols + c;
      uvs[vid * 2] = u;
      uvs[vid * 2 + 1] = 1 - v;
      if (layout === 'banner') {
        restPositions[vid * 3] = (u - 0.5) * width;
        restPositions[vid * 3 + 1] = 1.05 - v * height;
        restPositions[vid * 3 + 2] = 0;
        // Pin top bar & lower corners so fireball impacts rip cleanly through the center.
        if (r === 0 || (r === rows - 1 && (c <= 1 || c >= cols - 2))) {
          pinMask[vid] = 1;
        }
      } else {
        restPositions[vid * 3] = (u - 0.5) * width;
        restPositions[vid * 3 + 1] = 0.58;
        restPositions[vid * 3 + 2] = (v - 0.5) * height;
        if (r === 0 || r === rows - 1 || c === 0 || c === cols - 1) {
          pinMask[vid] = 1;
        }
      }
    }
  }

  const faceList: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const v00 = r * cols + c;
      const v10 = r * cols + c + 1;
      const v01 = (r + 1) * cols + c;
      const v11 = (r + 1) * cols + c + 1;
      if (((r + c) & 1) === 0) {
        faceList.push(v00, v01, v11, v00, v11, v10);
      } else {
        faceList.push(v00, v01, v10, v10, v01, v11);
      }
    }
  }

  const faces = new Uint32Array(faceList);
  const topo = buildNedoMeshTopology(vertexCount, faces, restPositions, pinMask, {
    triKe: 28,
    triKa: 42,
    density: 0.25,
    edgeKe: 0.0025,
    friction: 0.4,
    frictionEps: 0.015,
  });

  return {
    kind: 'shell',
    restPositions,
    faces,
    pinMask,
    topo,
    hingeRestAngles: buildRestHingeAngles(topo, restPositions),
    uvs,
    materialGroups: [{ startIndex: 0, count: faces.length, colorHex: 0xc2410c, label: 'Woven Banner' }],
    stitchBonds: [],
  };
}

/** 4. Brittle Shatter: pre-partitioned faceted crystal potion flask joined by breakable seams. */
export function buildShatterVesselScene(): ShellSceneData {
  // Build 18 independent faceted shard patches around a potion decanter silhouette
  // (6 radial wedges x 3 height rings). Adjacent vertices along shard borders are
  // coupled by breakable `NedoStitchBond` seams so impacts shatter the vessel cleanly.
  const radWedges = 6;
  const heightBands = 3;
  const wedgeSubU = 3;
  const bandSubV = 3;

  const profileRadius = (vNorm: number) => {
    // Bottom tapered base -> round belly -> narrow bottle neck
    if (vNorm < 0.12) return 0.10 + 0.12 * (vNorm / 0.12);
    if (vNorm < 0.72) {
      const t = (vNorm - 0.12) / 0.60;
      return 0.22 * Math.sin(0.35 + t * 2.25);
    }
    const t = (vNorm - 0.72) / 0.28;
    return 0.13 * (1 - t) + 0.065 * t;
  };

  const posList: number[] = [];
  const uvList: number[] = [];
  const faceList: number[] = [];
  const gridMap = new Map<string, number[]>();

  for (let w = 0; w < radWedges; w++) {
    for (let h = 0; h < heightBands; h++) {
      const startVert = posList.length / 3;
      for (let iv = 0; iv < bandSubV; iv++) {
        const vNorm = (h + iv / (bandSubV - 1)) / heightBands;
        const y = 0.85 + vNorm * 0.56;
        const r = profileRadius(vNorm);
        for (let iu = 0; iu < wedgeSubU; iu++) {
          const uNorm = (w + iu / (wedgeSubU - 1)) / radWedges;
          const theta = uNorm * Math.PI * 2;
          const x = r * Math.cos(theta);
          const z = r * Math.sin(theta);
          const vid = posList.length / 3;
          posList.push(x, y, z);
          uvList.push(uNorm, vNorm);

          // Bucket quantized coordinates so matching vertices on neighboring shards stitch cleanly.
          const qKey = `${Math.round(x * 500)}_${Math.round(y * 500)}_${Math.round(z * 500)}`;
          let list = gridMap.get(qKey);
          if (!list) {
            list = [];
            gridMap.set(qKey, list);
          }
          list.push(vid);
        }
      }

      for (let iv = 0; iv < bandSubV - 1; iv++) {
        for (let iu = 0; iu < wedgeSubU - 1; iu++) {
          const v00 = startVert + iv * wedgeSubU + iu;
          const v10 = startVert + iv * wedgeSubU + iu + 1;
          const v01 = startVert + (iv + 1) * wedgeSubU + iu;
          const v11 = startVert + (iv + 1) * wedgeSubU + iu + 1;
          faceList.push(v00, v01, v11, v00, v11, v10);
        }
      }
    }
  }

  const stitchBonds: NedoStitchBond[] = [];
  for (const verts of gridMap.values()) {
    if (verts.length < 2) continue;
    for (let i = 0; i < verts.length; i++) {
      for (let j = i + 1; j < verts.length; j++) {
        stitchBonds.push({
          vA: verts[i],
          vB: verts[j],
          restLen: 0.0,
          stiffness: 850,
          breakStretch: 0.16,
          broken: false,
        });
      }
    }
  }

  const restPositions = new Float32Array(posList);
  const faces = new Uint32Array(faceList);
  const vertexCount = restPositions.length / 3;
  const pinMask = new Uint8Array(vertexCount);

  const topo = buildNedoMeshTopology(vertexCount, faces, restPositions, pinMask, {
    triKe: 140,
    triKa: 180,
    density: 0.65,
    edgeKe: 0.032,
    friction: 0.45,
    frictionEps: 0.015,
  });

  return {
    kind: 'shell',
    restPositions,
    faces,
    pinMask,
    topo,
    hingeRestAngles: buildRestHingeAngles(topo, restPositions),
    uvs: new Float32Array(uvList),
    materialGroups: [{ startIndex: 0, count: faces.length, colorHex: 0x38bdf8, label: 'Crystal Shards' }],
    stitchBonds,
  };
}

/** 5. Elastoplastic Denting: Forged convex bronze buckler/dome sitting over ground with pinned rim ears. */
export function buildPlasticShieldScene(): ShellSceneData {
  const rows = 13, cols = 13;
  const vertexCount = rows * cols;
  const restPositions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const pinMask = new Uint8Array(vertexCount);

  for (let r = 0; r < rows; r++) {
    const v = (r / (rows - 1)) * 2 - 1;
    for (let c = 0; c < cols; c++) {
      const u = (c / (cols - 1)) * 2 - 1;
      const vid = r * cols + c;
      uvs[vid * 2] = 0.5 * (u + 1);
      uvs[vid * 2 + 1] = 0.5 * (v + 1);
      const radSq = u * u + v * v;
      // Convex dome crest at center (y = 0.36) dipping toward rim (y = 0.14).
      const y = 0.14 + 0.24 * Math.max(0, 1.0 - 0.52 * radSq);
      restPositions[vid * 3] = u * 0.40;
      restPositions[vid * 3 + 1] = y;
      restPositions[vid * 3 + 2] = v * 0.40;

      // Anchor outer corner feet so hammering the dome crest dents the bronze inward.
      if ((r === 0 || r === rows - 1) && (c === 0 || c === cols - 1)) {
        pinMask[vid] = 1;
      }
    }
  }

  const faceList: number[] = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const v00 = r * cols + c;
      const v10 = r * cols + c + 1;
      const v01 = (r + 1) * cols + c;
      const v11 = (r + 1) * cols + c + 1;
      if (((r + c) & 1) === 0) {
        faceList.push(v00, v01, v11, v00, v11, v10);
      } else {
        faceList.push(v00, v01, v10, v10, v01, v11);
      }
    }
  }

  const faces = new Uint32Array(faceList);
  const topo = buildNedoMeshTopology(vertexCount, faces, restPositions, pinMask, {
    triKe: 95,
    triKa: 120,
    density: 0.7,
    edgeKe: 0.042,
    friction: 0.5,
    frictionEps: 0.015,
  });

  return {
    kind: 'shell',
    restPositions,
    faces,
    pinMask,
    topo,
    hingeRestAngles: buildRestHingeAngles(topo, restPositions),
    uvs,
    materialGroups: [{ startIndex: 0, count: faces.length, colorHex: 0xd97706, label: 'Bronze Buckler' }],
    stitchBonds: [],
  };
}

/** 6. Extreme Recovery: Sculpted fluted relic chalice shell resting upright on stone floor. */
export function buildRecoveryRelicScene(): ShellSceneData {
  const radSegs = 14;
  const heightRings = 11;
  const vertexCount = radSegs * heightRings;
  const restPositions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const pinMask = new Uint8Array(vertexCount);

  for (let h = 0; h < heightRings; h++) {
    const v = h / (heightRings - 1);
    const y = 0.08 + v * 0.56;
    // Chalice hourglass profile with subtle fluted ribs.
    const baseR = 0.14 + 0.12 * Math.sin(v * Math.PI * 1.15) - 0.06 * Math.sin(v * Math.PI * 2.0);
    for (let s = 0; s < radSegs; s++) {
      const u = s / radSegs;
      const theta = u * Math.PI * 2;
      const flute = baseR * (1.0 + 0.07 * Math.cos(theta * 5.0));
      const vid = h * radSegs + s;
      restPositions[vid * 3] = flute * Math.cos(theta);
      restPositions[vid * 3 + 1] = y;
      restPositions[vid * 3 + 2] = flute * Math.sin(theta);
      uvs[vid * 2] = u;
      uvs[vid * 2 + 1] = v;
    }
  }

  const faceList: number[] = [];
  for (let h = 0; h < heightRings - 1; h++) {
    for (let s = 0; s < radSegs; s++) {
      const sNext = (s + 1) % radSegs;
      const v00 = h * radSegs + s;
      const v10 = h * radSegs + sNext;
      const v01 = (h + 1) * radSegs + s;
      const v11 = (h + 1) * radSegs + sNext;
      faceList.push(v00, v10, v11, v00, v11, v01);
    }
  }

  const faces = new Uint32Array(faceList);
  const topo = buildNedoMeshTopology(vertexCount, faces, restPositions, pinMask, {
    triKe: 92,
    triKa: 120,
    density: 0.42,
    edgeKe: 0.058,
    friction: 0.5,
    frictionEps: 0.015,
  });

  return {
    kind: 'shell',
    restPositions,
    faces,
    pinMask,
    topo,
    hingeRestAngles: buildRestHingeAngles(topo, restPositions),
    uvs,
    materialGroups: [{ startIndex: 0, count: faces.length, colorHex: 0x8b5cf6, label: 'Arcane Chalice' }],
    stitchBonds: [],
  };
}

/** Utility producing a flattened horizontal plane copy of any 3D shell mesh. */
export function buildFlattenedPositions(restPositions: Float32Array, targetY = 0.045): Float32Array {
  const out = new Float32Array(restPositions.length);
  for (let i = 0; i < restPositions.length; i += 3) {
    out[i] = restPositions[i] * 1.15;
    out[i + 1] = targetY;
    out[i + 2] = restPositions[i + 2] * 1.15;
  }
  return out;
}

/** Utility producing a deterministic chaotic cloud tangle around center `(0, 0.36, 0)`. */
export function buildTangledPositions(vertexCount: number, seed = 42): Float32Array {
  const out = new Float32Array(vertexCount * 3);
  let state = seed >>> 0;
  const nextRand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
  for (let v = 0; v < vertexCount; v++) {
    out[v * 3] = (nextRand() - 0.5) * 0.44;
    out[v * 3 + 1] = 0.14 + nextRand() * 0.42;
    out[v * 3 + 2] = (nextRand() - 0.5) * 0.44;
  }
  return out;
}
