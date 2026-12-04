/**
 * @file skinShell.ts — the collider surface OF a drawn skin, sampled from that
 * skin instead of fitted over it.
 *
 * WHY THIS EXISTS (2026-11-24, owner). `colliderShellOverlay` draws the shapes
 * the cloth solver tests: superellipse sections fitted to the skin by
 * `bipedClothColliders`. Those sections are honest but they are an
 * APPROXIMATION of the body, and the owner asked the obvious next question —
 * "why is the shell not EXACTLY on the body?" — then said the answer he wants
 * is not an explanation but a fit: every drawn surface should carry its own
 * collider, and that collider should lie on the surface it describes.
 *
 * WHAT IS DRAWN. For every surface handed in (the body skin, and each garment
 * as its OWN layer), each collider section is sampled by casting rays out from
 * the section's own axis and keeping the FARTHEST hit on that section's own
 * triangles. The hit point is a real point of the drawn mesh, so the lattice
 * IS the mesh: no taper, no 8-knot envelope, no margin, no exponent. A ring is
 * the body's cross-section at that height, whatever shape that is.
 *
 * WHY IT CANNOT DRIFT. A sample stores the triangle it hit and the barycentric
 * weights of the hit; each frame the triangle's three vertices are posed by
 * their own linear-blend skinning and blended — exactly the surface point the
 * GPU draws, at every frame, including inside a bending joint. There is no
 * per-section rigid transform here (that is what makes the fitted sections cut
 * inside at a flexed elbow): the lattice inherits the skin's own weights.
 *
 * THE ONE PIXEL-SIZED HONESTY. A line lying exactly on a surface z-fights with
 * it (`polygonOffset` does not apply to GL lines), so the DRAWN position is
 * lifted `liftM` (1.5 mm) out from the section's posed axis point. The stored
 * sample stays exact; only what reaches the fragment shader is nudged, and the
 * nudge is radial so it can never read as a gap.
 *
 * LAYERS. Cloth worn on top is its own surface, so it gets its own lattice in
 * its own colour. That is what makes "the tunic has a collider" visible: the
 * tunic's grid sits on the tunic, the body's grid sits on the skin underneath
 * it, and the distance between the two grids IS the outfit's thickness. Hair
 * and eyebrows are not cloth-relevant and are never handed in.
 *
 * KNOWN GAP, NOT HIDDEN. The cloth solver still tests against the packed
 * superellipse sections (`bodyColliders`), not against these sampled lattices —
 * the GPU contact rule reads 8+8 profile floats per section, which cannot hold
 * a sampled surface. This module makes the TRUTH of each surface visible and
 * countable (`layers[].sections`); the section overlay next to it shows what
 * the solver actually uses. Closing that gap is surface collision in the
 * contact pass, not a drawing change.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 24/11/2026, 18:08:06
 * Dependents: systems/entities3d/character/wildkinMetaHumanAdapter.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Group,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Vector3,
  type Bone,
} from 'three';
import {
  CLOTH_COLLIDER_STRIDE,
  colliderClearanceOf,
  packRestColliders,
  type ClothCollider,
} from './bodyColliders';

/** Angles around one ring. A multiple of 4 so the section's X and Z axes (where
 * a rounded-box section's flats are) always land on a sample. */
const DEFAULT_ANGLES = 24;
/** Long lines are drawn ring to ring every other angle, as on the section grid:
 * 24 meridians on a 1.6 m figure read as a solid colour block. */
const DEFAULT_MERIDIAN_STEP = 2;
/** Draw-only out-of-surface push, meters (see THE ONE PIXEL-SIZED HONESTY). */
const DEFAULT_LIFT_M = 0.0015;
/** BALL sections (head, deltoid) have no axis to march along: they are sampled
 * by latitude bands. Seven bands of 24 angles is the same density as a
 * segment's eight rings. */
const BALL_RINGS = 7;
/** Latitude reached as a fraction of the pole, so the crown is sampled without
 * collapsing the rings onto a single tip point. */
const BALL_SWEEP = 0.72;
/** Axial bins one section's triangles are sorted into, so a ring only tests
 * triangles near its own height. */
const U_BINS = 24;
/** Bins either side of a ring's own bin that are still tested: a triangle can
 * span the ring without its centroid being in the ring's bin. */
const U_WINDOW = 2;
/** Ring slots per section in the sample lookup (a section has 8 rings; a ball
 * 7; 64 leaves room for a future denser profile). */
const MAX_RINGS = 64;

/** One drawn surface that carries its own collider layer. */
export interface SkinShellSurface {
  /** Stable id ('body', 'tunic', …). */
  id: string;
  /** Human label for the studio readout. */
  label: string;
  /** Line colour for this layer. */
  color: number;
  /** Bind-pose geometry with position, skinIndex and skinWeight — the same
   * layout the collider fit reads. */
  geometry: BufferGeometry;
}

/** What one layer ended up with: the collider property of a drawn surface. */
export interface SkinShellLayerInfo {
  id: string;
  label: string;
  color: number;
  /** Collider sections that actually have this surface on them. */
  sections: number;
  /** Sampled surface points (after unreferenced points are dropped). */
  samples: number;
  /** Line segments drawn. */
  segments: number;
  /** Skin vertices this layer's lattice rides on. */
  vertices: number;
}

export interface SkinShellOptions {
  /** Angles around one ring (default 24). */
  angles?: number;
  /** Draw a meridian every N angles (default 2; 1 = all). */
  meridianStep?: number;
  /** Draw-only outward push, meters (default 0.0015). */
  liftM?: number;
  /** Line opacity (default 0.9). */
  opacity?: number;
}

export interface SkinShell {
  readonly group: Group;
  readonly layers: readonly SkinShellLayerInfo[];
  /** Samples across every layer. */
  readonly samples: number;
  setVisible(visible: boolean): void;
  /**
   * Re-pose from the live skeleton. `rootInverse` is the inverse of the entity
   * root's world matrix, so the lattice lands in the same space as everything
   * else the root holds.
   */
  update(bones: readonly Bone[], boneInverses: readonly Matrix4[], rootInverse: Matrix4): void;
  dispose(): void;
}

/* ------------------------------------------------------------------------- */
/* Geometry helpers                                                           */
/* ------------------------------------------------------------------------- */

const _e1 = new Vector3();
const _e2 = new Vector3();
const _p = new Vector3();
const _q = new Vector3();
const _hit = new Float64Array(3);

/**
 * Möller–Trumbore, both sides. Returns the ray parameter, and leaves the hit's
 * barycentric coordinates in `_hit[1]` (toward B) and `_hit[2]` (toward C): the
 * point is A + u·(B−A) + v·(C−A), so its weights over the triangle's vertices
 * are (1−u−v, u, v).
 */
function rayTriangle(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  cx: number, cy: number, cz: number,
): number {
  _e1.set(bx - ax, by - ay, bz - az);
  _e2.set(cx - ax, cy - ay, cz - az);
  _p.set(dy * _e2.z - dz * _e2.y, dz * _e2.x - dx * _e2.z, dx * _e2.y - dy * _e2.x);
  const det = _e1.x * _p.x + _e1.y * _p.y + _e1.z * _p.z;
  if (Math.abs(det) < 1e-14) return -1;
  const inv = 1 / det;
  const tx = ox - ax;
  const ty = oy - ay;
  const tz = oz - az;
  const u = (tx * _p.x + ty * _p.y + tz * _p.z) * inv;
  if (u < -1e-6 || u > 1 + 1e-6) return -1;
  _q.set(ty * _e1.z - tz * _e1.y, tz * _e1.x - tx * _e1.z, tx * _e1.y - ty * _e1.x);
  const v = (dx * _q.x + dy * _q.y + dz * _q.z) * inv;
  if (v < -1e-6 || u + v > 1 + 1e-6) return -1;
  const t = (_e2.x * _q.x + _e2.y * _q.y + _e2.z * _q.z) * inv;
  if (!(t > 1e-6)) return -1;
  _hit[1] = Math.max(0, Math.min(1, u));
  _hit[2] = Math.max(0, Math.min(1, v));
  return t;
}

function unit3(x: number, y: number, z: number): [number, number, number] {
  const l = Math.hypot(x, y, z);
  return l > 1e-9 ? [x / l, y / l, z / l] : [0, 1, 0];
}

/** Is this collider a ball (A = B) rather than a segment? */
function isBall(c: ClothCollider): boolean {
  return Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]) < 1e-6;
}

function ringsOf(c: ClothCollider): number {
  return isBall(c) ? BALL_RINGS : Math.min(MAX_RINGS, c.hx.length);
}

/* ------------------------------------------------------------------------- */
/* One layer                                                                  */
/* ------------------------------------------------------------------------- */

interface LayerBuild {
  info: SkinShellLayerInfo;
  geometry: BufferGeometry;
  material: LineBasicMaterial;
  /** Position attribute array, written every frame. */
  positions: Float32Array;
  positionsAttr: BufferAttribute;
  /** Per sample: where it sits at build time and which way is "out". */
  bind: Float32Array;
  radial: Float32Array;
  /** The surface triangle each sample came from, and its barycentric weights. */
  tri: Uint32Array;
  bary: Float32Array;
  /** Per sample: index into the axis-point table (which ring it belongs to). */
  sampleAxis: Uint32Array;
  /** Skin vertices the samples reference, their bind positions and weights. */
  refVerts: Uint32Array;
  vertSlot: Int32Array;
  bindVerts: Float32Array;
  boneOf: Uint32Array;
  weightOf: Float32Array;
  posed: Float32Array;
  /** Rest axis points (one per section ring) and their section bone. */
  axisRef: Float32Array;
  axisBone: Uint32Array;
  axisPosed: Float32Array;
}

function buildLayer(
  surface: SkinShellSurface,
  colliders: readonly ClothCollider[],
  angles: number,
  meridianStep: number,
  liftM: number,
  opacity: number,
): LayerBuild | null {
  void liftM;
  const geometry = surface.geometry;
  const pos = geometry.getAttribute('position');
  const si = geometry.getAttribute('skinIndex');
  const sw = geometry.getAttribute('skinWeight');
  if (!pos || !si || !sw || colliders.length === 0) return null;

  const index = geometry.index;
  const triCount = Math.floor((index ? index.count : pos.count) / 3);
  if (triCount === 0) return null;
  const vertexOf = (t: number, k: number): number => (index ? index.getX(t * 3 + k) : t * 3 + k);

  // REST SECTIONS, packed once — the same numbers the fitter assigned skin with,
  // so a vertex lands on the section the cloth solver knows it by.
  const packed = new Float32Array(colliders.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(colliders, packed);

  // VERTEX → SECTION. Only colliders on the vertex's DOMINANT bone are
  // candidates — that is the fitter's own rule (the shoulder-top flesh belongs
  // to the clavicle, not to the chest it happens to sit near) — and the nearest
  // surface wins when one bone carries two (a deltoid ball and the upper arm
  // share a bone).
  const byBone = new Map<number, number[]>();
  for (let i = 0; i < colliders.length; i++) {
    const list = byBone.get(colliders[i].boneIndex) ?? [];
    list.push(i);
    byBone.set(colliders[i].boneIndex, list);
  }
  const sectionOfVertex = new Int32Array(pos.count).fill(-1);
  for (let v = 0; v < pos.count; v++) {
    let best = 0;
    for (let k = 1; k < 4; k++) if (sw.getComponent(v, k) > sw.getComponent(v, best)) best = k;
    const x = pos.getX(v);
    const y = pos.getY(v);
    const z = pos.getZ(v);
    let pick = -1;
    let pickD = Infinity;
    const cands = byBone.get(si.getComponent(v, best));
    if (cands) {
      for (const i of cands) {
        const d = colliderClearanceOf(packed, i, x, y, z);
        if (d < pickD) {
          pickD = d;
          pick = i;
        }
      }
    }
    if (pick < 0) {
      // A joint the biped vocabulary does not name (M5's five spine joints) has
      // no section on its bone, so take the nearest section there is.
      for (let i = 0; i < colliders.length; i++) {
        const d = colliderClearanceOf(packed, i, x, y, z);
        if (d < pickD) {
          pickD = d;
          pick = i;
        }
      }
    }
    sectionOfVertex[v] = pick;
  }

  // TRIANGLES, bucketed by section and, inside the section, by axial bin.
  const buckets: number[][] = Array.from({ length: colliders.length }, () => []);
  const uOfTri = new Float32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = vertexOf(t, 0);
    const b = vertexOf(t, 1);
    const c = vertexOf(t, 2);
    const sa = sectionOfVertex[a];
    const sb = sectionOfVertex[b];
    const sc = sectionOfVertex[c];
    // majority of the three corners; ties go to the first corner's section
    const section = sa === sb || sa === sc ? sa : sb === sc ? sb : sa;
    if (section < 0) continue;
    buckets[section].push(t);
    const col = colliders[section];
    const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
    const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
    const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    const ax = col.b[0] - col.a[0];
    const ay = col.b[1] - col.a[1];
    const az = col.b[2] - col.a[2];
    const len2 = ax * ax + ay * ay + az * az;
    uOfTri[t] =
      len2 > 1e-12
        ? ((cx - col.a[0]) * ax + (cy - col.a[1]) * ay + (cz - col.a[2]) * az) / len2
        : 0.5;
  }

  // SAMPLES. Rays leave the section's own axis; the farthest hit is the outside
  // of the surface (not the fold behind it, and not a garment's lining).
  interface Hit {
    p: [number, number, number];
    radial: [number, number, number];
    tri: number;
    bary: [number, number, number];
    section: number;
    ring: number;
    angle: number;
    axis: number;
  }
  const hits: Hit[] = [];
  const axisRef: number[] = [];
  const axisBone: number[] = [];
  const axisSlot: number[][] = [];

  for (let s = 0; s < colliders.length; s++) {
    const cands = buckets[s];
    const col = colliders[s];
    const rings = ringsOf(col);
    axisSlot.push(new Array(rings));
    if (cands.length === 0) {
      // still reserve axis slots so the table indexes line up with (section, ring)
      for (let r = 0; r < rings; r++) {
        axisSlot[s][r] = -1;
        axisRef.push(col.a[0], col.a[1], col.a[2]);
        axisBone.push(col.boneIndex);
      }
      continue;
    }
    const ball = isBall(col);
    const axis = ball
      ? ([0, 1, 0] as const)
      : unit3(col.b[0] - col.a[0], col.b[1] - col.a[1], col.b[2] - col.a[2]);
    const len = ball ? 0 : Math.hypot(col.b[0] - col.a[0], col.b[1] - col.a[1], col.b[2] - col.a[2]);
    const [xX, xY, xZ] = col.x;
    const [zX, zY, zZ] = col.z;

    const bins: number[][] = Array.from({ length: U_BINS }, () => []);
    if (!ball) for (const t of cands) bins[Math.max(0, Math.min(U_BINS - 1, Math.floor(uOfTri[t] * U_BINS)))].push(t);

    for (let r = 0; r < rings; r++) {
      const u = rings > 1 ? r / (rings - 1) : 0;
      const originX = col.a[0] + axis[0] * u * len;
      const originY = col.a[1] + axis[1] * u * len;
      const originZ = col.a[2] + axis[2] * u * len;
      const slot = axisRef.length / 3;
      axisRef.push(originX, originY, originZ);
      axisBone.push(col.boneIndex);
      axisSlot[s][r] = slot;

      let test = cands;
      if (!ball) {
        const b0 = Math.max(0, Math.min(U_BINS - 1, Math.floor(u * U_BINS)));
        test = [];
        for (let k = Math.max(0, b0 - U_WINDOW); k <= Math.min(U_BINS - 1, b0 + U_WINDOW); k++) {
          for (const t of bins[k]) test.push(t);
        }
      }
      const phi = ball ? (-BALL_SWEEP + 2 * BALL_SWEEP * u) * (Math.PI / 2) : 0;
      const cosPhi = Math.cos(phi);
      const sinPhi = Math.sin(phi);
      for (let k = 0; k < angles; k++) {
        const theta = (k / angles) * Math.PI * 2;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        const rx0 = xX * ct + zX * st;
        const ry0 = xY * ct + zY * st;
        const rz0 = xZ * ct + zZ * st;
        const rx = ball ? cosPhi * rx0 + sinPhi * axis[0] : rx0;
        const ry = ball ? cosPhi * ry0 + sinPhi * axis[1] : ry0;
        const rz = ball ? cosPhi * rz0 + sinPhi * axis[2] : rz0;
        let bestT = -1;
        let bestTri = -1;
        let bestU = 0;
        let bestV = 0;
        for (const t of test) {
          const a = vertexOf(t, 0);
          const b2 = vertexOf(t, 1);
          const c2 = vertexOf(t, 2);
          const hit = rayTriangle(
            originX, originY, originZ,
            rx, ry, rz,
            pos.getX(a), pos.getY(a), pos.getZ(a),
            pos.getX(b2), pos.getY(b2), pos.getZ(b2),
            pos.getX(c2), pos.getY(c2), pos.getZ(c2),
          );
          if (hit > bestT) {
            bestT = hit;
            bestTri = t;
            bestU = _hit[1];
            bestV = _hit[2];
          }
        }
        if (bestTri < 0) continue; // no surface in that direction: an honest hole
        hits.push({
          p: [originX + rx * bestT, originY + ry * bestT, originZ + rz * bestT],
          radial: unit3(rx, ry, rz),
          tri: bestTri,
          bary: [1 - bestU - bestV, bestU, bestV],
          section: s,
          ring: r,
          angle: k,
          axis: slot,
        });
      }
    }
  }

  // LINE SEGMENTS: rings close on themselves, meridians tie ring to ring.
  const slotOf = new Map<number, number>();
  const slotKey = (s: number, r: number, k: number): number => (s * MAX_RINGS + r) * angles + k;
  for (let i = 0; i < hits.length; i++) slotOf.set(slotKey(hits[i].section, hits[i].ring, hits[i].angle), i);
  const edges: number[] = [];
  for (let s = 0; s < colliders.length; s++) {
    const rings = ringsOf(colliders[s]);
    for (let r = 0; r < rings; r++) {
      for (let k = 0; k < angles; k++) {
        const i = slotOf.get(slotKey(s, r, k));
        if (i === undefined) continue;
        const next = slotOf.get(slotKey(s, r, (k + 1) % angles));
        if (next !== undefined) edges.push(i, next);
        if (r + 1 < rings && k % meridianStep === 0) {
          const up = slotOf.get(slotKey(s, r + 1, k));
          if (up !== undefined) edges.push(i, up);
        }
      }
    }
  }
  if (edges.length === 0) return null;

  // Keep only the samples a line actually uses, and the vertices they ride on.
  const remap = new Int32Array(hits.length).fill(-1);
  const used: number[] = [];
  for (const i of edges) {
    if (remap[i] >= 0) continue;
    remap[i] = used.length;
    used.push(i);
  }
  const vertSlot = new Int32Array(pos.count).fill(-1);
  const refVerts: number[] = [];
  for (const i of used) {
    const t = hits[i].tri;
    for (let k = 0; k < 3; k++) {
      const v = vertexOf(t, k);
      if (vertSlot[v] < 0) {
        vertSlot[v] = refVerts.length;
        refVerts.push(v);
      }
    }
  }

  const n = used.length;
  const bind = new Float32Array(n * 3);
  const radial = new Float32Array(n * 3);
  const tri = new Uint32Array(n * 3);
  const bary = new Float32Array(n * 3);
  const sampleAxis = new Uint32Array(n);
  const ids = new Uint32Array(edges.length);
  for (let e = 0; e < edges.length; e++) ids[e] = remap[edges[e]];
  for (let i = 0; i < n; i++) {
    const h = hits[used[i]];
    bind[i * 3] = h.p[0];
    bind[i * 3 + 1] = h.p[1];
    bind[i * 3 + 2] = h.p[2];
    radial[i * 3] = h.radial[0];
    radial[i * 3 + 1] = h.radial[1];
    radial[i * 3 + 2] = h.radial[2];
    bary[i * 3] = h.bary[0];
    bary[i * 3 + 1] = h.bary[1];
    bary[i * 3 + 2] = h.bary[2];
    sampleAxis[i] = h.axis;
    for (let k = 0; k < 3; k++) tri[i * 3 + k] = vertexOf(h.tri, k);
  }

  const bindVerts = new Float32Array(refVerts.length * 3);
  const boneOf = new Uint32Array(refVerts.length * 4);
  const weightOf = new Float32Array(refVerts.length * 4);
  for (let i = 0; i < refVerts.length; i++) {
    const v = refVerts[i];
    bindVerts[i * 3] = pos.getX(v);
    bindVerts[i * 3 + 1] = pos.getY(v);
    bindVerts[i * 3 + 2] = pos.getZ(v);
    for (let k = 0; k < 4; k++) {
      boneOf[i * 4 + k] = si.getComponent(v, k);
      weightOf[i * 4 + k] = sw.getComponent(v, k);
    }
  }

  const lineGeometry = new BufferGeometry();
  // A plain BufferAttribute, NOT Float32BufferAttribute: the latter copies the
  // array it is handed (`new Float32Array(array)`), so every frame's write would
  // land in a detached buffer and the lattice would draw at the origin — the
  // 2026-11-24 first render, six layers of invisible geometry.
  const positions = new Float32Array(n * 3);
  const positionsAttr = new BufferAttribute(positions, 3);
  positionsAttr.setUsage(DynamicDrawUsage);
  lineGeometry.setAttribute('position', positionsAttr);
  // A plain array: three picks Uint16 or Uint32 from the largest index.
  lineGeometry.setIndex(Array.from(ids));
  lineGeometry.name = `skinShell:${surface.id}`;

  const material = new LineBasicMaterial({
    color: surface.color,
    transparent: true,
    opacity,
    depthTest: true,
    depthWrite: false,
  });

  return {
    geometry: lineGeometry,
    material,
    positions,
    positionsAttr,
    bind,
    radial,
    tri,
    bary,
    sampleAxis,
    refVerts: new Uint32Array(refVerts),
    vertSlot,
    bindVerts,
    boneOf,
    weightOf,
    posed: new Float32Array(refVerts.length * 3),
    axisRef: new Float32Array(axisRef),
    axisBone: new Uint32Array(axisBone),
    axisPosed: new Float32Array(axisRef.length),
    info: {
      id: surface.id,
      label: surface.label,
      color: surface.color,
      sections: buckets.filter((b) => b.length > 0).length,
      samples: n,
      segments: edges.length / 2,
      vertices: refVerts.length,
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Public builder                                                             */
/* ------------------------------------------------------------------------- */

/**
 * Build the exact shell for one or more drawn surfaces. Nothing is posed yet;
 * `update` must be called with the live skeleton before the first frame.
 */
export function createSkinShell(
  surfaces: readonly SkinShellSurface[],
  colliders: readonly ClothCollider[],
  options: SkinShellOptions = {},
): SkinShell {
  const angles = Math.max(4, Math.round(options.angles ?? DEFAULT_ANGLES));
  const meridianStep = Math.max(1, Math.round(options.meridianStep ?? DEFAULT_MERIDIAN_STEP));
  const liftM = options.liftM ?? DEFAULT_LIFT_M;
  const opacity = options.opacity ?? 0.9;

  const group = new Group();
  group.name = 'engine6:skinShell';
  const layers: SkinShellLayerInfo[] = [];
  const builds: LayerBuild[] = [];
  for (const surface of surfaces) {
    const built = buildLayer(surface, colliders, angles, meridianStep, liftM, opacity);
    if (!built) continue;
    const line = new LineSegments(built.geometry, built.material);
    line.name = `skinShell:${surface.id}`;
    line.userData.layerId = surface.id;
    // above the body and the garment it rides on; depth-tested, so the far side
    // of the shell stays behind the surface it belongs to
    line.renderOrder = 1003;
    // posed from skin weights, so a bind-space bounding sphere would cull it
    line.frustumCulled = false;
    line.matrixAutoUpdate = false;
    group.add(line);
    layers.push(built.info);
    builds.push(built);
  }

  const mats = new Map<number, Matrix4>();
  /** One skin matrix per bone per layer, every frame: pooled, because a clone
   * per bone per layer per frame is garbage the collector does not need. */
  const matrixPool: Matrix4[] = [];

  const update = (
    bones: readonly Bone[],
    boneInverses: readonly Matrix4[],
    rootInverse: Matrix4,
  ): void => {
    for (const layer of builds) {
      mats.clear();
      let pooled = 0;
      const skinMatrix = (boneIndex: number): Matrix4 | null => {
        const cached = mats.get(boneIndex);
        if (cached) return cached;
        const bone = bones[boneIndex];
        const inverse = boneInverses[boneIndex];
        if (!bone || !inverse) return null;
        let m = matrixPool[pooled];
        if (!m) {
          m = new Matrix4();
          matrixPool[pooled] = m;
        }
        pooled += 1;
        m.multiplyMatrices(rootInverse, bone.matrixWorld).multiply(inverse);
        mats.set(boneIndex, m);
        return m;
      };

      // 1. Skin every referenced vertex with its OWN four weights — the same
      //    linear blend the GPU applies to that vertex on the body mesh.
      for (let i = 0; i < layer.refVerts.length; i++) {
        const bx = layer.bindVerts[i * 3];
        const by = layer.bindVerts[i * 3 + 1];
        const bz = layer.bindVerts[i * 3 + 2];
        let px = 0;
        let py = 0;
        let pz = 0;
        for (let k = 0; k < 4; k++) {
          const w = layer.weightOf[i * 4 + k];
          if (w === 0) continue;
          const m = skinMatrix(layer.boneOf[i * 4 + k]);
          if (!m) continue;
          const e = m.elements;
          px += w * (e[0] * bx + e[4] * by + e[8] * bz + e[12]);
          py += w * (e[1] * bx + e[5] * by + e[9] * bz + e[13]);
          pz += w * (e[2] * bx + e[6] * by + e[10] * bz + e[14]);
        }
        layer.posed[i * 3] = px;
        layer.posed[i * 3 + 1] = py;
        layer.posed[i * 3 + 2] = pz;
      }

      // 2. The section axis points, on their own bone — the radial origin of the
      //    draw-only lift, so a line is always pushed AWAY from the body.
      for (let a = 0; a < layer.axisBone.length; a++) {
        const x = layer.axisRef[a * 3];
        const y = layer.axisRef[a * 3 + 1];
        const z = layer.axisRef[a * 3 + 2];
        const m = skinMatrix(layer.axisBone[a]);
        if (!m) {
          layer.axisPosed[a * 3] = x;
          layer.axisPosed[a * 3 + 1] = y;
          layer.axisPosed[a * 3 + 2] = z;
          continue;
        }
        const e = m.elements;
        layer.axisPosed[a * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
        layer.axisPosed[a * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        layer.axisPosed[a * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      }

      // 3. Each sample is the barycentric blend of its triangle's posed
      //    vertices: exactly the surface point the skin draws there.
      const out = layer.positions;
      const posed = layer.posed;
      const count = layer.info.samples;
      for (let i = 0; i < count; i++) {
        const s0 = layer.vertSlot[layer.tri[i * 3]];
        const s1 = layer.vertSlot[layer.tri[i * 3 + 1]];
        const s2 = layer.vertSlot[layer.tri[i * 3 + 2]];
        const w0 = layer.bary[i * 3];
        const w1 = layer.bary[i * 3 + 1];
        const w2 = layer.bary[i * 3 + 2];
        let px = 0;
        let py = 0;
        let pz = 0;
        if (s0 >= 0) {
          px += w0 * posed[s0 * 3];
          py += w0 * posed[s0 * 3 + 1];
          pz += w0 * posed[s0 * 3 + 2];
        }
        if (s1 >= 0) {
          px += w1 * posed[s1 * 3];
          py += w1 * posed[s1 * 3 + 1];
          pz += w1 * posed[s1 * 3 + 2];
        }
        if (s2 >= 0) {
          px += w2 * posed[s2 * 3];
          py += w2 * posed[s2 * 3 + 1];
          pz += w2 * posed[s2 * 3 + 2];
        }
        const a = layer.sampleAxis[i] * 3;
        let dx = px - layer.axisPosed[a];
        let dy = py - layer.axisPosed[a + 1];
        let dz = pz - layer.axisPosed[a + 2];
        const len = Math.hypot(dx, dy, dz);
        if (len > 1e-5) {
          dx /= len;
          dy /= len;
          dz /= len;
        } else {
          dx = layer.radial[i * 3];
          dy = layer.radial[i * 3 + 1];
          dz = layer.radial[i * 3 + 2];
        }
        out[i * 3] = px + dx * liftM;
        out[i * 3 + 1] = py + dy * liftM;
        out[i * 3 + 2] = pz + dz * liftM;
      }
      layer.positionsAttr.needsUpdate = true;
    }
  };

  return {
    group,
    layers,
    samples: layers.reduce((sum, l) => sum + l.samples, 0),
    setVisible(visible: boolean): void {
      group.visible = visible;
    },
    update,
    dispose(): void {
      for (const child of group.children) {
        const line = child as LineSegments;
        line.geometry.dispose();
        (line.material as LineBasicMaterial).dispose();
      }
      group.clear();
    },
  };
}
