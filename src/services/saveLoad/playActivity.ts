/**
 * Distinguishes real play input from save management. Being on PLAYING alone is
 * insufficient: Save, Main Menu, Chronicle inspection and backup controls may
 * appear over that surface. useAutoSave supplies the phase/visibility gate;
 * this leaf checks the trusted input and the existing control semantics.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 16:20:45
 * Dependents: hooks/useAutoSave.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export interface PlayInput {
  type: string;
  isTrusted: boolean;
  target: EventTarget | null;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

const MOVEMENT_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyZ', 'KeyC',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
const INSPECTION_ROOTS = '#main-menu,#dev-menu,#window-dev-menu-window,#window-save-slot-window,#window-load-game-window,'
  + '#save-slot-selector,#load-game-modal,#aralia-perf-hud-root,[data-testid="perf-panel"],[data-testid="perf-pill-freeze"],button[title="Performance (Alt+P)"],[data-chronicle-inspection]';

export function isGenuinePlayInput(input: PlayInput): boolean {
  if (!input.isTrusted || input.ctrlKey || input.metaKey || input.altKey) return false;
  const element = input.target instanceof Element ? input.target : null;
  if (element?.closest(INSPECTION_ROOTS)
    || element?.closest('input,textarea,select,[contenteditable="true"]')) return false;

  if (input.type === 'keydown') {
    // Closed system-menu focus does not stop normal WASD. An open menu or an
    // editable field must not turn navigation/draft typing into a play receipt.
    if (element?.closest('[role="menu"]') || element?.closest('#system-menu')?.querySelector('[aria-expanded="true"]')) return false;
    return MOVEMENT_KEYS.has(input.code ?? '');
  }
  if (!element || element.closest('#system-menu,a,button:disabled,[aria-disabled="true"]')) return false;
  const action = element.closest('[data-action-type]')?.getAttribute('data-action-type');
  if (action === 'save_game' || action === 'go_to_main_menu' || action === 'SET_DEV_MODE_ENABLED') return false;
  if (action && (/^(toggle_|cycle_|OPEN_|CLOSE_|SHOW_|HIDE_)/.test(action)
    || (action.startsWith('TOGGLE_') && action !== 'TOGGLE_ITEM_JUNK'))) return false;

  if (input.type === 'pointerdown') {
    // Scene dragging is play. Button activation is recorded by click, which
    // also covers keyboard/screen-reader activation without double-counting it.
    return !element.closest('button,[role="button"]') && !!element.closest('canvas,svg,[data-chronicle-play]');
  }
  return input.type === 'click' && !!element.closest('button,[role="button"],canvas,svg,[data-chronicle-play]');
}
