import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { buildAnatomicalContract } from '../character/anatomicalContract';
import { buildCharacterSkeleton } from '../character/bodyGeometry';
import * as THREE from 'three';

describe('probe', () => {
  it('dumps engine6 human skeleton', () => {
    const contract = buildAnatomicalContract('human', 'male', {}, 42);
    const rig = buildCharacterSkeleton(contract);
    const out: any = {
      measurements: contract.measurements,
      joints: contract.joints.map((j) => ({
        name: j.name, parent: j.parent, worldPos: j.worldPos, localOffset: j.localOffset,
      })),
      boneWorld: {} as Record<string, any>,
    };
    const wp = new THREE.Vector3();
    const wq = new THREE.Quaternion();
    for (const j of contract.joints) {
      const b = rig.boneByName.get(j.name)!;
      b.getWorldPosition(wp);
      b.getWorldQuaternion(wq);
      out.boneWorld[j.name] = { pos: [wp.x, wp.y, wp.z], quat: [wq.x, wq.y, wq.z, wq.w] };
    }
    writeFileSync('.agent/scratch/engine6-skeleton.json', JSON.stringify(out, null, 1));
    console.log('joints:', contract.joints.length);
    console.log('measurements:', JSON.stringify(contract.measurements));
  });
});
