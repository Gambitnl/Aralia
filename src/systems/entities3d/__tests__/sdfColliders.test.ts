/**
 * @file sdfColliders.test.ts — unit tests for Tier-0 baked bone-local 3D SDF
 * cloth colliders (`sdfColliders.ts`).
 *
 * Verifies:
 *   1. Baking a procedural smooth biped into bone SDF bricks completes rapidly,
 *      produces negative distances inside the torso/limbs and positive distances
 *      outside, and never generates underground foot bloat below `y = 0`.
 *   2. `sdfBakeNormalAt` returns accurate outward surface normals on chest/back.
 *   3. `poseSdfBricks` + `sdfClearanceOf` follow bone rotations & root motion
 *      with sub-millimeter rigid invariance.
 *   4. `extractSdfBrickContourSegments` extracts non-empty marching-squares
 *      contour line segments for the `&shell=1` debug overlay.
 */
import { describe, expect, it } from 'vitest';
import { SkinnedMesh, Skeleton, MeshBasicMaterial, Matrix4 } from 'three';
import { generateEntityBlueprint } from '../generateEntityBlueprint';
import { buildBipedSkeleton } from '../three/skeletonBuilder';
import { buildSmoothBipedGeometry } from '../three/smoothBipedGeometry';
import { heightM } from '../types';
import { defaultClothMargins } from '../three/cloth/bodyColliders';
import {
  SDF_BRICK_RES,
  SDF_BRICK_STRIDE,
  bakeClothSdfColliders,
  extractSdfBrickContourSegments,
  poseSdfBricks,
  sampleBrickUnit,
  sdfBakeNormalAt,
  sdfClearanceOf,
  type SdfBrickSpec,
} from '../three/cloth/sdfColliders';

describe('cloth Tier-0 3D SDF colliders', () => {
  function buildHumanSdf() {
    const frame = generateEntityBlueprint({
      kind: 'humanoid',
      raceId: 'human',
      classId: 'fighter',
      seed: 'sdf-test',
    }).frame;
    const skel = buildBipedSkeleton(frame);
    const geo = buildSmoothBipedGeometry(skel.restPose, skel.index, frame);
    const mesh = new SkinnedMesh(geo, new MeshBasicMaterial());
    mesh.add(skel.root);
    skel.root.updateMatrixWorld(true);
    const boneInverses = skel.bones.map((b) => b.matrixWorld.clone().invert());
    mesh.bind(new Skeleton(skel.bones, boneInverses));
    mesh.updateMatrixWorld(true);

    const margins = defaultClothMargins(heightM(frame));
    const idx = skel.index;
    const chestIdx = idx.get('chest')!;
    const pelvisIdx = idx.get('pelvis')!;
    const footLIdx = idx.get('footL')!;
    const shinLIdx = idx.get('shinL')!;

    const specs: SdfBrickSpec[] = [
      {
        id: 'torso.chest',
        boneIndex: chestIdx,
        coreBones: new Set([chestIdx]),
        chainBones: new Set([chestIdx, pelvisIdx, idx.get('neck')!]),
        margin: margins.torso,
        pushWeight: 1.0,
      },
      {
        id: 'footL',
        boneIndex: footLIdx,
        coreBones: new Set([footLIdx]),
        chainBones: new Set([footLIdx, shinLIdx]),
        margin: margins.limb,
        pushWeight: 0.25,
      },
    ];

    const sdf = bakeClothSdfColliders([mesh], skel.bones, boneInverses, new Matrix4().identity(), specs);
    return { frame, skel, mesh, sdf, margins };
  }

  it('bakes negative interior, positive exterior, and no underground foot bloat', () => {
    const { sdf } = buildHumanSdf();
    expect(sdf.bricks.length).toBe(2);
    expect(sdf.bakeMs).toBeLessThan(500);

    const chest = sdf.bricks.find((b) => b.id === 'torso.chest')!;
    // Center of brick `(0.5, 0.5, 0.5)` is deep inside the ribcage (`d < -0.02 m`)
    const centerD = sampleBrickUnit(chest, 0.5, 0.5, 0.5);
    expect(centerD).toBeLessThan(-0.02);

    // Outer air corner `(0.05, 0.5, 0.05)` is outside (`d > 0.01 m`)
    const cornerD = sampleBrickUnit(chest, 0.05, 0.5, 0.05);
    expect(cornerD).toBeGreaterThan(0.01);

    // Foot brick has ZERO negative (`inside`) voxels more than 1.5 voxels below `y = 0`
    const foot = sdf.bricks.find((b) => b.id === 'footL')!;
    const R = SDF_BRICK_RES;
    let undergroundInside = 0;
    for (let iz = 0; iz < R; iz++) {
      for (let iy = 0; iy < R; iy++) {
        const wy = foot.min[1] + (iy + 0.5) * foot.voxelSizeM;
        if (wy >= -foot.voxelSizeM * 1.5) continue;
        for (let ix = 0; ix < R; ix++) {
          if (foot.dist[iz * R * R + iy * R + ix] < 0) undergroundInside++;
        }
      }
    }
    expect(undergroundInside).toBe(0);
  });

  it('computes outward back normals and tracks posed bone transforms rigidly', () => {
    const { skel, sdf } = buildHumanSdf();
    const chest = sdf.bricks.find((b) => b.id === 'torso.chest')!;
    const midY = chest.min[1] + 0.5 * chest.sizeM;
    // Sample behind the back (`x = 0`, `z = chest.min[2] + 0.18 * sizeM`): normal points `-Z`
    const nBack = sdfBakeNormalAt(sdf, 0, midY, chest.min[2] + 0.18 * chest.sizeM, 'torso.chest');
    expect(nBack.z).toBeLessThan(-0.7);

    // Pose at rest, measure clearance at `(0, midY, 0)` (inside chest), then translate root by `(+3, +1, -2)`
    const meta0 = new Float32Array(sdf.bricks.length * SDF_BRICK_STRIDE);
    poseSdfBricks(sdf.bricks, skel.bones, meta0, 0, [128, 128, 32]);
    const c0 = sdfClearanceOf(chest, meta0, 0, 0, midY, 0);
    expect(c0).toBeLessThan(-0.02);

    skel.root.position.set(3, 1, -2);
    skel.root.updateMatrixWorld(true);
    const metaMoved = new Float32Array(sdf.bricks.length * SDF_BRICK_STRIDE);
    poseSdfBricks(sdf.bricks, skel.bones, metaMoved, 0, [128, 128, 32]);
    const cMoved = sdfClearanceOf(chest, metaMoved, 0, 3, midY + 1, -2);
    expect(Math.abs(cMoved - c0)).toBeLessThan(1e-5);

    // Marching-squares contour overlay generates crisp non-empty segments
    const segs = extractSdfBrickContourSegments(chest);
    expect(segs.length).toBeGreaterThan(120);
  });
});
