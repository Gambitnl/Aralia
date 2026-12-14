/** Shared, versioned woodpile art recipe. Rendering and saved repair validation
 * use these same six logs; a receipt cannot substitute a smaller fake model to
 * pass clearance. Keep v1 available when a future art recipe is introduced.
 *
 * Plain-data home of the recipe (no three.js): saved-game validation and town
 * generation reach these shapes from the always-loaded bundle, so the recipe
 * must not import the renderer. The renderer builds its log cylinders from the
 * same plain primitive (see propRenderRecipeV1). */

import { propSourceId, type PropInstance } from '../propSchema';
import type { RenderedGroundPropShape, PropShapePoint } from '@/systems/worldforge/props/groundPropGeometry';
import {
  applyMatrixToPoint, composeMatrix, cylinderGeometry, quaternionFromEulerXYZ,
  rotationMatrixXYZ, transformPositions,
} from './plainGeometry';

export const WOODPILE_LOG_POSITIONS_V1 = [
  [-.3, .15], [0, .15], [.3, .15], [-.15, .42], [.15, .42], [0, .68],
] as const;

/** The seven-sided log cylinder every v1 consumer agrees on. */
function woodpileLogGeometry(): { positions: number[]; indices: number[] } {
  return cylinderGeometry(.14, .14, 1.4, 7);
}

/** Walking envelopes come from the same seven-sided log vertices as rendering,
 * not the catalog's nominal Medium box. Empty space above/between tiers stays
 * empty. The movement owner adds its existing body clearance when sweeping. */
export function woodpileBoxesV1(prop: PropInstance) {
  const rotated = transformPositions(woodpileLogGeometry().positions, rotationMatrixXYZ(Math.PI / 2, 0, 0));
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < rotated.length; i += 3) {
    minX = Math.min(minX, rotated[i]); maxX = Math.max(maxX, rotated[i]);
    minY = Math.min(minY, rotated[i + 1]); maxY = Math.max(maxY, rotated[i + 1]);
    minZ = Math.min(minZ, rotated[i + 2]); maxZ = Math.max(maxZ, rotated[i + 2]);
  }
  const scale = prop.variation.scale;
  const boxes = WOODPILE_LOG_POSITIONS_V1.map(([x, y]) => ({
    x: (x + (minX + maxX) / 2) * scale, z: (minZ + maxZ) / 2 * scale,
    hx: (maxX - minX) / 2 * scale, hz: (maxZ - minZ) / 2 * scale,
    bottom: (y + minY) * scale, top: (y + maxY) * scale,
  }));
  return boxes;
}

/** Actual scaled geometry, in prop-local axes; world yaw/lean remain pose. */
export function woodpileShapeV1(prop: PropInstance): RenderedGroundPropShape {
  if (prop.defId !== 'woodpile') throw new Error('Unsupported woodpile recipe source');
  const { positions, indices } = woodpileLogGeometry();
  const triangles: RenderedGroundPropShape['triangles'] = [];
  for (const [x, y] of WOODPILE_LOG_POSITIONS_V1) {
    const matrix = composeMatrix(
      [x * prop.variation.scale, y * prop.variation.scale, 0],
      quaternionFromEulerXYZ(Math.PI / 2, 0, 0),
      [prop.variation.scale, prop.variation.scale, prop.variation.scale],
    );
    for (let j = 0; j < indices.length; j += 3) {
      const points = [j, j + 1, j + 2].map((k) => {
        const idx = indices[k];
        return applyMatrixToPoint(matrix, [positions[idx * 3], positions[idx * 3 + 1], positions[idx * 3 + 2]]) as PropShapePoint;
      });
      triangles.push([points[0], points[1], points[2]]);
    }
  }
  return { sourceId: propSourceId(prop), defId: prop.defId, variation: { ...prop.variation }, triangles };
}

/** Instanced matrices use float32. Compare the full triangle multiset within
 * 0.1 mm, independent of material batching/winding, rather than trusting a
 * supplied radius or a receipt that merely rehashed altered geometry. */
export function capturedWoodpileMatchesV1(prop: PropInstance, captured: RenderedGroundPropShape): boolean {
  const expected = woodpileShapeV1(prop);
  if (captured.sourceId !== expected.sourceId || captured.defId !== expected.defId
    || JSON.stringify(captured.variation) !== JSON.stringify(expected.variation)
    || captured.triangles.length !== expected.triangles.length) return false;
  const remaining = [...captured.triangles];
  for (const triangle of expected.triangles) {
    const i = remaining.findIndex(other => triangle.every(point => other.some(p =>
      p.length === 3 && Math.hypot(p[0] - point[0], p[1] - point[1], p[2] - point[2]) <= 1e-4)));
    if (i < 0) return false;
    remaining.splice(i, 1);
  }
  return true;
}
