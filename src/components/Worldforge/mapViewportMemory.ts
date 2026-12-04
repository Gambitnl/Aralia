/**
 * Keeps a cartographic viewport while its child map is open. This is transient
 * browsing context owned by the map host, never a saved position or travel target.
 * A differently sized viewport fits fresh rather than restoring offscreen controls.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 00:39:46
 * Dependents: components/Worldforge/AtlasDemo.tsx, components/Worldforge/AtlasSvgView.tsx, components/Worldforge/LocalMapView.tsx, components/Worldforge/RegionMapView.tsx
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export interface MapViewportMemory<T> {
  view?: T;
  width?: number;
  height?: number;
}

export function readMapViewport<T>(memory: MapViewportMemory<T> | undefined, width: number, height: number): T | undefined {
  return memory?.width === width && memory.height === height ? memory.view : undefined;
}

export function rememberMapViewport<T>(memory: MapViewportMemory<T> | undefined, view: T, width: number, height: number): void {
  if (!memory) return;
  memory.view = view;
  memory.width = width;
  memory.height = height;
}
