/**
 * @file parts/index.ts — registers the whole modular part catalog.
 *
 * Adding a part: define it in the matching family file (or a new one) and
 * include it in that file's exported array. This registrar is idempotent so
 * tests and app entry points can both call it safely.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 05/11/2026, 22:57:44
 * Dependents: components/BattleMap/BattleMap3DGpuScene.tsx, components/BattleMap/characters/characterActor/CharacterActor.tsx, components/BattleMap/dungeon/DungeonCreatureFigure.tsx, components/BattleMap/dungeon/DungeonPartyFigure.tsx, components/DesignPreview/steps/EntityDebugScene.tsx, components/DesignPreview/steps/EntityForgeScene.tsx, components/DesignPreview/steps/PreviewEntityDebug.tsx, components/DesignPreview/steps/PreviewEntityForge.tsx, components/DesignPreview/steps/PreviewHeroLab.tsx, components/DesignPreview/steps/PreviewPartLab.tsx, components/World3D/GroundAgents.tsx, components/World3D/OccupantFigure.tsx, components/World3D/PlayerAvatar.tsx, components/World3D/SceneCast.tsx, components/World3D/initialTownEntry.ts
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { registerPart, allParts } from '../registry';
import { CHAIN_PARTS } from './chainParts';
import { ORGANIC_PARTS } from './organicParts';
import { HEAD_PARTS } from './headParts';
import { WEAPON_PARTS } from './gearWeapons';
import { ARMOR_PARTS } from './gearArmor';
import { WING_PARTS } from './wingParts';
import { CELESTIAL_PARTS } from './celestialParts';
import { HAIR_PARTS } from './hairParts';

export function registerAllParts(): void {
  const registered = new Set(allParts().map((p) => p.id));
  for (const def of [...CHAIN_PARTS, ...ORGANIC_PARTS, ...HEAD_PARTS, ...WEAPON_PARTS, ...ARMOR_PARTS, ...WING_PARTS, ...CELESTIAL_PARTS, ...HAIR_PARTS]) {
    if (!registered.has(def.id)) {
      registerPart(def);
    }
  }
}
