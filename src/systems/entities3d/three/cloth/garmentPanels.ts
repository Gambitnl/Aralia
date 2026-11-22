/**
 * @file garmentPanels.ts — the cut of each simulated garment: a particle grid
 * at rest, which rows pin to which bones, and how soft the cloth is.
 *
 * Character cloth+armor campaign, slice 1b (2026-11-04). A panel is the data
 * a cloth solver needs and nothing else. The solver itself (GPU particle
 * cloth, Remy's pick on sheet 71CWggvG q3) reads this; whichever GPU path q10
 * settles takes the same panel, so this file does not wait on that answer.
 *
 * The method follows entity-forge src/anim/cloth.ts clothPanels (a grid,
 * open for a cape, closed into a tube for a skirt; pinned rows follow a bone;
 * surplus width so the sheet must fold), reimplemented against our skeleton
 * and our measured body colliders. One rule is new here: every rest point is
 * pushed clear of the body colliders before the first frame, so a garment
 * never starts inside the body it hangs on. Cape first: Remy's q4 order, and
 * it shows the physics fastest.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 22/11/2026, 17:53:28
 * Dependents: systems/entities3d/character/wildkinCloth.ts, systems/entities3d/character/wildkinMetaHumanAdapter.ts, systems/entities3d/three/assembleEntity.ts, systems/entities3d/three/cloth/clothAtlas.ts, systems/entities3d/three/cloth/clothGarment.ts, systems/entities3d/three/cloth/clothSystem.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BipedBoneName } from '../skeletonBuilder';
import { CLOTH_COLLIDER_STRIDE, colliderClearance, packRestColliders, type ClothCollider } from './bodyColliders';

export interface ClothPin {
  /** Grid index (row * cols + col) of the pinned point. */
  index: number;
  bone: BipedBoneName;
}

export interface ClothPanel {
  /** Which garment this is (for names, tests and materials). */
  kind: 'cape';
  rows: number;
  cols: number;
  /** True for a tube (skirt, robe): the last column joins the first. */
  wrap: boolean;
  /** Rest positions, entity-local meters, rows * cols * 3 floats, row-major
   * from the top row. */
  rest: Float32Array;
  /** Points held to a bone frame every step. */
  pins: ClothPin[];
  /** Across-the-row rest lengths are this much longer than the rest shape,
   * so the sheet has more cloth than it can lie flat on and folds (entity-
   * forge fm-003, fm-010). 1 = taut. The top two rows stay taut. */
  slack: number;
  /** Bend stiffness 0..1; low folds, high stays flat. */
  bend: number;
  /** Ids of the body colliders this panel collides with. */
  colliders: string[];
}

export type CapeLength = 'hip' | 'knee' | 'calf' | 'ankle';

export interface CapeOptions {
  length: CapeLength;
  /**
   * A clasped neckline instead of the straight shoulder seam. Omitted (the
   * procedural cape's default) the top row runs the full shoulder span and
   * every point on it is pinned — a cape sewn on, which reads as a board.
   * Given, the top row narrows to `topWidth` of that span, dips between the
   * clasps, and only its two END points are pinned on that row, so the edge
   * between them hangs free and gathers (Wildkin M5 slice 2, 2026-11-22).
   */
  neckline?: CapeNeckline;
  /**
   * Cut each row at the back of its OWN height instead of on one plane at the
   * deepest chest section. A clasped neckline with no pins along its edge has
   * nothing holding it to the shoulder line, so a flat cut leaves its top
   * edge standing off the back (Wildkin M5, 2026-11-22). The sewn seam (the
   * default) holds its whole top row on the body and keeps the flat cut — a
   * per-row cut pulled its outer edge into the swinging deltoid instead
   * (clothClearance.mjs human/paladin, 2026-11-22).
   */
  followBack?: boolean;
}

export interface CapeNeckline {
  /** Top-row half width as a fraction of the shoulder half width. */
  topWidth: number;
  /** How far the middle of the top row dips below the shoulder line, in
   * statures — the sag between the two clasps. */
  dip: number;
  /** Rows over which the sheet widens from the neckline to full width. */
  flareRows: number;
}

/** Collider set a cape touches: the back, shoulders, arms (they swing into
 * it) and the legs below the hem line it can reach. The head stays out — a
 * cape hangs from the shoulders, and a hood is its own panel. */
const CAPE_COLLIDERS = [
  'torso.pelvis', 'torso.chest', 'neck', 'clavicleL', 'clavicleR', 'deltoidL', 'deltoidR',
  'armL.upper', 'armL.fore', 'handL.palm', 'armR.upper', 'armR.fore', 'handR.palm',
  'legL.thigh', 'legL.shin', 'legR.thigh', 'legR.shin',
];

function colliderById(colliders: readonly ClothCollider[], id: string): ClothCollider {
  const c = colliders.find((k) => k.id === id);
  if (!c) throw new Error(`garmentPanels: body collider "${id}" is missing`);
  return c;
}

/** Half-depth of a section profile at parameter u (0 = A, 1 = B), meters. */
function profileAt(profile: readonly number[], u: number): number {
  const last = profile.length - 1;
  const t = Math.max(0, Math.min(1, u)) * last;
  const k = Math.min(last - 1, Math.floor(t));
  return profile[k] + (profile[k + 1] - profile[k]) * (t - k);
}

/**
 * Rear face (−Z; the figure faces +Z) of a segment collider at height `y`, in
 * the collider's own rest space. A height outside the segment takes the
 * nearest end's depth.
 */
function rearFaceZ(c: ClothCollider, y: number): number {
  const span = c.b[1] - c.a[1];
  const u = Math.abs(span) < 1e-6 ? 0 : Math.max(0, Math.min(1, (y - c.a[1]) / span));
  return c.a[2] + (c.b[2] - c.a[2]) * u - profileAt(c.hz, u) * Math.abs(c.z[2]);
}

/**
 * The cape: an open sheet pinned along the shoulder line, behind the neck,
 * hanging down the back. Sized from the body colliders, so it fits any race
 * without per-race numbers: the top row spans the two deltoids, the sheet
 * flares to 1.25 times that at the hem, and the hem height comes from the
 * leg colliders (hip = top of the thigh, knee = thigh end, calf = mid shin,
 * ankle = shin end).
 */
export function capePanel(colliders: readonly ClothCollider[], heightM: number, options: CapeOptions): ClothPanel {
  const chest = colliderById(colliders, 'torso.chest');
  const delL = colliderById(colliders, 'deltoidL');
  const delR = colliderById(colliders, 'deltoidR');
  const clavL = colliderById(colliders, 'clavicleL');
  const thigh = colliderById(colliders, 'legL.thigh');
  const shin = colliderById(colliders, 'legL.shin');

  // shoulder line: clavicle height, out to the deltoid centers. A clasped
  // neckline starts at the TOP OF THE SHOULDER (the deltoid's upper end)
  // instead: the clavicle's inner end is the top of the trapezius, 5 cm above
  // the shoulder, so a neckline set from it stands up beside the neck as a
  // thin fin with the clasp on its tip (browser review, 2026-11-22).
  const shoulderY = Math.max(delL.b[1], delR.b[1]);
  const topY = options.neckline ? shoulderY + 0.005 * heightM : clavL.a[1] + 0.01 * heightM;
  // round 3 (2026-11-04): 0.88 of the deltoid span, not 1.05. At full span
  // the dwarf's hanging arms sat on the cape edges, caught them every swing
  // and dragged the cloth round to the front. Narrower, the edges stay behind
  // the arm swing; the shoulder wrap below still carries the top over them.
  const halfTop = (Math.abs(delL.a[0] - delR.a[0]) / 2) * 0.88;
  // round 2 (2026-11-04): 1.25 spread the hem like a sack; the target
  // knight's cape falls nearly straight with a slight flare
  const halfHem = halfTop * 1.12;
  const hemY =
    options.length === 'hip' ? thigh.a[1] :
    options.length === 'knee' ? thigh.b[1] :
    options.length === 'calf' ? (shin.a[1] + shin.b[1]) / 2 :
    shin.b[1] + 0.02 * heightM;
  const length = topY - hemY;
  if (length <= 0.1 * heightM) throw new Error('garmentPanels: cape hem is above the shoulders');

  // grid: about 3% of stature between points, so a fold has room to form
  // (entity-forge fm-003: a coarse grid hangs as a board)
  const spacing = 0.03 * heightM;
  const cols = Math.max(13, Math.round((halfHem * 2) / spacing) + 1);
  const rows = Math.max(13, Math.round(length / spacing) + 1);

  // the back of the chest collider at the shoulder line is where the sheet
  // starts; it then falls straight, and the collider push below moves any
  // point that starts inside the body out behind it. `backZ` is the rear of
  // the DEEPEST chest section, the fallback for heights the chest does not
  // reach (see the per-row depth in the loop).
  const backMargin = 0.01 * heightM;
  const backZ = chest.a[2] - Math.max(...chest.hz) - backMargin;
  const chestBottom = Math.min(chest.a[1], chest.b[1]);
  const neck = options.neckline;
  const topHalf = neck ? halfTop * neck.topWidth : halfTop;
  const flareRows = neck ? Math.max(1, Math.round(neck.flareRows)) : 1;
  const rest = new Float32Array(rows * cols * 3);
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    // DEPTH PER ROW, not one plane. On a torso whose back is not a wall the
    // flat cut starts every row at the deepest section's depth: on the
    // Wildkin M5 GLB that put the top edge 10 cm behind the shoulder blades
    // and left the clasps hanging in the air behind the collar, so the cape
    // read as unattached (browser review, 2026-11-22). A row inside the
    // chest's span now starts just behind the back at its own height; below
    // the chest the cut keeps `backZ` and joins it over an eighth of a
    // stature, which keeps the join a slope rather than a crease.
    const y = topY - t * length;
    const blend = Math.max(0, Math.min(1, (chestBottom - y) / (0.125 * heightM)));
    const rowBack = options.followBack
      ? (rearFaceZ(chest, y) - backMargin) * (1 - blend) + backZ * blend
      : backZ;
    // a clasped neckline starts narrow and reaches the full shoulder span
    // `flareRows` down, then keeps flaring toward the hem as before
    const flare = neck ? Math.min(1, r / flareRows) : 1;
    const base = neck ? topHalf + (halfTop - topHalf) * flare : halfTop;
    const half = base + (halfHem - halfTop) * t;
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1) - 0.5;
      // the top rows wrap forward around the shoulders (an arc, deepest at
      // the sides, fading over three rows) so the cape sits ON the shoulders
      // and shows past them from the front. The first render (2026-11-04)
      // had a 0.06 H wrap on row 0 only, and the cape hid behind the
      // pauldrons in every front view.
      // (round 3: the wrap scales with the cape width, not stature — 0.1 H
      // folded a broad dwarf's cape forward over the shoulders)
      // scale with the ROW's own half width, not the full shoulder span: on a
      // clasped neckline the top rows are a third as wide, and the shoulder
      // scale swept their corners 6 cm forward past the neck, where they stood
      // up beside it as a fin with the clasp on the tip (browser review,
      // 2026-11-22). On the sewn seam row 0 is full span, so nothing changes.
      const wrap = u * u * 4 * 0.3 * Math.min(half, halfTop) * Math.max(0, 1 - r / 3);
      // the sag between the two clasps: deepest at the middle of the top row
      const dip = neck
        ? neck.dip * heightM * Math.max(0, 1 - r / 2) * Math.max(0, 1 - Math.abs(u) * 2)
        : 0;
      const o = (r * cols + c) * 3;
      rest[o] = u * 2 * half;
      rest[o + 1] = y - dip;
      rest[o + 2] = rowBack + wrap;
    }
  }

  // Push every rest point clear of the colliders the cape touches: march it
  // backward (−Z) until it is outside all of them. A garment that starts
  // inside the body fights its own colliders on the first frame and pops.
  const used = CAPE_COLLIDERS.map((id) => colliderById(colliders, id));
  const caps = new Float32Array(used.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(used, caps);
  const step = 0.002 * heightM;
  for (let i = 0; i < rows * cols; i++) {
    const o = i * 3;
    let guard = 0;
    while (colliderClearance(caps, used.length, rest[o], rest[o + 1], rest[o + 2]) < 0.002 * heightM && guard++ < 400) {
      rest[o + 2] -= step;
    }
    if (guard >= 400) throw new Error('garmentPanels: a cape point could not be cleared of the body');
  }

  // pins. A clasped neckline holds the sheet at its two top corners and
  // nowhere else, which is what lets the edge between them sag into folds and
  // the rest of the sheet hang free. A sewn seam (no neckline) pins the whole
  // top row: the middle third follows the chest, the outer thirds their
  // clavicle, so a raised arm lifts that side of the cape.
  const pins: ClothPin[] = [];
  // grid x runs −half → +half from col 0; the LEFT clavicle sits at −x
  // (deltoidL.a[0] < 0, measured), so col 0 is the left side
  const leftBone: BipedBoneName = delL.a[0] > 0 ? 'clavicleR' : 'clavicleL';
  const rightBone: BipedBoneName = leftBone === 'clavicleL' ? 'clavicleR' : 'clavicleL';
  if (neck) {
    // both clasps ride the CHEST, not the clavicles. The neckline's corners
    // sit ~20 cm behind the collar (the sheet starts behind the back), so a
    // clavicle pin turns the arm swing into a 20 cm sweep of the corner: the
    // walk lifted it to y 1.44 beside the neck, over a shoulder top of 1.365,
    // as a thin fin with the clasp on its tip (browser review, 2026-11-22).
    // The chest barely moves there, so the neckline stays at the collar and
    // the sheet below it still hangs free of everything.
    pins.push({ index: 0, bone: 'chest' });
    pins.push({ index: cols - 1, bone: 'chest' });
  } else {
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const bone: BipedBoneName = u < 1 / 3 ? leftBone : u > 2 / 3 ? rightBone : 'chest';
      pins.push({ index: c, bone });
    }
  }

  // round 2 (2026-11-04): slack 1.2 + bend 0.03 (the entity-forge values for a
  // realistic body) crumpled into paper-bag wrinkles. The target lineup has
  // a few broad soft folds, so the surplus drops and the bend stiffens.
  return { kind: 'cape', rows, cols, wrap: false, rest, pins, slack: 1.08, bend: 0.2, colliders: CAPE_COLLIDERS };
}
