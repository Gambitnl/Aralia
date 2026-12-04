import { describe, it } from 'vitest';
import * as THREE from 'three';
import { buildAnatomicalContract } from '../character/anatomicalContract';
import { buildCharacterBody } from '../character/bodyGeometry';

// Probe: verifies eyelash spike vertices exist, count correctly, and that
// their computed normals point outward/up (winding sanity).
describe('zzProbeLashes', () => {
  it('counts lash verts and checks normal orientation', () => {
    const contract = buildAnatomicalContract('human', 'male', {}, 'lash-human-male');
    const body = buildCharacterBody(contract, {});
    const pos = body.bodyMesh.geometry.getAttribute('position');
    const nrm = body.bodyMesh.geometry.getAttribute('normal');
    const col = body.bodyMesh.geometry.getAttribute('color');
    const lc = new THREE.Color('#1f1511');
    const lashR = lc.r;
    const lashG = lc.g;
    const lashB = lc.b;
    const dark: number[] = [];
    for (let i = 0; i < pos.count; i++) {
      if (
        Math.abs(col.getX(i) - lashR) < 0.004 &&
        Math.abs(col.getY(i) - lashG) < 0.004 &&
        Math.abs(col.getZ(i) - lashB) < 0.004
      ) {
        dark.push(i);
      }
    }
    // Expect 2 eyes * (14 lidInner + 9 lashes * 5 verts) = 118
    console.log(`dark lash-line verts=${dark.length} (expect 118)`);

    // Split into left/right eye clusters by x sign and check that verts in the
    // upper half have upward-ish normals (lash spikes point up/out).
    for (const side of [1, -1]) {
      const cluster = dark.filter((i) => Math.sign(pos.getX(i)) === side || pos.getX(i) === 0);
      if (!cluster.length) continue;
      // Lash tips are the highest dark verts in each cluster; their normals
      // should point up/outward (positive Y dominant) if winding is correct.
      const top = [...cluster].sort((a, b) => pos.getY(b) - pos.getY(a)).slice(0, 4);
      for (const i of top) {
        console.log(
          `  x${side > 0 ? '+' : '-'} tip? pos=(${pos.getX(i).toFixed(4)},${pos.getY(i).toFixed(4)},${pos.getZ(i).toFixed(4)}) n=(${nrm.getX(i).toFixed(2)},${nrm.getY(i).toFixed(2)},${nrm.getZ(i).toFixed(2)})`,
        );
      }
    }
  });
});
