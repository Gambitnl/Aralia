/**
 * @file VegetationTreeField.tsx
 * @description Batch trees across chunks by species, variant and shadow tier.
 *
 * Replaces the per-chunk `VegetationTrees` layer. That layer rendered one
 * instanced mesh per (species, variant) per chunk, so a live frame at burg
 * Hajdured drew 2,340 trees through 379 instanced meshes — 379 of the scene's
 * 571 draw calls, averaging 6 trees each. Keep those cross-chunk batches,
 * subdividing only large non-casters for independent camera culling.
 *
 * Positions arrive in world/scene space from `buildTreeBatches`, so this
 * component sits at the scene root rather than inside a per-chunk group.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 13:59:25
 * Dependents: components/World3D/World3DScene.tsx
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import type {
  TreeGeometryData,
  TreeSpecies,
} from '@/systems/worldforge/vegetation/treeMeshGenerator';
import { generateEzTreeVariantSet } from '@/systems/worldforge/vegetation/ezTreeMeshSource';
import { grownTreeGeometry } from '@/systems/worldforge/vegetation/grownTreeVariants';
import { getProcTreeAsset, procTreeHeightM } from '@/systems/worldforge/vegetation/procThreeTreeAssetSource';
import { resolveProcTreeSpec } from '@/systems/worldforge/vegetation/procThreeTreeCatalog';
import { getProcAssetMaterials } from '../gpu/procVegetationMaterials';
import { isWebGpuWorldEnabled } from '../webgpuWorldFlag';
import { makeTreeTintNodeMaterial } from '../gpu/treeTintNode';
import { createTreeGrove, treeDrawGroups, updateTreeDrawMesh } from './treeDrawGroups';
import {
  buildGrownTreeBatches,
  buildTreeBatches,
  grownTreeBatchKey,
  treeBatchKey,
  type GrownTreeBatch,
  type TreeBatch,
  type TreeBatchInput,
} from '@/systems/worldforge/vegetation/treeBatching';
import {
  treeScreenLodMask,
  treeScreenLodPlan,
  type TreeScreenLodPlan,
} from '@/systems/worldforge/vegetation/treeScreenLod';

/** Fixed generation seed: tree SHAPES are a global art asset set; per-world
 * variety comes from which variants land where (position-hashed) + palette. */
const TREE_SET_SEED = 1337;

/**
 * How far the camera must travel before the screen-height mask is rebuilt, in
 * scene metres. A 64 m step moves a tree's projected height by about 16% at the
 * 400 m floor, which is under a pixel at the size the floor drops; rebuilding
 * per frame would cost more than it saves, and this field has no per-frame
 * buffer path at all.
 */
const TREE_LOD_RECOMPUTE_M = 64;

/** Screen-height LOD plans by triangle count. A world has a handful of shapes. */
const TREE_LOD_PLANS = new Map<number, TreeScreenLodPlan>();

/** Trees a set of masks cut, for the dev readout below. */
function hiddenInMasks(masks: readonly Uint8Array[]): number {
  let hidden = 0;
  for (const mask of masks) {
    for (let i = 0; i < mask.length; i++) if (mask[i] === 0) hidden++;
  }
  return hidden;
}

function treeLodPlanFor(triangles: number): TreeScreenLodPlan {
  const key = Math.round(triangles);
  let plan = TREE_LOD_PLANS.get(key);
  if (!plan) {
    plan = treeScreenLodPlan(key);
    TREE_LOD_PLANS.set(key, plan);
  }
  return plan;
}

/**
 * Which tree source draws the world.
 *
 * GROWN is the default: geometry grown from the chunk's own biome
 * (`grownTreeVariants`). PRESET is the ez-tree variant set, the path this
 * replaced — still whole, still reachable with `?trees=preset`, because a
 * look-first change needs the thing it replaced standing next to it.
 *
 * Read ONCE at module load. Switching source mid-session would rebuild every
 * geometry and every batch, and the flag exists to compare sessions.
 */
const TREE_SOURCE_PARAM =
  typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('trees')
    : null;
const TREE_SOURCE: 'proc' | 'grown' | 'preset' =
  TREE_SOURCE_PARAM === 'preset'
    ? 'preset'
    : TREE_SOURCE_PARAM === 'grown'
      ? 'grown'
      : 'proc';

let sharedGeometries: Map<string, THREE.BufferGeometry> | null = null;
const grownGeometries = new Map<string, THREE.BufferGeometry>();

function toBufferGeometry(data: TreeGeometryData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  g.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  g.setIndex(new THREE.BufferAttribute(data.indices, 1));
  return g;
}

/** Lazy module-level cache: geometry built once, shared by every batch. */
function getTreeGeometry(species: TreeSpecies, variant: number): THREE.BufferGeometry {
  if (!sharedGeometries) {
    sharedGeometries = new Map();
    const set = generateEzTreeVariantSet(TREE_SET_SEED);
    for (const [sp, variants] of Object.entries(set)) {
      (variants as TreeGeometryData[]).forEach((data, v) => {
        sharedGeometries!.set(`${sp}|${v}`, toBufferGeometry(data));
      });
    }
  }
  return sharedGeometries.get(`${species}|${variant}`)!;
}

/**
 * Lazy per-(biome, variant) grown geometry.
 *
 * Grown ON FIRST USE rather than as a whole set, because a session touches one
 * or two biomes and growing the other nine would be work nobody sees. The
 * growth itself is cached in `grownTreeVariants` for the process; this map only
 * keeps the GPU buffers built from it.
 */
function getGrownGeometry(biome: string, variant: number): THREE.BufferGeometry {
  const key = `${biome}|${variant}`;
  const hit = grownGeometries.get(key);
  if (hit) return hit;
  const geometry = toBufferGeometry(grownTreeGeometry(biome, variant));
  grownGeometries.set(key, geometry);
  return geometry;
}

/*
 * Two settings changed when the geometry moved to ez-tree (2026-08-04).
 *
 * `flatShading` is off. It was right for the old builder, whose crowns were
 * stacked cones and blobs that wanted their facets read. ez-tree ships smooth
 * vertex normals along tapered limbs, and faceting them is exactly the
 * "faceted + flat-shaded up close" complaint from the 2026-07-27 in-game look.
 *
 * `side` is DoubleSide because ez-tree leaves are single quads. Back-face
 * culling them empties half of every crown seen from the wrong side. The
 * trunk's own back faces are inside a closed solid and never resolve, so the
 * cost is drawing them, not seeing them.
 */
const TREE_MATERIAL = new THREE.MeshStandardMaterial({
  color: '#ffffff',
  vertexColors: true,
  side: THREE.DoubleSide,
  roughness: 0.95,
});

/**
 * How much of the biome's hue the bark is allowed to take.
 *
 * The tint is renormalized to unit luminance first, so this shifts wood toward
 * the biome without carrying the biome's VALUE into it. A quarter is enough for
 * a taiga bole to read colder than a rainforest one and far short of painting
 * wood green.
 */
const BARK_TINT_BLEND = 0.25;

/*
 * The instance tint reaches foliage only.
 *
 * three.js multiplies `instanceColor` into every vertex of an instance, and the
 * batch's tint is a FOLIAGE albedo — measured live in the deep temperate wood
 * at (0.047, 0.196, 0.043). Wood came out of that at a twentieth of its baked
 * value and green-dominant: trunks read 8/17/2 on screen where the ground under
 * them read 58/39/25, which is the entire "flat black column" fault. It was not
 * shadow, not roughness, and not the environment map — `scene.environment` is
 * null in ground mode, so envMapIntensity contributes nothing here and the cut
 * that fixed the jungle-trail reference's blue bark has no equivalent to make.
 *
 * The split has to happen in the vertex shader because there is only one
 * geometry and one draw call per batch; splitting the mesh would double a
 * draw-call budget that was capped at 24 deliberately. The mask is the baked
 * green channel, the same 0.6 threshold the generator uses (bark bakes near
 * 0.24, foliage near 0.97), so no extra attribute is needed.
 */
TREE_MATERIAL.onBeforeCompile = (shader) => {
  shader.vertexShader = shader.vertexShader.replace(
    '#include <color_vertex>',
    /* glsl */`
    vColor = vec3( 1.0 );
    #ifdef USE_COLOR
      vColor *= color;
    #endif
    #ifdef USE_INSTANCING_COLOR
      float foliageMask = step( 0.6, color.g );
      vec3 tint = instanceColor.xyz;
      float tintLuma = max( dot( tint, vec3( 0.2126, 0.7152, 0.0722 ) ), 1e-4 );
      vec3 barkTint = mix( vec3( 1.0 ), tint / tintLuma, ${BARK_TINT_BLEND} );
      vColor.xyz *= mix( barkTint, tint, foliageMask );
    #endif
    `,
  );
};
/** Changing onBeforeCompile after a program exists needs an explicit rebuild. */
TREE_MATERIAL.customProgramCacheKey = () => 'aralia-tree-foliage-tint-v1';

/**
 * ADR 0009 step 4: the material the batches draw with. Under WebGPU the
 * color_vertex replacement above is ignored and three multiplies the foliage
 * tint into the bark (green-black trunks), so the TSL twin from
 * `gpu/treeTintNode.ts` applies the same split; the WebGL material is
 * unchanged for `?gpu=0`.
 */
const TREE_DRAW_MATERIAL: THREE.Material = isWebGpuWorldEnabled()
  ? makeTreeTintNodeMaterial(BARK_TINT_BLEND)
  : TREE_MATERIAL;

/** The instance fields both batch shapes share — everything except the axis
 * that picks the geometry (species on the preset path, biome on the grown one). */
type InstancedBatch = Omit<TreeBatch, 'species'>;

interface TreeBatchProps {
  batch: InstancedBatch;
  geometry: THREE.BufferGeometry;
  material?: THREE.Material;
  name: string;
  /** 1 draws a tree, 0 skips it. Null or absent draws the whole batch. */
  mask?: Uint8Array | null;
}

const TreeBatchMesh: React.FC<TreeBatchProps> = ({ batch, geometry, material, name, mask }) => {
  // Partition once from the source trees. Moving the camera changes
  // membership within each grove, never the identity of its GPU buffers.
  const groups = useMemo(() => treeDrawGroups(batch), [batch]);
  const drawMaterial = material ?? TREE_DRAW_MATERIAL;
  // Shadow passes need Three's built-in instance transform. Distant
  // groups on WebGPU can share a single attribute-based shader instead.
  const Draw = TREE_DRAW_MATERIAL !== TREE_MATERIAL && !batch.castShadow
    ? TreeGroveMesh : TreeDrawMesh;
  return groups.map((indices, group) => (
    <Draw
      key={`${group}:${batch.color ? 'tinted' : 'plain'}`}
      mask={mask}
      batch={batch}
      geometry={geometry}
      material={drawMaterial}
      name={indices ? `${name}:group${group}` : name}
      indices={indices}
    />
  ));
};

type TreeGroupProps = TreeBatchProps & { indices: number[] | null };

const TreeGroveMesh: React.FC<TreeGroupProps> = ({ batch, geometry, material, name, indices, mask }) => {
  const capacity = indices?.length ?? batch.count;
  const drawMaterial = material ?? TREE_DRAW_MATERIAL;
  const grove = useMemo(() => createTreeGrove(geometry, drawMaterial, capacity), [geometry, drawMaterial, capacity]);
  useLayoutEffect(() => {
    grove.update(batch, indices, mask);
  }, [grove, batch, indices, mask]);
  useEffect(() => () => grove.dispose(), [grove]);
  return <primitive object={grove.mesh} name={name} />;
};

const TreeDrawMesh: React.FC<TreeGroupProps> = ({
  batch, geometry, material, name, indices, mask,
}) => {
  const ref = useRef<THREE.InstancedMesh>(null);
  const capacity = indices?.length ?? batch.count;
  const drawMaterial = material ?? TREE_DRAW_MATERIAL;

  // A LAYOUT effect (ADR 0009 step 4, 2026-10-26): the WebGPU node graph is
  // fixed at the mesh's first build, so `instanceColor` must exist before the
  // first frame can draw the batch; a passive effect can run after that frame.
  // Same values as before, only earlier. See GrassLayer for the measurement.
  useLayoutEffect(() => {
    // Only the buffers change. Invalidating the shared material here
    // rebuilt shaders for untouched tree groups on each camera turn.
    if (ref.current) updateTreeDrawMesh(ref.current, batch, indices, mask);
  }, [batch, geometry, indices, mask]);

  return (
    <instancedMesh
      name={name}
      ref={ref}
      args={[geometry, drawMaterial, capacity]}
      castShadow={batch.castShadow}
    />
  );
};

/**
 * All trees for every loaded chunk. Mount once at the scene root.
 *
 * Two sources, one batching contract. GROWN reads each instance's biome and
 * grows the geometry for it; PRESET (`?trees=preset`) keeps the ez-tree variant
 * set. Neither re-invents placement — positions, scales and rotations come from
 * the loaders in both cases.
 */
export const VegetationTreeField: React.FC<{ inputs: readonly TreeBatchInput[] }> = React.memo(({ inputs }) => {
  // Rebuild when the set of contributing chunks changes. The cache keys carry
  // the chunk payload fingerprints, so an identical worker re-clone does not
  // rewrite every matrix again (W3D-G25).
  const signature = inputs
    .map((i) => `${i.scatter.cacheKey}@${i.offset.join(',')}${i.castShadow ? '+s' : ''}`)
    .join('|');
  const presetBatches = useMemo(
    () => (TREE_SOURCE === 'preset' ? buildTreeBatches(inputs) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  );
  const grownBatches: GrownTreeBatch[] = useMemo(
    () => (TREE_SOURCE === 'grown' ? buildGrownTreeBatches(inputs) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  );
  const procBatches: GrownTreeBatch[] = useMemo(
    () => (TREE_SOURCE === 'proc' ? buildGrownTreeBatches(inputs, procTreeHeightM) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [signature],
  );

  /*
   * Per-tree screen-height LOD (systems/worldforge/vegetation/treeScreenLod.ts).
   *
   * The mask is rebuilt when the batches are and when the camera crosses a
   * 64 m square, which is one React render per chunk step, not per frame. The
   * river mirror draws these same meshes, so it inherits the saving.
   */
  const camera = useThree((state) => state.camera);
  const [lodEpoch, setLodEpoch] = useState(0);
  const lodCell = useRef('');
  useFrame((state) => {
    const cam = state.camera as THREE.PerspectiveCamera;
    // An orthographic camera has no distance falloff here; keep it unchanged.
    if (!cam.isPerspectiveCamera) return;
    const cell = `${Math.floor(cam.position.x / TREE_LOD_RECOMPUTE_M)},${Math.floor(cam.position.z / TREE_LOD_RECOMPUTE_M)}`;
    if (cell === lodCell.current) return;
    lodCell.current = cell;
    setLodEpoch((n) => n + 1);
  });

  /** One mask per batch, aligned with the batch arrays below. */
  const lodMasks = useMemo(() => {
    const cam = camera as THREE.PerspectiveCamera;
    if (!cam.isPerspectiveCamera) return null;
    const point = {
      x: cam.position.x,
      y: cam.position.y,
      z: cam.position.z,
      projectionScale: cam.projectionMatrix.elements[5],
    };
    return {
      preset: presetBatches.map((b) => treeScreenLodMask(
        b,
        treeLodPlanFor(getTreeGeometry(b.species, b.variant).index!.count / 3),
        point,
      )),
      grown: grownBatches.map((b) => treeScreenLodMask(
        b,
        treeLodPlanFor(getGrownGeometry(b.biome, b.variant).index!.count / 3),
        point,
      )),
      proc: procBatches.map((b) => treeScreenLodMask(
        b,
        treeLodPlanFor(getProcTreeAsset(b.biome, b.variant).triangles),
        point,
      )),
    };
    // lodEpoch is the camera-crossing trigger; the camera object never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetBatches, grownBatches, procBatches, lodEpoch]);

  /* Dev hook, sibling to `__wf3dSetPose`: what the tree field is actually
   * drawing right now — source, biome/species, per-batch instance and triangle
   * counts. The in-game look gate reads it, so a capture can state the biome
   * the geometry was grown for instead of guessing it off a screenshot. */
  useEffect(() => {
    // Densest 12 m cell of tree positions, so a capture rig can point the
    // camera at a stand of trees instead of at wherever the player spawned.
    const cells = new Map<string, { n: number; x: number; y: number; z: number }>();
    for (const b of [...presetBatches, ...grownBatches, ...procBatches]) {
      for (let n = 0; n < b.count; n++) {
        const x = b.position[n * 3];
        const y = b.position[n * 3 + 1];
        const z = b.position[n * 3 + 2];
        const key = `${Math.floor(x / 12)},${Math.floor(z / 12)}`;
        const e = cells.get(key);
        if (e) { e.n++; e.x += x; e.y += y; e.z += z; } else cells.set(key, { n: 1, x, y, z });
      }
    }
    let best: { n: number; x: number; y: number; z: number } | null = null;
    for (const e of cells.values()) if (!best || e.n > best.n) best = e;
    (window as unknown as { __wf3dTrees?: unknown }).__wf3dTrees = {
      source: TREE_SOURCE,
      // What the screen-height LOD cut. A capture can quote this instead of
      // guessing a saving off a screenshot.
      lod: lodMasks
        ? {
            hiddenPreset: hiddenInMasks(lodMasks.preset),
            hiddenGrown: hiddenInMasks(lodMasks.grown),
            hiddenProc: hiddenInMasks(lodMasks.proc),
          }
        : null,
      densest: best
        ? { n: best.n, x: best.x / best.n, y: best.y / best.n, z: best.z / best.n }
        : null,
      batches: [
        ...presetBatches.map((b) => ({
          key: `${b.species}|v${b.variant}`, count: b.count,
          tris: getTreeGeometry(b.species, b.variant).index!.count / 3,
        })),
        ...grownBatches.map((b) => ({
          key: `${b.biome}|v${b.variant}`, count: b.count,
          tris: getGrownGeometry(b.biome, b.variant).index!.count / 3,
        })),
        ...procBatches.map((b) => ({
          key: `${b.biome}|v${b.variant}`,
          species: resolveProcTreeSpec(b.biome, b.variant).species,
          count: b.count,
          tris: getProcTreeAsset(b.biome, b.variant).triangles,
        })),
      ],
    };
  }, [presetBatches, grownBatches, procBatches, lodMasks]);

  return (
    <>
      {presetBatches.map((b, i) => (
        <TreeBatchMesh
          key={treeBatchKey(b)}
          batch={b}
          geometry={getTreeGeometry(b.species, b.variant)}
          mask={lodMasks ? lodMasks.preset[i] : null}
          name={`world3d:trees:${b.species}:v${b.variant}${b.castShadow ? ':shadow' : ''}`}
        />
      ))}
      {grownBatches.map((b, i) => (
        <TreeBatchMesh
          key={grownTreeBatchKey(b)}
          batch={b}
          geometry={getGrownGeometry(b.biome, b.variant)}
          mask={lodMasks ? lodMasks.grown[i] : null}
          name={`world3d:trees:${b.biome}:v${b.variant}${b.castShadow ? ':shadow' : ''}`}
        />
      ))}
      {procBatches.map((b, i) => {
        const asset = getProcTreeAsset(b.biome, b.variant);
        const mats = getProcAssetMaterials(asset);
        const mask = lodMasks ? lodMasks.proc[i] : null;
        const baseKey = grownTreeBatchKey(b);
        const suffix = b.castShadow ? ':shadow' : '';
        return (
          <React.Fragment key={baseKey}>
            {asset.wood && mats.wood && (
              <TreeBatchMesh
                batch={b}
                geometry={asset.wood}
                material={mats.wood}
                mask={mask}
                name={`world3d:trees:${b.biome}:${asset.species}:v${b.variant}:wood${suffix}`}
              />
            )}
            {asset.foliage && mats.foliage && (
              <TreeBatchMesh
                batch={b}
                geometry={asset.foliage}
                material={mats.foliage}
                mask={mask}
                name={`world3d:trees:${b.biome}:${asset.species}:v${b.variant}:foliage${suffix}`}
              />
            )}
          </React.Fragment>
        );
      })}
    </>
  );
});
