/**
 * Chooses the experimental ground-camera resolution from the actual canvas size.
 * Small desktop views can draw one pixel per CSS pixel without making large
 * monitors more expensive than their established three-quarter-resolution view.
 * This is a candidate for matched gameplay qualification, not a quality verdict.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 16:53:28
 * Dependents: components/World3D/World3DScene.tsx
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export function groundViewportDpr(width: number, height: number, deviceDpr: number): number {
  const device = Number.isFinite(deviceDpr) && deviceDpr > 0 ? deviceDpr : 1;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return Math.min(device, 0.75);
  }
  // Preserve the existing large-display floor. Below that size, spend at most
  // a 1920-by-1080 backing buffer on clarity, with no high-DPI supersampling.
  // Very large or unusually tall views retain the old 0.75 ceiling exactly.
  const ceiling = Math.max(0.75, Math.min(1, 1920 / width, 1080 / height));
  return Math.min(device, ceiling);
}
