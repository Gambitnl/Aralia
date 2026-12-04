/**
 * @file bodyColliders.ts — the collision shapes worn cloth hangs over.
 *
 * Character cloth+armor campaign, slice 1a (2026-11-04, question sheet
 * 71CWggvG). Remy picked GPU particle cloth, but every cloth method on that
 * sheet needs the same input: shapes that follow the bones, so a cape, robe
 * or skirt rests ON the body and never cuts through it. This file is that
 * input, and only that. It runs no simulation.
 *
 * SHAPE. One collider per flesh piece of the skinned biped's rest pose
 * (skeletonBuilder.bipedRestPose): torso, neck, arm and leg links, palms,
 * feet, the head and deltoid balls, plus one segment per clavicle. Digits,
 * the thenar wedge and the trapezius wedge are left out on purpose: they are
 * small, and every collider costs one test per cloth point.
 *
 * Each collider is a segment with a ROUNDED-BOX section, not a round one:
 * half-width hx (lateral) and half-depth hz (front to back), joined by a
 * fourth-power norm. A round section fitted to the chest WIDTH would stand
 * off the chest DEPTH, and a cape would float a hand-width off the back.
 * This is the entity-forge method (src/anim/cloth.ts BodyCapsules),
 * reimplemented here. Each of hx and hz follows a PROFILE of PROFILE_KNOTS
 * values spaced evenly from end A to end B: one straight taper cannot follow
 * a body that is widest in the middle (pectorals, calves), and overshoots at
 * the ends. Four knots were tried first; one wide spot then widened a third
 * of the chest, and cloth stood off the waist. Eight knots hold it.
 *
 * THE SECTION IS NOT CENTRED ON THE BONE (2026-11-24). hx and hz are
 * half-extents around a per-knot CENTRE OFFSET (cx, cz) in the section's own
 * X/Z frame, not half-widths around the bone chord. On a rig whose spine sits
 * toward the BACK of the torso while the chest, tunic and belt buckle protrude
 * far in FRONT — the Wildkin M5 MetaHuman, and any hunched or non-human frame
 * — a symmetric fit mirrors the front protrusion behind the spine. Measured on
 * M5: the chest stood ~16 cm forward of the spine axis, so the fitted chest
 * reached ~16 cm behind it too, and the cape and its clasps hung 5-8 cm in
 * empty air behind a back only ~9-10 cm deep. The fit now steers each knot's
 * interval [lo, hi] on both axes, so the rear face follows the real back and
 * the front face follows the real chest. The bone chord stays INSIDE every
 * section (a one-sided patch would otherwise fit a paper-thin slab cloth can
 * tunnel through), which is what the seed radius guarantees.
 *
 * MEASURED, NOT GUESSED. The rest-pose radii are the driver's bones, not the
 * drawn skin: the smooth loft bulges past them at the pectorals, forearms,
 * calves and feet (measured 2026-11-04: up to 36 mm outside on a half-orc).
 * So each profile is fitted to the bind-pose skin vertices its collider
 * owns, then the cloth margin is added on top. The fit rules below each
 * record the measurement that forced them.
 *
 * POSE. Live endpoints and section axes come from the same matrix skinning
 * uses (bone.matrixWorld × boneInverse), so a collider cannot drift from the
 * skin it stands for. The packed layout is CLOTH_COLLIDER_STRIDE = 64 floats
 * (16 vec4s, with PROFILE_KNOTS = 12) per collider, so a GPU solver can upload
 * it as-is:
 *   [ax ay az 0] [bx by bz 0] [Xx Xy Xz 0] [Zx Zy Zz 0]
 *   [hx0 .. hx11] [hz0 .. hz11] [cx0 .. cx11] [cz0 .. cz11]
 * X and Z are the unit lateral and depth axes; the axis A→B is perpendicular
 * to both. Knot k sits at u = k / (PROFILE_KNOTS − 1) along A→B. hx/hz are half-extents around
 * the knot's own centre offset (cx, cz) in that same X/Z frame, so one packed
 * blob carries both the shape and where the shape sits across the bone.
 *
 * Margins are cloth thickness, in units of stature, added on top of the fitted
 * surface. The torso margin is wider than the limb margin: belts, hems and
 * pouches sit on the torso (entity-forge fm-076), and a wide limb margin would
 * close the gap between the legs (fm-013). 2026-11-25: both sit at cloth
 * thickness + triangle-chord sag (6.6 mm / 4.1 mm at 1.64 m) rather than the
 * old 20 mm / 10 mm stand-off that held every cape a finger-width off the body.
 *
 * WHERE THIS IS READ. The GPU contact pass (clothShaders.ts pushOut) and the
 * CPU clearance rule here (`colliderClearanceOf`) evaluate the SAME asymmetric
 * superellipse from this layout, and the studio's green shell overlay
 * (colliderShellOverlay.ts) draws it, so the picture and the physics agree.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 30/11/2026, 01:09:17
 * Dependents: systems/entities3d/character/wildkinCloth.ts, systems/entities3d/character/wildkinMetaHumanAdapter.ts, systems/entities3d/three/assembleEntity.ts, systems/entities3d/three/cloth/clothGarment.ts, systems/entities3d/three/cloth/clothShaders.ts, systems/entities3d/three/cloth/clothSystem.ts, systems/entities3d/three/cloth/colliderShellOverlay.ts, systems/entities3d/three/cloth/garmentPanels.ts, systems/entities3d/three/cloth/joltClothGarment.ts, systems/entities3d/three/cloth/skinShell.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { Matrix4, Vector3, type Bone, type BufferGeometry } from 'three';
import { heightM, type Frame } from '../../types';
import { BIPED_BONE_PARENT, bipedSkullRadiusM, type BipedBoneName, type BipedRestPose } from '../skeletonBuilder';

/**
 * Section profile knots per axis, evenly spaced from A (u = 0) to B (u = 1).
 *
 * WHY 16 AND NOT 8 (2026-11-24). A knot holds the interval of every skin vertex
 * within ONE KNOT SPACING, and the spacing is the CHORD divided by the knot
 * count — not a fixed distance. A section whose ends were stretched to cover
 * its joint flesh is long: on the Wildkin M5 the chest's chord is 0.72 m, so
 * with eight knots each band was ±10 cm and the back of the HEAD set the depth
 * of the collar knot. The drawn shell then stood 33-87 mm behind the drawn
 * upper back (ring z −0.142 at y 1.323 against a body back of −0.056), which is
 * the air the neckline and its clasps hung in. Sixteen knots halved every band
 * (±5 cm on that same chest) and cut the collar's stand-off from ~50 mm to
 * ~25 mm; on the upper back the surface itself slopes forward ~3 cm over 5 cm
 * of height, so ±5 cm still blurs the blade into the neck. Thirty-two knots
 * (±2.4 cm) is what brings the collar section onto the back it is meant to
 * follow; SIXTY-FOUR was measured too and tightens the mean float further
 * (7-14 mm), but it breaks the fit's one hard symmetry promise — a 10 cm push on
 * the chest front moved the rear face 127 mm, against 3 mm allowed — because
 * growth at one knot shifts the interpolated centre of its neighbours. Capping
 * the chord instead was tried first and lost joint coverage on all four races
 * (worst 19 mm outside), because the stretch is load-bearing.
 */
/**
 * Section profile knots per axis, evenly spaced from A (u = 0) to B (u = 1).
 *
 * WHY 16 (2026-11-25). Eight knots over a stretched 0.6 m torso chord spanned
 * ~8.5 cm per band, blurring the shoulder blades into the collar taper; thirty-
 * two knots made each pelvis band ~7 mm tall so individual mesh rings popped
 * out as sharp horizontal steps (the "bustle shelf" at the belt line) and
 * tripled collider upload size. Sixteen knots (~3.5 cm per torso band, 20 RGBA
 * texels per collider) follow shoulder-blade, lumbar, and seat curves smoothly
 * while keeping the GPU collider texture compact for multi-NPC scenes.
 */
export const PROFILE_KNOTS = 12;
/** Floats per packed collider (see the file header for the layout): four fixed
 * vec4s, then four profiles of PROFILE_KNOTS floats. 64 at 12 knots. */
export const CLOTH_COLLIDER_STRIDE = 16 + 4 * PROFILE_KNOTS;
/** RGBA texels per packed collider: the stride above, as the solver's texture
 * sees it. Kept next to the stride so the width of the collider texture can
 * never drift from the layout (`COLLIDERS_PER_ROW` texels of 16). */
export const CLOTH_COLLIDER_TEXELS = CLOTH_COLLIDER_STRIDE / 4;

/** Flesh pieces that cloth collides with. Ids are the driver's own emission
 * ids (BipedDriver.buildBody), the same ids the rest pose carries. */
const SEGMENT_IDS: ReadonlySet<string> = new Set([
  'torso.pelvis',
  'torso.chest',
  'neck',
  'armL.upper',
  'armL.fore',
  'handL.palm',
  'armR.upper',
  'armR.fore',
  'handR.palm',
  'legL.thigh',
  'legL.shin',
  'footL',
  'legR.thigh',
  'legR.shin',
  'footR',
]);
const BALL_IDS: ReadonlySet<string> = new Set(['head', 'deltoidL', 'deltoidR']);
const TORSO_IDS: ReadonlySet<string> = new Set(['torso.pelvis', 'torso.chest', 'neck', 'head', 'clavicleL', 'clavicleR']);

type V3 = readonly [number, number, number];
type Profile = number[];

export interface ClothCollider {
  /** The rest-pose emission id this collider stands for ('clavicleL/R' for
   * the two synthetic shoulder-top segments). */
  readonly id: string;
  readonly bone: BipedBoneName;
  readonly boneIndex: number;
  /** Rest (bind) endpoints, entity-local meters. A = B for a ball. */
  readonly a: V3;
  readonly b: V3;
  /** Rest unit section axes: X lateral, Z depth, both perpendicular to A→B. */
  readonly x: V3;
  readonly z: V3;
  /** Half-width and half-depth profiles, A to B, fitted + margin, meters.
   * Each is a HALF-EXTENT around the matching centre offset below, not around
   * the bone chord: a section straddles its slab of body, and the slab is not
   * centred on the bone (see the file header). */
  readonly hx: readonly number[];
  readonly hz: readonly number[];
  /** Per-knot centre offset of the section, meters, in this collider's own X
   * and Z frame (the same frame hx/hz and the packed X/Z axes use). A spine
   * near the back of the torso gives the chest a POSITIVE cz, so the section
   * reaches forward over the chest and stops at the real back instead of
   * mirroring the chest behind the spine. Zero when the piece is centred. */
  readonly cx: readonly number[];
  readonly cz: readonly number[];
  /** Section exponent: 2 = ellipse, 4 = rounded box. The fit picks, per
   * piece, the one that floats least over the skin it covers (2026-11-04:
   * a fixed 4 bulged 4-8 cm off a round chest at the diagonals, and the
   * half-orc's cape hung 6-7 cm off the back). */
  readonly n: number;
  /** The cloth margin folded into hx/hz, meters: the drawn skin sits this
   * far inside the collider surface. */
  readonly margin: number;
}

export interface ClothColliderMargins {
  /** Added to torso, neck, clavicle and head sections, meters. */
  torso: number;
  /** Added to every limb, hand and foot section, meters. */
  limb: number;
}

/**
 * Default cloth thickness for a figure of stature `heightM`.
 *
 * 2026-11-24: these used to be 0.012·h (19.7 mm at 1.64 m) and 0.006·h
 * (9.8 mm). That was not cloth thickness, it was a stand-off wide enough to
 * hide the old symmetric fit's error: the cape rested on the SHELL, a finger's
 * width above the tunic, and read as held up by invisible strings. The first
 * correction went to 0.002·h (3.3 mm) and 0.0015·h (2.5 mm), which is a sheet's
 * own thickness and nothing else.
 *
 * THAT WAS TOO TIGHT FOR A COARSE GRID (2026-11-24, live verification). The
 * cape is a 24 × 13 sheet, so its triangles are ~5 cm on a side and a triangle
 * spans a curved belt/back as a CHORD: the mid-triangle sits millimetres inside
 * the curve even when all three of its points are on the surface. At 3.3 mm the
 * chord sag poked two dark tunic triangles through the lower cape on idle and
 * one cape point 3.4 mm into the upper arm during the walk. The margin now
 * covers a folded garment (≈ a half-thickness) PLUS the sag of one triangle over
 * the body's curvature at the smallest radius the sheet crosses: 0.004·h is
 * 6.6 mm at 1.64 m, which is still a sheet resting on a tunic rather than the
 * 20 mm stand-off that read as invisible strings.
 * Torso > limb because belts, hems and pouches stack on the torso (and the belt
 * is the tightest curve the cape crosses), while a limb section is nearly a
 * cylinder — its chord sag over a 5 cm edge is a fraction of a millimetre.
 */
export function defaultClothMargins(heightM: number): ClothColliderMargins {
  return { torso: 0.004 * heightM, limb: 0.0025 * heightM };
}

interface Draft {
  id: string;
  bone: BipedBoneName;
  boneIndex: number;
  a: Vector3;
  b: Vector3;
  y: Vector3;
  len: number;
  x: Vector3;
  z: Vector3;
  hx: Profile;
  hz: Profile;
  /** Per-knot centre of the section in the draft's X/Z frame (see ClothCollider). */
  cx: Profile;
  cz: Profile;
  n: number;
  /** Seed radius the fit starts from on every axis, and the guaranteed interior
   * half-thickness around the bone chord (0.3 × the driver's own radius). A
   * section narrower than this would let cloth tunnel through it. */
  readonly seed: number;
  /** Rest (driver) radius at A and B — used only to ASSIGN skin to pieces. */
  rr0: number;
  rr1: number;
}

/** The exponents the fit may choose from. */
const SECTION_EXPONENTS = [2, 3, 4] as const;

const WORLD_X = new Vector3(1, 0, 0);
const WORLD_Y = new Vector3(0, 1, 0);
const WORLD_Z = new Vector3(0, 0, 1);

/** Section frame for a segment axis: X = world X made perpendicular to the
 * axis (world Z when the axis runs along X), Z completes a right-handed set. */
function sectionFrame(axis: Vector3, outX: Vector3, outZ: Vector3): void {
  const ref = Math.abs(axis.dot(WORLD_X)) > 0.9 ? WORLD_Z : WORLD_X;
  outX.copy(ref).addScaledVector(axis, -ref.dot(axis)).normalize();
  outZ.crossVectors(outX, axis).normalize();
}

/** Profile value at u in [0, 1] (piecewise linear between the knots). */
function profileAt(p: Readonly<Profile>, u: number): number {
  const t = u * (PROFILE_KNOTS - 1);
  const k = Math.min(PROFILE_KNOTS - 2, Math.floor(t));
  const f = t - k;
  return p[k] + (p[k + 1] - p[k]) * f;
}

/** The same, reading the knots straight out of a packed buffer. */
function packedProfileAt(caps: Float32Array, o: number, u: number): number {
  const t = u * (PROFILE_KNOTS - 1);
  const k = Math.min(PROFILE_KNOTS - 2, Math.floor(t));
  const f = t - k;
  return caps[o + k] + (caps[o + k + 1] - caps[o + k]) * f;
}

/** Local coordinates of a point against a draft: s = meters along A→B
 * (unclamped), u = s / len clamped to [0, 1], the lateral and depth offsets
 * (X and Z are perpendicular to the axis, so they need no axis point), and
 * the distance past an end cap. A ball (len 0) keeps its axial offset in
 * `along` — the first version dropped it, so balls ignored height. */
function local(d: Draft, px: number, py: number, pz: number): { s: number; u: number; ox: number; oz: number; along: number } {
  const rx = px - d.a.x, ry = py - d.a.y, rz = pz - d.a.z;
  const s = rx * d.y.x + ry * d.y.y + rz * d.y.z;
  const sc = s < 0 ? 0 : s > d.len ? d.len : s;
  return {
    s,
    u: d.len > 1e-9 ? sc / d.len : 0,
    ox: rx * d.x.x + ry * d.x.y + rz * d.x.z,
    oz: rx * d.z.x + ry * d.z.y + rz * d.z.z,
    along: s - sc,
  };
}

/** Section norm with the draft's exponent: < 1 inside, 1 on the surface. The
 * lateral/depth offsets are measured from the section's OWN centre line
 * (cx, cz), not from the bone chord — that is what makes the section able to
 * sit forward over a chest while its rear face stays on the back. */
function sectionNorm(d: Draft, l: ReturnType<typeof local>): number {
  const hx = profileAt(d.hx, l.u);
  const hz = profileAt(d.hz, l.u);
  const hy = Math.min(hx, hz);
  const ox = l.ox - profileAt(d.cx, l.u);
  const oz = l.oz - profileAt(d.cz, l.u);
  const tx = Math.abs(ox / hx), tz = Math.abs(oz / hz), ty = Math.abs(l.along / hy);
  return Math.pow(tx, d.n) + Math.pow(tz, d.n) + Math.pow(ty, d.n);
}

/**
 * The collider set for one biped: rest pose + the bind-pose skin it must
 * cover. `skin` is the SkinnedMesh geometry the figure actually draws (the
 * smooth loft on game surfaces), with skinIndex/skinWeight in the skeleton's
 * bone order. Throws if the rest pose lacks a piece this file expects — a
 * renamed emission id must fail loudly, never silently drop a collider.
 *
 * `cover` declares joints this skeleton has that the biped vocabulary does not
 * name (see the ANONYMOUS JOINTS block below). Omitted, every joint already
 * has a name and behaviour is unchanged.
 */
export function bipedClothColliders(
  frame: Frame,
  restPose: BipedRestPose,
  boneIndex: ReadonlyMap<BipedBoneName, number>,
  skin: BufferGeometry,
  margins: ClothColliderMargins,
  cover?: ReadonlyMap<number, BipedBoneName>,
  /**
   * First vertex index that belongs to a WORN piece, when `skin` is the merged
   * body + outfit geometry (the Wildkin path). Vertices from here on may only be
   * owned by the section on their own dominant bone, never by a neighbour's.
   *
   * WHY (2026-12-04, GG-688's second lever). The neighbour rule exists for BODY
   * flesh: shoulder-top skin is dominated by the clavicle and has to belong to the
   * clavicle section, and so on. A tunic skirt is not flesh: it is one wide cone
   * whose vertices are dominated by the thigh, and letting them fall to the shin
   * (a child of the thigh) inflated the shin section to hz 0.113 m — a 23 cm-deep
   * calf — so every stride swept a 23 cm wall through the cape's hang. A worn
   * piece still widens the section it belongs to; it just cannot widen a section
   * on the other side of a joint.
   *
   * The body skin keeps the whole neighbour rule, so joint coverage is unchanged;
   * `wildkinColliderCoverage` is the assertion that it is.
   */
  wornFromVertex?: number,
): ClothCollider[] {
  const indexOf = (bone: BipedBoneName): number => {
    const i = boneIndex.get(bone);
    if (i === undefined) throw new Error(`bodyColliders: bone "${bone}" is not in the skeleton`);
    return i;
  };
  const drafts: Draft[] = [];
  const seen = new Set<string>();
  const push = (id: string, bone: BipedBoneName, a: Vector3, b: Vector3, seed: number, rr0: number, rr1: number): Draft => {
    const y = b.clone().sub(a);
    const len = y.length();
    if (len > 1e-9) y.divideScalar(len);
    else y.copy(WORLD_Y);
    const x = new Vector3(), z = new Vector3();
    sectionFrame(y, x, z);
    const d: Draft = {
      id, bone, boneIndex: indexOf(bone), a, b, y, len, x, z,
      hx: new Array(PROFILE_KNOTS).fill(seed),
      hz: new Array(PROFILE_KNOTS).fill(seed),
      // centred to begin with; the fit moves these to the slab of body the
      // section owns (a chest sitting forward of the spine gets cz > 0)
      cx: new Array(PROFILE_KNOTS).fill(0),
      cz: new Array(PROFILE_KNOTS).fill(0),
      n: 4,
      seed,
      rr0,
      rr1,
    };
    drafts.push(d);
    return d;
  };
  for (const s of restPose.segments) {
    if (!SEGMENT_IDS.has(s.id)) continue;
    seen.add(s.id);
    // seeds start small: the fit below GROWS each section to the skin it
    // owns, so a seed larger than the skin would leave cloth floating
    push(s.id, s.bone, new Vector3(...s.a), new Vector3(...s.b), Math.min(s.r0, s.r1) * 0.3, s.r0, s.r1);
  }
  // The CLAVICLES carry the shoulder-top flesh from the neck base out to the
  // shoulder, but the rest pose has no flesh piece for them (the deltoid
  // ball skins to them and sits at the far end). A deltoid sphere alone had
  // to grow to 24 cm to reach the neck base. Each clavicle gets its own
  // segment, chest top → shoulder joint, on the clavicle bone.
  const chestSeg = restPose.segments.find((g) => g.id === 'torso.chest');
  for (const [name, arm] of [['clavicleL', 'armL.upper'], ['clavicleR', 'armR.upper']] as const) {
    const up = restPose.segments.find((g) => g.id === arm);
    if (!chestSeg || !up) throw new Error(`bodyColliders: no torso.chest or ${arm} piece for the ${name} collider`);
    const r = up.r0 * 0.8;
    push(name, name, new Vector3(...chestSeg.b), new Vector3(...up.a), r * 0.3, r, r);
  }
  const headDrafts = new Set<Draft>();
  for (const k of restPose.balls) {
    if (!BALL_IDS.has(k.id)) continue;
    seen.add(k.id);
    const c = new Vector3(...k.center);
    if (k.id !== 'head') {
      push(k.id, k.bone, c, c.clone(), k.r * 0.3, k.r, k.r);
      continue;
    }
    // The HEAD is the sculpted head (headForms.buildHumanoidHead), which is
    // not part of the body skin, so it cannot be fitted from skin vertices.
    // It is sized from the drawn skull instead: crown 0.88 R above the skull
    // center, chin 0.59 R below, half-width 0.74 R, face about 0.8 R forward
    // (headForms / skeletonBuilder.bipedSkullRadiusM, round 7).
    const R = bipedSkullRadiusM(frame);
    const d = push('head', k.bone, c.clone().add(new Vector3(0, -0.22 * R, 0.04 * R)), c.clone().add(new Vector3(0, 0.36 * R, 0.04 * R)), 0, R, R);
    d.hx.fill(0.76 * R);
    d.hz.fill(0.82 * R);
    headDrafts.add(d);
  }
  for (const id of [...SEGMENT_IDS, ...BALL_IDS]) {
    if (!seen.has(id)) throw new Error(`bodyColliders: the rest pose has no "${id}" piece`);
  }

  // CANDIDATES. Each skin vertex may go to the colliders on its dominant bone
  // AND on that bone's parent and children. Same-bone-only was tried first
  // and failed by measurement: the shoulder-top flesh skins to the clavicle,
  // and the neck and thigh roots bloated the same way. A neighbor bone moves
  // almost exactly with the vertex, so the cover holds under animation too.
  // Vertices with no collider on their bone or a neighbor — fingers, thumbs —
  // are cloth-free and skipped.
  const pos = skin.getAttribute('position');
  const si = skin.getAttribute('skinIndex');
  const sw = skin.getAttribute('skinWeight');
  if (!pos || !si || !sw) throw new Error('bodyColliders: skin geometry needs position, skinIndex and skinWeight');
  const nameOf = new Map<number, BipedBoneName>([...boneIndex].map(([n, i]) => [i, n]));
  const onBone = new Map<number, Draft[]>();
  for (const d of drafts) {
    if (headDrafts.has(d)) continue; // sized from the skull, never from skin
    const list = onBone.get(d.boneIndex) ?? [];
    list.push(d);
    onBone.set(d.boneIndex, list);
  }
  const byBone = new Map<number, Draft[]>();
  for (const [i, name] of nameOf) {
    const own = onBone.get(i);
    if (!own) continue; // a bone with no collider of its own takes none
    const near = new Set<Draft>(own);
    const parent = BIPED_BONE_PARENT[name];
    if (parent) for (const d of onBone.get(indexOf(parent)) ?? []) near.add(d);
    for (const [child, p] of Object.entries(BIPED_BONE_PARENT) as [BipedBoneName, BipedBoneName | null][]) {
      if (p === name) for (const d of onBone.get(indexOf(child)) ?? []) near.add(d);
    }
    byBone.set(i, [...near]);
  }
  // ANONYMOUS JOINTS. A non-biped skeleton can carry joints the vocabulary has
  // no name for: the Wildkin M5 rig has five spine joints where the biped has
  // one chest and one pelvis. `byBone` is keyed by bone index, so every vertex
  // dominated by one of those joints found no candidate and was DROPPED — the
  // trunk sections never grew to the back they exist to collider for. Measured
  // 2026-11-24 on the fitted M5 GLB: 5758 of 32071 drawn-skin vertices stood
  // more than 5 mm outside every collider, worst 124 mm at spine03 (the nearest
  // collider to mid-back was a thigh), and the cape hung through the torso.
  // A caller that knows its rig declares each such joint's collider bone here;
  // the joint then takes exactly the candidate set its named stand-in has, so
  // the neighbour rule and the fit are unchanged.
  if (cover) {
    for (const [jointIndex, biped] of cover) {
      const cands = byBone.get(indexOf(biped));
      if (cands) byBone.set(jointIndex, cands);
    }
  }

  // The neck is two links from the clavicles in the tree, but it touches the
  // shoulder-top flesh, so the clavicles may hand vertices to it.
  for (const name of ['clavicleL', 'clavicleR'] as const) {
    const i = indexOf(name);
    const near = new Set<Draft>(byBone.get(i) ?? []);
    for (const d of onBone.get(indexOf('neck')) ?? []) near.add(d);
    byBone.set(i, [...near]);
  }

  // ASSIGNMENT, by how far a vertex stands outside a piece's REST surface
  // (axis distance minus rest radius), which does not depend on the fit. Two
  // rules failed by measurement first: the growing section norm (the small
  // seeds sent the upper-arm flesh to the deltoid ball and the thigh roots to
  // the pelvis, which grew to 23 cm and 31 cm half-widths), and axis distance
  // OVER rest radius (it favors big pieces, so the chest took the shoulder
  // flesh and grew to a 31 cm half-width).
  const owned = new Map<Draft, number[]>();
  for (let v = 0; v < pos.count; v++) {
    let best = 0;
    for (let k = 1; k < 4; k++) if (sw.getComponent(v, k) > sw.getComponent(v, best)) best = k;
    let cands = byBone.get(si.getComponent(v, best));
    if (!cands) continue;
    // A worn vertex stays on the section of its own bone (see `wornFromVertex`).
    if (wornFromVertex !== undefined && v >= wornFromVertex) {
      const own = cands.filter((c) => c.boneIndex === si.getComponent(v, best));
      if (own.length > 0) cands = own;
    }
    let pick = cands[0];
    if (cands.length > 1) {
      let bestN = Infinity;
      for (const c of cands) {
        const l = local(c, pos.getX(v), pos.getY(v), pos.getZ(v));
        const rr = c.rr0 + (c.rr1 - c.rr0) * l.u;
        const n = Math.sqrt(l.ox * l.ox + l.oz * l.oz + l.along * l.along) - rr;
        if (n < bestN) { bestN = n; pick = c; }
      }
    }
    const list = owned.get(pick) ?? [];
    list.push(v);
    owned.set(pick, list);
  }

  // STRETCH each piece's ends to span the vertices it owns. A vertex past an
  // end cap otherwise widened the whole section through the corner pass:
  // measured 2026-11-04, the crotch flesh below the pelvis segment pushed the
  // pelvis depth to 38 cm. Stretched, every owned vertex sits beside the
  // axis, and the sections grow only from real width and depth. A BALL
  // (deltoid) stretches the same way along its upright axis: its vertical
  // offsets were otherwise never fitted, and left skin 2-5 mm outside.
  // HOW FAR AN END MAY REACH: as far as the flesh it owns, no further. A first
  // attempt (2026-11-24) capped the stretch at a quarter of the section's own
  // length to stop the chest swallowing the skull, and every race then LOST
  // coverage at its joints (worst 19 mm outside), so the stretch is load-bearing
  // and stays whole. The deep collar that motivated it is handled where it
  // belongs, in the profile resolution (PROFILE_KNOTS): with eight knots over a
  // stretched 0.72 m chord a knot's band is ±10 cm, and the back of the head set
  // the depth of the collar knot from there.
  for (const d of drafts) {
    if (headDrafts.has(d)) continue;
    let lo = 0, hi = d.len;
    for (const v of owned.get(d) ?? []) {
      const sv = local(d, pos.getX(v), pos.getY(v), pos.getZ(v)).s;
      if (sv < lo) lo = sv;
      if (sv > hi) hi = sv;
    }
    if (lo < 0 || hi > d.len) {
      const a0 = d.a.clone();
      d.a.copy(a0).addScaledVector(d.y, lo);
      d.b.copy(a0).addScaledVector(d.y, hi);
      d.len = hi - lo;
    }
  }

  // ==========================================================================
  // FIT — an INTERVAL per knot on each axis, not a half-width round the bone
  // ==========================================================================
  // WHY (2026-11-24, owner report: the cape hangs 5-8 cm in empty air and the
  // clasps float behind the collar). The previous fit measured |ox| and |oz| and
  // wrote one half-extent per knot, which forces every section to be centred on
  // the bone chord. A torso is not: on the Wildkin M5 MetaHuman the spine sits
  // toward the BACK and the chest, tunic front and belt buckle protrude far in
  // FRONT. Mirroring that front protrusion behind the spine put the chest
  // section's rear face ~16 cm behind the bone, on a back only ~9-10 cm deep, so
  // the cape hung in the gap and its clasps hung with it.
  //
  // Each knot now keeps [lo, hi] on X and on Z. Every owned vertex within one
  // knot spacing pulls the interval out to hold it (the FACE PASS), and the
  // corner pass widens the SIDE the vertex stands on until the superellipse
  // covers it. The centre (cx, cz) and half-extent (hx, hz) are then just the
  // interval's midpoint and half-width, so the contact rule still measures from
  // the section's own centre line — it simply no longer assumes that line is the
  // bone. Coverage is unchanged by construction: an interval only ever grows.
  //
  // THE BONE STAYS INSIDE. A one-sided patch (a tunic with no back, a single
  // garment layer on a foreign rig) would otherwise fit a paper-thin slab with
  // the bone outside it, which cloth tunnels through. Every axis therefore keeps
  // at least the seed radius on both sides of the chord — the same small core
  // the old fit started from, so no section gets thinner than it used to be.
  const span = 1 / (PROFILE_KNOTS - 1);
  /** Midpoint of an interval profile at u: the section's own centre line. */
  const centreAt = (lo: Profile, hi: Profile, u: number): number =>
    0.5 * (profileAt(lo, u) + profileAt(hi, u));
  /** Half-width of an interval profile at u. */
  const halfAt = (lo: Profile, hi: Profile, u: number): number =>
    0.5 * (profileAt(hi, u) - profileAt(lo, u));
  // EXPONENT. The same fit runs once per section exponent (ellipse to rounded
  // box) and the piece keeps the exponent whose fitted shape floats least
  // over the skin it owns. A rounded box hugs a flat back and a mitt; an
  // ellipse hugs a round thigh or chest — a fixed 4 stood 4-8 cm off the
  // round sections at their diagonals (measured 2026-11-04).
  for (const d of drafts) {
    const verts = owned.get(d) ?? [];
    if (verts.length === 0) continue;
    const ls = verts.map((v) => local(d, pos.getX(v), pos.getY(v), pos.getZ(v)));
    const us = ls.map((l) => l.u);
    // The guaranteed interior around the bone chord, and the start value of
    // every interval: a tiny symmetric box that can only grow.
    const seed = Math.max(1e-4, d.seed);
    let bestFloat = Infinity;
    let bestLoX: Profile = new Array(PROFILE_KNOTS).fill(-seed);
    let bestHiX: Profile = new Array(PROFILE_KNOTS).fill(seed);
    let bestLoZ: Profile = new Array(PROFILE_KNOTS).fill(-seed);
    let bestHiZ: Profile = new Array(PROFILE_KNOTS).fill(seed);
    let bestN = d.n;
    for (const n of SECTION_EXPONENTS) {
      // Start each knot with a gentle core around the bone chord (`core =
      // min(0.015, seed)`), NOT the huge 40 mm seed that caused empty hip knots
      // to sprout 4 cm shelves, and NOT Infinity which lets thin limb ends
      // collapse into razor slabs that pinned cloth edges slice into (`armL.upper`
      // on human/paladin).
      const core = Math.min(0.015, seed);
      const loX: Profile = new Array(PROFILE_KNOTS).fill(-core);
      const hiX: Profile = new Array(PROFILE_KNOTS).fill(core);
      const loZ: Profile = new Array(PROFILE_KNOTS).fill(-core);
      const hiZ: Profile = new Array(PROFILE_KNOTS).fill(core);
      // FACE PASS. Every owned vertex inside one knot spacing of a knot pulls
      // that knot's interval out to its own lateral/depth coordinate, ON THE SIDE
      // IT STANDS ON. This is the step that removes the mirror: a vertex at
      // +16 cm only moves hi, never lo.
      for (let k = 0; k < PROFILE_KNOTS; k++) {
        const uk = k * span;
        for (let i = 0; i < ls.length; i++) {
          if (Math.abs(us[i] - uk) >= span + 1e-9) continue;
          const l = ls[i];
          if (l.ox < loX[k]) loX[k] = l.ox;
          if (l.ox > hiX[k]) hiX[k] = l.ox;
          if (l.oz < loZ[k]) loZ[k] = l.oz;
          if (l.oz > hiZ[k]) hiZ[k] = l.oz;
        }
      }
      // CORNER PASS. A vertex near a diagonal sits outside the section even
      // when every face holds it, because the superellipse cuts the corner.
      //
      // INTERPOLATED MINIMUM-DELTA GROWTH (2026-11-25). Two subtle traps in the
      // earlier per-knot loop caused 5-8 cm horizontal spikes in the green shell:
      //   1. Evaluating `|(v_other - cOther[k]) / hOther[k]|` against an adjacent
      //      knot `k`'s narrower slice hit the `0.9` clamp and multiplied the
      //      opposite face (+20 cm stomach!) by `(m - 1) / (1 + m)`, shooting
      //      single knots outward into empty air.
      //   2. Choosing the axis purely by `qx >= qz` could widen `-Z` on the back
      //      when front chest depth grew (`Hz - Lz` widened, raising `qz` on
      //      back-flank vertices).
      //
      // Fix: evaluate the deficit ONLY at the vertex's own interpolated `l.u`
      // (where the face pass guarantees `qx <= 1` and `qz <= 1`), compare the
      // millimetre cost of widening X alone, widening Z alone, or widening both
      // radially along `(qx, qz)`, and distribute the smallest valid single-sided
      // shift across ONLY the two bracketing knots `(k0, k1)` via the minimum-norm
      // weights that shift `profileAt(u)` by `delta`.
      const singleSideDelta = (v: number, L: number, H: number, m: number): number => {
        if (!(m > 1e-4 && m < 1)) return Infinity;
        const mid = 0.5 * (L + H);
        if (v >= mid) {
          const targetH = (2 * v + L * (m - 1)) / (1 + m);
          return Math.max(0, targetH - H);
        }
        const targetL = (2 * v + H * (m - 1)) / (1 + m);
        return Math.max(0, L - targetL);
      };
      const recordSide = (
        addLo: Profile,
        addHi: Profile,
        v: number,
        L: number,
        H: number,
        k0: number,
        k1: number,
        f: number,
        delta: number,
      ): boolean => {
        if (!(delta > 1e-7)) return false;
        const denom = (1 - f) * (1 - f) + f * f;
        const d0 = (delta * (1 - f)) / denom;
        const d1 = (delta * f) / denom;
        if (v >= 0.5 * (L + H)) {
          if (d0 > addHi[k0]) addHi[k0] = d0;
          if (d1 > addHi[k1]) addHi[k1] = d1;
        } else {
          if (d0 > addLo[k0]) addLo[k0] = d0;
          if (d1 > addLo[k1]) addLo[k1] = d1;
        }
        return true;
      };
      for (let pass = 0; pass < 16; pass++) {
        let grew = false;
        // Jacobi envelope per pass: take the MAX required shift across all
        // vertices before moving any knot. Mutating `hiX` mid-loop before the
        // symmetric `-x` vertex ran temporarily shifted `cx` off zero, making
        // spine vertices at `(x = 0, z = loZ)` look off-centre (`qx > 0` at
        // `qz = 1`) and pushing the untouched rear face backward; summing `+=`
        // across a dense vertex ring also multiplied a single corner deficit.
        const addLoX: Profile = new Array(PROFILE_KNOTS).fill(0);
        const addHiX: Profile = new Array(PROFILE_KNOTS).fill(0);
        const addLoZ: Profile = new Array(PROFILE_KNOTS).fill(0);
        const addHiZ: Profile = new Array(PROFILE_KNOTS).fill(0);
        for (let i = 0; i < ls.length; i++) {
          const l = ls[i];
          const u = Math.max(0, Math.min(1, l.u));
          const t = u * (PROFILE_KNOTS - 1);
          const k0 = Math.min(PROFILE_KNOTS - 2, Math.floor(t));
          const k1 = k0 + 1;
          const f = t - k0;
          const Lx = loX[k0] * (1 - f) + loX[k1] * f;
          const Hx = hiX[k0] * (1 - f) + hiX[k1] * f;
          const Lz = loZ[k0] * (1 - f) + loZ[k1] * f;
          const Hz = hiZ[k0] * (1 - f) + hiZ[k1] * f;
          const cxu = 0.5 * (Lx + Hx);
          const czu = 0.5 * (Lz + Hz);
          const hxu = Math.max(1e-9, 0.5 * (Hx - Lx));
          const hzu = Math.max(1e-9, 0.5 * (Hz - Lz));
          const hyu = Math.min(hxu, hzu);
          const qx = Math.abs(l.ox - cxu) / hxu;
          const qz = Math.abs(l.oz - czu) / hzu;
          const qy = Math.abs(l.along) / hyu;
          const normPow = qx ** n + qz ** n + qy ** n;
          if (normPow <= 1) continue;

          if (qy > 0) {
            // End-cap vertex on an unstretched head ball (`d.len === 0`): expand
            // every knot equally around its current centre so `hy` covers `along`.
            const s = Math.pow(normPow, 1 / n) * 1.002;
            const growHx = hxu * (s - 1);
            const growHz = hzu * (s - 1);
            if (d.len <= 1e-9) {
              for (let k = 0; k < PROFILE_KNOTS; k++) {
                if (growHx > addLoX[k]) addLoX[k] = growHx;
                if (growHx > addHiX[k]) addHiX[k] = growHx;
                if (growHz > addLoZ[k]) addLoZ[k] = growHz;
                if (growHz > addHiZ[k]) addHiZ[k] = growHz;
              }
            } else {
              const denom = (1 - f) * (1 - f) + f * f;
              const w0 = (1 - f) / denom;
              const w1 = f / denom;
              if (growHx * w0 > addLoX[k0]) addLoX[k0] = growHx * w0;
              if (growHx * w0 > addHiX[k0]) addHiX[k0] = growHx * w0;
              if (growHx * w1 > addLoX[k1]) addLoX[k1] = growHx * w1;
              if (growHx * w1 > addHiX[k1]) addHiX[k1] = growHx * w1;
              if (growHz * w0 > addLoZ[k0]) addLoZ[k0] = growHz * w0;
              if (growHz * w0 > addHiZ[k0]) addHiZ[k0] = growHz * w0;
              if (growHz * w1 > addLoZ[k1]) addLoZ[k1] = growHz * w1;
              if (growHz * w1 > addHiZ[k1]) addHiZ[k1] = growHz * w1;
            }
            grew = true;
            continue;
          }

          // Candidate 1: widen X alone on `l.ox`'s side (keeps Z faces untouched).
          const mxOnly = qz < 0.995 ? Math.pow(Math.max(0, 1 - qz ** n), 1 / n) / 1.002 : 0;
          const dXOnly = singleSideDelta(l.ox, Lx, Hx, mxOnly);

          // Candidate 2: widen Z alone on `l.oz`'s side (keeps X faces untouched).
          const mzOnly = qx < 0.995 ? Math.pow(Math.max(0, 1 - qx ** n), 1 / n) / 1.002 : 0;
          const dZOnly = singleSideDelta(l.oz, Lz, Hz, mzOnly);

          // Candidate 3: radial 2-axis corner push (always finite, even at qx=qz=1).
          const s = Math.pow(normPow, 1 / n) * 1.002;
          const dXBal = qx > 1e-6 ? singleSideDelta(l.ox, Lx, Hx, qx / s) : 0;
          const dZBal = qz > 1e-6 ? singleSideDelta(l.oz, Lz, Hz, qz / s) : 0;
          const dBal = dXBal + dZBal;

          // On the upright trunk (`torso.chest` and `torso.pelvis`, where capes
          // drape down `-Z` and front chests/tunics protrude forward), keep Z
          // faces at their true skin/garment depth for `qz < 0.98` (capped at
          // 50% width) while X absorbs diagonal rounding. Clavicles, shoulders
          // and limbs (`!isTrunk`) use the strictly smallest millimetre shift
          // so armpits and swinging hands stay compact.
          const isTrunk = d.id === 'torso.chest' || d.id === 'torso.pelvis';
          const trunkKeepZ = isTrunk && qz < 0.98 && dXOnly <= 0.5 * (Hx - Lx);
          if (trunkKeepZ || (dXOnly <= dZOnly && dXOnly <= dBal)) {
            if (recordSide(addLoX, addHiX, l.ox, Lx, Hx, k0, k1, f, dXOnly)) grew = true;
          } else if (dZOnly <= dBal) {
            if (recordSide(addLoZ, addHiZ, l.oz, Lz, Hz, k0, k1, f, dZOnly)) grew = true;
          } else {
            if (recordSide(addLoX, addHiX, l.ox, Lx, Hx, k0, k1, f, dXBal)) grew = true;
            if (recordSide(addLoZ, addHiZ, l.oz, Lz, Hz, k0, k1, f, dZBal)) grew = true;
          }
        }
        if (!grew) break;
        for (let k = 0; k < PROFILE_KNOTS; k++) {
          loX[k] -= addLoX[k];
          hiX[k] += addHiX[k];
          loZ[k] -= addLoZ[k];
          hiZ[k] += addHiZ[k];
        }
      }
      // Keep a compact core (`core = min(0.015, seed)`) around the bone chord so
      // limb joints never pinch into flat blades, without protruding past thin
      // backs (35-50 mm) like a 40 mm seed did.
      for (let k = 0; k < PROFILE_KNOTS; k++) {
        if (loX[k] > -core) loX[k] = -core;
        if (hiX[k] < core) hiX[k] = core;
        if (loZ[k] > -core) loZ[k] = -core;
        if (hiZ[k] < core) hiZ[k] = core;
      }
      // float of this shape: mean radial gap between each owned vertex and
      // the fitted surface along its own ray (the contact rule's distance)
      let gap = 0;
        // A shape that could not cover every owned vertex (because a low
        // exponent like n=2 hit the anti-spike corner cap on a squared-off
        // piece) is disqualified unless no exponent covered it, so coverage
        // stays <= 0 while spikes are impossible.
        let outsidePenalty = 0;
        for (const l of ls) {
          const ox = l.ox - centreAt(loX, hiX, l.u);
          const oz = l.oz - centreAt(loZ, hiZ, l.u);
          const hxu = halfAt(loX, hiX, l.u);
          const hzu = halfAt(loZ, hiZ, l.u);
          const hyu = Math.min(hxu, hzu);
          const N = Math.pow(Math.pow(Math.abs(ox / hxu), n) + Math.pow(Math.abs(oz / hzu), n) + Math.pow(Math.abs(l.along / hyu), n), 1 / n);
          const ray = Math.sqrt(ox * ox + oz * oz + l.along * l.along);
          if (N > 1 + 1e-4) outsidePenalty += (ray / N) * (N - 1) * 1000;
          gap += N > 1e-9 ? (ray / N) * (1 - N) : hyu;
        }
        gap = gap / ls.length + outsidePenalty;
      if (gap < bestFloat) {
        bestFloat = gap;
        bestLoX = loX;
        bestHiX = hiX;
        bestLoZ = loZ;
        bestHiZ = hiZ;
        bestN = n;
      }
    }
    // The finished section is the interval's centre and half-width. hx/hz stay
    // the solver's familiar names: it reads (offset − centre) against them.
    d.cx = bestLoX.map((lo, k) => 0.5 * (lo + bestHiX[k]));
    d.cz = bestLoZ.map((lo, k) => 0.5 * (lo + bestHiZ[k]));
    d.hx = bestLoX.map((lo, k) => 0.5 * (bestHiX[k] - lo));
    d.hz = bestLoZ.map((lo, k) => 0.5 * (bestHiZ[k] - lo));
    d.n = bestN;
  }

  return drafts.map((d) => {
    const m = TORSO_IDS.has(d.id) ? margins.torso : margins.limb;
    return {
      id: d.id,
      bone: d.bone,
      boneIndex: d.boneIndex,
      a: [d.a.x, d.a.y, d.a.z],
      b: [d.b.x, d.b.y, d.b.z],
      x: [d.x.x, d.x.y, d.x.z],
      z: [d.z.x, d.z.y, d.z.z],
      // the margin is cloth thickness on BOTH sides of the section, so it grows
      // the half-extents and leaves the centre where the fit put it
      hx: d.hx.map((h) => h + m),
      hz: d.hz.map((h) => h + m),
      cx: d.cx.slice(),
      cz: d.cz.slice(),
      n: d.n,
      margin: m,
    };
  });
}

function writePacked(out: Float32Array, o: number, c: ClothCollider, a: V3, b: V3, x: V3, z: V3): void {
  out[o] = a[0]; out[o + 1] = a[1]; out[o + 2] = a[2]; out[o + 3] = 0;
  out[o + 4] = b[0]; out[o + 5] = b[1]; out[o + 6] = b[2]; out[o + 7] = c.n; // B.w = section exponent
  out[o + 8] = x[0]; out[o + 9] = x[1]; out[o + 10] = x[2]; out[o + 11] = 0;
  out[o + 12] = z[0]; out[o + 13] = z[1]; out[o + 14] = z[2]; out[o + 15] = 0;
  for (let k = 0; k < PROFILE_KNOTS; k++) {
    out[o + 16 + k] = c.hx[k];
    out[o + 16 + PROFILE_KNOTS + k] = c.hz[k];
    out[o + 16 + 2 * PROFILE_KNOTS + k] = c.cx[k];
    out[o + 16 + 3 * PROFILE_KNOTS + k] = c.cz[k];
  }
}

/** Pack colliders at their REST placement (bind pose), for tests and for a
 * solver's first frame. */
export function packRestColliders(colliders: readonly ClothCollider[], out: Float32Array): void {
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    writePacked(out, i * CLOTH_COLLIDER_STRIDE, c, c.a, c.b, c.x, c.z);
  }
}

const skinMat = new Matrix4();
const ta = new Vector3();
const tb = new Vector3();
const tx = new Vector3();
const tz = new Vector3();

/**
 * Write every collider's live placement into `out` (CLOTH_COLLIDER_STRIDE
 * floats each), in the space of the bones' matrixWorld — world space when the
 * entity sits in a scene. Call after the skeleton is posed and its world
 * matrices are current (the same moment skinning reads them).
 */
export function poseClothColliders(
  colliders: readonly ClothCollider[],
  bones: readonly Bone[],
  boneInverses: readonly Matrix4[],
  out: Float32Array,
): void {
  if (out.length < colliders.length * CLOTH_COLLIDER_STRIDE) {
    throw new Error('bodyColliders: output buffer too small');
  }
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    skinMat.multiplyMatrices(bones[c.boneIndex].matrixWorld, boneInverses[c.boneIndex]);
    ta.set(c.a[0], c.a[1], c.a[2]).applyMatrix4(skinMat);
    tb.set(c.b[0], c.b[1], c.b[2]).applyMatrix4(skinMat);
    tx.set(c.x[0], c.x[1], c.x[2]).transformDirection(skinMat);
    tz.set(c.z[0], c.z[1], c.z[2]).transformDirection(skinMat);
    writePacked(out, i * CLOTH_COLLIDER_STRIDE, c, [ta.x, ta.y, ta.z], [tb.x, tb.y, tb.z], [tx.x, tx.y, tx.z], [tz.x, tz.y, tz.z]);
  }
}

/**
 * The contact rule, on packed colliders: how far (meters, approximately)
 * a point sits OUTSIDE the nearest collider surface. Negative = inside.
 * This is the rule a solver applies; tests use it to prove coverage.
 */
export function colliderClearance(caps: Float32Array, count: number, px: number, py: number, pz: number): number {
  let best = Infinity;
  for (let i = 0; i < count; i++) {
    const d = colliderClearanceOf(caps, i, px, py, pz);
    if (d < best) best = d;
  }
  return best;
}

/** The same contact rule against ONE packed collider (index `i`). */
export function colliderClearanceOf(caps: Float32Array, i: number, px: number, py: number, pz: number): number {
  const o = i * CLOTH_COLLIDER_STRIDE;
  const ax = caps[o], ay = caps[o + 1], az = caps[o + 2];
  const abx = caps[o + 4] - ax, aby = caps[o + 5] - ay, abz = caps[o + 6] - az;
  const len = Math.sqrt(abx * abx + aby * aby + abz * abz);
  const rx = px - ax, ry = py - ay, rz = pz - az;
  let s = 0;
  if (len > 1e-9) {
    s = (rx * abx + ry * aby + rz * abz) / len;
  } else {
    // a ball: its axial direction is Z × X (the frame is right-handed with
    // Z = X × axis), so it turns with the bone like the section axes do
    const X0 = caps[o + 8], X1 = caps[o + 9], X2 = caps[o + 10];
    const Z0 = caps[o + 12], Z1 = caps[o + 13], Z2 = caps[o + 14];
    s = rx * (Z1 * X2 - Z2 * X1) + ry * (Z2 * X0 - Z0 * X2) + rz * (Z0 * X1 - Z1 * X0);
  }
  const sc = s < 0 ? 0 : s > len ? len : s;
  const u = len > 1e-9 ? sc / len : 0;
  const ox = rx * caps[o + 8] + ry * caps[o + 9] + rz * caps[o + 10];
  const oz = rx * caps[o + 12] + ry * caps[o + 13] + rz * caps[o + 14];
  const along = s - sc;
  const hx = packedProfileAt(caps, o + 16, u);
  const hz = packedProfileAt(caps, o + 16 + PROFILE_KNOTS, u);
  const hy = Math.min(hx, hz);
  // The section is not centred on the bone: measure the point from the section's
  // OWN centre line, exactly as the GPU contact rule does (clothShaders.ts).
  const cx = packedProfileAt(caps, o + 16 + 2 * PROFILE_KNOTS, u);
  const cz = packedProfileAt(caps, o + 16 + 3 * PROFILE_KNOTS, u);
  const dx = ox - cx, dz = oz - cz;
  const qx = Math.abs(dx / hx), qz = Math.abs(dz / hz), qy = Math.abs(along / hy);
  const e = caps[o + 7];
  const n = Math.pow(Math.pow(qx, e) + Math.pow(qz, e) + Math.pow(qy, e), 1 / e);
  // Radial distance in meters ≈ (n − 1) × the section size along that ray.
  // MEASURED FROM THE SECTION'S CENTRE (dx, dz), not from the bone: the offsets
  // are already relative to (cx, cz) — that is what makes an off-centre section
  // fit — so taking the ray from the raw (ox, oz) measured a point's distance
  // from a line the surface is not drawn around. On an off-centre chest the two
  // differ by the offset itself (up to the 60-70 mm the fit moved the centre),
  // so `measureClearance`, the cape clearance check and the shell coverage all
  // under- or over-stated the gap (2026-11-24, live verification).
  const ray = Math.sqrt(dx * dx + dz * dz + along * along);
  return n > 1e-9 ? (ray / n) * (n - 1) : -Math.min(hx, hz);
}

/**
 * Back-slung gear colliders (GG-624): emits a bone-attached rounded-box
 * collider for each carried back item (`quiverBack`, `luteBack`, `shieldBack`)
 * so capes and cloaks drape over the carried gear instead of passing through it.
 *
 * Each collider attaches to the `'chest'` bone (matching the `back` anchor's
 * rigid torso motion) and matches the geometry proportions authored in
 * `gearArmor.ts` (`quiverBack`) and `gearWeapons.ts` (`luteBack`).
 */
export function slungGearColliders(
  frame: Frame,
  bodyColliders: readonly ClothCollider[],
  boneIndex: ReadonlyMap<BipedBoneName, number>,
  parts: readonly { partId: string; anchor: string }[],
  margins: ClothColliderMargins,
): ClothCollider[] {
  const chest = bodyColliders.find((c) => c.id === 'torso.chest');
  const chestIdx = boneIndex.get('chest');
  if (!chest || chestIdx === undefined) return [];

  const h = heightM(frame);
  const r = bipedSkullRadiusM(frame);
  const midY = 0.5 * (chest.a[1] + chest.b[1]);
  // Rearmost Z of the chest collider so slung gear sits flush behind the back
  const maxHz = Math.max(...chest.hz);
  const minCz = Math.min(...chest.cz);
  const backZ = 0.5 * (chest.a[2] + chest.b[2]) + minCz - maxHz;

  const flat = (v: number): number[] => new Array(PROFILE_KNOTS).fill(v);
  const zeros = flat(0);
  const out: ClothCollider[] = [];

  for (const part of parts) {
    if (part.partId === 'quiverBack' && !out.some((c) => c.id === 'gear.quiver')) {
      // Diagonal cylinder behind the right/center back (`rotation.z = 0.35` in gearArmor.ts)
      const halfLen = h * 0.16;
      const tilt = 0.35;
      const sinT = Math.sin(tilt);
      const cosT = Math.cos(tilt);
      const cz = backZ - r * 0.32;
      const rad = r * 0.36 + margins.limb;
      out.push({
        id: 'gear.quiver',
        bone: 'chest',
        boneIndex: chestIdx,
        a: [sinT * halfLen, midY - cosT * halfLen, cz],
        b: [-sinT * halfLen, midY + cosT * halfLen, cz],
        x: [cosT, sinT, 0],
        z: [0, 0, 1],
        hx: flat(rad),
        hz: flat(rad),
        cx: zeros,
        cz: zeros,
        n: 2,
        margin: margins.limb,
      });
    } else if (part.partId === 'luteBack' && !out.some((c) => c.id === 'gear.lute')) {
      // Pear-shaped acoustic body + neck slung diagonally behind the back
      const halfLen = h * 0.21;
      const tilt = 0.42;
      const sinT = Math.sin(tilt);
      const cosT = Math.cos(tilt);
      const cz = backZ - r * 0.42;
      const hx = new Array(PROFILE_KNOTS).fill(0).map((_, k) => {
        const u = k / (PROFILE_KNOTS - 1);
        // Wider lute bowl at bottom (u < 0.55), slimmer neck at top
        return (u < 0.55 ? r * 0.68 : r * 0.24) + margins.limb;
      });
      const hz = new Array(PROFILE_KNOTS).fill(0).map((_, k) => {
        const u = k / (PROFILE_KNOTS - 1);
        return (u < 0.55 ? r * 0.42 : r * 0.18) + margins.limb;
      });
      out.push({
        id: 'gear.lute',
        bone: 'chest',
        boneIndex: chestIdx,
        a: [sinT * halfLen, midY - cosT * halfLen, cz],
        b: [-sinT * halfLen, midY + cosT * halfLen, cz],
        x: [cosT, sinT, 0],
        z: [0, 0, 1],
        hx,
        hz,
        cx: zeros,
        cz: zeros,
        n: 2,
        margin: margins.limb,
      });
    } else if (part.partId === 'shieldBack' && !out.some((c) => c.id === 'gear.shieldBack')) {
      // Flat round/heater shield slung across the upper back
      const shieldR = h * 0.18 + margins.limb;
      const cz = backZ - h * 0.035;
      out.push({
        id: 'gear.shieldBack',
        bone: 'chest',
        boneIndex: chestIdx,
        a: [0, midY - shieldR * 0.65, cz],
        b: [0, midY + shieldR * 0.65, cz],
        x: [1, 0, 0],
        z: [0, 0, 1],
        hx: flat(shieldR),
        hz: flat(h * 0.03 + margins.limb),
        cx: zeros,
        cz: zeros,
        n: 3,
        margin: margins.limb,
      });
    }
  }
  return out;
}
