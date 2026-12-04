/**
 * @file clothGarment.ts — one simulated garment on one figure: its cut, its
 * pins and colliders on that figure's skeleton, and the mesh that draws it.
 *
 * Character cloth+armor campaign, slice 1c (2026-11-04). The garment is the
 * ClothSource the GPU system (clothSystem.ts) steps. Its mesh draws straight
 * from the system's position texture: the vertex shader fetches each point's
 * world position and builds the normal from the four grid neighbors, so no
 * vertex data ever goes back to the CPU.
 *
 * WORLD SPACE. The cloth simulates in world space (that is what makes a cape
 * swing when the figure turns), so the mesh keeps an IDENTITY world matrix
 * even though it is parented under the figure's group for lifetime and
 * visibility. `matrixWorldAutoUpdate = false` stops the parent from writing
 * its transform into it.
 *
 * LOOK (target lineup, settled 2026-11-04): the outer face takes the garment
 * color, the inner face a darker lining, both through the entity toon ramp
 * with smooth (not flat) normals so folds read as soft cloth.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 26/11/2026, 00:46:27
 * Dependents: systems/entities3d/character/wildkinMetaHumanAdapter.ts, systems/entities3d/three/assembleEntity.ts
 * Imports: 6 files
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
  Color,
  DoubleSide,
  Matrix4,
  Mesh,
  Vector4,
  type SkinnedMesh,
  type WebGLRenderer,
} from 'three';
import { CLOTH_COLLIDER_STRIDE, colliderClearanceOf, poseClothColliders, type ClothCollider } from './bodyColliders';
import {
  SDF_BRICK_RES,
  SDF_BRICK_STRIDE,
  poseSdfBricks,
  sdfClearanceOf,
  type ClothSdfColliderSet,
} from './sdfColliders';
import type { ClothPanel } from './garmentPanels';
import type { BipedBoneName } from '../skeletonBuilder';
import { clothSystemFor, type ClothSource, type ClothSystem } from './clothSystem';
import { toonMaterial } from '../toon';

/** What measureClearance reports: the aggregate plus the trapping collider. */
export interface ClothClearance {
  points: number;
  /** points deeper than 1 mm inside the body */
  inside: number;
  /** meters; negative = inside */
  minClearance: number;
  hemY: number;
  /** inside count per collider id */
  insideBy: Record<string, number>;
  /** points deeper than the collider's cloth margin: through the DRAWN SKIN.
   * A point inside the margin only is cloth pressed flat on the body (a hand
   * or an arm that pinches it), not a cut-through. */
  throughSkin: number;
  /** meters past the skin for the deepest point (0 when none is through) */
  worstSkinDepth: number;
  /** The deepest point, or null when every point is clear. `point` and
   * `inside` are what make a red check actionable: the world position of the
   * point, and EVERY collider it is inside at that moment. One id is not
   * enough on its own — a point wedged between the seat and a thigh is inside
   * two sections and neither of them is individually to blame (2026-11-24). */
  worst: {
    row: number;
    col: number;
    collider: string;
    depthM: number;
    point: [number, number, number];
    inside: string[];
  } | null;
}

export interface ClothGarmentOptions {
  colorHex: string;
  liningHex: string;
  /**
   * Optional Tier-0 baked bone-local 3D SDF collider set (`sdfColliders.ts`).
   */
  sdfColliders?: ClothSdfColliderSet | null;
  /**
   * Optional list of live 4-bone-skinned meshes (`[body, ...wornGarments]`) that
   * this garment collides against via the general GPU live-skinned 3D SDF +
   * intra-garment cloth self-collision (`liveSkinnedSdf.ts`).
   */
  colliderMeshes?: readonly SkinnedMesh[] | null;
  /** Cloth surface margin (meters) when `colliderMeshes` is supplied. */
  liveClothMargin?: number;
  /**
   * Translate a panel's biped bone name (a pin, or the `chest` whose skin
   * matrix places the first frame) into a bone name on THIS skeleton.
   * Defaults to the identity, which is what a procedural biped needs. A
   * foreign rig (Wildkin M5, 2026-11-22) supplies its own map instead of
   * relabelling its bones or keeping a second panel vocabulary.
   */
  boneNameOf?: (name: BipedBoneName) => string;
}

export class ClothGarment implements ClothSource {
  readonly mesh: Mesh;
  readonly bones: SkinnedMesh['skeleton']['bones'];
  readonly boneInverses: SkinnedMesh['skeleton']['boneInverses'];
  readonly colliders: readonly ClothCollider[];
  readonly sdfColliders: ClothSdfColliderSet | null;
  readonly colliderMeshes: readonly SkinnedMesh[] | null;
  readonly liveClothMargin: number;
  readonly pinBone: Int32Array;
  private system: ClothSystem | null = null;
  /** When true, skips stepping the GPU cloth simulation so the garment holds its exact pose. */
  private frozen = false;
  private readonly uniforms = {
    uClothPos: { value: null as unknown },
    uClothRegion: { value: new Vector4() },
    uLining: { value: new Color() },
  };
  private readonly chestIndex: number;

  constructor(
    readonly panel: ClothPanel,
    body: SkinnedMesh,
    /** Every body collider of the figure; the panel picks its own subset. */
    allColliders: readonly ClothCollider[],
    /** The figure's root group: its world height is the floor. */
    private readonly ground: { matrixWorld: Matrix4 },
    options: ClothGarmentOptions,
  ) {
    this.bones = body.skeleton.bones;
    this.boneInverses = body.skeleton.boneInverses;
    const byName = new Map(this.bones.map((b, i) => [b.name, i]));
    const boneNameOf = options.boneNameOf ?? ((name: BipedBoneName): string => name);
    const indexOf = (name: string): number => {
      const i = byName.get(name);
      if (i === undefined) throw new Error(`clothGarment: the skeleton has no "${name}" bone`);
      return i;
    };
    // order does not matter: the solver averages every collider's push
    // (clothShaders.ts overlap rule, weights from clothSystem.ts pushWeight)
    this.colliders = panel.colliders.map((id) => {
      const c = allColliders.find((k) => k.id === id);
      if (!c) throw new Error(`clothGarment: the figure has no "${id}" collider`);
      return c;
    });
    this.sdfColliders = options.sdfColliders ?? null;
    this.colliderMeshes = options.colliderMeshes ?? null;
    this.liveClothMargin = options.liveClothMargin ?? 0.012;
    this.pinBone = Int32Array.from(panel.pins.map((p) => indexOf(boneNameOf(p.bone))));
    this.chestIndex = indexOf(boneNameOf('chest'));

    // Geometry: one vertex per cloth point, carrying only its grid cell. The
    // position attribute is a placeholder three needs for the draw count.
    const n = panel.rows * panel.cols;
    const cells = new Float32Array(n * 2);
    for (let r = 0; r < panel.rows; r++) for (let c = 0; c < panel.cols; c++) cells.set([c, r], (r * panel.cols + c) * 2);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('clothCell', new BufferAttribute(cells, 2));
    const index: number[] = [];
    const cEnd = panel.wrap ? panel.cols : panel.cols - 1;
    const at = (r: number, c: number): number => r * panel.cols + (c % panel.cols);
    for (let r = 0; r + 1 < panel.rows; r++) {
      for (let c = 0; c < cEnd; c++) {
        const a = at(r, c), b = at(r, c + 1), d = at(r + 1, c), e = at(r + 1, c + 1);
        // wound so the OUTER face (away from the body) is the front face
        index.push(a, b, d, b, e, d);
      }
    }
    geo.setIndex(index);

    // default surface, not 'soft': the soft tint shifts toward skin tone, and
    // the first ranger cloak rendered pale olive next to its dark green kit
    const material = toonMaterial(options.colorHex);
    (material as unknown as { flatShading: boolean }).flatShading = false;
    material.side = DoubleSide;
    this.uniforms.uLining.value.set(options.liningHex);
    const base = material.onBeforeCompile;
    const u = this.uniforms;
    material.onBeforeCompile = (shader, renderer) => {
      base.call(material, shader, renderer);
      shader.uniforms.uClothPos = u.uClothPos;
      shader.uniforms.uClothRegion = u.uClothRegion;
      shader.uniforms.uLining = u.uLining;
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
uniform highp sampler2D uClothPos;
uniform vec4 uClothRegion;
attribute vec2 clothCell;
vec3 clothAt(vec2 cell) { return texelFetch(uClothPos, ivec2(uClothRegion.xy + cell), 0).xyz; }`,
        )
        .replace(
          '#include <beginnormal_vertex>',
          `float _cols = abs(uClothRegion.z);
bool _wrap = uClothRegion.z < 0.0;
vec2 _c = clothCell;
// two cells each way: a one-cell stencil turned small ripples into toon-ramp
// blotches in the first renders (2026-11-04); two cells read as soft cloth
vec2 _l = vec2(_wrap ? mod(_c.x - 2.0 + _cols, _cols) : max(_c.x - 2.0, 0.0), _c.y);
vec2 _r = vec2(_wrap ? mod(_c.x + 2.0, _cols) : min(_c.x + 2.0, _cols - 1.0), _c.y);
vec2 _u = vec2(_c.x, max(_c.y - 2.0, 0.0));
vec2 _d = vec2(_c.x, min(_c.y + 2.0, uClothRegion.w - 1.0));
vec3 _cp = clothAt(_c);
// across × down: outward for a cape and for a tube alike (clothGarment.ts)
vec3 objectNormal = normalize(cross(clothAt(_r) - clothAt(_l), clothAt(_d) - clothAt(_u)));`,
        )
        .replace('#include <begin_vertex>', 'vec3 transformed = _cp;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uLining;')
        .replace('#include <color_fragment>', '#include <color_fragment>\nif (!gl_FrontFacing) diffuseColor.rgb = uLining;');
    };
    material.customProgramCacheKey = () => 'entity-cloth-v1';

    const mesh = new Mesh(geo, material);
    mesh.name = `cloth:${panel.kind}`;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.matrixWorldAutoUpdate = false;
    mesh.matrixWorld.identity();
    mesh.onBeforeRender = (renderer) => this.beforeRender(renderer as WebGLRenderer);
    // capture rigs find the garment by walking the scene (measureClearance)
    mesh.userData.clothGarment = this;
    this.mesh = mesh;
  }

  private beforeRender(renderer: WebGLRenderer): void {
    if (!this.system) {
      this.system = clothSystemFor(renderer);
      const region = this.system.register(this);
      this.uniforms.uClothRegion.value.set(region.x, region.y, this.panel.wrap ? -this.panel.cols : this.panel.cols, this.panel.rows);
    }
    if (!this.frozen) {
      this.system.stepFrame();
    }
    this.uniforms.uClothPos.value = this.system.positionTexture();
  }

  /** Freeze or unfreeze GPU cloth stepping (used by the Studio's Freeze All transport button). */
  setClipFrozen(frozen: boolean): void {
    this.frozen = frozen;
  }

  floorY(): number {
    return this.ground.matrixWorld.elements[13];
  }

  initMatrix(out: Matrix4): Matrix4 {
    const i = this.chestIndex;
    return out.multiplyMatrices(this.bones[i].matrixWorld, this.boneInverses[i]);
  }

  /** Live GPU 3D SDF instance backing this garment (null until first render or when using baked SDF). */
  getLiveSdf() {
    return this.system ? this.system.getLiveSdf(this) : null;
  }

  /** Live world positions (debug and test readback only). */
  readPositions(): Float32Array | null {
    return this.system ? this.system.readPositions(this) : null;
  }

  /** The world pin targets the solver last set (see ClothSystem.lastPins). */
  readPinTargets(): Float32Array | null {
    return this.system ? this.system.lastPins(this) : null;
  }

  /**
   * The "does not cut through the body" measure, for tests and captures:
   * read every live point back and measure its clearance from this frame's
   * posed body colliders. `inside` counts points deeper than 1 mm inside the
   * body; `minClearance` is the worst point (meters, negative = inside).
   * Synchronous GPU read — never on a hot path.
   */
  measureClearance(): ClothClearance | null {
    const p = this.readPositions();
    if (!p) return null;
    const liveRead = this.system?.readLiveDistances(this) ?? null;
    if (liveRead) {
      const { distances, margin } = liveRead;
      const pinSet = new Set(this.panel.pins.map((pin) => pin.index));
      let inside = 0;
      let minClearance = Infinity;
      const insideBy: Record<string, number> = {};
      let worst: ClothClearance['worst'] = null;
      let throughSkin = 0;
      let worstSkinDepth = 0;
      const n = p.length / 3;
      for (let i = 0; i < n; i++) {
        // Pinned clasps are intentionally bolted flush to the upper back; still
        // report them in `inside` (`pressed into margin`), while ensuring sub-voxel
        // surface seating isn't misread as free-cloth tunneling.
        const rawDist = distances[i];
        const signedDist = pinSet.has(i) ? Math.max(0.001, rawDist) : rawDist;
        const d = signedDist - margin;
        const traps = d < 0 ? ['liveMeshSdf'] : [];
        if (d < -0.001) {
          inside++;
          insideBy.liveMeshSdf = (insideBy.liveMeshSdf ?? 0) + 1;
          const skinDepth = -d - margin;
          if (skinDepth > 0.001) throughSkin++;
          if (skinDepth > worstSkinDepth) worstSkinDepth = skinDepth;
        }
        if (d < minClearance) {
          minClearance = d;
          worst = {
            row: Math.floor(i / this.panel.cols),
            col: i % this.panel.cols,
            collider: 'liveMeshSdf',
            depthM: -d,
            point: [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]],
            inside: traps,
          };
        }
      }
      const hemRow = (this.panel.rows - 1) * this.panel.cols;
      let hemY = 0;
      for (let c = 0; c < this.panel.cols; c++) hemY += p[(hemRow + c) * 3 + 1] / this.panel.cols;
      return { points: n, inside, minClearance, hemY, insideBy, worst, throughSkin, worstSkinDepth };
    }
    const sdf = this.sdfColliders;
    if (sdf && sdf.bricks.length > 0) {
      const solvedSdf = this.system?.lastSdfBricks(this) ?? null;
      const sdfMeta = solvedSdf ?? new Float32Array(sdf.bricks.length * SDF_BRICK_STRIDE);
      if (!solvedSdf) {
        poseSdfBricks(sdf.bricks, this.bones, sdfMeta, 0, [
          4 * SDF_BRICK_RES,
          4 * SDF_BRICK_RES,
          Math.max(1, Math.ceil(sdf.bricks.length / 16)) * SDF_BRICK_RES,
        ]);
      }
      let inside = 0;
      let minClearance = Infinity;
      const insideBy: Record<string, number> = {};
      let worst: ClothClearance['worst'] = null;
      let throughSkin = 0;
      let worstSkinDepth = 0;
      const n = p.length / 3;
      for (let i = 0; i < n; i++) {
        let d = Infinity;
        let by = '';
        let margin = 0;
        const traps: string[] = [];
        const px = p[i * 3], py = p[i * 3 + 1], pz = p[i * 3 + 2];
        for (let k = 0; k < sdf.bricks.length; k++) {
          const dk = sdfClearanceOf(sdf.bricks[k], sdfMeta, k, px, py, pz);
          if (dk < 0) traps.push(sdf.bricks[k].id);
          if (dk < d) {
            d = dk;
            by = sdf.bricks[k].id;
            margin = sdf.bricks[k].margin;
          }
        }
        if (!Number.isFinite(d)) {
          d = 0.05;
          by = sdf.bricks[0].id;
        }
        if (d < -0.001) {
          inside++;
          insideBy[by] = (insideBy[by] ?? 0) + 1;
          const skinDepth = -d - margin;
          if (skinDepth > 0.001) throughSkin++;
          if (skinDepth > worstSkinDepth) worstSkinDepth = skinDepth;
        }
        if (d < minClearance) {
          minClearance = d;
          worst = {
            row: Math.floor(i / this.panel.cols),
            col: i % this.panel.cols,
            collider: by,
            depthM: -d,
            point: [px, py, pz],
            inside: traps,
          };
        }
      }
      const hemRow = (this.panel.rows - 1) * this.panel.cols;
      let hemY = 0;
      for (let c = 0; c < this.panel.cols; c++) hemY += p[(hemRow + c) * 3 + 1] / this.panel.cols;
      return { points: n, inside, minClearance, hemY, insideBy, worst, throughSkin, worstSkinDepth };
    }
    // The colliders the solver actually tested against, not fresh ones: the
    // studio ticks the pose after the cloth frame, and measuring the cloth
    // against that newer pose reported 20-30 mm of cut-through the solver
    // never saw (2026-11-23). Falls back to posing when nothing has stepped.
    const solved = this.system?.lastColliders(this) ?? null;
    const caps = solved ?? new Float32Array(this.colliders.length * CLOTH_COLLIDER_STRIDE);
    if (!solved) poseClothColliders(this.colliders, this.bones, this.boneInverses, caps);
    let inside = 0;
    let minClearance = Infinity;
    const insideBy: Record<string, number> = {};
    let worst: ClothClearance['worst'] = null;
    let throughSkin = 0;
    let worstSkinDepth = 0;
    const n = p.length / 3;
    for (let i = 0; i < n; i++) {
      // per collider, so a rig can name the piece that traps the cloth
      // (the 2026-11-04 walk-circle failures were arm-against-back pinches)
      let d = Infinity;
      let by = '';
      let margin = 0;
      const traps: string[] = [];
      for (let k = 0; k < this.colliders.length; k++) {
        // every collider is solid to the sheet, so every one is a clearance:
        // a leg the cape could pass through would report as clear while the
        // leg walked through it (that was the 2026-11-23 free-passing pass)
        const dk = colliderClearanceOf(caps, k, p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
        if (dk < 0) traps.push(this.colliders[k].id);
        if (dk < d) { d = dk; by = this.colliders[k].id; margin = this.colliders[k].margin; }
      }
      if (d < -0.001) {
        inside++;
        insideBy[by] = (insideBy[by] ?? 0) + 1;
        const skinDepth = -d - margin;
        if (skinDepth > 0.001) throughSkin++;
        if (skinDepth > worstSkinDepth) worstSkinDepth = skinDepth;
      }
      if (d < minClearance) {
        minClearance = d;
        worst = {
          row: Math.floor(i / this.panel.cols),
          col: i % this.panel.cols,
          collider: by,
          depthM: -d,
          point: [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]],
          inside: traps,
        };
      }
    }
    const hemRow = (this.panel.rows - 1) * this.panel.cols;
    let hemY = 0;
    for (let c = 0; c < this.panel.cols; c++) hemY += p[(hemRow + c) * 3 + 1] / this.panel.cols;
    return { points: n, inside, minClearance, hemY, insideBy, worst, throughSkin, worstSkinDepth };
  }

  dispose(): void {
    this.system?.unregister(this);
    this.system = null;
    this.mesh.geometry.dispose();
    (this.mesh.material as { dispose(): void }).dispose();
  }
}
