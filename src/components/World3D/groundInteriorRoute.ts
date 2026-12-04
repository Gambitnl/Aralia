/** Re-export the shared physical route owner. Interior, public-road and
 * platform callers keep one bounded algorithm and the same existing API.
 * This move changes no movement, permissions, actor state or save behavior. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * RE-EXPORT BRIDGE / MIDDLEMAN: Forwards exports to another file.
 *
 * Last Sync: 07/11/2026, 09:22:24
 * Dependents: components/World3D/InteriorOccupants.tsx, components/World3D/residentInteriorMotion.ts, components/World3D/residentMarketDetour.ts, components/World3D/useResidentMarketLife.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export * from '../../systems/world3d/groundInteriorRoute';
