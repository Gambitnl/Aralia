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
 * Last Sync: 26/11/2026, 00:46:27
 * Dependents: systems/entities3d/character/wildkinMetaHumanAdapter.ts
 * Imports: 5 files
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
import {
  SDF_BRICK_RES,
  SDF_BRICK_STRIDE,
  bakeClothSdfColliders,
  poseSdfBricks,
  sampleBrickUnit,
  sdfBakeNormalAt,
  sdfClearanceOf,
  type ClothSdfColliderSet,
  type SdfBrickSpec,
} from '../three/cloth/sdfColliders';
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
  // THE HIPS. M5 also carries one short joint per hip (`pelvis.L` / `pelvis.R`)
  // for the iliac skin between the waist and the thigh roots. The biped has one
  // pelvis bone, not one per side, so that skin had no candidate and was never
  // fitted. It was invisible while the margin was 20 mm; at a cloth thickness
  // those vertices stood 5.1 mm outside the shell (6 vertices, 4 on pelvis.R and
  // 2 on pelvis.L — live coverage, 2026-11-24). `torso.pelvis` spans exactly the
  // heights they sit at, so they belong to it.
  { m5: 'pelvis.L', biped: 'pelvis', part: 'left hip' },
  { m5: 'pelvis.R', biped: 'pelvis', part: 'right hip' },
  // THE BREASTS. M5 also carries one short joint per breast for the pectoral /
  // chest skin. They had no biped name, so that skin was never fitted; while the
  // chest section was inflated by the old coarse profile it sat inside the shell
  // by accident, and as soon as the profile got tight enough to follow the back
  // (PROFILE_KNOTS 8 → 32, 2026-11-24) four vertices stood 7 mm outside it. They
  // belong to torso.chest, which spans the same heights.
  { m5: 'breast.L', biped: 'chest', part: 'left breast / pectoral' },
  { m5: 'breast.R', biped: 'chest', part: 'right breast / pectoral' },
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
  // Every metacarpal and toe joint is declared on its palm/foot section so
  // bare-body coverage checks (`--hide leftBoot,rightBoot`) leave zero holes.
  ...[1, 2, 3, 4, 5].flatMap((n): CoverJoint[] => [
    { m5: `metacarpal${n}.L`, biped: 'handL', part: 'back of the hand' },
    { m5: `metacarpal${n}.R`, biped: 'handR', part: 'back of the hand' },
  ]),
  ...[1, 2, 3, 4, 5].flatMap((d) =>
    [1, 2, 3].flatMap((s): CoverJoint[] => [
      { m5: `toe${d}-${s}.L`, biped: 'footL', part: 'toes' },
      { m5: `toe${d}-${s}.R`, biped: 'footR', part: 'toes' },
    ]),
  ),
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

/** How a WORN piece may widen a collider section (`GG-688`'s fit lever).
 *
 * 'spill' (default, the historical behaviour) lets a worn vertex fall to a
 * neighbouring joint's section, the same rule body flesh uses.
 * 'own-bone' keeps a worn vertex on the section of its own dominant bone, so a
 * tunic skirt cannot widen the shin it hangs over. Measured 2026-12-04: the
 * difference is the shin's depth (see `wildkinClothClearance` on the same walk). */
export type WildkinWornFit = 'spill' | 'own-bone';

export function wildkinClothColliders(
  body: SkinnedMesh,
  heightM: number,
  wornPieces: readonly SkinnedMesh[] = [],
  wornFit: WildkinWornFit = 'spill',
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
  // collider list work untouched. Endpoints are M5 joints, EXCEPT the two trunk
  // axes (`torso.pelvis` and `torso.chest`) stand UPRIGHT (+Y) through their
  // joint origins instead of tilting along `spine05 -> spine04`: on M5 `spine05`
  // sits at z = -0.13 and `spine04` at z = -0.17 over just 8.3 cm of height, a
  // 28-degree backward pitch that slices horizontal belt/tunic rings diagonally
  // and turns every knot into a saw-tooth shelf sticking out of the stomach and
  // lower back (2026-11-25). Upright trunk axes give true horizontal cross-
  // sections, and the per-knot `(cx, cz)` centre offsets follow the spine's
  // natural S-curve cleanly without tilting the rings.
  const pelvisA = idx.bindPos('spine05');
  const pelvisB = idx.bindPos('spine04');
  const chestA = idx.bindPos('spine03');
  const chestB = idx.bindPos('neck01');
  const restPose: BipedRestPose = {
    segments: [
      {
        id: 'torso.pelvis',
        bone: 'pelvis',
        a: [pelvisA.x, pelvisA.y, pelvisA.z],
        b: [pelvisA.x, pelvisB.y, pelvisA.z],
        r0: radius('spine05'),
        r1: radius('spine04'),
      },
      {
        id: 'torso.chest',
        bone: 'chest',
        a: [chestA.x, chestA.y, chestA.z],
        b: [chestA.x, chestB.y, chestA.z],
        r0: radius('spine03'),
        r1: radius('neck01'),
      },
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
    // `mergedWornSkin` concatenates the BODY first, so the body's vertex count is
    // the index where the worn pieces start — the fit needs it to apply the
    // own-bone rule to the outfit only (`wornFromVertex` in bodyColliders).
    const wornFrom = wornFit === 'own-bone' && skin !== body.geometry ? body.geometry.getAttribute('position').count : undefined;
    return bipedClothColliders(frame, restPose, boneIndex, skin, defaultClothMargins(heightM), clothCover, wornFrom);
  } finally {
    // the merged geometry is fitted once and thrown away; the source
    // geometries stay owned by the GLB
    if (skin !== body.geometry) skin.dispose();
  }
}

/**
 * Bake the 18 Tier-0 bone-local 3D Signed Distance Field bricks (`sdfColliders.ts`)
 * for a Wildkin M5 character and its currently visible outfit pieces.
 *
 * Call while the skeleton is posed in its neutral standing reference pose:
 *   - Shoulders, lumbar hollow, and glutes bake with zero A-pose twist/swing.
 *   - `head` bakes the full skull, face and jaw (no flat ear-level pancake).
 *   - `handL` and `handR` include `wrist`, `metacarpal1..5`, and all five
 *     `finger1..5` chains so fingers carry real collision.
 *   - `footL` and `footR` bake the true heel, arch, toes and flat sole at `y = 0`
 *     with zero spherical end-caps plunging underground.
 *   - Connected-chain bone filtering prevents adjacent limbs (such as a hanging
 *     hand beside the thigh) from contaminating each other's SDF bricks.
 */
export function wildkinSdfColliders(
  body: SkinnedMesh,
  heightM: number,
  wornPieces: readonly SkinnedMesh[] = [],
  rootMatrixWorld?: Matrix4,
): ClothSdfColliderSet {
  const bones = body.skeleton.bones;
  const canonicalNames = bones.map((b) => canonicalM5Name(b.name));
  const idx = m5Index(body);
  const margins = defaultClothMargins(heightM);

  // Collect every bone index whose canonical name matches a predicate or whose
  // bone hierarchy descends from a named root (captures facial/jaw/eye joints
  // under `head`, all phalanges under `wrist.L/R`, and all toes under `foot.L/R`).
  const collectSet = (exactNames: readonly string[], prefixMatchers: readonly RegExp[] = [], subtreeRoots: readonly string[] = []): Set<number> => {
    const out = new Set<number>();
    const rootIdxSet = new Set<number>();
    for (const rName of subtreeRoots) {
      const ri = idx.maybeIndex(rName);
      if (ri !== null) rootIdxSet.add(ri);
    }
    const exactSet = new Set(exactNames);
    for (let i = 0; i < bones.length; i++) {
      const cn = canonicalNames[i];
      if (exactSet.has(cn) || prefixMatchers.some((re) => re.test(cn))) {
        out.add(i);
        continue;
      }
      if (rootIdxSet.size > 0) {
        let cur = bones[i].parent;
        while (cur && (cur as Bone).isBone) {
          const pi = bones.indexOf(cur as Bone);
          if (pi >= 0 && rootIdxSet.has(pi)) {
            out.add(i);
            break;
          }
          cur = cur.parent;
        }
      }
    }
    return out;
  };

  const union = (...sets: ReadonlySet<number>[]): Set<number> => {
    const u = new Set<number>();
    for (const s of sets) for (const v of s) u.add(v);
    return u;
  };

  const pelvisCore = collectSet(['root', 'pelvis.L', 'pelvis.R', 'spine05']);
  const waistCore = collectSet(['spine04', 'spine03']);
  const chestCore = collectSet(['spine02', 'spine01', 'breast.L', 'breast.R']);
  const neckCore = collectSet(['neck01', 'neck02', 'neck03']);
  const headCore = collectSet(['head', 'jaw'], [/^eye/i, /^ear/i, /^teeth/i, /^tongue/i], ['head']);

  const clavLCore = collectSet(['clavicle.L', 'shoulder01.L']);
  const clavRCore = collectSet(['clavicle.R', 'shoulder01.R']);
  const upArmLCore = collectSet(['upperarm01.L', 'upperarm02.L']);
  const upArmRCore = collectSet(['upperarm01.R', 'upperarm02.R']);
  const foreArmLCore = collectSet(['lowerarm01.L', 'lowerarm02.L']);
  const foreArmRCore = collectSet(['lowerarm01.R', 'lowerarm02.R']);
  const handLCore = collectSet(['wrist.L'], [/^metacarpal\d\.L$/, /^finger\d-\d\.L$/], ['wrist.L']);
  const handRCore = collectSet(['wrist.R'], [/^metacarpal\d\.R$/, /^finger\d-\d\.R$/], ['wrist.R']);

  const thighLCore = collectSet(['upperleg01.L', 'upperleg02.L']);
  const thighRCore = collectSet(['upperleg01.R', 'upperleg02.R']);
  const shinLCore = collectSet(['lowerleg01.L', 'lowerleg02.L']);
  const shinRCore = collectSet(['lowerleg01.R', 'lowerleg02.R']);
  const footLCore = collectSet(['foot.L'], [/^toe\d-\d\.L$/], ['foot.L']);
  const footRCore = collectSet(['foot.R'], [/^toe\d-\d\.R$/], ['foot.R']);

  const rootWorld = rootMatrixWorld ?? new Matrix4().identity();
  const rootInv = rootWorld.clone().invert();
  const boneRootPos = (m5Name: string): Vector3 =>
    new Vector3().setFromMatrixPosition(
      new Matrix4().multiplyMatrices(rootInv, bones[idx.indexOf(m5Name)].matrixWorld),
    );
  const hipLPt = boneRootPos('upperleg01.L');
  const hipRPt = boneRootPos('upperleg01.R');
  const hipY = Math.min(hipLPt.y, hipRPt.y);
  const ankleY = Math.max(boneRootPos('foot.L').y, boneRootPos('foot.R').y);
  const clavY = Math.min(boneRootPos('clavicle.L').y, boneRootPos('clavicle.R').y);
  const spine05Y = idx.maybeIndex('spine05') !== null ? boneRootPos('spine05').y : hipY;
  const spine04Y = idx.maybeIndex('spine04') !== null ? boneRootPos('spine04').y : hipY + 0.08;
  const spine03Y = idx.maybeIndex('spine03') !== null ? boneRootPos('spine03').y : spine04Y + 0.065;
  const spine02Y = idx.maybeIndex('spine02') !== null ? boneRootPos('spine02').y : spine03Y + 0.055;

  // Hero MetaHuman Tier-0 cloth margins (~2.5-3.0 mm on 1.64 m): flush skin and
  // garment contact with just real cloth half-thickness so the collision shell
  // hugs the actual face, chainmail, shoulders, and limbs without an air gap.
  const sdfTorsoMargin = 0.0018 * heightM;
  const sdfLimbMargin = 0.0015 * heightM;

  // Keep `torso.pelvis` focused on the pelvis, glutes, and narrow midline crotch
  // bridge (`hipY - 0.065`, `|x| <= 0.085`). Baking upper-thigh vertices down to
  // the tunic hem onto the static `spine05` brick left two "ghost thighs" hanging
  // in mid-air whenever the legs spread wide (e.g. a split or high kick); the
  // left and right thighs + tunic sides belong to `legL.thigh` and `legR.thigh`.
  const midlineSkirtMinY = measureMidlineSkirtHemY(wornPieces, bones, body.skeleton.boneInverses, rootInv, hipY);
  const pelvisMinY = midlineSkirtMinY !== null ? Math.max(midlineSkirtMinY - 0.015, hipY - 0.065) : hipY - 0.065;

  // Ordered from extremities (`0.25`) -> lower limbs (`0.50`) -> upper limbs &
  // head (`0.75`) -> clavicles (`0.85`) -> articulated 3-part trunk LAST (`1.00`),
  // so sequential projection in `contactResolveSdf` always gives the spine/pelvis
  // final priority when a swinging arm or thigh pinches cloth against the body.
  const specs: SdfBrickSpec[] = [
    {
      id: 'footL',
      boneIndex: idx.indexOf('foot.L'),
      coreBones: footLCore,
      extraCoreBonesBelowMaxY: shinLCore,
      extraCoreMaxY: ankleY + 0.025,
      maxRootY: ankleY + 0.03,
      chainBones: union(footLCore, shinLCore),
      margin: sdfLimbMargin,
      pushWeight: 0.25,
    },
    {
      id: 'footR',
      boneIndex: idx.indexOf('foot.R'),
      coreBones: footRCore,
      extraCoreBonesBelowMaxY: shinRCore,
      extraCoreMaxY: ankleY + 0.025,
      maxRootY: ankleY + 0.03,
      chainBones: union(footRCore, shinRCore),
      margin: sdfLimbMargin,
      pushWeight: 0.25,
    },
    {
      id: 'handL.palm',
      boneIndex: idx.indexOf('wrist.L'),
      coreBones: handLCore,
      chainBones: union(handLCore, foreArmLCore),
      margin: sdfLimbMargin,
      pushWeight: 0.25,
    },
    {
      id: 'handR.palm',
      boneIndex: idx.indexOf('wrist.R'),
      coreBones: handRCore,
      chainBones: union(handRCore, foreArmRCore),
      margin: sdfLimbMargin,
      pushWeight: 0.25,
    },
    {
      id: 'legL.shin',
      boneIndex: idx.indexOf('lowerleg01.L'),
      coreBones: shinLCore,
      extraCoreBonesAboveMinY: footLCore,
      extraCoreMinY: Math.max(0.02, ankleY - 0.04),
      minRootY: Math.max(0.02, ankleY - 0.03),
      chainBones: union(shinLCore, thighLCore, footLCore),
      margin: sdfLimbMargin,
      pushWeight: 0.5,
    },
    {
      id: 'legR.shin',
      boneIndex: idx.indexOf('lowerleg01.R'),
      coreBones: shinRCore,
      extraCoreBonesAboveMinY: footRCore,
      extraCoreMinY: Math.max(0.02, ankleY - 0.04),
      minRootY: Math.max(0.02, ankleY - 0.03),
      chainBones: union(shinRCore, thighRCore, footRCore),
      margin: sdfLimbMargin,
      pushWeight: 0.5,
    },
    {
      id: 'armL.fore',
      boneIndex: idx.indexOf('lowerarm01.L'),
      coreBones: foreArmLCore,
      chainBones: union(foreArmLCore, upArmLCore, handLCore),
      margin: sdfLimbMargin,
      pushWeight: 0.5,
    },
    {
      id: 'armR.fore',
      boneIndex: idx.indexOf('lowerarm01.R'),
      coreBones: foreArmRCore,
      chainBones: union(foreArmRCore, upArmRCore, handRCore),
      margin: sdfLimbMargin,
      pushWeight: 0.5,
    },
    {
      id: 'legL.thigh',
      boneIndex: idx.indexOf('upperleg01.L'),
      coreBones: thighLCore,
      extraCoreBonesAboveMinY: midlineSkirtMinY !== null ? union(pelvisCore, thighRCore) : undefined,
      extraCoreMinY: midlineSkirtMinY !== null ? pelvisMinY : undefined,
      extraCoreMinX: midlineSkirtMinY !== null ? -0.09 : undefined,
      chainBones: union(thighLCore, thighRCore, pelvisCore, waistCore, shinLCore),
      margin: sdfLimbMargin,
      pushWeight: 0.78,
      maxRootY: hipY + 0.025,
      minRootX: midlineSkirtMinY !== null ? -0.075 : -0.045,
    },
    {
      id: 'legR.thigh',
      boneIndex: idx.indexOf('upperleg01.R'),
      coreBones: thighRCore,
      extraCoreBonesAboveMinY: midlineSkirtMinY !== null ? union(pelvisCore, thighLCore) : undefined,
      extraCoreMinY: midlineSkirtMinY !== null ? pelvisMinY : undefined,
      extraCoreMaxX: midlineSkirtMinY !== null ? 0.09 : undefined,
      chainBones: union(thighRCore, thighLCore, pelvisCore, waistCore, shinRCore),
      margin: sdfLimbMargin,
      pushWeight: 0.78,
      maxRootY: hipY + 0.025,
      maxRootX: midlineSkirtMinY !== null ? 0.075 : 0.045,
    },
    {
      id: 'armL.upper',
      boneIndex: idx.indexOf('upperarm01.L'),
      coreBones: upArmLCore,
      chainBones: union(upArmLCore, clavLCore, chestCore, foreArmLCore),
      margin: sdfLimbMargin,
      pushWeight: 0.75,
    },
    {
      id: 'armR.upper',
      boneIndex: idx.indexOf('upperarm01.R'),
      coreBones: upArmRCore,
      chainBones: union(upArmRCore, clavRCore, chestCore, foreArmRCore),
      margin: sdfLimbMargin,
      pushWeight: 0.75,
    },
    {
      id: 'head',
      boneIndex: idx.indexOf('head'),
      coreBones: headCore,
      chainBones: union(headCore, neckCore),
      margin: sdfLimbMargin,
      pushWeight: 0.75,
    },
    {
      id: 'neck',
      boneIndex: idx.indexOf('neck01'),
      coreBones: neckCore,
      chainBones: union(neckCore, chestCore, headCore, clavLCore, clavRCore),
      margin: sdfTorsoMargin,
      pushWeight: 0.85,
    },
    {
      id: 'clavicleL',
      boneIndex: idx.indexOf('clavicle.L'),
      coreBones: clavLCore,
      coreWeightThreshold: 0.18,
      extraCoreBonesAboveMinY: union(chestCore, upArmLCore),
      extraCoreMinY: clavY - 0.09,
      extraCoreMinX: 0.02,
      chainBones: union(clavLCore, chestCore, neckCore, upArmLCore),
      margin: sdfTorsoMargin,
      pushWeight: 0.88,
      minRootX: -0.015,
    },
    {
      id: 'clavicleR',
      boneIndex: idx.indexOf('clavicle.R'),
      coreBones: clavRCore,
      coreWeightThreshold: 0.18,
      extraCoreBonesAboveMinY: union(chestCore, upArmRCore),
      extraCoreMinY: clavY - 0.09,
      extraCoreMaxX: -0.02,
      chainBones: union(clavRCore, chestCore, neckCore, upArmRCore),
      margin: sdfTorsoMargin,
      pushWeight: 0.88,
      maxRootX: 0.015,
    },
    // Tight intervertebral Y bounds keep each trunk SDF brick locked to its own
    // anatomical segment (~1.5-2 cm seam overlap) so deep forward waist bends never
    // swing lower-back or pelvis bricks out as protruding ghost shelves.
    {
      id: 'torso.pelvis',
      boneIndex: idx.maybeIndex('spine05') ?? idx.indexOf('root'),
      coreBones: pelvisCore,
      extraCoreBonesAboveMinY: union(thighLCore, thighRCore),
      extraCoreMinY: pelvisMinY,
      extraCoreMinX: -0.085,
      extraCoreMaxX: 0.085,
      chainBones: union(pelvisCore, waistCore, thighLCore, thighRCore),
      margin: sdfTorsoMargin,
      pushWeight: 1.0,
      minRootY: pelvisMinY,
      maxRootY: spine04Y + 0.015,
    },
    {
      id: 'torso.waist',
      boneIndex: idx.maybeIndex('spine04') ?? idx.indexOf('spine03'),
      coreBones: waistCore,
      extraCoreBonesAboveMinY: pelvisCore,
      extraCoreMinY: spine05Y + 0.005,
      chainBones: union(waistCore, pelvisCore, chestCore),
      margin: sdfTorsoMargin,
      pushWeight: 1.0,
      minRootY: spine05Y - 0.005,
      maxRootY: spine02Y + 0.015,
    },
    {
      id: 'torso.chest',
      boneIndex: idx.indexOf('spine01'),
      coreBones: chestCore,
      extraCoreBonesBelowMaxY: waistCore,
      extraCoreMaxY: clavY,
      chainBones: union(chestCore, waistCore, neckCore, clavLCore, clavRCore, upArmLCore, upArmRCore),
      margin: sdfTorsoMargin,
      pushWeight: 1.0,
      minRootY: spine03Y - 0.015,
    },
  ];

  return bakeClothSdfColliders([body, ...wornPieces], bones, body.skeleton.boneInverses, rootWorld, specs);
}

/**
 * Detect whether any visible worn garment (such as `Viking tunic`) forms a skirt
 * across `|x| < 0.045` below the hip crotch (`y < hipY - 0.075`), returning its
 * lowest midline Y in posed root meters (or `null` on bare body / split trousers).
 */
function measureMidlineSkirtHemY(
  wornPieces: readonly SkinnedMesh[],
  bones: readonly Bone[],
  boneInverses: readonly Matrix4[],
  rootInv: Matrix4,
  hipY: number,
): number | null {
  if (wornPieces.length === 0) return null;
  const skinMats = bones.map((b, bi) => {
    const m = new Matrix4();
    const inv = boneInverses[bi];
    if (b && inv) m.multiplyMatrices(rootInv, b.matrixWorld).multiply(inv);
    return m.elements;
  });
  let minY = Infinity;
  let hits = 0;
  for (const wm of wornPieces) {
    const g = wm.geometry;
    const p = g.getAttribute('position');
    const si = g.getAttribute('skinIndex');
    const sw = g.getAttribute('skinWeight');
    if (!p || !si || !sw) continue;
    for (let v = 0; v < p.count; v++) {
      const bx = p.getX(v), by = p.getY(v), bz = p.getZ(v);
      let px = 0, py = 0, wSum = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(v, k);
        const bi = si.getComponent(v, k);
        if (w > 0 && bi >= 0 && bi < skinMats.length) {
          const e = skinMats[bi];
          px += w * (e[0] * bx + e[4] * by + e[8] * bz + e[12]);
          py += w * (e[1] * bx + e[5] * by + e[9] * bz + e[13]);
          wSum += w;
        }
      }
      if (wSum > 1e-6 && Math.abs(wSum - 1) > 1e-3) {
        px /= wSum; py /= wSum;
      }
      if (Math.abs(px) < 0.045 && py < hipY - 0.075 && py >= 0.30 * hipY) {
        hits++;
        if (py < minY) minY = py;
      }
    }
  }
  return hits >= 12 && Number.isFinite(minY) ? minY : null;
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
  sdf: ClothSdfColliderSet;
  panel: ClothPanel;
  /** How much of the drawn skin the colliders do not reach (see
   * `wildkinColliderCoverage`). */
  coverage: WildkinColliderCoverage;
  /** Rest-space points + outward bind-space surface normals of the two clasps
   * (the panel's two pins, in pin order), so the brass brooches sit flush on the
   * front of the clavicles (front-clasped cut) over both worn tunics and bare
   * skin. */
  clasps: { index: number; rest: [number, number, number]; outward: [number, number, number] }[];
  /** Bind-space polyline (`chest` bone frame) of the leather/bronze collar tie
   * connecting the two brooches around the front of the neck. */
  collarCord: [number, number, number][];
  /** Where each clasp ended up against the DRAWN surface on ITS OWN side,
   * measured at build time on the fitted worn skin: the surface z nearest it
   * (the front on a front-clasped cape), the clasp's own rest z, and their gap
   * (m; positive = the clasp floats off the surface, 0 = on it). `null` surface
   * means no worn vertex was close enough to sample, and the clasp kept the
   * collider's cut. This is the number a clasp review reads — "outside every
   * collider" is not the same as "on the chest". */
  claspSeat: { index: number; rearZ: number; restZ: number; gapM: number }[];
}

/**
 * The Wildkin cape's neckline: CLASPED ON THE FRONT OF THE CLAVICLES and carried
 * over the shoulders (owner review, 2026-11-26, with a reference of a chest-
 * brooched cloak).
 *
 * WHAT CHANGED AND WHY. The neckline used to be a narrow band (42% of the
 * shoulder span) across the UPPER BACK with both clasps pinned behind the
 * collar. Two things were wrong with it on review: the brooches were on the back
 * of the figure, and the narrow band had to fan out to the full shoulder span in
 * a few rows, which bunched the sheet into a hard vertical crease beside the
 * neck. The cut is now wide (72% of the shoulder span) so the two clasps stand on
 * the clavicles with only a shallow sag between them, and the top row's outer
 * columns form a SHOULDER YOKE (`frontClasp`): they sweep forward over the crest
 * to the front of the chest, where the end points sit as the clasps. Every row
 * below the yoke still hangs free from the upper back — nothing is sewn along the
 * shoulder line, which is the owner's rule for this cape.
 */
export const WILDKIN_CAPE_NECKLINE = {
  topWidth: 0.72,
  dip: 0.012,
  flareRows: 2,
  collarBand: false,
  frontClasp: true,
  yokeRows: 4,
  claspDrop: 0.018,
  yokeCrest: 0,
} as const;

/**
 * The cape cut for a Wildkin figure: sized from this body's colliders, cut on a
 * fine ~23.8 mm hero cloth grid (`spacingFactor: 0.0145`, ~720 points, <0.6 mm
 * curvature chord error with edge+centroid SDF contact) and a seated nape collar
 * band + front neck tie between the two shoulder brooches so fast combat spins
 * never flip the top edge over the head, while every row below `row 0` flows
 * inextensibly against the live-skinned 3D SDF.
 */
export function buildWildkinCape(
  body: SkinnedMesh,
  heightM: number,
  wornPieces: readonly SkinnedMesh[] = [],
  rootMatrixWorld?: Matrix4,
  /** Cut / fit variants (2026-12-04, GG-688). Defaults are the shipped cape. */
  options: { length?: 'knee' | 'calf'; wornFit?: WildkinWornFit } = {},
): WildkinCape {
  const rootWorld = rootMatrixWorld ?? new Matrix4().identity();
  const rootInverse = rootWorld.clone().invert();
  const colliders = wildkinClothColliders(body, heightM, wornPieces, options.wornFit ?? 'spill');
  const sdf = wildkinSdfColliders(body, heightM, wornPieces, rootWorld);
  const coverage = wildkinColliderCoverage(body, wornPieces, colliders);
  const panel = capePanel(colliders, heightM, {
    // 'calf' puts the hem through the shin's own sweep (GG-688); 'knee' lifts it
    // above the sweep. Both cuts are measured by `wildkinClothClearance.mjs`.
    length: options.length ?? 'calf',
    neckline: WILDKIN_CAPE_NECKLINE,
    followBack: true,
    spacingFactor: 0.0145,
    // A hero cloak, not a knight's shoulder cape: the hem hangs wider than the
    // arms instead of falling between them (owner review, 2026-11-26). The extra
    // width is cut, not stretched, so the solver gets a wider sheet with the same
    // grid density.
    hemSpread: 1.75,
    // ... and it wraps round the sides rather than standing out as a board: a
    // wide flat sheet folds itself into hard vertical creases, a wide curved one
    // drapes. ~80 degrees of arc at the hem, nothing at the collar.
    wrapAngle: 1.2,
    slack: 1.12,
  });
  const frontClasp = WILDKIN_CAPE_NECKLINE.frontClasp === true;

  // Map between `panel.rest` (chest bind space, multiplied by `bones[chest].matrixWorld *
  // boneInverses[chest]` on frame 0 and on pin updates) and posed root space (where `sdf`
  // bricks live at bake time).
  const idx = m5Index(body);
  const chestBoneIdx = idx.indexOf(M5_BONE.chest!);
  const chestRootMat = new Matrix4()
    .multiplyMatrices(rootInverse, body.skeleton.bones[chestBoneIdx].matrixWorld)
    .multiply(body.skeleton.boneInverses[chestBoneIdx]);
  const chestRootInv = chestRootMat.clone().invert();

  // Pose SDF bricks and any dynamic skirt-bridge bands in root space (`rootWorld = Identity`
  // relative to bake root space) so initial drape seating clears both body and tunic skirt.
  const identityBones = body.skeleton.bones.map((b) => {
    const fake = { matrixWorld: new Matrix4().multiplyMatrices(rootInverse, b.matrixWorld) } as unknown as Bone;
    return fake;
  });
  const sdfMeta = new Float32Array(sdf.bricks.length * SDF_BRICK_STRIDE);
  poseSdfBricks(sdf.bricks, identityBones, sdfMeta, 0, [
    4 * SDF_BRICK_RES,
    4 * SDF_BRICK_RES,
    Math.max(1, Math.ceil(sdf.bricks.length / 16)) * SDF_BRICK_RES,
  ]);

  const minSdfClearanceRoot = (px: number, py: number, pz: number): number => {
    let best = Infinity;
    for (let k = 0; k < sdf.bricks.length; k++) {
      const dk = sdfClearanceOf(sdf.bricks[k], sdfMeta, k, px, py, pz);
      if (dk < best) best = dk;
    }
    return best;
  };

  // Find the exact rear `d = 0` skin/garment Z at `(x, y)` on the 3-part trunk SDF bricks.
  const chestBrick = sdf.bricks.find((b) => b.id === 'torso.chest');
  const waistBrick = sdf.bricks.find((b) => b.id === 'torso.waist');
  const pelvisBrick = sdf.bricks.find((b) => b.id === 'torso.pelvis');
  const clavicleLBrick = sdf.bricks.find((b) => b.id === 'clavicleL');
  const clavicleRBrick = sdf.bricks.find((b) => b.id === 'clavicleR');

  /**
   * The drawn surface Z at `(x, y)` along a ray entering the brick from its
   * `dir` face: `-1` from the BACK (the rear face the cape hangs off), `+1` from
   * the FRONT (the face a front-clasped brooch sits on). One sampler with a
   * direction, because a rear and a front version written apart drift: the front
   * sampler exists only because the clasps moved from the back of the shoulders
   * to the front of the clavicles (2026-11-26).
   */
  const sdfSurfaceZ = (
    bricks: readonly (typeof chestBrick)[],
    x: number,
    y: number,
    dir: 1 | -1,
  ): number | null => {
    let best: number | null = null;
    const from = dir < 0 ? 0.06 : 0.94;
    const to = dir < 0 ? 0.66 : 0.34;
    for (const brick of bricks) {
      if (!brick) continue;
      const ux = (x - brick.min[0]) / brick.size[0];
      const uy = (y - brick.min[1]) / brick.size[1];
      // A clasp sits at the OUTER edge of the clavicle, near the edge of the
      // brick that holds it; 0.06-0.94 left it unsampled and the brooch fell
      // back to the collider cut, a hand-width off the tunic (2026-11-26).
      if (ux < 0.01 || ux > 0.99 || uy < 0.01 || uy > 0.99) continue;
      let prevU = from;
      let prevD = sampleBrickUnit(brick, ux, uy, from);
      for (let s = 1; s <= 48; s++) {
        const uz = from + ((to - from) * s) / 48;
        const d = sampleBrickUnit(brick, ux, uy, uz);
        if (d <= 0) {
          const t = prevD / Math.max(1e-6, prevD - d);
          const hitZ =
            brick.min[2] + (prevU + (uz - prevU) * Math.max(0, Math.min(1, t))) * brick.size[2];
          if (best === null || (dir < 0 ? hitZ < best : hitZ > best)) best = hitZ;
          break;
        }
        prevU = uz;
        prevD = d;
      }
    }
    return best;
  };
  const rearSdfSurfaceZ = (x: number, y: number): number | null =>
    sdfSurfaceZ([chestBrick, waistBrick, pelvisBrick], x, y, -1);
  const frontSdfSurfaceZ = (x: number, y: number): number | null =>
    sdfSurfaceZ([chestBrick, clavicleLBrick, clavicleRBrick], x, y, 1);

  const cols = panel.cols;
  const pinSet = new Set(panel.pins.map((p) => p.index));
  const broochIndices = new Set([0, cols - 1]);
  const torsoMargin = chestBrick?.margin ?? 0.004 * heightM;
  const pRoot = new Vector3();
  const step = 0.002 * heightM;

  // Seat upper-back & waist rows onto the real posed SDF back contour, then
  // ensure every free cloth point starts outside `d = margin` while the two
  // corner clasps (and collar band along row 0) sit cleanly against the nape.
  const seatRows = Math.min(Math.round(panel.rows * 0.32), panel.rows);
  // The yoke columns the cut marked: their points belong over the shoulder, so
  // the upper-back seating below must not touch them.
  const yokeRowsN = panel.yoke?.rows ?? 0;
  const claspSeat: { index: number; rearZ: number; restZ: number; gapM: number }[] = [];

  for (let r = 0; r < panel.rows; r++) {
    const w = r < seatRows ? Math.pow(1 - r / seatRows, 1.25) : 0;
    for (let c = 0; c < cols; c++) {
      const idxPt = r * cols + c;
      const o = idxPt * 3;
      pRoot.set(panel.rest[o], panel.rest[o + 1], panel.rest[o + 2]).applyMatrix4(chestRootMat);
      const isPin = pinSet.has(idxPt);
      const isBrooch = broochIndices.has(idxPt);
      const yokePoint = yokeRowsN > 0 && r < yokeRowsN;
      const seatRow = isPin || w > 0;
      const rearZ = (isPin || (seatRow && !yokePoint)) ? rearSdfSurfaceZ(pRoot.x, pRoot.y) : null;
      const frontZ = isPin && frontClasp ? frontSdfSurfaceZ(pRoot.x, pRoot.y) : null;
      // The top edge runs from the nape ROUND TO THE FRONT of the clavicle, so a
      // pin is seated on whichever face it is already ON. A pin half-way over the
      // shoulder belongs to the yoke, and snapping it to either face would drag
      // the U through the body — that is a crease, not a seat. `0.05 m` is the
      // band in which a pin is genuinely lying against a face.
      const dFront = frontZ === null ? Infinity : Math.abs(pRoot.z - frontZ);
      const dRear = rearZ === null ? Infinity : Math.abs(pRoot.z - rearZ);
      const onFront =
        isPin && frontClasp && (isBrooch ? frontZ !== null : dFront < dRear && dFront < 0.05);
      const onRear = isPin && !onFront && rearZ !== null && pRoot.z <= rearZ + 0.025;

      if (onFront && frontZ !== null) {
        // Seat the front clavicle clasps 2.0 mm proud of the drawn tunic/skin
        // so the brass brooches rest flush on the chest.
        pRoot.z = frontZ + 0.0020;
      } else if (onRear && rearZ !== null) {
        // Corner brooches sit 2.0 mm off d=0 tunic; collar-band middle points sit 3.5 mm off.
        pRoot.z = rearZ - (isBrooch ? 0.0020 : 0.0035);
      } else if (rearZ !== null && w > 0) {
        const targetZ = rearZ - (torsoMargin + 0.0010);
        pRoot.z += (targetZ - pRoot.z) * w;
      }

      if (!isPin) {
        let guard = 0;
        if (yokePoint) {
          // A yoke point is LEFT WHERE THE CUT PUT IT. It crosses the shoulder,
          // and what it crosses there is a raised tunic pauldron: lifting the
          // points that happen to be inside it raised exactly those, and the top
          // edge came out serrated with little fins over each shoulder (browser
          // review, 2026-11-26). The cloth contact pass pushes what is inside
          // back out on the first frame, which is a correction with no velocity,
          // and rows 1+ are simulated so they settle onto the pauldron.
        } else {
          while (minSdfClearanceRoot(pRoot.x, pRoot.y, pRoot.z) < 0.002 && guard++ < 300) {
            pRoot.z -= step;
          }
        }
      } else {
        if (!frontClasp) {
          let guard = 0;
          while (minSdfClearanceRoot(pRoot.x, pRoot.y, pRoot.z) < -(torsoMargin - 0.002) && guard++ < 200) {
            pRoot.z -= 0.0005;
          }
        }
        if (isBrooch) {
          const surface = onFront ? frontZ : rearZ;
          claspSeat.push({
            index: idxPt,
            rearZ: surface ?? Number.NaN,
            restZ: pRoot.z,
            gapM:
              surface === null
                ? Number.NaN
                : onFront
                  ? pRoot.z - surface
                  : surface - pRoot.z,
          });
        }
      }

      pRoot.applyMatrix4(chestRootInv);
      panel.rest[o] = pRoot.x;
      panel.rest[o + 1] = pRoot.y;
      panel.rest[o + 2] = pRoot.z;
    }
  }

  // Monotonic hang envelope: prevent `panel.rest` from stepping abruptly +Z
  // underneath an overhanging garment edge (such as the Viking Tunic skirt hem
  // at y ~ 0.71 m), which otherwise bakes a horizontal shelf fold under the hem
  // on frame 0 in idle.
  const prevColRoot = new Vector3();
  for (let c = 0; c < cols; c++) {
    prevColRoot.set(panel.rest[c * 3], panel.rest[c * 3 + 1], panel.rest[c * 3 + 2]).applyMatrix4(chestRootMat);
    for (let r = 1; r < panel.rows; r++) {
      const idxPt = r * cols + c;
      if (pinSet.has(idxPt)) continue;
      const o = idxPt * 3;
      pRoot.set(panel.rest[o], panel.rest[o + 1], panel.rest[o + 2]).applyMatrix4(chestRootMat);
      const dy = Math.max(0.005, prevColRoot.y - pRoot.y);
      const maxZ = prevColRoot.z + 0.18 * dy;
      if (pRoot.z > maxZ) {
        pRoot.z = maxZ;
        let guard = 0;
        while (minSdfClearanceRoot(pRoot.x, pRoot.y, pRoot.z) < 0.002 && guard++ < 150) {
          pRoot.z -= step;
        }
        prevColRoot.copy(pRoot);
        pRoot.applyMatrix4(chestRootInv);
        panel.rest[o] = pRoot.x;
        panel.rest[o + 1] = pRoot.y;
        panel.rest[o + 2] = pRoot.z;
      } else {
        prevColRoot.copy(pRoot);
      }
    }
  }

  // Only the two corner pins (`0` and `cols - 1`) carry physical brass brooches
  const broochPins = panel.pins.slice(0, 2);
  const clasps = broochPins.map((pin) => {
    const o = pin.index * 3;
    const restPt: [number, number, number] = [panel.rest[o], panel.rest[o + 1], panel.rest[o + 2]];
    pRoot.set(restPt[0], restPt[1], restPt[2]).applyMatrix4(chestRootMat);
    const nRoot = sdfBakeNormalAt(sdf, pRoot.x, pRoot.y, pRoot.z, 'torso.chest');
    // The disc faces cleanly out of the surface it is pinned to: the FRONT of the
    // chest on a front-clasped cape, the upper back otherwise. The lateral
    // component is damped so a brooch near the clavicle's edge cannot tilt on edge
    // with the scapula's curvature.
    if (frontClasp) {
      if (nRoot.z < 0.35) nRoot.z = 0.85;
    } else if (nRoot.z > -0.35) {
      nRoot.z = -0.85;
    }
    nRoot.x *= 0.4;
    nRoot.normalize();
    const nBind = nRoot.transformDirection(chestRootInv).normalize();
    return {
      index: pin.index,
      rest: restPt,
      outward: [nBind.x, nBind.y, nBind.z] as [number, number, number],
    };
  });

  // Build a 17-point collar tie strap in `chest` bind space wrapping from clasp 0
  // around the sides and front hollow of the collar (`+Z`) to clasp 1, seated 3.5 mm
  // proud of the neck/chest SDF surface so it sits naturally on tunic or bare skin.
  const neckBrick = sdf.bricks.find((b) => b.id === 'neck');
  const collarCord: [number, number, number][] = [];
  if (frontClasp && clasps.length === 2) {
    // A strap ACROSS THE CHEST between the two front brooches, seated on the drawn
    // front: the reference's harness. With the clasps on the clavicles the old
    // back-to-back loop would have had to pass through the neck.
    const f0 = new Vector3(...clasps[0].rest).applyMatrix4(chestRootMat);
    const f1 = new Vector3(...clasps[1].rest).applyMatrix4(chestRootMat);
    const segs = 14;
    for (let s = 0; s <= segs; s++) {
      const u = s / segs;
      const px = f0.x + (f1.x - f0.x) * u;
      const py = f0.y + (f1.y - f0.y) * u - 0.012 * heightM * Math.sin(Math.PI * u);
      const surf = frontSdfSurfaceZ(px, py);
      pRoot.set(px, py, surf === null ? f0.z + (f1.z - f0.z) * u : surf + 0.004);
      pRoot.applyMatrix4(chestRootInv);
      collarCord.push([pRoot.x, pRoot.y, pRoot.z]);
    }
  } else if (clasps.length === 2) {
    const c0 = new Vector3(...clasps[0].rest).applyMatrix4(chestRootMat);
    const c1 = new Vector3(...clasps[1].rest).applyMatrix4(chestRootMat);
    const midX = 0.5 * (c0.x + c1.x);
    const halfSpan = Math.max(0.055, 0.5 * Math.abs(c1.x - c0.x) * 1.08);
    const signX = c1.x >= c0.x ? 1 : -1;
    const cordSegs = 16;
    for (let s = 0; s <= cordSegs; s++) {
      const u = s / cordSegs;
      if (s === 0) {
        collarCord.push([...clasps[0].rest]);
        continue;
      }
      if (s === cordSegs) {
        collarCord.push([...clasps[1].rest]);
        continue;
      }
      const ang = Math.PI * (1 - u); // pi (clasp 0) -> pi/2 (front throat) -> 0 (clasp 1)
      const sinA = Math.sin(ang);
      const cosA = Math.cos(ang); // -1 at s=0 (clasp 0) -> +1 at s=cordSegs (clasp 1)
      const rx = midX + signX * cosA * halfSpan;
      const ry = (1 - u) * c0.y + u * c1.y - 0.028 * sinA;
      let rz = (1 - u) * c0.z + u * c1.z + 0.135 * sinA;
      // Push outward radially from neck center `(midX, ry, 0.01)` until clear of neck & chest SDF
      const cx = rx - midX;
      const cz = rz - 0.005;
      const rLen = Math.hypot(cx, cz) || 1;
      const dx = cx / rLen;
      const dz = cz / rLen;
      for (let m = 0; m < 40; m++) {
        let minD = Infinity;
        for (const b of [chestBrick, neckBrick]) {
          if (!b) continue;
          const bx = (rx + dx * m * 0.002 - b.min[0]) / b.size[0];
          const by = (ry - b.min[1]) / b.size[1];
          const bz = (rz + dz * m * 0.002 - b.min[2]) / b.size[2];
          if (bx >= 0.05 && bx <= 0.95 && by >= 0.05 && by <= 0.95 && bz >= 0.05 && bz <= 0.95) {
            minD = Math.min(minD, sampleBrickUnit(b, bx, by, bz));
          }
        }
        if (minD >= 0.0035) {
          pRoot.set(rx + dx * m * 0.002, ry, rz + dz * m * 0.002);
          break;
        }
        pRoot.set(rx + dx * m * 0.002, ry, rz + dz * m * 0.002);
      }
      pRoot.applyMatrix4(chestRootInv);
      collarCord.push([pRoot.x, pRoot.y, pRoot.z]);
    }
  }

  return { colliders, sdf, panel, coverage, clasps, collarCord, claspSeat };
}
