/**
 * The prop pose math (yaw + surface lean), in plain column-major matrix form.
 *
 * Split out of groundPropGeometry.ts so placement/support code in the
 * always-loaded bundle can pose props without importing three.js (which
 * preloads ~558 KB). Lazy renderers wrap the returned elements into
 * THREE.Matrix4 via fromArray. Values are identical to the previous
 * THREE.Matrix4().compose(...) construction.
 */
import type { PropInstance } from './propSchema';
import {
  composeMatrix, quaternionAxisAngle, quaternionMultiply, type Mat4,
} from './generators/plainGeometry';

/** The same yaw/negative surface lean used by GroundProps. Scale is already
 * present in captured triangles, so it must never be applied a second time. */
export function renderedPropPose(prop: PropInstance, baseYM: number): Mat4 {
  let rotation = quaternionAxisAngle([0, 1, 0], prop.rotationRad);
  const fit = prop.surface;
  if (fit?.tiltRad) {
    const ax = fit.tiltAxis[0], az = fit.tiltAxis[1];
    const lenSq = ax * ax + az * az;
    if (lenSq > 0) {
      const il = 1 / Math.sqrt(lenSq);
      const tiltQ = quaternionAxisAngle([ax * il, 0, az * il], -fit.tiltRad);
      rotation = quaternionMultiply(tiltQ, rotation);
    }
  }
  return composeMatrix([prop.xM, baseYM, prop.zM], rotation, [1, 1, 1]);
}
