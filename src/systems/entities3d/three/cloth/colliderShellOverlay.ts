/**
 * @file colliderShellOverlay.ts — draws the cloth collider shell as a grid on
 * top of the body it protects.
 *
 * WHY THIS EXISTS (2026-11-24). `bipedClothColliders` fits a shell — rounded
 * box sections, one per flesh piece — to the drawn skin and hands it to the
 * cloth solver, and cloth clearance is measured against THAT set. Nothing drew
 * it. Engine #6's "collision capsules" overlay draws `contract.colliders`, the
 * anatomical contract's capsules, which are not the shapes cloth hits and do
 * not exist at all on a foreign rig like the Wildkin M5 GLB. So a hole in the
 * fitted shell (2026-11-24: M5's anonymous spine joints handed their skin to no
 * collider and 124 mm of back stood outside the shell) could only be seen as a
 * number in a check's output, never as a look.
 *
 * WHAT IS DRAWN. For each collider: a ring at every profile knot, two cap rings
 * at each end (the section shrinks to the cap radius over `hy`, exactly the
 * `along / hy` term the solver evaluates), and eight meridians tying the rings
 * together. The ring is the same superellipse the solver tests —
 * `|x/hx|^n + |z/hz|^n = 1` — so the grid IS the collision surface, not a
 * round approximation of it. The exponent matters: on a torso section `n = 4`
 * is a rounded box, and a cylinder drawn in its place would misreport the
 * shell by several centimetres at the diagonals.
 *
 * THE RING IS OFFSET, NOT CENTRED ON THE BONE (2026-11-24). Each knot carries a
 * centre `(cx, cz)` in the section's own frame (bodyColliders.ts FIT), because a
 * chest section sits forward over a chest whose spine runs near the back. The
 * ring is drawn around that centre — `c.a + axis·axial + X·(cx + px) +
 * Z·(cz + pz)` — so this overlay shows the exact slab the solver pushes cloth
 * out of. Drawn centred on the bone it would show a shell mirrored behind the
 * spine, which is the bug this picture exists to make visible.
 *
 * POSED BY THE SOLVER'S OWN MATRIX. Each section rides one bone
 * (`ClothCollider.boneIndex`). `update` composes
 * `rootInverse × bone.matrixWorld × boneInverse` for that section's lines, the
 * same transform `poseClothColliders` applies to the collider endpoints, so the
 * picture cannot drift from the shell the solver uses.
 *
 * DRAWN OVER THE MODEL. Two passes share one geometry per section: the near
 * half is depth-tested and drawn at full opacity, so it reads as a surface
 * sitting just outside the skin, and the far half is drawn with `depthTest` off
 * at low opacity, so the shell still reads as a closed volume where the body
 * would hide it. `renderOrder` sits above the body and wardrobe either way.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 26/11/2026, 00:46:27
 * Dependents: systems/entities3d/character/wildkinMetaHumanAdapter.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  type Bone,
  type Matrix4,
} from 'three';
import type { ClothCollider } from './bodyColliders';
import { extractSdfBrickContourSegments, type ClothSdfColliderSet } from './sdfColliders';

/** Points around one section ring. A multiple of 4 so the X and Z section
 * axes (where the rounded-box flats meet) always land on a vertex. */
const RING_SEGMENTS = 16;
/** Meridian lines drawn from ring to ring: every other ring vertex. Sixteen
 * meridians turned a 1.6 m figure into a solid green mass at studio zoom; the
 * rings already carry the section shape, so the long lines only need to tie
 * them together. Even steps keep the four flats (0/90/180/270°) drawn. */
const MERIDIAN_STEP = 2;
/** Cap rings, as fractions of the cap radius measured out from the end. The
 * tip itself is a single point, drawn separately. */
const CAP_FRACTIONS = [0.5, 0.85] as const;

export interface ColliderShellOverlayOptions {
  /** Line color. Defaults to the collider green the studio already uses. */
  color?: number;
  /** Line opacity, 0-1. */
  opacity?: number;
  /** Group name. */
  name?: string;
}

export interface ColliderShellOverlay {
  readonly group: Group;
  /** Colliders drawn (one line object each). */
  readonly sections: number;
  setVisible(visible: boolean): void;
  /**
   * Re-pose every section from the current skeleton. `rootInverse` is the
   * inverse of the entity root's world matrix, so the lines land in the root's
   * space like every other collider consumer expects.
   */
  update(bones: readonly Bone[], boneInverses: readonly Matrix4[], rootInverse: Matrix4): void;
  dispose(): void;
}

/** Unit A→B axis of a section; balls (A = B) get world up, which only decides
 * which end is "front" for their two symmetric caps. */
function axisOf(c: ClothCollider): [number, number, number] {
  const dx = c.b[0] - c.a[0];
  const dy = c.b[1] - c.a[1];
  const dz = c.b[2] - c.a[2];
  const len = Math.hypot(dx, dy, dz);
  return len > 1e-9 ? [dx / len, dy / len, dz / len] : [0, 1, 0];
}

/** One ring of the section, in bind space. `scale` shrinks it for the caps;
 * `cx`/`cz` are that knot's centre offset across the bone (bodyColliders.ts). */
function ring(
  c: ClothCollider,
  axis: readonly [number, number, number],
  hx: number,
  hz: number,
  axial: number,
  scale: number,
  cx: number,
  cz: number,
): Float64Array {
  const out = new Float64Array(RING_SEGMENTS * 3);
  // superellipse: x = hx·sgn(cos)·|cos|^(2/n), z = hz·sgn(sin)·|sin|^(2/n),
  // drawn around the knot's own centre rather than around the bone
  const k = 2 / Math.max(2, c.n);
  for (let j = 0; j < RING_SEGMENTS; j++) {
    const t = (j / RING_SEGMENTS) * Math.PI * 2;
    const cs = Math.cos(t);
    const sn = Math.sin(t);
    const qx = Math.sign(cs) * Math.abs(cs) ** k * hx * scale + cx;
    const qz = Math.sign(sn) * Math.abs(sn) ** k * hz * scale + cz;
    out[j * 3] = c.a[0] + axis[0] * axial + c.x[0] * qx + c.z[0] * qz;
    out[j * 3 + 1] = c.a[1] + axis[1] * axial + c.x[1] * qx + c.z[1] * qz;
    out[j * 3 + 2] = c.a[2] + axis[2] * axial + c.x[2] * qx + c.z[2] * qz;
  }
  return out;
}

/** How much a cap section has shrunk `t · hy` past the end (1 at the end,
 * 0 at the tip). The same `(1 - t^n)^(1/n)` the solver's end-cap term implies. */
function capScale(t: number, n: number): number {
  return Math.max(0, 1 - t ** Math.max(2, n)) ** (1 / Math.max(2, n));
}

/** Line-segment vertex list for one collider, in bind space. */
function buildColliderGrid(c: ClothCollider): Float32Array {
  const axis = axisOf(c);
  const len = Math.hypot(c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]);
  const knots = Math.min(c.hx.length, c.hz.length);
  const n = Math.max(2, c.n);
  const hyA = Math.min(c.hx[0], c.hz[0]);
  const hyB = Math.min(c.hx[knots - 1], c.hz[knots - 1]);

  const rings: Float64Array[] = [];
  // front cap, outermost ring first so the meridian chain runs tip → body
  for (const t of CAP_FRACTIONS) {
    rings.push(ring(c, axis, c.hx[0], c.hz[0], -t * hyA, capScale(t, n), c.cx[0], c.cz[0]));
  }
  for (let k = 0; k < knots; k++) {
    rings.push(ring(c, axis, c.hx[k], c.hz[k], (k / (knots - 1)) * len, 1, c.cx[k], c.cz[k]));
  }
  for (const t of CAP_FRACTIONS) {
    rings.push(
      ring(c, axis, c.hx[knots - 1], c.hz[knots - 1], len + t * hyB, capScale(t, n), c.cx[knots - 1], c.cz[knots - 1]),
    );
  }

  const verts: number[] = [];
  const push = (p: Float64Array, i: number, q: Float64Array, j: number): void => {
    verts.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2], q[j * 3], q[j * 3 + 1], q[j * 3 + 2]);
  };
  for (let r = 0; r < rings.length; r++) {
    const a = rings[r];
    for (let j = 0; j < RING_SEGMENTS; j++) push(a, j, a, (j + 1) % RING_SEGMENTS); // the ring
    if (r + 1 < rings.length) {
      const b = rings[r + 1];
      for (let j = 0; j < RING_SEGMENTS; j += MERIDIAN_STEP) push(a, j, b, j); // meridians
    }
  }
  // the two tips, each a fan to the outermost cap ring
  // The cap tips ride the end knot's centre too, so a one-sided section's cap
  // does not snap back onto the bone.
  const tipA = new Float64Array([
    c.a[0] + c.x[0] * c.cx[0] + c.z[0] * c.cz[0] - axis[0] * hyA,
    c.a[1] + c.x[1] * c.cx[0] + c.z[1] * c.cz[0] - axis[1] * hyA,
    c.a[2] + c.x[2] * c.cx[0] + c.z[2] * c.cz[0] - axis[2] * hyA,
  ]);
  const tipB = new Float64Array([
    c.b[0] + c.x[0] * c.cx[knots - 1] + c.z[0] * c.cz[knots - 1] + axis[0] * hyB,
    c.b[1] + c.x[1] * c.cx[knots - 1] + c.z[1] * c.cz[knots - 1] + axis[1] * hyB,
    c.b[2] + c.x[2] * c.cx[knots - 1] + c.z[2] * c.cz[knots - 1] + axis[2] * hyB,
  ]);
  const first = rings[0];
  const last = rings[rings.length - 1];
  for (let j = 0; j < RING_SEGMENTS; j += MERIDIAN_STEP) {
    verts.push(first[j * 3], first[j * 3 + 1], first[j * 3 + 2], tipA[0], tipA[1], tipA[2]);
    verts.push(last[j * 3], last[j * 3 + 1], last[j * 3 + 2], tipB[0], tipB[1], tipB[2]);
  }
  return new Float32Array(verts);
}

/**
 * Build the shell overlay for one collider set. Nothing is posed yet; call
 * `update` with the live skeleton before the first frame.
 */
export function createColliderShellOverlay(
  colliders: readonly ClothCollider[],
  options: ColliderShellOverlayOptions = {},
): ColliderShellOverlay {
  const group = new Group();
  group.name = options.name ?? 'engine6:colliderShell';
  // TWO PASSES. The near half of the shell is depth-tested, so it reads as a
  // surface sitting just outside the skin; the far half is drawn without depth
  // test at low opacity, so the shell still reads as a closed volume (and the
  // toggle stays honest if the body ever pokes outside it). One material each,
  // shared by every section; the geometry is created once and drawn twice.
  const color = options.color ?? 0x22c55e;
  const frontMat = new LineBasicMaterial({
    color,
    transparent: true,
    opacity: options.opacity ?? 0.95,
    depthTest: true,
    depthWrite: false,
  });
  const ghostMat = new LineBasicMaterial({
    color,
    transparent: true,
    opacity: 0.22,
    depthTest: false,
    depthWrite: false,
  });
  for (const c of colliders) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(buildColliderGrid(c), 3));
    for (const [pass, mat, order] of [
      ['back', ghostMat, 1001],
      ['front', frontMat, 1002],
    ] as const) {
      const line = new LineSegments(geometry, mat);
      line.name = `colliderShell:${pass}:${c.id}`;
      line.userData.colliderId = c.id;
      line.userData.boneIndex = c.boneIndex;
      line.renderOrder = order;
      // posed from bone matrices, so a bind-space bounding sphere would cull it
      line.frustumCulled = false;
      line.matrixAutoUpdate = false;
      group.add(line);
    }
  }

  return {
    group,
    sections: colliders.length,
    setVisible(visible: boolean): void {
      group.visible = visible;
    },
    update(bones, boneInverses, rootInverse): void {
      for (const child of group.children) {
        const line = child as LineSegments;
        const bi = line.userData.boneIndex as number;
        const bone = bones[bi];
        const inverse = boneInverses[bi];
        if (!bone || !inverse) {
          line.visible = false;
          continue;
        }
        line.visible = true;
        line.matrix.copy(rootInverse).multiply(bone.matrixWorld).multiply(inverse);
        line.matrixWorldNeedsUpdate = true;
      }
    },
    dispose(): void {
      for (const child of group.children) (child as LineSegments).geometry.dispose();
      frontMat.dispose();
      ghostMat.dispose();
      group.clear();
    },
  };
}

/**
 * Build the green collision shell overlay directly from a Tier-0 baked 3D SDF
 * collider set (`ClothSdfColliderSet`).
 *
 * Unlike `createColliderShellOverlay` (which draws the Tier-1 superellipse boxes),
 * this contours the actual `d = margin` signed-distance isosurface of each bone's
 * 32x32x32 voxel brick via marching squares (`extractSdfBrickContourSegments`) and
 * poses each brick by `rootInverse * bone.matrixWorld * brick.bakeBoneInverse` —
 * the exact same rigid transform the GPU `sampler3D` cloth contact shader uses.
 */
export function createSdfColliderShellOverlay(
  sdf: ClothSdfColliderSet,
  options: ColliderShellOverlayOptions = {},
): ColliderShellOverlay {
  const group = new Group();
  group.name = options.name ?? 'engine6:colliderShell:sdf';
  const color = options.color ?? 0x22c55e;
  const frontMat = new LineBasicMaterial({
    color,
    transparent: true,
    opacity: options.opacity ?? 0.92,
    depthTest: true,
    depthWrite: false,
  });
  const ghostMat = new LineBasicMaterial({
    color,
    transparent: true,
    opacity: 0.2,
    depthTest: false,
    depthWrite: false,
  });

  let drawnSections = 0;
  for (const brick of sdf.bricks) {
    const segs = extractSdfBrickContourSegments(brick);
    if (segs.length === 0) continue;
    drawnSections++;
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(segs, 3));
    for (const [pass, mat, order] of [
      ['back', ghostMat, 1001],
      ['front', frontMat, 1002],
    ] as const) {
      const line = new LineSegments(geometry, mat);
      line.name = `colliderShellSdf:${pass}:${brick.id}`;
      line.userData.colliderId = brick.id;
      line.userData.boneIndex = brick.boneIndex;
      line.userData.bakeBoneInverse = brick.bakeBoneInverse;
      line.renderOrder = order;
      line.frustumCulled = false;
      line.matrixAutoUpdate = false;
      group.add(line);
    }
  }

  return {
    group,
    sections: drawnSections,
    setVisible(visible: boolean): void {
      group.visible = visible;
    },
    update(bones, _boneInverses, rootInverse): void {
      for (const child of group.children) {
        const line = child as LineSegments;
        const bi = line.userData.boneIndex as number;
        const bakeInv = line.userData.bakeBoneInverse as Matrix4 | undefined;
        const bone = bones[bi];
        if (!bone || !bakeInv) {
          line.visible = false;
          continue;
        }
        line.visible = true;
        line.matrix.copy(rootInverse).multiply(bone.matrixWorld).multiply(bakeInv);
        line.matrixWorldNeedsUpdate = true;
      }
    },
    dispose(): void {
      const disposed = new Set<BufferGeometry>();
      for (const child of group.children) {
        const g = (child as LineSegments).geometry;
        if (!disposed.has(g)) {
          g.dispose();
          disposed.add(g);
        }
      }
      frontMat.dispose();
      ghostMat.dispose();
      group.clear();
    },
  };
}
