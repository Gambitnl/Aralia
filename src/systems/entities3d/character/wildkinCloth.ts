/**
 * @file wildkinCloth.ts — simulated cloth on the Wildkin M5 MetaHuman GLB.
 *
 * First slice (2026-11-22): a cape. The Engine #6 panel cut (`garmentPanels`),
 * the GPU solver (`clothSystem`) and the clearance rule (`clothGarment`) are
 * reused unchanged; this file only teaches them a second skeleton.
 *
 * WHY AN ADAPTER, NOT A SECOND SOLVER. `bipedClothColliders` already owns the
 * hard rules: fit each section to the skin it owns, choose the section
 * exponent that floats least, raise the clavicles into the shoulder-top flesh.
 * Its input is a biped rest pose — named flesh segments with radii, plus a
 * name → bone-index map — and the M5 rig is a different skeleton over the same
 * flesh. So this file expresses the M5 BIND pose in that shape and hands the
 * GLB's own skin to the same fitter. No fit rule is duplicated, and a fix to
 * the fit lands on both bodies at once.
 *
 * BIND SPACE. Colliders are authored where `boneInverses` maps FROM, which is
 * the space the skinned geometry's positions are already in. At bind,
 * `bone.matrixWorld × boneInverse` is identity, so a collider written here
 * sits exactly on the drawn skin; `poseClothColliders` carries it with its
 * bone afterwards, the same way it does for a procedural figure.
 *
 * AXES. The M5 bind pose faces +Z — `toe2-1.L` sits forward of `foot.L`
 * (measured from the GLB on 2026-11-22) — the same forward the Engine #6
 * contract uses, so `capePanel`'s "behind the back is −Z" holds here with no
 * mirroring.
 *
 * COLLIDERS FOLLOW THE OUTFIT. The fit is given the drawn skin PLUS every
 * visible fitted piece (tunic, belt, trousers, boots), so the cape clears what
 * the figure actually wears rather than the body underneath it; the caller
 * rebuilds the cut whenever that set changes, because colliders fitted to the
 * previous outfit sit where the cloth used to be.
 *
 * LIMITS OF THIS SLICE. The cape clears the outfit through colliders fitted to
 * the worn meshes — it is not collided against a simulated garment, so the
 * tunic cannot react to it. What is still missing: cloth-to-cloth contact, and
 * cuts for the tunic, robe and skirt (GG-623).
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 22/11/2026, 20:09:02
 * Dependents: systems/entities3d/character/wildkinMetaHumanAdapter.ts
 * Imports: 4 files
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
  Matrix4,
  Vector3,
  type Bone,
  type SkinnedMesh,
} from 'three';
import type { Frame } from '../types';
import {
  CLOTH_COLLIDER_STRIDE,
  bipedClothColliders,
  colliderClearance,
  colliderClearanceOf,
  defaultClothMargins,
  packRestColliders,
  type ClothCollider,
} from '../three/cloth/bodyColliders';
import { capePanel, type ClothPanel } from '../three/cloth/garmentPanels';
import type { BipedBoneName, BipedRestPose, RestBall, RestSegment } from '../three/skeletonBuilder';

/** One joint the biped vocabulary does not name, stated in BODY terms. `m5` is
 * the rig's own name, `biped` the Engine #6 bone whose collider section must
 * cover its skin, and `part` what a reader can see on the figure — `spine04`
 * says nothing, "waist" says everything. */
interface CoverJoint {
  readonly m5: string;
  readonly biped: BipedBoneName;
  readonly part: string;
}

/**
 * M5'S SPINE, READ OFF THE FIGURE (measured 2026-11-24 from the fitted male
 * GLB's inverse bind matrices: bind height y, in meters).
 *
 * M5 numbers the spine so that the HIGHER number is the LOWER joint, which is
 * the reverse of how the names read. In body order, feet to head:
 *
 *   y 0.862  root       hips                       torso.pelvis starts here
 *   y 0.869  spine05    hips / belt line           torso.pelvis
 *   y 0.952  spine04    waist                      torso.pelvis ends here
 *   y 1.018  spine03    lower ribs                 torso.chest starts here
 *   y 1.075  spine02    ribs                       torso.chest
 *   y 1.202  spine01    upper chest, under collar  torso.chest (M5_BONE's `chest`)
 *   y 1.399  neck01     neck base                  the neck section starts here
 *
 * The shared fitter's rule is that a section covers the skin its own segment
 * spans, so a joint belongs on the section whose height holds it — that is the
 * table above, and `wildkinClothColliders` checks every row against the loaded
 * rig before using it.
 */
const COVER_JOINTS: readonly CoverJoint[] = [
  { m5: 'spine05', biped: 'pelvis', part: 'hips / belt line' },
  { m5: 'spine04', biped: 'pelvis', part: 'waist' },
  { m5: 'spine03', biped: 'chest', part: 'lower ribs' },
  { m5: 'spine02', biped: 'chest', part: 'ribs' },
  // TWIST JOINTS. M5 puts a second joint inside a limb link (`upperleg02`
  // between upperleg01 and lowerleg01) and skins the drawn skin over it. The
  // biped has one bone per link, so that skin was dropped the same way the
  // spine's was; after the trunk was covered these were the deepest NON-finger
  // holes left (2026-11-24: 69+60 vertices, 52 mm at upperleg02.R). A limb
  // section turns with its whole link, so the twist joint hands its skin to the
  // section it turns with.
  { m5: 'upperarm02.L', biped: 'upperArmL', part: 'upper-arm twist' },
  { m5: 'upperarm02.R', biped: 'upperArmR', part: 'upper-arm twist' },
  { m5: 'lowerarm02.L', biped: 'foreArmL', part: 'forearm twist' },
  { m5: 'lowerarm02.R', biped: 'foreArmR', part: 'forearm twist' },
  { m5: 'upperleg02.L', biped: 'thighL', part: 'thigh twist' },
  { m5: 'upperleg02.R', biped: 'thighR', part: 'thigh twist' },
  { m5: 'lowerleg02.L', biped: 'shinL', part: 'shin twist' },
  { m5: 'lowerleg02.R', biped: 'shinR', part: 'shin twist' },
  // THE HAND BEHIND THE FINGERS. The palm section already spans wrist → first
  // finger (see the rest pose above), so the metacarpal skin is inside the part
  // of the body that section stands for — it was only missing from the FIT, and
  // stood up to 40 mm outside the palm shell. Fingers stay out on purpose (they
  // articulate, and cloth never tests them: `bodyColliders` header).
  ...[1, 2, 3, 4, 5].flatMap((n): CoverJoint[] => [
    { m5: `metacarpal${n}.L`, biped: 'handL', part: 'back of the hand' },
    { m5: `metacarpal${n}.R`, biped: 'handR', part: 'back of the hand' },
  ]),
];

/**
 * The M5 joint that stands in for each Engine #6 flesh bone. Only the bones a
 * panel pins to (or a collider hangs on) need an entry; `wildkinClothBoneName`
 * throws on anything else, so a future panel that pins to an unmapped bone
 * fails loudly instead of hanging its cloth off the wrong joint.
 */
/**
 * glTF/three mangle node names on load (`PropertyBinding.sanitizeNodeName`):
 * dots and spaces are dropped, so M5's `upperarm01.L` arrives as
 * `upperarm01L` and `Viking tunic` as `Viking_tunic`. Map every spelling back
 * to the dotted canonical name. Exported because the adapter keys its own
 * joint table the same way — one rule, two readers.
 */
export function canonicalM5Name(rawName: string): string {
  if (!rawName) return rawName;
  if (rawName.includes('_')) return rawName.replace(/_/g, ' ');
  if (!rawName.includes('.') && /[0-9a-z][LR]$/.test(rawName)) {
    return `${rawName.slice(0, -1)}.${rawName.slice(-1)}`;
  }
  return rawName;
}

const M5_BONE: Partial<Record<BipedBoneName, string>> = {
  // `root` is not a collider of its own, but `BIPED_BONE_PARENT` walks the
  // pelvis up to it, so the shared fitter needs it in the name map.
  root: 'root',
  pelvis: 'root',
  // M5 numbers its spine the other way round from MakeHuman's usual order:
  // measured in the GLB, spine05 sits lowest (y 0.869) and spine01 highest
  // (y 1.202). `chest` is therefore the TOP spine joint, not spine02; the rest
  // of the trunk is declared in COVER_JOINTS above, with heights and the body
  // part each joint is.
  chest: 'spine01',
  neck: 'neck01',
  head: 'head',
  clavicleL: 'clavicle.L',
  upperArmL: 'upperarm01.L',
  foreArmL: 'lowerarm01.L',
  handL: 'wrist.L',
  clavicleR: 'clavicle.R',
  upperArmR: 'upperarm01.R',
  foreArmR: 'lowerarm01.R',
  handR: 'wrist.R',
  thighL: 'upperleg01.L',
  shinL: 'lowerleg01.L',
  footL: 'foot.L',
  thighR: 'upperleg01.R',
  shinR: 'lowerleg01.R',
  footR: 'foot.R',
  // Digits own no collider (cloth never tests them), but the shared fitter
  // walks parents and children of every bone it does collider, and a hand's
  // children are its digits — so each name must still resolve to a real joint
  // or the fit throws. Aralia has a thumb plus four fingers; M5 has five
  // uniform digits, so the thumb takes M5's first.
  thumbLa: 'finger1-1.L',
  thumbLb: 'finger1-2.L',
  fingerL0a: 'finger2-1.L',
  fingerL0b: 'finger2-2.L',
  fingerL1a: 'finger3-1.L',
  fingerL1b: 'finger3-2.L',
  fingerL2a: 'finger4-1.L',
  fingerL2b: 'finger4-2.L',
  fingerL3a: 'finger5-1.L',
  fingerL3b: 'finger5-2.L',
  thumbRa: 'finger1-1.R',
  thumbRb: 'finger1-2.R',
  fingerR0a: 'finger2-1.R',
  fingerR0b: 'finger2-2.R',
  fingerR1a: 'finger3-1.R',
  fingerR1b: 'finger3-2.R',
  fingerR2a: 'finger4-1.R',
  fingerR2b: 'finger4-2.R',
  fingerR3a: 'finger5-1.R',
  fingerR3b: 'finger5-2.R',
};

/**
 * Resolve an Engine #6 bone name to the M5 joint that carries it. Passed to
 * `ClothGarment`, whose pins and chest skin matrix speak the biped vocabulary.
 */
export function wildkinClothBoneName(name: BipedBoneName): string {
  const m5 = M5_BONE[name];
  if (!m5) throw new Error(`wildkinCloth: no M5 bone is mapped for "${name}"`);
  return m5;
}

/**
 * The resolver `ClothGarment` needs: a panel pin's biped bone name → the bone
 * name THIS loaded skeleton actually carries. Three keeps the mangled glTF
 * name on the object (`clavicleR`, `wristL`), so the canonical M5 name has to
 * be mapped back through the live bone list rather than assumed.
 */
export function wildkinBoneResolver(body: SkinnedMesh): (name: BipedBoneName) => string {
  const actual = new Map<string, string>();
  for (const bone of body.skeleton.bones) {
    const canonical = canonicalM5Name(bone.name);
    if (!actual.has(canonical)) actual.set(canonical, bone.name);
  }
  return (name: BipedBoneName): string => {
    const canonical = wildkinClothBoneName(name);
    return actual.get(canonical) ?? canonical;
  };
}

/** The cape's cloth colors: a dyed outer face and a value step darker inside
 * (the same lining rule the procedural cape uses). Crimson so it reads against
 * the GLB's blue-grey fitted tunic. */
export const WILDKIN_CAPE_COLORS = { outer: '#5c2f33', lining: '#31181b' } as const;

interface M5Index {
  /** Index of a joint in the skeleton's bone order. */
  indexOf(m5Name: string): number;
  /** Bind-space position of a joint, from its inverse bind matrix. */
  bindPos(m5Name: string): Vector3;
  /** The joint's index, or null when this skeleton has no such joint (used by
   * optional coverage names, which must not throw on a rig variant). */
  maybeIndex(m5Name: string): number | null;
}

function m5Index(body: SkinnedMesh): M5Index {
  const bones = body.skeleton.bones;
  const byName = new Map<string, number>();
  for (let i = 0; i < bones.length; i++) {
    if (!byName.has(bones[i].name)) byName.set(bones[i].name, i);
    const canonical = canonicalM5Name(bones[i].name);
    if (!byName.has(canonical)) byName.set(canonical, i);
  }
  const inverse = new Matrix4();
  return {
    indexOf(m5Name: string): number {
      const i = byName.get(m5Name) ?? byName.get(canonicalM5Name(m5Name));
      if (i === undefined) {
        throw new Error(
          `wildkinCloth: the M5 skeleton has no "${m5Name}" bone (bones: ${bones.length})`,
        );
      }
      return i;
    },
    bindPos(m5Name: string): Vector3 {
      const i = this.indexOf(m5Name);
      inverse.copy(body.skeleton.boneInverses[i]).invert();
      return new Vector3().setFromMatrixPosition(inverse);
    },
    maybeIndex(m5Name: string): number | null {
      return byName.get(m5Name) ?? byName.get(canonicalM5Name(m5Name)) ?? null;
    },
  };
}

/**
 * A radius per joint, measured from the skin that joint dominates: the largest
 * perpendicular distance from the joint's own bone axis. `bipedClothColliders`
 * uses these only to seed its profiles and to assign skin between neighbouring
 * sections; the fit then grows each section to the skin it owns, so an
 * underestimate is safe and an overestimate only costs a little float.
 */
function measuredJointRadii(body: SkinnedMesh, idx: M5Index): Map<string, number> {
  const radii = new Map<string, number>();
  const geo = body.geometry;
  const pos = geo.getAttribute('position');
  const si = geo.getAttribute('skinIndex');
  const sw = geo.getAttribute('skinWeight');
  if (!pos || !si || !sw) return radii;
  const bones = body.skeleton.bones;
  const firstChild = new Map<number, number>();
  for (let i = 0; i < bones.length; i++) {
    const child = bones[i].children.find((o) => (o as Bone).isBone) as Bone | undefined;
    if (child) {
      const ci = bones.indexOf(child);
      if (ci >= 0) firstChild.set(i, ci);
    }
  }
  const joints = bones.map((b) => idx.bindPos(b.name));
  const axis = new Vector3();
  const rel = new Vector3();
  const apex = new Vector3();
  for (let v = 0; v < pos.count; v++) {
    let bestK = 0;
    for (let k = 1; k < 4; k++) if (sw.getComponent(v, k) > sw.getComponent(v, bestK)) bestK = k;
    const boneIndex = si.getComponent(v, bestK);
    if (boneIndex < 0 || boneIndex >= bones.length) continue;
    const a = joints[boneIndex];
    const childIndex = firstChild.get(boneIndex);
    const b = childIndex === undefined ? a : joints[childIndex];
    const name = canonicalM5Name(bones[boneIndex].name);
    axis.subVectors(b, a);
    const len = axis.length();
    rel.set(pos.getX(v) - a.x, pos.getY(v) - a.y, pos.getZ(v) - a.z);
    let across: number;
    if (len > 1e-9) {
      const t = Math.min(len, Math.max(0, rel.dot(axis) / len));
      apex.copy(a).addScaledVector(axis, t / len);
      across = rel.clone().add(a).sub(apex).length();
    } else {
      across = rel.length();
    }
    if (across > (radii.get(name) ?? 0)) radii.set(name, across);
  }
  return radii;
}

/**
 * Body colliders for one Wildkin figure, fitted to the GLB's drawn skin and
 * carried by M5 joints. Ids, margins and the fit come from the shared biped
 * path, so `capePanel` can size a cape from them without knowing this is a
 * foreign rig.
 */
/**
 * The skin the colliders must cover. For a bare procedural body that is the
 * body mesh alone; a fitted GLB also DRAWS its tunic, belt, trousers and
 * boots, and those sit outside the skin. Fitting to skin alone put the cape
 * inside the tunic (2026-11-22, first render: only the part below the tunic
 * hem was visible), so the fitters get every worn piece too.
 *
 * Garments share the body's skeleton (same bone order, same skinIndex /
 * skinWeight layout), so concatenating the attributes is enough — no retarget.
 */
function mergedWornSkin(body: SkinnedMesh, extra: readonly SkinnedMesh[]): BufferGeometry {
  const parts = [body, ...extra].filter((m) => {
    const g = m.geometry;
    return Boolean(g.getAttribute('position') && g.getAttribute('skinIndex') && g.getAttribute('skinWeight'));
  });
  if (parts.length === 1) return body.geometry;
  let count = 0;
  for (const m of parts) count += m.geometry.getAttribute('position').count;
  const position = new Float32Array(count * 3);
  const skinIndex = new Float32Array(count * 4);
  const skinWeight = new Float32Array(count * 4);
  let at = 0;
  for (const m of parts) {
    const g = m.geometry;
    const p = g.getAttribute('position');
    const si = g.getAttribute('skinIndex');
    const sw = g.getAttribute('skinWeight');
    position.set(p.array as Float32Array, at * 3);
    skinIndex.set(si.array as Float32Array, at * 4);
    skinWeight.set(sw.array as Float32Array, at * 4);
    at += p.count;
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(position, 3));
  geo.setAttribute('skinIndex', new BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new BufferAttribute(skinWeight, 4));
  geo.name = 'wildkinCloth:wornSkin';
  return geo;
}

export function wildkinClothColliders(
  body: SkinnedMesh,
  heightM: number,
  wornPieces: readonly SkinnedMesh[] = [],
): ClothCollider[] {
  const idx = m5Index(body);
  const radii = measuredJointRadii(body, idx);
  const radius = (m5Name: string): number => {
    const r = radii.get(m5Name) ?? 0.06;
    return Math.min(0.3, Math.max(0.02, r));
  };

  const segment = (id: string, bone: BipedBoneName, from: string, to: string): RestSegment => {
    const a = idx.bindPos(from);
    const b = idx.bindPos(to);
    return {
      id,
      bone,
      a: [a.x, a.y, a.z],
      b: [b.x, b.y, b.z],
      r0: radius(from),
      r1: radius(to),
    };
  };
  const ball = (id: string, bone: BipedBoneName, at: string): RestBall => {
    const c = idx.bindPos(at);
    return { id, bone, center: [c.x, c.y, c.z], r: radius(at) };
  };

  // Same ids as the biped rest pose, so the shared fitter and the cape's
  // collider list work untouched. Endpoints are M5 joints.
  const restPose: BipedRestPose = {
    segments: [
      // The chest reaches the neck base, not just the top vertebra: on this
      // rig the shoulder girdle is the gap between spine01 (1.212) and
      // neck01 (1.409), and a cape pinned below it hung from the waist (first
      // render, 2026-11-22).
      segment('torso.pelvis', 'pelvis', 'root', 'spine04'),
      segment('torso.chest', 'chest', 'spine03', 'neck01'),
      segment('neck', 'neck', 'neck01', 'neck03'),
      segment('armL.upper', 'upperArmL', 'upperarm01.L', 'lowerarm01.L'),
      segment('armL.fore', 'foreArmL', 'lowerarm01.L', 'wrist.L'),
      segment('handL.palm', 'handL', 'wrist.L', 'finger2-1.L'),
      segment('armR.upper', 'upperArmR', 'upperarm01.R', 'lowerarm01.R'),
      segment('armR.fore', 'foreArmR', 'lowerarm01.R', 'wrist.R'),
      segment('handR.palm', 'handR', 'wrist.R', 'finger2-1.R'),
      segment('legL.thigh', 'thighL', 'upperleg01.L', 'lowerleg01.L'),
      segment('legL.shin', 'shinL', 'lowerleg01.L', 'foot.L'),
      segment('footL', 'footL', 'foot.L', 'toe2-1.L'),
      segment('legR.thigh', 'thighR', 'upperleg01.R', 'lowerleg01.R'),
      segment('legR.shin', 'shinR', 'lowerleg01.R', 'foot.R'),
      segment('footR', 'footR', 'foot.R', 'toe2-1.R'),
    ],
    balls: [ball('head', 'head', 'head'), ball('deltoidL', 'upperArmL', 'upperarm01.L'), ball('deltoidR', 'upperArmR', 'upperarm01.R')],
  };

  // biped name → M5 bone index. `bipedClothColliders` walks its own parent/
  // child table through this map, so the neighbour rule that was measured on
  // the procedural body applies to M5 unchanged.
  const boneIndex = new Map<BipedBoneName, number>();
  for (const [biped, m5Name] of Object.entries(M5_BONE) as [BipedBoneName, string][]) {
    boneIndex.set(biped, idx.indexOf(m5Name));
  }

  // The frame is only read for the head collider's skull radius
  // (`bipedSkullRadiusM`); the M5 head is part of the drawn skin, and the
  // cape never tests against the head, so a stature-accurate frame is enough.
  const headY = idx.bindPos('head').y;
  const shoulderHalf = Math.abs(idx.bindPos('upperarm01.L').x);
  const frame: Frame = {
    heightFt: heightM / 0.3048,
    bulk: 1,
    headScale: 1,
    limbLengthFt: Math.max(0.1, headY * 0.55) / 0.3048,
    armLengthFt: Math.max(0.1, shoulderHalf * 2.6) / 0.3048,
    shoulderWidthFt: (shoulderHalf * 2) / 0.3048,
    stanceWidthFt: Math.max(0.05, Math.abs(idx.bindPos('foot.L').x) * 2) / 0.3048,
  };

  // JOINTS WITH NO BIPED NAME, in body terms. The shared fitter keys skin to
  // bones by NAME, so a joint the biped vocabulary does not have handed its
  // skin to no collider at all: measured 2026-11-24, 124 mm of back stood
  // outside the shell and the cape hung through it. Each such joint is now
  // declared on the section whose height span owns it, and the declaration is
  // CHECKED against the loaded rig (below), so a numbering change fails loudly
  // with a body part in the message instead of quietly holing the shell.
  const clothCover = new Map<number, BipedBoneName>();
  for (const { m5, biped, part } of COVER_JOINTS) {
    const i = idx.maybeIndex(m5);
    // a rig without that joint simply has no skin on it
    if (i === null) continue;
    const seg = restPose.segments.find((s) => s.bone === biped);
    if (!seg) {
      throw new Error(`wildkinCloth: no rest segment on the "${biped}" bone for M5's ${m5} (${part})`);
    }
    // the section's own height span, plus one end-cap: a joint AT an end (the
    // waist is torso.pelvis's B end and torso.chest's A end) is inside it
    const pad = 0.03 * heightM;
    const lo = Math.min(seg.a[1], seg.b[1]) - pad;
    const hi = Math.max(seg.a[1], seg.b[1]) + pad;
    const y = idx.bindPos(m5).y;
    if (y < lo || y > hi) {
      throw new Error(
        `wildkinCloth: M5's ${m5} (${part}) sits at y ${y.toFixed(3)} m, outside the "${biped}" section ` +
          `(y ${lo.toFixed(3)}-${hi.toFixed(3)}) that is supposed to cover it — the rig's joints moved, ` +
          'so the cover map is wrong',
      );
    }
    clothCover.set(i, biped);
  }

  const skin = mergedWornSkin(body, wornPieces);
  try {
    return bipedClothColliders(frame, restPose, boneIndex, skin, defaultClothMargins(heightM), clothCover);
  } finally {
    // the merged geometry is fitted once and thrown away; the source
    // geometries stay owned by the GLB
    if (skin !== body.geometry) skin.dispose();
  }
}

/**
 * The SHELL's own measure: how much of the drawn skin (body plus every worn
 * piece) stands outside every collider.
 *
 * WHY THIS EXISTS (2026-11-24). The cape is checked against the colliders
 * (`ClothGarment.measureClearance`), so a hole in the collider set is invisible
 * to that check — the sheet hangs "clear" of a shell that is a hand-width
 * inside the torso, and the mesh it cuts through is the one the player sees.
 * The owner's report was exactly that: the cloak still clips the torso/back.
 * This counts vertices farther than `toleranceM` outside their nearest collider
 * AND names the joint that dominates them, so a hole is a number and a joint
 * rather than a look.
 *
 * The fit in `bipedClothColliders` only grows a section to the skin whose
 * dominant BONE has a collider (or a neighbour of one). A skeleton with joints
 * the biped vocabulary does not name — M5 has five spine joints for the biped's
 * one chest and one pelvis — hands that skin to nobody, and every mid-torso
 * section keeps its small seed. Measure with this after any change to the
 * collider fit or to the joint map.
 */
export interface WildkinColliderCoverage {
  /** Vertices in the merged body + worn skin. */
  vertices: number;
  /** Distance a vertex may stand outside its nearest collider before it counts
   * as a hole, meters. */
  toleranceM: number;
  /** Vertices farther out than `toleranceM`. */
  uncovered: number;
  /** Of those, vertices dominated by a FINGER joint. Digits own no collider by
   * design (`bodyColliders` header: small, and every collider costs a test per
   * cloth point), so they are the one known hole in the shell — counted apart
   * so the assertion below can be exact about everything else. */
  digits: number;
  /** Deepest gap anywhere, meters, and the joint that holds it. */
  worstM: number;
  /** The bind-space joint that dominates the deepest gap, and the collider
   * nearest it (null when nothing is uncovered). */
  worstJoint: string | null;
  worstPiece: string | null;
  /** The same two, ignoring finger joints: the body the shell must cover. */
  worstShellM: number;
  worstShellJoint: string | null;
  /** Uncovered vertices per dominant joint (canonical M5 name). */
  byJoint: Record<string, number>;
}

/** Finger joints, which own no collider on purpose (see `digits` above). */
const FINGER_JOINT = /^finger\d-\d\.[LR]$/;

export function wildkinColliderCoverage(
  body: SkinnedMesh,
  wornPieces: readonly SkinnedMesh[],
  colliders: readonly ClothCollider[],
  toleranceM = 0.005,
): WildkinColliderCoverage {
  const out: WildkinColliderCoverage = {
    vertices: 0,
    toleranceM,
    uncovered: 0,
    digits: 0,
    worstM: 0,
    worstJoint: null,
    worstPiece: null,
    worstShellM: 0,
    worstShellJoint: null,
    byJoint: {},
  };
  const skin = mergedWornSkin(body, wornPieces);
  try {
    const pos = skin.getAttribute('position');
    const si = skin.getAttribute('skinIndex');
    const sw = skin.getAttribute('skinWeight');
    if (!pos || !si || !sw) return out;
    const caps = new Float32Array(colliders.length * CLOTH_COLLIDER_STRIDE);
    packRestColliders(colliders, caps);
    const bones = body.skeleton.bones;
    out.vertices = pos.count;
    for (let v = 0; v < pos.count; v++) {
      let bestK = 0;
      for (let k = 1; k < 4; k++) if (sw.getComponent(v, k) > sw.getComponent(v, bestK)) bestK = k;
      let d = Infinity;
      let piece = '';
      for (let i = 0; i < colliders.length; i++) {
        const di = colliderClearanceOf(caps, i, pos.getX(v), pos.getY(v), pos.getZ(v));
        if (di < d) {
          d = di;
          piece = colliders[i].id;
        }
      }
      if (d <= toleranceM) continue;
      const bone = bones[si.getComponent(v, bestK)];
      const joint = bone ? canonicalM5Name(bone.name) : '?';
      out.uncovered += 1;
      out.byJoint[joint] = (out.byJoint[joint] ?? 0) + 1;
      if (d > out.worstM) {
        out.worstM = d;
        out.worstJoint = joint;
        out.worstPiece = piece;
      }
      if (FINGER_JOINT.test(joint)) {
        out.digits += 1;
      } else if (d > out.worstShellM) {
        out.worstShellM = d;
        out.worstShellJoint = joint;
      }
    }
  } finally {
    if (skin !== body.geometry) skin.dispose();
  }
  return out;
}

export interface WildkinCape {
  colliders: ClothCollider[];
  panel: ClothPanel;
  /** How much of the drawn skin the colliders do not reach (see
   * `wildkinColliderCoverage`). */
  coverage: WildkinColliderCoverage;
  /** Rest-space points of the two clasps (the panel's two pins, in pin
   * order), so the props can be drawn exactly where the cloth is held. */
  clasps: { index: number; rest: [number, number, number] }[];
}

/**
 * The Wildkin cape's neckline: clasped at the shoulders, not sewn across the
 * whole shoulder line. Narrow (42% of the shoulder span) so the two clasps
 * are close enough that the sag between them reads as gathered cloth rather
 * than a slack sheet. The sheet hangs free below those two points — it is not
 * sewn along the shoulders.
 */
export const WILDKIN_CAPE_NECKLINE = { topWidth: 0.42, dip: 0.02, flareRows: 3 } as const;

/**
 * The cape cut for a Wildkin figure: the shared `capePanel` sized from this
 * body's colliders (shoulder line from the deltoids, hem at the calf), then
 * every rest point pushed clear of the body it hangs on.
 */
export function buildWildkinCape(
  body: SkinnedMesh,
  heightM: number,
  wornPieces: readonly SkinnedMesh[] = [],
): WildkinCape {
  const colliders = wildkinClothColliders(body, heightM, wornPieces);
  // Measured once per build on the same worn skin the fit used: a hole here is
  // a hole the cape's own clearance check cannot see (see the type above).
  const coverage = wildkinColliderCoverage(body, wornPieces, colliders);
  const panel = capePanel(colliders, heightM, {
    length: 'calf',
    neckline: WILDKIN_CAPE_NECKLINE,
    // The neckline is clasped at its two ends and nowhere else, so a cut laid
    // on one plane (the deepest chest section) has nothing holding its top
    // edge to the shoulder line: the glTF's spine sits near the back of the
    // torso, so that plane runs 10 cm behind the shoulder blades and the
    // clasps hung in the air behind the collar (browser review, 2026-11-22).
    followBack: true,
  });

  // `capePanel` already marches each rest point backwards out of the
  // colliders it touches. Verify that here against the FULL fitted set: a
  // foreign rig can have a section (a deltoid ball on a broader shoulder) that
  // the cape's own list does not carry, and a garment that starts inside the
  // body pops on its first frame.
  const caps = new Float32Array(colliders.length * CLOTH_COLLIDER_STRIDE);
  packRestColliders(colliders, caps);
  const step = 0.002 * heightM;
  for (let i = 0; i < panel.rows * panel.cols; i++) {
    const o = i * 3;
    let guard = 0;
    while (
      colliderClearance(caps, colliders.length, panel.rest[o], panel.rest[o + 1], panel.rest[o + 2]) <
        0.002 * heightM &&
      guard++ < 400
    ) {
      panel.rest[o + 2] -= step;
    }
    if (guard >= 400) {
      throw new Error('wildkinCloth: a cape rest point could not be cleared of the M5 body');
    }
  }
  const clasps = panel.pins.map((pin) => ({
    index: pin.index,
    rest: [panel.rest[pin.index * 3], panel.rest[pin.index * 3 + 1], panel.rest[pin.index * 3 + 2]] as [
      number,
      number,
      number,
    ],
  }));
  return { colliders, panel, coverage, clasps };
}
