/** Check dungeon source compatibility before a normal load publishes the campaign or adopts its Chronicle. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 19:34:18
 * Dependents: services/saveLoad/saveLoadCore.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {GameState} from '../../../../types/state';
import {generateDungeonForIdentity} from './deriveIdentity';
import {dungeonRememberedSourceMatches,validateDungeonExplorationPosition} from './dungeonExplorationResume';

const mismatch='This dungeon\'s saved map no longer matches its source. Your Chronicle and discoveries are unchanged. The original dungeon source must be recovered before resuming.';

/** No saved value is edited, and an absent legacy source is never captured during load. */
export function dungeonLoadSourceError(state:Pick<GameState,'worldSeed'|'dungeonExpeditions'|'dungeonCombatReturn'>):string|null {
  try {
    for(const record of Object.values(state.dungeonExpeditions??{})) {
      const combat=state.dungeonCombatReturn?.rootIdentity.dungeonId===record.identity.dungeonId?state.dungeonCombatReturn:null;
      const position=record.progress.activeVisit;
      // Retreated legacy sites stay legacy until a real revisit can check their source.
      if(!record.source && !position && !combat)continue;
      if(!Number.isSafeInteger(state.worldSeed))return mismatch;
      const plan=generateDungeonForIdentity(record.identity,state.worldSeed,record.source);
      if(!dungeonRememberedSourceMatches(record,{identity:record.identity,source:record.source,plan,
        returnContext:{worldSeed:state.worldSeed!}}))return mismatch;
      if(combat) {
        // The battle owner supplies this accepted landing. Check a detached view of it;
        // never publish another position or consume the return receipt during admission.
        const landing={depth:combat.depth,playerCell:combat.playerCell,entranceKind:combat.entranceKind,returnContext:combat.returnContext};
        if(!validateDungeonExplorationPosition({...record,progress:{...record.progress,activeVisit:landing}},
          {identity:record.identity,source:record.source,plan,entranceKind:landing.entranceKind,returnContext:landing.returnContext}))return mismatch;
      } else if(position && !validateDungeonExplorationPosition(record,{identity:record.identity,source:record.source,plan,
        entranceKind:position.entranceKind,returnContext:position.returnContext}))return mismatch;
    }
    return null;
  }catch{return 'The saved dungeon source could not be verified. Your Chronicle and discoveries are unchanged; no replacement dungeon has been loaded.';}
}
