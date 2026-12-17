/**
 * @file DevMenu.tsx
 * This file renders the shared developer tools modal used from both gameplay and
 * the main menu.
 *
 * The important 2026-03-24 change is that this modal now also exposes the same
 * Dev Mode state that used to feel separate from the main-menu entry point. That
 * keeps the "Dev Menu" launch surface and the actual "Dev Mode" switch tied to
 * the same UI instead of forcing the player to mentally model two unrelated systems.
 *
 * The 2026-03-25 follow-up change folds the old standalone "Quick Start (Dev)"
 * main-menu button into this shared modal. That keeps all developer-only entry
 * points in one surface instead of scattering them across the main menu.
 *
 * Called by: GameModals.tsx
 * Depends on: GameContext for direct dispatch-only tools, App.tsx for high-level
 * dev actions, and the central UI reducer for the actual Dev Mode state.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 06:18:22
 * Dependents: components/layout/DebugModals.tsx
 * Imports: 11 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useRef, useState } from 'react';
import { GEMINI_TEXT_MODEL_FALLBACK_CHAIN } from '../../config/geminiConfig';
import { useGameState } from '../../state/GameContext';
import { generateVillageTemple } from '../../utils/world';
import { GamePhase, VillageActionContext, VillagePersonality } from '../../types';
import { Z_INDEX } from '../../styles/zIndex';
import { UI_ID } from '../../styles/uiIds';
import StateViewer from './StateViewer';
import { clearDebugLog, readDebugLog, type DebugLogEntry } from '../../utils/debugLog';
import {
  listStandardUnlockFlags,
  listUnlockFlags,
} from '../../systems/dialogue/unlockRegistry';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';
import { BTN_FOCUS_VISIBLE, BTN_ICON } from '../../styles/buttonStyles';

// Badge colors for known Debug Log categories (unknown categories get gray).
// The Debug Log records rare invisible engine actions — startup self-heal
// reloads (written by the index.html guard), save auto-anchoring, etc.
const DEBUG_LOG_BADGE: Record<string, string> = {
  'startup-recovery': 'bg-amber-900 text-amber-200',
  'auto-anchor': 'bg-sky-900 text-sky-200',
};

type DevMenuActionType =
  | 'main_menu'
  | 'char_creator'
  | 'quick_start_dev'
  | 'save'
  | 'load'
  | 'toggle_log_viewer'
  | 'toggle_unified_log_viewer'
  | 'open_ai_provider_config'
  | 'combat_messaging_demo'
  | 'generate_encounter'
  | 'toggle_party_editor'
  | 'toggle_npc_test_plan'
  | 'inspect_noble_houses'
  | 'test_temple'
  | 'toggle_divine_favor'
  | 'toggle_organization_dashboard'
  | 'test_lockpicking'
  | 'test_dice_roller'
  | 'toggle_thieves_guild'
  | 'toggle_naval_dashboard'
  | 'toggle_trade_route_dashboard'
  | 'toggle_investment_board'
  | 'toggle_economy_ledger'
  | 'toggle_courier_pouch'
  | 'restart_dynamic_party';

interface DevMenuProps {
  isOpen: boolean;
  onClose: () => void;
  onDevAction: (actionType: DevMenuActionType) => void;
  hasNewRateLimitError: boolean;
  currentModelOverride: string | null;
  onModelChange: (model: string | null) => void;
  isDevModeEnabled: boolean;
  onSetDevModeEnabled: (enabled: boolean) => void;
  gamePhase: GamePhase;
}

const DevMenu: React.FC<DevMenuProps> = ({
  isOpen,
  onClose,
  onDevAction,
  hasNewRateLimitError,
  currentModelOverride,
  onModelChange,
  isDevModeEnabled,
  onSetDevModeEnabled,
  gamePhase,
}) => {
  const firstFocusableElementRef = useRef<HTMLButtonElement>(null);
  // Re-read on every open so entries logged since the last open show up.
  const [debugLog, setDebugLog] = useState<DebugLogEntry[]>([]);
  useEffect(() => {
    if (isOpen) setDebugLog(readDebugLog());
  }, [isOpen]);
  const handleClearDebugLog = () => {
    clearDebugLog();
    setDebugLog([]);
  };
  const { dispatch, state: _state } = useGameState();

  // Unlock-flag registry rows (DIAL-004): the four standard flags always, plus
  // any extra flag a dialogue graph set at runtime, de-duplicated by name.
  const unlockFlagRows = React.useMemo(() => {
    const standard = listStandardUnlockFlags(_state.worldFacts);
    const known = new Set(standard.map((entry) => entry.flag));
    const extra = listUnlockFlags(_state.worldFacts).filter((entry) => !known.has(entry.flag));
    return [...standard, ...extra];
  }, [_state.worldFacts]);

  useEffect(() => {
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    if (isOpen) {
      window.addEventListener('keydown', handleEsc);
      firstFocusableElementRef.current?.focus();
    }
    return () => {
      window.removeEventListener('keydown', handleEsc);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  // This select continues to control Gemini overrides only. It stays in this modal
  // because the dev menu is still the central debugging surface, even after Dev Mode
  // itself became part of the shared flow.
  const handleSelectChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const value = event.target.value;
    onModelChange(value === 'default' ? null : value);
  };

  // This helper keeps the Dev Mode toggle wording and behavior consistent no matter
  // whether the modal was opened from the main menu or from in-game play.
  const handleToggleDevMode = () => {
    onSetDevModeEnabled(!isDevModeEnabled);
  };

  const openInvestmentBoard = () => {
    dispatch({ type: 'TOGGLE_INVESTMENT_BOARD' });
    onClose();
  };

  const openTestTemple = () => {
    // Force open a temple modal with a dummy temple
    const testPersonality: VillagePersonality = {
      wealth: 'rich',
      culture: 'scholarly',
      population: 'large',
      primaryIndustry: 'magic',
      architecturalStyle: 'magical',
      biomeStyle: 'temperate',
      governingBody: 'council',
    };
    const _temple = generateVillageTemple('dev_test', testPersonality, 12345);

    const villageContext: VillageActionContext & { personality?: VillagePersonality } = {
      worldX: 0,
      worldY: 0,
      biomeId: 'test',
      buildingType: 'shop_temple',
      description: 'Test Temple',
      integrationProfileId: 'test',
      integrationPrompt: '',
      integrationTagline: '',
      culturalSignature: '',
      encounterHooks: [],
      personality: testPersonality,
    };

    // Dispatch the action to open it.
    dispatch({
      type: 'OPEN_TEMPLE',
      payload: {
        villageContext
      }
    });
    onClose();
  };

  // The first group now conditionally exposes Quick Start only from the main menu.
  // In active gameplay that action would be redundant or misleading, so we keep the
  // button scoped to the phase where it replaces the old standalone main-menu control.
  const devActionGroups: Array<{ title: string; buttons: Array<{ label: string; action: DevMenuActionType; style?: string; onClick?: () => void }> }> = [
    {
      title: 'Game State & Navigation',
      buttons: [
        ...(gamePhase === GamePhase.MAIN_MENU
          ? [{ label: 'Quick Start (Dev)', action: 'quick_start_dev' as const, style: 'bg-orange-500 hover:bg-orange-600 text-white' }]
          : []),
        { label: 'Force Save Game', action: 'save', style: 'bg-yellow-500 hover:bg-yellow-400 text-gray-900' },
        { label: 'Force Load Game', action: 'load', style: 'bg-teal-500 hover:bg-teal-400' },
        { label: 'Go to Main Menu', action: 'main_menu', style: 'bg-blue-600 hover:bg-blue-500' },
        { label: 'Go to Character Creator', action: 'char_creator', style: 'bg-green-600 hover:bg-green-500' },
        { label: '⚡ Restart with Dynamic Party', action: 'restart_dynamic_party', style: 'bg-purple-900/50 hover:bg-purple-800/50 border border-purple-500/30 text-purple-200' },
      ],
    },
    {
      title: 'Combat & Encounters',
      buttons: [
        // 'battle_map_demo' moved to the design preview — misc/design.html?step=battlemap
        // Combat Messaging Demo renders a mock combat log sequence showing unified messaging
        // and notifications. It allows checking priority filter behavior and color schemes.
        { label: 'Combat Messaging Demo', action: 'combat_messaging_demo', style: 'bg-purple-600 hover:bg-purple-500' },
        { label: 'Edit Encounter Party', action: 'toggle_party_editor', style: 'bg-indigo-600 hover:bg-indigo-500' },
        { label: 'Generate Encounter', action: 'generate_encounter', style: 'bg-rose-600 hover:bg-rose-500' },
      ],
    },
    {
      title: 'Debug & Inspection',
      buttons: [
        { label: 'View Gemini Prompt Log', action: 'toggle_log_viewer', style: 'bg-purple-600 hover:bg-purple-500' },
        { label: 'Banter & AI Inspector', action: 'toggle_unified_log_viewer', style: 'bg-pink-600 hover:bg-pink-500' },
        // This sends developers to the shared provider setup pane, where the
        // Gemini fallback and Groq cloud controls already live together.
        { label: 'AI Provider Config', action: 'open_ai_provider_config', style: 'bg-sky-700 hover:bg-sky-600 border border-sky-500' },
        { label: 'NPC Interaction Test Plan', action: 'toggle_npc_test_plan', style: 'bg-cyan-600 hover:bg-cyan-500' },
        { label: 'Inspect Noble Houses', action: 'inspect_noble_houses', style: 'bg-orange-600 hover:bg-orange-500' },
      ],
    },
    {
      title: 'Feature Testing',
      buttons: [
        { label: 'Test Temple UI', action: 'test_temple', style: 'bg-amber-600 hover:bg-amber-500', onClick: openTestTemple },
        {
          label: 'Divine Favor Panel',
          action: 'toggle_divine_favor',
          style: 'bg-yellow-700 hover:bg-yellow-600 border border-yellow-500',
          onClick: () => {
            dispatch({ type: 'TOGGLE_DIVINE_FAVOR' });
            onClose();
          },
        },
        {
          label: 'Organization Dashboard',
          action: 'toggle_organization_dashboard',
          style: 'bg-amber-900 hover:bg-amber-800 border border-amber-600',
          onClick: () => {
            dispatch({ type: 'TOGGLE_ORGANIZATION_DASHBOARD' });
            onClose();
          },
        },
        { label: 'Test Lockpicking UI', action: 'test_lockpicking', style: 'bg-yellow-700 hover:bg-yellow-600 border border-yellow-500' },
        { label: '3D Dice Roller', action: 'test_dice_roller', style: 'bg-indigo-700 hover:bg-indigo-600 border border-indigo-500' },
        { label: 'Access Criminal Underworld', action: 'toggle_thieves_guild', style: 'bg-purple-900 hover:bg-purple-800 border border-purple-600' },
        { label: 'Naval Dashboard', action: 'toggle_naval_dashboard', style: 'bg-slate-700 hover:bg-slate-600 border border-slate-500' },
        { label: 'Trade Routes', action: 'toggle_trade_route_dashboard', style: 'bg-amber-700 hover:bg-amber-600 border border-amber-500' },
        { label: 'Investment Board', action: 'toggle_investment_board', style: 'bg-amber-800 hover:bg-amber-700 border border-amber-500', onClick: openInvestmentBoard },
        { label: 'Ledger Book', action: 'toggle_economy_ledger', style: 'bg-emerald-700 hover:bg-emerald-600 border border-emerald-500' },
        { label: 'Courier Pouch', action: 'toggle_courier_pouch', style: 'bg-indigo-700 hover:bg-indigo-600 border border-indigo-500' },
      ],
    },
  ];

  return (
    <div
      id={UI_ID.DEV_MENU}
      data-testid={UI_ID.DEV_MENU}
      // z-index must be an inline style, not a Tailwind `z-[${...}]` class: the
      // template-literal arbitrary value is never emitted by Tailwind's JIT, so
      // the class resolved to `z-index: auto` and the menu rendered BELOW the
      // conversation panel (z 1000), appearing as a dimmed/frozen screen.
      style={{ zIndex: Z_INDEX.DEBUG_OVERLAY }}
      className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center p-4"
      aria-modal="true"
      role="dialog"
      aria-labelledby="dev-menu-title"
    >
      <div className="bg-gray-800 p-6 rounded-xl shadow-2xl border border-gray-700 w-full max-w-2xl flex flex-col max-h-[90vh] overflow-y-auto">
        <div className="flex justify-between items-center mb-6">
          <h2 id="dev-menu-title" className="text-2xl font-bold text-amber-400 font-cinzel">
            Developer Menu
          </h2>
          <button
            onClick={onClose}
            className={`${BTN_ICON} text-gray-400 hover:text-gray-200 text-3xl`}
            aria-label="Close developer menu"
          >
            &times;
          </button>
        </div>

        {/* This top status block is the unification point for the old split mental model.
            The main menu can now open the same modal and show the actual Dev Mode state,
            instead of pretending the menu and the mode are separate concepts. */}
        <div className="mb-6 rounded-lg border border-gray-700 bg-gray-900/60 p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h3 className="text-sm uppercase tracking-wider text-gray-400 font-bold">
                Dev Mode State
              </h3>
              <p className="mt-1 text-sm text-gray-300">
                {isDevModeEnabled
                  ? 'Dev Mode is currently enabled. Gameplay-only diagnostics like the glossary spell checks can appear when their local toggles are turned on.'
                  : 'Dev Mode is currently disabled. You can enable it here before using tools that depend on the gameplay dev-state flag.'}
              </p>
            </div>
            <button
              onClick={handleToggleDevMode}
              className={`${BTN_FOCUS_VISIBLE} shrink-0 rounded-lg px-4 py-2 text-sm font-semibold shadow-md transition-colors ${
                isDevModeEnabled
                  ? 'bg-emerald-700 text-white hover:bg-emerald-600'
                  : 'bg-slate-600 text-white hover:bg-slate-500'
              }`}
            >
              {isDevModeEnabled ? 'Disable Dev Mode' : 'Enable Dev Mode'}
            </button>
          </div>
        </div>

        {/* Debug Log: rare invisible engine actions (startup self-heal reloads,
            save auto-anchoring, ...) recorded via src/utils/debugLog.ts so they
            leave a visible trace instead of happening silently. */}
        <div className="mb-6 rounded-lg border border-gray-700 bg-gray-900/60 p-4" data-testid="debug-log">
          <div className="flex items-center justify-between gap-4 mb-2">
            <h3 className="text-sm uppercase tracking-wider text-gray-400 font-bold">
              Debug Log
            </h3>
            {debugLog.length > 0 && (
              <Button
                onClick={handleClearDebugLog}
                type="button" variant="secondary" size="sm" className="shrink-0"
              >
                Clear Log
              </Button>
            )}
          </div>
          {debugLog.length === 0 ? (
            <p className="text-sm text-gray-400">
              No debug events recorded. Self-heal reloads, save auto-anchoring, and similar
              behind-the-scenes actions will show up here.
            </p>
          ) : (
            <ul className="space-y-1 max-h-40 overflow-y-auto text-sm">
              {[...debugLog].reverse().map((entry, i) => (
                <li key={`${entry.time}-${i}`} className="flex flex-wrap gap-2 items-baseline">
                  <span className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold ${DEBUG_LOG_BADGE[entry.category] ?? 'bg-gray-700 text-gray-300'}`}>
                    {entry.category}
                  </span>
                  <span className="text-gray-200">{entry.message}</span>
                  <span className="text-gray-500 shrink-0">{new Date(entry.time).toLocaleString()}</span>
                  {/* Rare refusals carry measured evidence. Keep it available
                      beside the original event without changing game state. */}
                  {entry.data && <details className="basis-full min-w-0 pl-2 text-gray-300">
                    <summary className="cursor-pointer">Diagnostic details</summary>
                    <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-gray-950 p-2 text-xs">{JSON.stringify(entry.data, null, 2)}</pre>
                  </details>}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-6 mb-6">
          {devActionGroups.map((group, groupIndex) => (
            <div key={group.title}>
              <h3 className="text-sm uppercase tracking-wider text-gray-400 font-bold mb-3 border-b border-gray-700 pb-1">
                {group.title}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {group.buttons.map((btn, btnIndex) => {
                  const showBadge = btn.action === 'toggle_log_viewer' && hasNewRateLimitError;
                  const isFirstButton = groupIndex === 0 && btnIndex === 0;
                  return (
                    <button
                      key={btn.action}
                      ref={isFirstButton ? firstFocusableElementRef : null}
                      onClick={btn.onClick || (() => onDevAction(btn.action))}
                      className={`${BTN_FOCUS_VISIBLE} relative w-full text-white font-semibold py-2 px-3 rounded-lg shadow-md transition-colors text-sm ${btn.style || 'bg-gray-600 hover:bg-gray-500'}`}
                    >
                      {btn.label}
                      {showBadge && (
                        <span className="absolute top-2 right-2 h-3.5 w-3.5 rounded-full bg-red-500 border-2 border-gray-800 animate-pulse"></span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-4 pt-4 border-t border-gray-600">
          <label htmlFor="model-selector" className="block text-sm font-medium text-sky-300 mb-2">
            Gemini Model Override
          </label>
          <select
            id="model-selector"
            value={currentModelOverride || 'default'}
            onChange={handleSelectChange}
            className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-md text-gray-200 focus:ring-1 focus:ring-sky-500 focus:border-sky-500 outline-none"
          >
            <option value="default">Default (Automatic Fallback)</option>
            {GEMINI_TEXT_MODEL_FALLBACK_CHAIN.map(model => (
              <option key={model} value={model}>{model}</option>
            ))}
          </select>
        </div>

        {/* Unlock Flags (DIAL-004).
            Every flag the player has permanently unlocked, read straight off
            the durable world-fact store on GameState.worldFacts. The four
            standard flags are always listed (so "not unlocked yet" is visible,
            not just absent) and any additional flag an authored dialogue graph
            set through `set_flag` is listed after them. Each row toggles its
            flag through the real SET_UNLOCK_FLAG / CLEAR_UNLOCK_FLAG actions,
            so this surface tests the reducer path rather than poking state. */}
        <div className="mb-6 rounded-lg border border-gray-700 bg-gray-900/60 p-4" data-testid="unlock-flags">
          <h3 className="text-sm uppercase tracking-wider text-gray-400 font-bold mb-2">
            Unlock Flags
          </h3>
          <ul className="space-y-1 max-h-56 overflow-y-auto text-sm">
            {unlockFlagRows.map((entry) => (
              <li
                key={entry.flag}
                className="flex gap-2 items-baseline justify-between"
                data-testid={`unlock-flag-${entry.flag}`}
              >
                <span className="flex gap-2 items-baseline min-w-0">
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold ${
                      entry.isSet ? 'bg-emerald-900 text-emerald-200' : 'bg-gray-700 text-gray-400'
                    }`}
                  >
                    {entry.isSet ? 'SET' : 'unset'}
                  </span>
                  <span className="text-gray-200 truncate">{entry.flag}</span>
                  {entry.isSet && entry.value !== true && entry.value !== undefined && (
                    <span className="text-sky-300 shrink-0">= {String(entry.value)}</span>
                  )}
                  {entry.isSet && entry.sourceNpcId && (
                    <span className="text-gray-500 shrink-0">via {entry.sourceNpcId}</span>
                  )}
                </span>
                <Button
                  onClick={() =>
                    dispatch(
                      entry.isSet
                        ? { type: 'CLEAR_UNLOCK_FLAG', payload: { flag: entry.flag } }
                        : { type: 'SET_UNLOCK_FLAG', payload: { flag: entry.flag, sourceTopicId: 'dev_menu' } },
                    )
                  }
                  type="button" variant="secondary" size="sm" className="shrink-0"
                >
                  {entry.isSet ? 'Clear' : 'Set'}
                </Button>
              </li>
            ))}
          </ul>
        </div>

        {/* State Viewer */}
        <StateViewer state={_state} />

        <Button
          onClick={onClose}
          type="button" variant="danger" size="lg" className="mt-6"
          aria-label="Close developer menu"
        >
          Close Dev Menu
        </Button>
      </div>
    </div>
  );
};

export default DevMenu;
