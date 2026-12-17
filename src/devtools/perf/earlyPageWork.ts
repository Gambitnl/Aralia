/**
 * Development-only HTML entry, executed before the main React module graph.
 * It registers lightweight message and microtask hooks before scheduler imports
 * cache native callbacks/functions. The renderer connects reporting later.
 * This imports no React, Three.js, game state, registry or overlay bundle.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * This file appears to be an ISOLATED UTILITY or ORPHAN.
 *
 * Last Sync: 07/11/2026, 18:05:49
 * Dependents: None (Orphan)
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {startPageMessageWork,startPageMicrotaskWork} from './pageMessageBridge';
import {startLoadFreezeWatchdog,markLoadPhase} from './loadFreezeTracker';

if (import.meta.env.DEV) {
  startPageMessageWork();
  startPageMicrotaskWork();
  // Start tracking main-thread startup hangs before the main React graph boots.
  startLoadFreezeWatchdog();
  markLoadPhase('App bootstrap');
}
