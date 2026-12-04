/** Draws source-cell boundaries and a Local footprint in the map's feet frame.
 * This is a read-only cartographic overlay; it never clips or regenerates saved
 * terrain. The dark casing keeps the dashed boundary visible on land and sea. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 02:09:51
 * Dependents: components/Worldforge/LocalMapView.tsx, components/Worldforge/RegionMapView.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React from 'react';
import type {BoundsFt} from '../../systems/worldforge/units';
import type {SurveyBoundaryPoints} from '../../systems/worldforge/local/localSurveyWindow';

export default function SurveyBoundary({boundary, bounds, view, width, height, preview}: {
  boundary?: SurveyBoundaryPoints; bounds: BoundsFt;
  view: {scale: number; offsetX: number; offsetY: number}; width: number; height: number;
  preview?: {bounds: BoundsFt; refusal: string | null};
}) {
  const x = (value: number) => (value - bounds.x) * view.scale + view.offsetX;
  const y = (value: number) => (value - bounds.y) * view.scale + view.offsetY;
  const points = boundary?.map(p => `${x(p[0])},${y(p[1])}`).join(' ');
  return <svg aria-hidden="true" width={width} height={height} viewBox={`0 0 ${width} ${height}`}
    className="absolute inset-0 pointer-events-none overflow-hidden">
    {points && <g data-testid="parent-cell-boundary" fill="none">
      <polygon points={points} stroke="#111827" strokeWidth={4}/>
      <polygon points={points} stroke="#fef3c7" strokeWidth={1.5} strokeDasharray="7 5"/>
    </g>}
    {preview && <rect data-testid="local-survey-window" x={x(preview.bounds.x)} y={y(preview.bounds.y)}
      width={preview.bounds.width * view.scale} height={preview.bounds.height * view.scale}
      fill={preview.refusal ? '#ef444422' : '#fbbf2422'} stroke={preview.refusal ? '#f87171' : '#fde68a'} strokeWidth={2}/>}
  </svg>;
}
