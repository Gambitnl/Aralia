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
 * Last Sync: 30/11/2026, 01:09:17
 * Dependents: systems/entities3d/character/wildkinCloth.ts, systems/entities3d/character/wildkinMetaHumanAdapter.ts, systems/entities3d/three/assembleEntity.ts, systems/entities3d/three/cloth/clothAtlas.ts, systems/entities3d/three/cloth/clothGarment.ts, systems/entities3d/three/cloth/clothSystem.ts, systems/entities3d/three/cloth/joltClothGarment.ts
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

export type ClothGarmentKind = 'cape' | 'skirt' | 'robe' | 'tabard' | 'hood' | 'sleeve' | 'trouser';

export interface ClothPanel {
  /** Which garment this is (for names, tests and materials). */
  kind: ClothGarmentKind;
  rows: number;
  cols: number;
  /** True for a tube (skirt, robe, sleeve, trouser): the last column joins the first. */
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
  /** Garment layering order (`0` = inner layer such as skirt/robe/tabard/sleeve/trouser,
   * `1` = outer layer such as cape/hood) so multi-layer cloth systems know which
   * panel drapes outside which. */
  layer?: number;
  /** Present on a FRONT-CLASped neckline (`CapeNeckline.frontClasp`): how many
   * rows the top edge takes to travel from the front clasp back to the plane the
   * rest of the sheet hangs on. Those rows are the yoke, and no column is more
   * or less "yoke" than another: the reach eases in from the nape toward the
   * clasps, so the top edge is one continuous U.
   *
   * WHY READERS NEED IT. The builder that seats the cut on the drawn skin
   * (`buildWildkinCape`) lifts those points OVER the shoulder where they are
   * inside it. Backing them off in Z instead is what folds a shoulder cape into
   * a hard vertical crease. */
  yoke?: { rows: number };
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
  /**
   * Grid point spacing as a fraction of character stature `heightM`.
   * Defaults to `0.03` (~5 cm on a human) for lightweight crowd/procedural
   * capes; hero MetaHuman capes pass `0.018` (~29 mm) so curved shoulders,
   * belts, and hems fold smoothly without coarse triangle-chord bridging.
   */
  spacingFactor?: number;
  /**
   * Hem half width as a multiple of the shoulder half width. Default 1.12 is
   * the knight's near-straight fall; a hero cloak cut like the owner's reference
   * passes more (the sheet then hangs wider than the arms instead of between
   * them). */
  hemSpread?: number;
  /** Surplus across-row rest length (`ClothPanel.slack`): 1 is taut, and every
   * step above it is fabric the sheet must fold. */
  slack?: number;
  /** Total arc angle (radians) each row wraps around the body through, growing
   * from 0 at the top row to this at the hem. 0 = a flat sheet. */
  wrapAngle?: number;

}

export interface CapeNeckline {
  /** Top-row half width as a fraction of the shoulder half width. */
  topWidth: number;
  /** How far the middle of the top row dips below the shoulder line, in
   * statures — the sag between the two clasps. */
  dip: number;
  /** Rows over which the sheet widens from the neckline to full width. */
  flareRows: number;
  /**
   * Tie a collar band between the two clasps along `row 0` so the top neckline
   * edge rides the collar instead of flipping over the head during violent spins,
   * while leaving every row below `row 0` (`98%+` of the cloak) hanging free.
   */
  collarBand?: boolean;
  /**
   * Clasps on the FRONT of the clavicles instead of on the upper back (owner
   * review, 2026-11-26, with a reference of a cape brooched on the chest and
   * carried over both shoulders). The top row's outer columns become two
   * SHOULDER YOKES: they leave the nape, ride up over the shoulder crest and
   * come forward down the front of the chest, where the two end points sit as
   * the clasps. The rest of the sheet still hangs from the upper back, so the
   * cape reads as carried over the shoulders rather than sewn across them.
   *
   * Without it the neckline is the old clasped cut (two points on the upper
   * back), which is what the procedural races keep.
   */
  frontClasp?: boolean;

  /** Rows the yoke takes to travel from the front clasp back to the sheet's
   * plane, in whole rows at the default grid (scaled with `spacingFactor`). */
  yokeRows?: number;
  /** How far BELOW the shoulder line the clasp ends drop, in statures. The top
   * edge runs high across the nape and both shoulders and comes down the front
   * of the chest to the brooches, which is how a chest-brooched cloak is cut: the
   * fabric climbs from the clasp over the shoulder, it does not hang from the
   * clasp. */
  claspDrop?: number;
  /** How far the middle of each shoulder sweep rises above the shoulder line, in
   * statures. The top edge has to clear the trapezius it crosses while its ends
   * stay on the shoulder line, so the rise is zero at the nape and at the clasp
   * and peaks half-way. */
  yokeCrest?: number;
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
 *
 * WHY IT SAMPLES THE RING (2026-11-24). The first version was
 * `a.z + (b.z − a.z)·u − hz(u)`, which is only the rear face when the section is
 * CENTRED on the bone. Sections now carry a centre offset (cx, cz) — a chest
 * sits forward of a spine that runs near the back — so the rear face is
 * `cz(u) − hz(u)` in the section's own frame, and for a section whose X/Z axes
 * are not world-aligned the true rear-most point of the superellipse is not on
 * the Z axis at all. Sampling the same 32-point ring the overlay draws gives the
 * real rear-most world Z, so the cut starts where the back actually is.
 */
const REAR_RING_SAMPLES = 32;
/** The extreme Z of a section's ring at height `y`: `dir = -1` is the rear
 * face, `+1` the front. One ring, one rule, so a front-clasped cut starts where
 * the chest actually is and not on a mirrored guess. */
function ringExtremeZ(c: ClothCollider, y: number, dir: 1 | -1): number {
  const span = c.b[1] - c.a[1];
  const u = Math.abs(span) < 1e-6 ? 0 : Math.max(0, Math.min(1, (y - c.a[1]) / span));
  const axisZ = (c.b[2] - c.a[2]) * u;
  const hx = profileAt(c.hx, u);
  const hz = profileAt(c.hz, u);
  const cx = profileAt(c.cx, u);
  const cz = profileAt(c.cz, u);
  const k = 2 / Math.max(2, c.n);
  let best = dir < 0 ? Infinity : -Infinity;
  for (let j = 0; j < REAR_RING_SAMPLES; j++) {
    const t = (j / REAR_RING_SAMPLES) * Math.PI * 2;
    const cs = Math.cos(t);
    const sn = Math.sin(t);
    const px = Math.sign(cs) * Math.abs(cs) ** k * hx + cx;
    const pz = Math.sign(sn) * Math.abs(sn) ** k * hz + cz;
    const z = c.a[2] + axisZ + c.x[2] * px + c.z[2] * pz;
    if (dir < 0 ? z < best : z > best) best = z;
  }
  return best;
}
function rearFaceZ(c: ClothCollider, y: number): number {
  return ringExtremeZ(c, y, -1);
}
function frontFaceZ(c: ClothCollider, y: number): number {
  return ringExtremeZ(c, y, 1);
}

/** The TOP-most point of a section's ring at parameter `u`, world Y. A clavicle
 * section runs sideways, so its ring's vertical extent IS the shoulder's top
 * surface — the height a collar has to sit at to cross that shoulder without
 * diving through the torso. */
function ringTopY(c: ClothCollider, u: number): number {
  const hx = profileAt(c.hx, u);
  const hz = profileAt(c.hz, u);
  const cx = profileAt(c.cx, u);
  const cz = profileAt(c.cz, u);
  const k = 2 / Math.max(2, c.n);
  const ay = c.a[1] + (c.b[1] - c.a[1]) * u;
  let top = -Infinity;
  for (let j = 0; j < REAR_RING_SAMPLES; j++) {
    const t = (j / REAR_RING_SAMPLES) * Math.PI * 2;
    const cs = Math.cos(t);
    const sn = Math.sin(t);
    const px = Math.sign(cs) * Math.abs(cs) ** k * hx + cx;
    const pz = Math.sign(sn) * Math.abs(sn) ** k * hz + cz;
    const y = ay + c.x[1] * px + c.z[1] * pz;
    if (y > top) top = y;
  }
  return top;
}

/** The shoulder's top surface: the highest point of either clavicle section. */
function shoulderTopY(clavL: ClothCollider, clavR: ClothCollider): number {
  let top = -Infinity;
  for (const u of [0, 0.25, 0.5, 0.75, 1]) {
    top = Math.max(top, ringTopY(clavL, u), ringTopY(clavR, u));
  }
  return top;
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
  const clavR = colliderById(colliders, 'clavicleR');
  const pelvis = colliderById(colliders, 'torso.pelvis');
  const thigh = colliderById(colliders, 'legL.thigh');
  const shin = colliderById(colliders, 'legL.shin');

  // shoulder line: clavicle height, out to the deltoid centers. A clasped
  // neckline starts at the TOP OF THE SHOULDER (the deltoid's upper end)
  // instead: the clavicle's inner end is the top of the trapezius, 5 cm above
  // the shoulder, so a neckline set from it stands up beside the neck as a
  // thin fin with the clasp on its tip (browser review, 2026-11-22).
  const shoulderY = Math.max(delL.b[1], delR.b[1]);
  // CLASPED NECKLINE SITS ON THE UPPER BACK, NOT ON THE COLLAR (2026-11-24).
  // It used to start 5 mm ABOVE the shoulder top, on the top of the trapezius.
  // The neck tapers FORWARD steeply from there: measured on male_3817, the
  // tunic's rear surface runs −0.052 m at y 1.350 and only −0.024 m at y 1.356,
  // so a neckline at the shoulder top hangs over the taper with nothing behind
  // it — the two clasps read as 32 mm in mid-air (owner review). Lower is not
  // automatically better: measured on the same figure, a neckline 0.030·h below
  // the shoulder top (y 1.338) found the collider 20 mm proud of the tunic where
  // 0.018·h (y 1.356) found it 10 mm proud, so 0.018·h is the shelf this body
  // actually has. The sewn seam (no neckline) keeps its clavicle line — it is
  // pinned along the whole row, so it cannot hinge off the back.
  // A FRONT-CLASped neckline sits ON THE SHOULDER LINE, not at the nape. Its top
  // edge has to travel round the shoulder from the nape to the front of the
  // clavicle, and a neckline 5 cm lower than the trapezius has to climb the neck
  // to get there — which is exactly how the first attempt grew two spikes beside
  // the head (browser review, 2026-11-26). On the shoulder line the U grazes the
  // flesh it crosses, the same line the sewn cape has always used.
  // JUST BELOW the shoulder's own top surface. Level with it, the collar band
  // stood above the shoulder where the body slopes away and read as two horns
  // (browser review, 2026-11-26); 3 cm down it sits in the tunic's collar and the
  // cloak comes out from under it, which is where a pinned collar band belongs.
  const topY = options.neckline?.frontClasp
    ? shoulderTopY(clavL, clavR) - 0.048 * heightM
    : options.neckline
      ? shoulderY - 0.018 * heightM
      : clavL.a[1] + 0.01 * heightM;
  // round 3 (2026-11-04): 0.88 of the deltoid span, not 1.05. At full span
  // the dwarf's hanging arms sat on the cape edges, caught them every swing
  // and dragged the cloth round to the front. Narrower, the edges stay behind
  // the arm swing; the shoulder wrap below still carries the top over them.
  const halfTop = (Math.abs(delL.a[0] - delR.a[0]) / 2) * 0.88;
  // round 2 (2026-11-04): 1.25 spread the hem like a sack; the target
  // knight's cape falls nearly straight with a slight flare
  const halfHem = halfTop * (options.hemSpread ?? 1.12);
  const hemY =
    options.length === 'hip' ? thigh.a[1] :
    options.length === 'knee' ? thigh.b[1] :
    options.length === 'calf' ? (shin.a[1] + shin.b[1]) / 2 :
    shin.b[1] + 0.02 * heightM;
  const length = topY - hemY;
  if (length <= 0.1 * heightM) throw new Error('garmentPanels: cape hem is above the shoulders');

  // grid: about 3% of stature between points by default (or `spacingFactor`
  // when a hero rig requests finer curvature fidelity), so folds form cleanly
  // (entity-forge fm-003: a coarse grid hangs as a board)
  const spacing = (options.spacingFactor ?? 0.03) * heightM;
  const cols = Math.max(13, Math.round((halfHem * 2) / spacing) + 1);
  const rows = Math.max(13, Math.round(length / spacing) + 1);

  // The back of the chest collider at the shoulder line is where the sheet
  // starts; it then falls straight, and the collider push below moves any point
  // that starts inside the body out behind it. `backZ` is the rear of the chest
  // section at its LOW end, the fallback for heights the chest does not reach
  // (see the per-row depth in the loop).
  //
  // BACK MARGIN (2026-11-24): 0.01·h (16 mm at 1.64 m) was a stand-off, not a
  // clearance. It stacked on top of the old 20 mm sleeve margin and put the top
  // edge ~3.5 cm behind the tunic, which is the air gap the owner saw. 0.003·h
  // (5 mm) is enough for a folded cloak to clear the shell it starts on and
  // still read as lying on the back; the march below then only has to move a
  // point that is genuinely inside.
  const backMargin = 0.003 * heightM;
  const chestBottom = Math.min(chest.a[1], chest.b[1]);
  const backZ = rearFaceZ(chest, chestBottom) - backMargin;
  /**
   * The rear of the torso at any height, section by section: the chest while the
   * chest spans that height, the pelvis below it, and the nearest end above or
   * below the two. This is what makes the rest drape FOLLOW THE BACK (upper
   * back, waist, then the seat) instead of hanging on one plane behind the
   * deepest section. Called once per row at build time; the march below is what
   * turns it into a real clearance, so a section boundary that steps by a few
   * millimetres cannot put cloth inside the body.
   */
  const torsoRearZ = (y: number): number => {
    const chestTop = Math.max(chest.a[1], chest.b[1]);
    if (y <= chestTop && y >= chestBottom) return rearFaceZ(chest, y);
    const pelvisTop = Math.max(pelvis.a[1], pelvis.b[1]);
    if (y <= pelvisTop && y >= Math.min(pelvis.a[1], pelvis.b[1])) return rearFaceZ(pelvis, y);
    return y > pelvisTop ? rearFaceZ(chest, y) : rearFaceZ(pelvis, y);
  };
  const neck = options.neckline;
  const topHalf = neck ? halfTop * neck.topWidth : halfTop;
  // Scale neckline flare/wrap/dip row counts proportionally when `spacingFactor`
  // refines the grid so the physical shoulder flare height (~15 cm) stays invariant.
  const gridRefinement = 0.03 / (options.spacingFactor ?? 0.03);
  const flareRows = neck ? Math.max(1, Math.round(neck.flareRows * gridRefinement)) : 1;
  const wrapRows = 3 * gridRefinement;
  const dipRows = 2 * gridRefinement;
  // THE SHOULDER YOKE (front-clasped neckline). The clasps sit on the FRONT of
  // the clavicles, so the fabric between a clasp and the back sheet has to run
  // over the shoulder. It is the top row's OUTER COLUMNS that do it: each of
  // those columns sweeps forward from the nape plane to the front of the chest
  // over `yokeRowCount` rows, rising over the crest on the way, and rejoins the
  // sheet's plane exactly where the sweep ends (so the rows below continue as
  // ordinary back cloth with no step). The columns inboard of the yoke stay on
  // the nape plane, which is what keeps the neckline smooth instead of pinching
  // the sheet into the vertical crease a narrow back-clasped neckline cut.
  const yokeEnabled = Boolean(neck?.frontClasp);
  const yokeRowCount = yokeEnabled
    ? Math.max(3, Math.round((neck!.yokeRows ?? 4) * gridRefinement))
    : 0;
  const claspDrop = (neck?.claspDrop ?? 0.035) * heightM;
  // Flat-pattern over-shoulder yoke: row 0 traces a U-shaped neck opening from
  // the front left clavicle, around the nape, to the front right clavicle (clear
  // of the neck), and rows 0..yokeRowCount radiate OUTWARD over the tops of the
  // shoulders onto the back sheet so every shoulder quad lies flat (+Y normal)
  // instead of folding vertically on edge into standing fins.
  const frontClaspZ = yokeEnabled
    ? Math.max(frontFaceZ(clavL, topY), frontFaceZ(clavR, topY), frontFaceZ(chest, topY)) + backMargin
    : 0;
  const rearNapeZ = yokeEnabled ? torsoRearZ(topY) - backMargin : 0;
  const shoulderCapY = yokeEnabled ? shoulderTopY(clavL, clavR) - 0.024 * heightM : topY;
  const neckRx = halfTop * 0.62;
  // WRAP-AROUND. Each row is an arc whose ARC LENGTH is the row's cut width,
  // centred on the rear plane, so the edges come forward around the sides instead
  // of the sheet standing out as a flat board behind the figure. The width is
  // then spent on curvature — what a cloak does around a body — instead of on
  // fabric the solver has to fold, and from the front the sheet shows beside the
  // arms. Zero keeps every existing cut flat, which is what the procedural races
  // still ask for.
  const wrapAngle = options.wrapAngle ?? 0;
  const yokeFlags = new Uint8Array(rows * cols);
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
    // Per row: the real rear of the body at THIS height, then the same margin.
    // (The old cut blended down to one plane behind the deepest chest section
    // below the chest, which on a torso with a seat meant the lower rows started
    // several centimetres inside the body and the march shoved them back in one
    // step — a crease at the waist on the Wildkin M5 review.)
    const rowBack = options.followBack ? torsoRearZ(y) - backMargin : backZ;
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
      // A clasped neckline does not wrap its TOP row: that row is the edge
      // between the two clasps, and sweeping it forward lifted the clasps off
      // the back onto the shoulder slope (owner report 2026-11-24: the brooches
      // floated). From `flareRows` down the sheet widens over the shoulders and
      // wraps exactly as a sewn seam does.
      const wrap =
        u * u * 4 * 0.3 * Math.min(half, halfTop) * Math.max(0, 1 - r / wrapRows) * (neck ? flare : 1);
      // the sag between the two clasps: deepest at the middle of the top row
      const dip = neck
        ? neck.dip * heightM * Math.max(0, 1 - r / dipRows) * Math.max(0, 1 - Math.abs(u) * 2)
        : 0;
      const o = (r * cols + c) * 3;
      const v = u * 2;
      const halfTheta = (wrapAngle * t) / 2;
      let px: number;
      let arcZ = 0;
      if (halfTheta > 1e-3) {
        const radius = half / halfTheta;
        px = radius * Math.sin(v * halfTheta);
        arcZ = radius * (1 - Math.cos(v * halfTheta));
      } else {
        px = v * half;
      }
      let py = y - dip;
      let pz = rowBack + wrap + arcZ;
      if (yokeEnabled && r < yokeRowCount) {
        const s = r / yokeRowCount;
        const smoothS = s * s * (3 - 2 * s);
        const absV = Math.abs(v);
        // U-curve around the neck at r = 0: center at nape (rearNapeZ), sides
        // clearing the neck at ±neckRx, ends at front clavicles (frontClaspZ).
        const uCurve = absV * absV * (3 - 2 * absV);
        const px0 = Math.sign(v) * neckRx * Math.sin(absV * Math.PI * 0.5);
        const pz0 = rearNapeZ + (frontClaspZ - rearNapeZ) * uCurve;
        const py0 = shoulderCapY - claspDrop * (absV * absV);
        // Drape smoothly from the front clavicle clasps OVER the shoulder crest
        // onto the back sheet: keep lateral flare tight (0.005*h instead of 0.022*h)
        // so outer edges don't cantilever into vampire-collar fins, and arch
        // smoothly over the shoulder cap height (`shoulderCapY`) in the rest cut
        // itself so edge rest lengths stay taut instead of getting blasted +Y
        // out of the pauldron on frame 1 with excess folding slack.
        const shoulderArch = Math.sin(s * Math.PI) * absV;
        const crestW = Math.sin(Math.min(1, s * 1.35) * Math.PI) * (absV * absV);
        const crestLift = Math.max(0, shoulderCapY + 0.0025 * heightM - (py0 + (py - py0) * smoothS));
        px = px0 + (px - px0) * smoothS + Math.sign(v) * shoulderArch * 0.005 * heightM;
        py = py0 + (py - py0) * smoothS + crestLift * crestW;
        pz = pz0 + (pz - pz0) * smoothS;
        yokeFlags[r * cols + c] = 1;
      }
      rest[o] = px;
      rest[o + 1] = py;
      rest[o + 2] = pz;
    }
  }

  // Push every rest point clear of the colliders the cape touches: march it
  // backward (−Z) until it is outside all of them. A garment that starts
  // inside the body fights its own colliders on the first frame and pops.
  const gearIds = colliders.filter((c) => c.id.startsWith('gear.')).map((c) => c.id);
  const capeColliderIds = gearIds.length > 0 ? [...CAPE_COLLIDERS, ...gearIds] : CAPE_COLLIDERS;
  const used = capeColliderIds.map((id) => colliderById(colliders, id));
  const caps = new Float32Array(used.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(used, caps);
  const step = 0.002 * heightM;
  for (let i = 0; i < rows * cols; i++) {
    // For a front-clasped yoke, rows 0..yokeRowCount-1 drape over the shoulder
    // cap from the front clavicles; marching them backward (-Z) would tear the
    // shoulder cap off the front clasps. Let the live SDF settle them onto the
    // shoulder/pauldron directly.
    if (yokeEnabled && yokeFlags[i]) continue;
    const o = i * 3;
    let guard = 0;
    // Do NOT lift yoke points +Y above the shoulder: lifting rows 1..yokeRows
    // above row 0 baked +6.6 cm of upward slack into the outer shoulders and
    // stood them up as two pointed bat-wing fins (2026-11-26). Let the live SDF
    // contact pass settle the yoke smoothly onto the shoulder/pauldron instead.
    while (colliderClearance(caps, used.length, rest[o], rest[o + 1], rest[o + 2]) < 0.002 * heightM && guard++ < 400) {
      rest[o + 2] -= step;
    }
    if (guard >= 400) throw new Error('garmentPanels: a cape point could not be cleared of the body');
  }

  // SMOOTH THE SHOULDER SEAM. The lift above moves each yoke point by whatever
  // it happened to need, and on a shoulder with a raised tunic collar that is a
  // different number per point: it read as a torn, serrated top edge (browser
  // review, 2026-11-26). Two passes of a light Laplacian along each yoke row
  // leave a seam the solver can fold like cloth; the body contact picks up any
  // millimetre it costs.
  if (yokeEnabled) {
    for (let pass = 0; pass < 8; pass++) {
      for (let r = 0; r < Math.min(yokeRowCount, rows); r++) {
        for (let c = 1; c + 1 < cols; c++) {
          const o = (r * cols + c) * 3 + 1;
          rest[o] = 0.25 * rest[o - 3] + 0.5 * rest[o] + 0.25 * rest[o + 3];
        }
      }
    }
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
    // Both clasps (and optional collar-band tie along row 0) ride the CHEST,
    // not the clavicles: clavicle pins levered the corners 20 cm with every arm
    // swing, whereas chest-mounted collar pins hold the nape collar steady on
    // the back while every row below row 0 swings freely.
    pins.push({ index: 0, bone: 'chest' });
    pins.push({ index: cols - 1, bone: 'chest' });
    if (neck.collarBand) {
      for (let c = 1; c < cols - 1; c++) {
        pins.push({ index: c, bone: 'chest' });
      }
    }
  } else {
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const bone: BipedBoneName = u < 1 / 3 ? leftBone : u > 2 / 3 ? rightBone : 'chest';
      pins.push({ index: c, bone });
    }
  }

  // Scale discrete bend stiffness gently with grid refinement so physical
  // wool flexural rigidity stays resolution-independent when `spacingFactor` changes.
  const bend = Math.min(0.52, 0.2 * Math.sqrt(gridRefinement));
  return {
    kind: 'cape',
    rows,
    cols,
    wrap: false,
    rest,
    pins,
    slack: options.slack ?? 1.08,
    bend,
    colliders: capeColliderIds,
    layer: 1,
    ...(yokeEnabled ? { yoke: { rows: yokeRowCount } } : {}),
  };
}

// ============================================================================
// ADDITIONAL CLOTH GARMENTS (GG-623): SKIRT, ROBE, TABARD, HOOD, SLEEVE, TROUSER
// ============================================================================
// Every garment sizes itself purely from `colliders` + `heightM`, marches all
// rest points outside its active collider set before frame 0, and reuses the
// exact same GPU atlas (`wrap: true` for tubes, `wrap: false` for open sheets)
// and solver pipeline as `capePanel`.

const SKIRT_COLLIDERS = [
  'torso.pelvis',
  'legL.thigh', 'legL.shin',
  'legR.thigh', 'legR.shin',
  'footL', 'footR',
  'armL.fore', 'handL.palm',
  'armR.fore', 'handR.palm',
];

const TABARD_COLLIDERS = [
  'torso.chest', 'torso.pelvis',
  'legL.thigh', 'legL.shin',
  'legR.thigh', 'legR.shin',
];

const HOOD_COLLIDERS = [
  'head', 'neck', 'torso.chest',
  'clavicleL', 'clavicleR', 'deltoidL', 'deltoidR',
];

/** Push point `i` along unit vector `(dx, dy, dz)` until it clears `caps` by `clearance`. */
function marchPointOutward(
  rest: Float32Array,
  i: number,
  dx: number,
  dy: number,
  dz: number,
  caps: Float32Array,
  count: number,
  clearance: number,
  step: number,
  label: string,
): void {
  const o = i * 3;
  let guard = 0;
  while (colliderClearance(caps, count, rest[o], rest[o + 1], rest[o + 2]) < clearance && guard++ < 400) {
    rest[o] += dx * step;
    rest[o + 1] += dy * step;
    rest[o + 2] += dz * step;
  }
  if (guard >= 400) throw new Error(`garmentPanels: a ${label} point could not be cleared of the body`);
}

export interface SkirtOptions {
  length?: 'knee' | 'calf' | 'ankle';
  flare?: number;
  spacingFactor?: number;
  slack?: number;
}

/**
 * Wrapped waist skirt / kilt (`wrap: true`): pinned around `row 0` to `pelvis`,
 * flaring cleanly around both legs and colliding with pelvis, thighs, shins,
 * feet, and swinging hands.
 */
export function skirtPanel(
  colliders: readonly ClothCollider[],
  heightM: number,
  options: SkirtOptions = {},
): ClothPanel {
  const pelvis = colliderById(colliders, 'torso.pelvis');
  const thighL = colliderById(colliders, 'legL.thigh');
  const shinL = colliderById(colliders, 'legL.shin');

  const topY = Math.max(pelvis.a[1], pelvis.b[1]);
  const lengthKind = options.length ?? 'knee';
  const hemY =
    lengthKind === 'knee' ? thighL.b[1] :
    lengthKind === 'calf' ? 0.5 * (shinL.a[1] + shinL.b[1]) :
    shinL.b[1] + 0.025 * heightM;
  const len = topY - hemY;
  if (len <= 0.08 * heightM) throw new Error('garmentPanels: skirt hem is above the waist');

  const cx = 0.5 * (pelvis.a[0] + pelvis.b[0]);
  const cz = 0.5 * (pelvis.a[2] + pelvis.b[2]) + 0.5 * (Math.min(...pelvis.cz) + Math.max(...pelvis.cz));
  const rxTop = Math.max(...pelvis.hx) * 1.06;
  const rzTop = Math.max(...pelvis.hz) * 1.06;
  const flare = options.flare ?? 1.42;

  const spacing = (options.spacingFactor ?? 0.032) * heightM;
  const circ = Math.PI * (rxTop + rzTop) * (0.5 + 0.5 * flare);
  const cols = Math.max(16, Math.round(circ / spacing));
  const rows = Math.max(10, Math.round(len / spacing) + 1);

  const rest = new Float32Array(rows * cols * 3);
  const used = colliders.filter((c) => SKIRT_COLLIDERS.includes(c.id));
  const caps = new Float32Array(used.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(used, caps);
  const step = 0.002 * heightM;
  const clear = 0.003 * heightM;

  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    const y = topY - v * len;
    const rx = rxTop * (1 + (flare - 1) * v);
    const rz = rzTop * (1 + (flare - 1) * v);
    for (let c = 0; c < cols; c++) {
      const theta = (c / cols) * Math.PI * 2;
      const sx = Math.sin(theta);
      const czDir = Math.cos(theta);
      const i = r * cols + c;
      rest[i * 3] = cx + sx * rx;
      rest[i * 3 + 1] = y;
      rest[i * 3 + 2] = cz + czDir * rz;
      marchPointOutward(rest, i, sx, 0, czDir, caps, used.length, clear, step, 'skirt');
    }
  }

  const pins: ClothPin[] = [];
  for (let c = 0; c < cols; c++) pins.push({ index: c, bone: 'pelvis' });

  return {
    kind: 'skirt',
    rows,
    cols,
    wrap: true,
    rest,
    pins,
    slack: options.slack ?? 1.06,
    bend: 0.18,
    colliders: SKIRT_COLLIDERS,
    layer: 0,
  };
}

export interface RobeOptions {
  length?: 'calf' | 'ankle';
  flare?: number;
  spacingFactor?: number;
}

/**
 * Full-length mage/cleric robe (`wrap: true`): ankle-length flared tube pinned
 * at the waist (`pelvis`) with generous fold slack and soft bending.
 */
export function robePanel(
  colliders: readonly ClothCollider[],
  heightM: number,
  options: RobeOptions = {},
): ClothPanel {
  const panel = skirtPanel(colliders, heightM, {
    length: options.length ?? 'ankle',
    flare: options.flare ?? 1.58,
    spacingFactor: options.spacingFactor ?? 0.032,
    slack: 1.12,
  });
  return { ...panel, kind: 'robe', bend: 0.14, layer: 0 };
}

export interface TabardOptions {
  side?: 'front' | 'back';
  length?: 'hip' | 'knee' | 'calf';
  spacingFactor?: number;
}

/**
 * Hanging front or back heraldic tabard panel (`wrap: false`): pinned across
 * the lower chest (`chest`), falling straight down in front of (`+Z`) or behind
 * (`-Z`) the pelvis and thighs.
 */
export function tabardPanel(
  colliders: readonly ClothCollider[],
  heightM: number,
  options: TabardOptions = {},
): ClothPanel {
  const chest = colliderById(colliders, 'torso.chest');
  const thighL = colliderById(colliders, 'legL.thigh');
  const shinL = colliderById(colliders, 'legL.shin');
  const delL = colliderById(colliders, 'deltoidL');
  const delR = colliderById(colliders, 'deltoidR');

  const side = options.side ?? 'front';
  const dirZ = side === 'front' ? 1 : -1;
  const topY = chest.a[1] + 0.55 * (chest.b[1] - chest.a[1]);
  const lengthKind = options.length ?? 'knee';
  const hemY =
    lengthKind === 'hip' ? thighL.a[1] :
    lengthKind === 'knee' ? thighL.b[1] :
    0.5 * (shinL.a[1] + shinL.b[1]);
  const len = topY - hemY;
  if (len <= 0.1 * heightM) throw new Error('garmentPanels: tabard hem is above the chest');

  const shoulderHalf = Math.abs(delL.a[0] - delR.a[0]) * 0.5;
  const halfTop = shoulderHalf * 0.52;
  const halfHem = shoulderHalf * 0.64;

  const spacing = (options.spacingFactor ?? 0.03) * heightM;
  const cols = Math.max(9, Math.round((halfHem * 2) / spacing) + 1);
  const rows = Math.max(12, Math.round(len / spacing) + 1);

  const used = colliders.filter((c) => TABARD_COLLIDERS.includes(c.id));
  const caps = new Float32Array(used.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(used, caps);
  const rest = new Float32Array(rows * cols * 3);
  const baseZ = (side === 'front' ? frontFaceZ(chest, topY) : rearFaceZ(chest, topY)) + dirZ * 0.005 * heightM;
  const step = 0.002 * heightM;
  const clear = 0.003 * heightM;

  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    const y = topY - v * len;
    const hw = halfTop + (halfHem - halfTop) * v;
    for (let c = 0; c < cols; c++) {
      const u = (c / (cols - 1)) * 2 - 1;
      const i = r * cols + c;
      rest[i * 3] = u * hw;
      rest[i * 3 + 1] = y;
      rest[i * 3 + 2] = baseZ;
      marchPointOutward(rest, i, 0, 0, dirZ, caps, used.length, clear, step, 'tabard');
    }
  }

  const pins: ClothPin[] = [];
  for (let c = 0; c < cols; c++) pins.push({ index: c, bone: 'chest' });

  return {
    kind: 'tabard',
    rows,
    cols,
    wrap: false,
    rest,
    pins,
    slack: 1.04,
    bend: 0.22,
    colliders: TABARD_COLLIDERS,
    layer: 0,
  };
}

export interface HoodOptions {
  spacingFactor?: number;
}

/**
 * Draped cloth hood (`wrap: false`): frames the face along `row 0`, arches over
 * the crown of the head, and drapes backward over the nape and shoulders.
 */
export function hoodPanel(
  colliders: readonly ClothCollider[],
  heightM: number,
  options: HoodOptions = {},
): ClothPanel {
  const head = colliderById(colliders, 'head');
  const neck = colliderById(colliders, 'neck');
  const chest = colliderById(colliders, 'torso.chest');

  const hCx = 0.5 * (head.a[0] + head.b[0]);
  const hCy = 0.5 * (head.a[1] + head.b[1]);
  const hCz = 0.5 * (head.a[2] + head.b[2]);
  const rx = Math.max(...head.hx) * 1.15;
  const ry = Math.max(rx, Math.max(...head.hz) * 1.12);
  const rz = Math.max(...head.hz) * 1.18;
  const cowlDrop = Math.max(0.08 * heightM, hCy - neck.a[1] + 0.04 * heightM);

  const spacing = (options.spacingFactor ?? 0.025) * heightM;
  const cols = Math.max(13, Math.round((Math.PI * 1.4 * rx) / spacing) + 1);
  const rows = Math.max(10, Math.round((rz * 2 + cowlDrop) / spacing) + 1);

  const used = colliders.filter((c) => HOOD_COLLIDERS.includes(c.id));
  const caps = new Float32Array(used.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(used, caps);
  const rest = new Float32Array(rows * cols * 3);
  const step = 0.002 * heightM;
  const clear = 0.003 * heightM;

  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1); // 0 = front face rim -> 1 = rear shoulder cowl
    for (let c = 0; c < cols; c++) {
      const u = (c / (cols - 1)) * 2 - 1; // -1 (left cheek) .. 0 (crown) .. +1 (right cheek)
      const archAngle = u * Math.PI * 0.68;
      const sx = Math.sin(archAngle);
      const sy = Math.cos(archAngle);
      const x = hCx + sx * rx * (1 + 0.12 * v);
      const y = hCy + sy * ry * (1 - 0.55 * v) - v * cowlDrop * 0.65;
      const z = hCz + rz * (0.45 - 1.55 * v) - Math.abs(u) * 0.015 * heightM;
      const i = r * cols + c;
      rest[i * 3] = x;
      rest[i * 3 + 1] = y;
      rest[i * 3 + 2] = z;

      // Radial outward push direction away from head/neck spine
      const dx = x - hCx;
      const dy = Math.max(0, y - (chest.b[1] - 0.05 * heightM));
      const dz = z - hCz;
      const dLen = Math.hypot(dx, dy, dz) || 1;
      marchPointOutward(rest, i, dx / dLen, dy / dLen, dz / dLen, caps, used.length, clear, step, 'hood');
    }
  }

  // Pin face-framing rim: middle 60% follows `head`, outer collar corners follow `chest`
  const pins: ClothPin[] = [];
  for (let c = 0; c < cols; c++) {
    const u = c / (cols - 1);
    const bone: BipedBoneName = u > 0.2 && u < 0.8 ? 'head' : 'chest';
    pins.push({ index: c, bone });
  }

  return {
    kind: 'hood',
    rows,
    cols,
    wrap: false,
    rest,
    pins,
    slack: 1.05,
    bend: 0.24,
    colliders: HOOD_COLLIDERS,
    layer: 1,
  };
}

export interface LimbTubeOptions {
  side: 'L' | 'R';
  flare?: number;
  spacingFactor?: number;
}

/**
 * Loose wrapped cloth sleeve (`wrap: true`) for left or right arm: pinned around
 * the upper arm (`upperArmL`/`upperArmR`), flaring gently into a cuff at the wrist.
 */
export function sleevePanel(
  colliders: readonly ClothCollider[],
  heightM: number,
  options: LimbTubeOptions,
): ClothPanel {
  const s = options.side;
  const upper = colliderById(colliders, `arm${s}.upper`);
  const fore = colliderById(colliders, `arm${s}.fore`);
  const sleeveColliders = [`deltoid${s}`, `arm${s}.upper`, `arm${s}.fore`, `hand${s}.palm`, 'torso.chest', 'torso.pelvis'];
  const used = colliders.filter((c) => sleeveColliders.includes(c.id));
  const caps = new Float32Array(used.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(used, caps);

  const ax = upper.a[0], ay = upper.a[1], az = upper.a[2];
  const bx = fore.b[0], by = fore.b[1], bz = fore.b[2];
  const len = Math.hypot(bx - ax, by - ay, bz - az);
  const rTop = Math.max(Math.max(...upper.hx), Math.max(...upper.hz)) * 1.15;
  const flare = options.flare ?? 1.45;
  const spacing = (options.spacingFactor ?? 0.028) * heightM;
  const cols = Math.max(12, Math.round((2 * Math.PI * rTop * 1.2) / spacing));
  const rows = Math.max(10, Math.round(len / spacing) + 1);

  const rest = new Float32Array(rows * cols * 3);
  const step = 0.002 * heightM;
  const clear = 0.0025 * heightM;
  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    const px = ax + (bx - ax) * v;
    const py = ay + (by - ay) * v;
    const pz = az + (bz - az) * v;
    const rad = rTop * (1 + (flare - 1) * v);
    for (let c = 0; c < cols; c++) {
      const theta = (c / cols) * Math.PI * 2;
      const sx = Math.sin(theta);
      const cz = Math.cos(theta);
      const i = r * cols + c;
      rest[i * 3] = px + sx * rad;
      rest[i * 3 + 1] = py;
      rest[i * 3 + 2] = pz + cz * rad;
      marchPointOutward(rest, i, sx, 0, cz, caps, used.length, clear, step, 'sleeve');
    }
  }

  const pinBone: BipedBoneName = s === 'L' ? 'upperArmL' : 'upperArmR';
  const pins: ClothPin[] = [];
  for (let c = 0; c < cols; c++) pins.push({ index: c, bone: pinBone });

  return {
    kind: 'sleeve',
    rows,
    cols,
    wrap: true,
    rest,
    pins,
    slack: 1.06,
    bend: 0.18,
    colliders: sleeveColliders,
    layer: 0,
  };
}

/**
 * Loose wrapped cloth trouser leg (`wrap: true`) for left or right leg: pinned
 * around the upper thigh (`thighL`/`thighR`), draping down to the ankle.
 */
export function trouserPanel(
  colliders: readonly ClothCollider[],
  heightM: number,
  options: LimbTubeOptions,
): ClothPanel {
  const s = options.side;
  const thigh = colliderById(colliders, `leg${s}.thigh`);
  const shin = colliderById(colliders, `leg${s}.shin`);
  const legColliders = ['torso.pelvis', `leg${s}.thigh`, `leg${s}.shin`, `foot${s}`];
  const used = colliders.filter((c) => legColliders.includes(c.id));
  const caps = new Float32Array(used.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(used, caps);

  const ax = thigh.a[0], ay = thigh.a[1], az = thigh.a[2];
  const bx = shin.b[0], by = shin.b[1] + 0.025 * heightM, bz = shin.b[2];
  const len = Math.hypot(bx - ax, by - ay, bz - az);
  const rTop = Math.max(Math.max(...thigh.hx), Math.max(...thigh.hz)) * 1.12;
  const flare = options.flare ?? 1.22;
  const spacing = (options.spacingFactor ?? 0.03) * heightM;
  const cols = Math.max(12, Math.round((2 * Math.PI * rTop * 1.1) / spacing));
  const rows = Math.max(12, Math.round(len / spacing) + 1);

  const rest = new Float32Array(rows * cols * 3);
  const step = 0.002 * heightM;
  const clear = 0.0025 * heightM;
  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1);
    const px = ax + (bx - ax) * v;
    const py = ay + (by - ay) * v;
    const pz = az + (bz - az) * v;
    const rad = rTop * (1 + (flare - 1) * v);
    for (let c = 0; c < cols; c++) {
      const theta = (c / cols) * Math.PI * 2;
      const sx = Math.sin(theta);
      const cz = Math.cos(theta);
      const i = r * cols + c;
      rest[i * 3] = px + sx * rad;
      rest[i * 3 + 1] = py;
      rest[i * 3 + 2] = pz + cz * rad;
      marchPointOutward(rest, i, sx, 0, cz, caps, used.length, clear, step, 'trouser');
    }
  }

  const pinBone: BipedBoneName = s === 'L' ? 'thighL' : 'thighR';
  const pins: ClothPin[] = [];
  for (let c = 0; c < cols; c++) pins.push({ index: c, bone: pinBone });

  return {
    kind: 'trouser',
    rows,
    cols,
    wrap: true,
    rest,
    pins,
    slack: 1.05,
    bend: 0.2,
    colliders: legColliders,
    layer: 0,
  };
}
