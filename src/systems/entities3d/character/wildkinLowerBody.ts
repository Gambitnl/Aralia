/**
 * Wildkin keeps its upper-body animation and class equipment on two unusual
 * bodies. Centaurs use the existing equine skeleton and Plasmoids flow on a
 * single soft foot. The game bridge owns these pieces for one actor's lifetime.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 14/12/2026, 14:29:21
 * Dependents: systems/entities3d/character/wildkinGameBridge.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import * as THREE from 'three';
import { buildAnatomicalContract } from './anatomicalContract';
import { buildCharacterBody } from './bodyGeometry';
import { CharacterMotionController, type CharacterMotionId } from './motionDriver';
import type { WildkinCharacterHandle } from './wildkinMetaHumanAdapter';
import type { HumanoidCharacterMeta } from '../types';
import { markSkinMaterial } from '../three/skinVeins';

// Removing hidden triangles alone leaves invisible feet and heads in the
// standing-body measurements. Compact the attributes too. The fitted GLB
// uses metre coordinates with its sole at zero. Hands hang beside the hips.
export function fitWildkinSkin(
  handle: WildkinCharacterHandle,
  replaceHead: boolean,
  replaceLegs: boolean,
  owned: Set<THREE.BufferGeometry>,
  hoofed = false,
  fit: { earLength?: number; boots?: boolean } = {},
): void {
  if (!replaceHead && !replaceLegs && !hoofed && !fit.earLength && !fit.boots) return;
  const mesh = handle.body.bodyMesh;
  const original = mesh.geometry;
  const index = original.index;
  if (!index) throw Error('Expected the indexed fitted Wildkin skin');
  const pos = original.getAttribute('position');
  const H = handle.contract.measurements.heightM;
  const keep = (i: number) => {
    const y = pos.getY(i) / H;
    // The human chin extends to 0.861 H on the taller template. Keep the
    // neck and enough calf for a continuous join under the replacement fur.
    return (
      (!replaceHead || y < 0.855) &&
      (!hoofed || y > .235) &&
      (!fit.boots || y > .065) &&
      (!replaceLegs || y > 0.515 || Math.abs(pos.getX(i)) > H * 0.15)
    );
  };
  // Booted humanoids also pass through here. Dense vertex IDs let us
  // compact a skin without allocating a Map entry or array per triangle.
  const ids = new Int32Array(pos.count).fill(-1);
  let count = 0, used = 0;
  const indices = new Uint32Array(index.count);
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i),
      b = index.getX(i + 1),
      c = index.getX(i + 2);
    if (!keep(a) || !keep(b) || !keep(c)) continue;
    for (let j = 0; j < 3; j++) {
      const id = index.getX(i + j);
      if (ids[id] < 0) ids[id] = count++;
      indices[used++] = ids[id];
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setIndex(count < 65535
    ? new THREE.Uint16BufferAttribute(indices.subarray(0, used), 1)
    : new THREE.Uint32BufferAttribute(indices.subarray(0, used), 1));
  for (const [key, src] of Object.entries(original.attributes)) {
    const data = src.array.slice(0, count * src.itemSize);
    for (let from = 0; from < ids.length; from++) {
      const to = ids[from];
      if (to < 0) continue;
      for (let j = 0; j < src.itemSize; j++) data[to * src.itemSize + j] = src.array[from * src.itemSize + j];
    }
    geo.setAttribute(key, new THREE.BufferAttribute(data, src.itemSize, src.normalized));
  }
  // Stretch the actual upper ear rims on the private skin. The two fitted
  // templates share this band, including its UVs and head weights. The
  // lower lobe and the skull stay in place as the tip sweeps backwards.
  if (!replaceHead && fit.earLength) {
    const p = geo.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      if (y < .902 * H || y > .944 * H || Math.abs(x) < .039 * H) continue;
      const rim = THREE.MathUtils.smoothstep(Math.abs(x) / H, .039, .048);
      const tip = THREE.MathUtils.smoothstep(y / H, .902, .93) * (1 - THREE.MathUtils.smoothstep(y / H, .93, .944));
      const d = rim * tip * fit.earLength * H;
      p.setXYZ(i, x + Math.sign(x) * d * .023, y + d * .021, z - d * .017);
    }
    geo.computeVertexNormals();
  }
  mesh.geometry = geo;
  owned.add(geo);
}

interface LowerMotion {
  advance: (motion: CharacterMotionId, time: number, dt: number, snap: boolean) => void;
  dispose: () => void;
}

export function fitWildkinLowerBody(
  handle: WildkinCharacterHandle,
  meta: HumanoidCharacterMeta,
  skin: string,
  owned: Set<THREE.BufferGeometry>,
  materials: Set<THREE.Material>,
): LowerMotion | undefined {
  const H = handle.contract.measurements.heightM;
  if (meta.raceId === 'centaur') {
    const sex = handle.wildkinMetaHumanId === 'wildkin_female_3817' ? 'female' : 'male';
    const contract = buildAnatomicalContract('centaur', sex, {}, meta.seed);
    const horse = buildCharacterBody(contract, { skinHex: skin }, 'equine');
    const controller = new CharacterMotionController(contract, horse.rig, 1);
    const mesh = horse.bodyMesh;
    mesh.name = 'wildkin:race:equine';
    mesh.scale.setScalar(H / contract.measurements.heightM);
    handle.root.add(mesh);
    owned.add(mesh.geometry);
    markSkinMaterial(horse.bodyMaterial);
    materials.add(horse.bodyMaterial);
    let active: CharacterMotionId = 'idle';
    controller.setMotion(active, 0);
    return {
      advance(motion, time, dt, snap) {
        // Gestures animate the human torso while the four hooves stay planted.
        const gait = motion === 'walk' || motion === 'run' ? motion : 'idle';
        if (active !== gait) {
          controller.setMotion(gait, 0.18);
          active = gait;
        }
        if (snap) controller.snapToTime(time);
        else controller.applyAtTime(time, dt);
      },
      dispose() {
        mesh.removeFromParent();
        horse.rig.skeleton.dispose();
      },
    };
  }
  if (meta.raceId !== 'plasmoid') return;
  // Closed lathed skirt of slime, broad where it meets the ground, narrowing
  // into the tunic. Pulses alter its width without lifting the contact patch.
  const profile = [
    [0, 0],
    [0.15, 0],
    [0.172, 0.028],
    [0.14, 0.067],
    [0.11, 0.16],
    [0.09, 0.28],
    [0.069, 0.35],
    [0.062, 0.39],
    [0.058, 0.48],
    [0.055, 0.55],
    [0, 0.57],
  ];
  const geo = new THREE.LatheGeometry(
    profile.map(([r, y]) => new THREE.Vector2(H * r, H * y)),
    28,
  );
  const position = geo.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i),
      y = position.getY(i),
      z = position.getZ(i);
    const lobes = 1 + 0.115 * Math.cos(5 * Math.atan2(x, z)) * Math.exp(-y * 10);
    // Confine the rearward bulge to the exposed foot, including at full pulse.
    const tuck = THREE.MathUtils.smoothstep(y / H, .18, .37);
    const offset = THREE.MathUtils.lerp(-.065 * Math.sin((y / H) * 6), .008 * H, tuck);
    position.setXYZ(i, x * lobes, y, z * lobes + offset);
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({
    color: skin,
    roughness: 0.19,
    emissive: skin,
    emissiveIntensity: 0.14,
  });
  markSkinMaterial(mat);
  const foot = new THREE.Mesh(geo, mat);
  foot.name = 'wildkin:race:flow';
  foot.castShadow = foot.receiveShadow = true;
  handle.root.add(foot);
  owned.add(geo);
  materials.add(mat);
  return {
    advance(motion, time) {
      const travel = motion === 'walk' || motion === 'run';
      const pulse = Math.sin(time * (travel ? 8 : 2)) * (travel ? 0.08 : 0.022);
      foot.scale.set(1 + pulse, 1, 1 - pulse);
    },
    dispose() {
      foot.removeFromParent();
    },
  };
}
