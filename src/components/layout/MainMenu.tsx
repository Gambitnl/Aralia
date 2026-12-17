// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 15:15:13
 * Dependents: components/screens/MainMenuScreen.tsx
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { SafeSession } from '../../utils/core';
import { getContinueSlot } from '../../services/saveLoad/playSession';
import { expireInactiveChronicles, initializeStorage, refreshSaveSlotIndex } from '../../services/saveLoadService';
/**
 * @file MainMenu.tsx
 * This component renders the main menu screen for the Aralia RPG.
 * It provides options to start a new game, load a saved game (via LoadGameModal),
 * and view the game compendium (via Glossary).
 *
 * The 2026-03-25 change removes the standalone "Quick Start (Dev)" button from the
 * main menu and folds that action into the shared Dev Menu modal instead. This keeps
 * developer-only entry points grouped together instead of splitting them across the
 * main menu surface.
 *
 * The 2026-07-05 layout pass keeps the same menu choices but gives phone-height
 * viewports tighter spacing and their own scroll area. Players who return from an
 * active run should not land on a title screen where lower options are half hidden.
 * Confirmation panels now also scroll themselves into view when opened, preserving
 * the existing destructive-action safeguards without making cramped players hunt
 * for Confirm and Cancel below the fold.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LoadGameModal, SaveSlotSelector } from '../SaveLoad';
import { deleteSaveGame, getSaveSlots, readStoredSavePayload, SaveSlotSummary } from '../../services/saveLoadService';
import { VersionDisplay } from '../ui/VersionDisplay';
import { CreditsModal } from '../ui/CreditsModal';
import { canUseDevTools } from '../../utils/core';
import { t } from '../../utils/core';
import { UI_ID } from '../../styles/uiIds';

import type { RulesEdition } from '../../config/rulesEdition';
import { RULES_EDITION_LABEL } from '../../config/rulesEdition';
import { SAVE_SCUM_LABEL } from '../../config/saveScum';

interface MainMenuProps {
  onNewGame: () => void;
  onLoadGame: (slotId?: string) => void;
  onShowCompendium: () => void;
  hasSaveGame: boolean;
  latestSaveTimestamp: number | null;
  isDevDummyActive: boolean; // Retained for now because other call sites/tests still document the old quick-start capability.
  onSkipCharacterCreator: () => void; // Retained for now because App still owns the quick-start action routed through the Dev Menu.
  onClearAllSaves?: () => void | Promise<void>; // New prop
  hasActiveRun?: boolean;
  onAbandonRun?: () => void;
  // Callback to trigger the developer menu from the main menu phase
  onOpenDevMenu?: () => void;
  onSaveGame?: (slotId: string, displayName?: string, isAutoSave?: boolean) => void | Promise<void>;
  onGoBack?: () => void; // New prop for back navigation
  canGoBack?: boolean; // Whether there's a previous screen to go back to
  onOpenWorldGeneration?: () => void;
  isWorldGenerationLocked?: boolean;
  worldGenerationLockedReason?: string | null;
  /** Which Player's Handbook the next campaign uses (agora-18ab). */
  rulesEdition?: RulesEdition;
  /** Whether reloading a save rerolls the dice (agora-f821.63). */
  allowSaveScum?: boolean;
  /** Switches the campaign between the 2014 and 2024 rules. */
  onCycleRulesEdition?: () => void;
  onToggleSaveScum?: () => void;
}

/**
 * Semantic button color system for the main menu (M1/X2).
 * One primary CTA (amber, matches the title accent) — "Begin Legend".
 * Everything else is a neutral secondary, except genuinely destructive
 * actions (red) which keep their own meaning. This replaces the previous
 * rainbow of unrelated hues where every button competed for attention.
 */
const BTN_BASE =
  'w-full min-h-11 font-bold py-2.5 px-4 rounded-lg shadow-md text-base sm:py-3 sm:px-6 sm:text-xl transition-all duration-150 ease-in-out transform focus:outline-none focus:ring-2 focus:ring-opacity-75';

/** The single primary call-to-action. */
const BTN_PRIMARY =
  `${BTN_BASE} bg-amber-500 hover:bg-amber-400 text-gray-900 hover:scale-105 focus:ring-amber-300`;

/** Neutral secondary action — the default for most menu entries. */
const BTN_SECONDARY =
  `${BTN_BASE} bg-slate-700 hover:bg-slate-600 text-gray-100 hover:scale-105 focus:ring-slate-400`;

/** Destructive action (abandon / wipe). */
const BTN_DANGER =
  `${BTN_BASE} bg-red-800 hover:bg-red-700 text-red-50 hover:scale-105 focus:ring-red-400`;

/**
 * Disabled styling (M2): genuinely reads as unavailable — desaturated,
 * dimmed, no hover lift, not-allowed cursor. Append to a base style and
 * gate the hover/scale classes off via the variant constants below.
 */
const BTN_DISABLED = 'opacity-40 saturate-0 cursor-not-allowed hover:scale-100';

/**
 * True only in a shipped production bundle. `import.meta.env.PROD` is false in
 * both local dev and the test runner, so dev/test still see developer surfaces
 * while a production build hides them. Guarded for non-Vite/SSR contexts.
 */
const IS_PRODUCTION_BUILD: boolean =
  typeof import.meta !== 'undefined' && (import.meta as ImportMeta).env
    ? Boolean((import.meta as ImportMeta).env.PROD)
    : false;

/** Secondary action that may be disabled — drops the hover affordances when off. */
const btnSecondary = (disabled: boolean): string =>
  disabled
    ? `${BTN_BASE} bg-slate-700 text-gray-100 ${BTN_DISABLED} focus:ring-slate-400`
    : BTN_SECONDARY;

/**
 * MainMenu component.
 * Displays the main title and navigation buttons for the game.
 * @param {MainMenuProps} props - Props for the component, including callbacks for menu actions.
 * @returns {React.FC} The rendered MainMenu component.
 */
const MainMenu: React.FC<MainMenuProps> = ({
  onNewGame,
  onLoadGame,
  onShowCompendium,
  hasSaveGame,
  latestSaveTimestamp,
  // This prop is intentionally retained even though the button moved into the Dev Menu.
  // Keeping it here avoids a broader signature cleanup while the quick-start action is
  // still part of the overall main-menu dev flow owned by App.tsx.
  isDevDummyActive: _isDevDummyActive,
  // Same story for the callback: App still passes the quick-start handler, but the
  // main menu no longer renders it directly after folding that action into Dev Menu.
  onSkipCharacterCreator: _onSkipCharacterCreator,
  onClearAllSaves,
  hasActiveRun = false,
  onAbandonRun,
  onOpenDevMenu,
  onSaveGame,
  onGoBack,
  canGoBack = false,
  onOpenWorldGeneration,
  isWorldGenerationLocked = false,
  worldGenerationLockedReason = null,
  rulesEdition,
  allowSaveScum,
  onCycleRulesEdition,
  onToggleSaveScum,
}) => {
  const [maintenanceMessage, setMaintenanceMessage] = useState(SafeSession.getItem('aralia_rpg_maintenance_notice') ?? '');
  const [isLoadModalOpen, setIsLoadModalOpen] = useState(false);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [isCreditsOpen, setIsCreditsOpen] = useState(false);
  const [saveSlots, setSaveSlots] = useState<SaveSlotSummary[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<'abandon' | 'wipe' | null>(null);
  const pendingConfirmRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // Storage availability resolves after the first title render. Re-read when
    // the parent learns about a save, so Continue targets its actual slot.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaveSlots(getSaveSlots());
  }, [hasSaveGame, latestSaveTimestamp]);

  useEffect(() => {
    if (!pendingConfirm || !pendingConfirmRef.current) return;

    // Destructive confirmations replace a normal button with a taller panel.
    // On short screens that can push Confirm/Cancel below the visible viewport,
    // so keep the newly opened decision point and the next menu boundary in view
    // instead of leaving a half-visible button at the viewport edge.
    const frame = window.requestAnimationFrame(() => {
      const scrollTarget = pendingConfirmRef.current?.nextElementSibling ?? pendingConfirmRef.current;
      scrollTarget?.scrollIntoView({ block: 'end', inline: 'nearest' });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [pendingConfirm]);

  const refreshSlots = () => { setSaveSlots(refreshSaveSlotIndex()); };
  useEffect(() => {
    let live = true;
    const maintain = async () => {
      try {
        await initializeStorage();
        const report = await expireInactiveChronicles();
        if (!live) return;
        setSaveSlots(getSaveSlots());
        if (report.expired.length || report.failures.length) setMaintenanceMessage(
          (report.expired.length ? 'Expired inactive Chronicles: ' + report.expired.join(', ') + '. ' : '')
          + (report.failures.length ? 'Could not expire: ' + report.failures.join(', ') + '.' : ''));
      } catch (error) { if (live) setMaintenanceMessage(error instanceof Error ? error.message : 'Save maintenance failed. Existing records are preserved.'); }
    };
    void maintain();
    const timer = window.setInterval(() => { void maintain(); }, 60_000);
    const changed = () => { if (live) { refreshSlots(); setMaintenanceMessage(SafeSession.getItem('aralia_rpg_maintenance_notice') ?? ''); } };
    window.addEventListener('storage', changed);
    window.addEventListener('aralia-saves-changed', changed);
    return () => { live = false; clearInterval(timer); window.removeEventListener('storage', changed); window.removeEventListener('aralia-saves-changed', changed); };
  }, []);

  const latestSlot = useMemo(() => getContinueSlot(saveSlots), [saveSlots]);

  const formatTimestamp = (timestamp: number | null): string => {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const formattedDate = new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
    return 'Saved ' + formattedDate;
  };

  const handleLoadSlot = (slotId?: string) => {
    onLoadGame(slotId || undefined);
    setIsLoadModalOpen(false);
  };

  // A recovery copy uses the stored text, before any Load can migrate a world.
  // Reuse the existing local Blob-download pattern; all journey mutations stay
  // in the separate Load/Save/Delete owners. No new save or source is admitted.
  const handleDownloadSlot = async (slotId: string) => {
    const payload=await readStoredSavePayload(slotId);
    if(payload===null)throw new Error('This saved moment is no longer available.');
    const url=URL.createObjectURL(new Blob([payload],{type:'application/json'}));
    const link=document.createElement('a');
    try {
      link.href=url;
      link.download=slotId.replace(/[^a-z0-9_-]/gi,'_')+'.json';
      document.body.appendChild(link);
      link.click();
    } finally {
      link.remove();
      URL.revokeObjectURL(url);
    }
  };

  const handleDeleteSlot = async (slotId: string) => {
    await deleteSaveGame(slotId);
    refreshSlots();
  };

  const handleConfirm = async () => {
    if (pendingConfirm === 'wipe') {
      const beforeCount = saveSlots.length;
      // Await the wipe before re-reading slots: the save service clears its
      // slot-index cache only after the async IndexedDB wipe finishes, so a
      // synchronous refresh would re-render the menu from stale data.
      try { await onClearAllSaves?.(); }
      catch (error) { setMaintenanceMessage(error instanceof Error ? error.message : 'Some session records could not be cleared.'); return; }
      const remaining = refreshSaveSlotIndex();
      setSaveSlots(remaining);
      const removed = Math.max(0, beforeCount - remaining.length);
      if (removed > 0 && remaining.length === 0) {
        setMaintenanceMessage('Cleared this session’s saves.');
      } else if (removed > 0 && remaining.length > 0) {
        setMaintenanceMessage(
          `Cleared ${removed} save${removed === 1 ? '' : 's'} from this session. ${remaining.length} save${remaining.length === 1 ? '' : 's'} from other sessions remain (remove them in Resume Journey).`,
        );
      } else if (removed === 0 && remaining.length > 0) {
        setMaintenanceMessage(
          `No saves belonged to this session (${remaining.length} save${remaining.length === 1 ? '' : 's'} from other sessions remain — remove them in Resume Journey).`,
        );
      }
    } else if (pendingConfirm === 'abandon') {
      onAbandonRun?.();
    }
    setPendingConfirm(null);
  };

  const handleSaveSlot = (slotId: string, displayName?: string, isAutoSave?: boolean) => {
    if (!onSaveGame) {
      console.warn('Save requested but onSaveGame handler was not provided.');
      return;
    }
    const saved = onSaveGame(slotId, displayName || slotId, isAutoSave);
    // Refresh after storage commits, so the newly written Chronicle is shown.
    if (saved) return saved.then(refreshSlots);
    refreshSlots();
  };

  return (
    <main id={UI_ID.MAIN_MENU} data-testid={UI_ID.MAIN_MENU} className="min-h-screen bg-gray-900 text-gray-200 flex flex-col items-center justify-start overflow-y-auto p-4 py-5 sm:justify-center sm:p-8">
      <div className="w-full max-w-md rounded-xl border border-gray-700 bg-gray-800 p-5 text-center shadow-2xl sm:p-8 md:p-12">
        <h1 className="mb-6 text-4xl font-bold text-amber-400 font-cinzel tracking-wider sm:mb-12 sm:text-5xl">
          {t('main_menu.title')}
        </h1>
        {canGoBack && onGoBack && (
          <button
            onClick={onGoBack}
            className="mb-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-slate-700 px-4 py-2 text-base font-bold text-gray-100 shadow-md transition-all duration-150 ease-in-out transform hover:scale-105 hover:bg-slate-600 focus:outline-none focus:ring-2 focus:ring-slate-400 focus:ring-opacity-75 sm:mb-4 sm:text-lg"
            aria-label={t('main_menu.back_aria')}
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            {t('main_menu.back')}
          </button>
        )}
        {/* The menu can grow when an active run locks world generation and exposes
            return/abandon actions. Compact spacing on small screens keeps the
            first viewport readable while the page remains scrollable if more
            options appear later. */}
        <div className="space-y-2 sm:space-y-4">
          {!!latestSlot && (
            <button
              onClick={() => handleLoadSlot(latestSlot?.slotId)}
              className={BTN_SECONDARY}
            >
              {t('main_menu.continue')}
              <span className="block text-xs text-gray-300">{latestSlot.characterName || latestSlot.slotName} · {latestSlot.journeyName || 'Legacy journey'}</span>
              <span className="block text-xs text-gray-400">Session {latestSlot.sessionId || 'legacy — explicitly selected'}</span>
              {(latestSlot?.lastSaved || latestSaveTimestamp) && (
                <span className="block text-xs text-gray-400 mt-1">
                  {formatTimestamp(latestSlot?.lastSaved || latestSaveTimestamp)}
                </span>
              )}
            </button>
          )}
          <button
            onClick={onNewGame}
            className={BTN_PRIMARY}
            aria-label={t('main_menu.new_game_aria')}
            title={t('main_menu.new_game_title')}
          >
            {t('main_menu.new_game')}
          </button>
          {/* The rules edition decides things that happen during character
              creation — the warlock's patron level, for one — so it has to be
              settable here, before a new campaign starts, not only in the
              in-game system menu. */}
          {rulesEdition && onCycleRulesEdition && (
            <button
              onClick={onCycleRulesEdition}
              className={BTN_SECONDARY}
              aria-label={`Rules edition: ${RULES_EDITION_LABEL[rulesEdition]}. Click to switch edition.`}
              title="Switch between the 2014 and 2024 Player's Handbook rules"
            >
              Rules: {RULES_EDITION_LABEL[rulesEdition]}
              <span className="block text-xs text-gray-400 mt-1">
                Click to switch edition
              </span>
            </button>
          )}
          {/* Save-scum sits beside the rules control because both are campaign
              rules the player sets before the first roll is made, not in-run
              conveniences. With it off, reloading a save replays the same
              dice, so retrying one step cannot buy a better result. */}
          {typeof allowSaveScum === 'boolean' && onToggleSaveScum && (
            <button
              onClick={onToggleSaveScum}
              className={BTN_SECONDARY}
              aria-label={`Save-scumming: ${allowSaveScum ? SAVE_SCUM_LABEL.on : SAVE_SCUM_LABEL.off}. Click to switch.`}
              title="Off replays the same dice when you reload a save"
            >
              Save-scum: {allowSaveScum ? SAVE_SCUM_LABEL.on : SAVE_SCUM_LABEL.off}
              <span className="block text-xs text-gray-400 mt-1">
                {allowSaveScum ? 'Reloading rerolls the dice' : 'Reloading replays the same dice'}
              </span>
            </button>
          )}
          {onOpenWorldGeneration && (
            <>
              <button
                onClick={onOpenWorldGeneration}
                disabled={isWorldGenerationLocked}
                className={btnSecondary(isWorldGenerationLocked)}
                title={isWorldGenerationLocked && worldGenerationLockedReason ? worldGenerationLockedReason : 'Open world generation setup'}
              >
                World Generation
              </button>
              {isWorldGenerationLocked && worldGenerationLockedReason && (
                <p className="px-1 text-left text-xs text-amber-300">
                  {worldGenerationLockedReason}
                </p>
              )}
            </>
          )}
          <button
            onClick={() => {
              // Recovery may add an older chronicle without changing the
              // newest timestamp. Read the service again when opening a list.
              refreshSlots();
              setIsSaveModalOpen(true);
            }}
            disabled={!onSaveGame}
            className={btnSecondary(!onSaveGame)}
            title={onSaveGame ? t('main_menu.save_to_slot') : 'Chronicle Journey is unavailable until a run is active.'}
            aria-label={onSaveGame ? t('main_menu.save_to_slot') : 'Chronicle Journey unavailable: start or resume a run first.'}
          >
            {t('main_menu.save_to_slot')}
          </button>
          {/* M5: the "Dev Menu" button is a developer affordance and must NOT appear on the
              shipped player landing screen. canUseDevTools() is currently hardcoded-true
              ("Force enable for testing"), so it alone is not a real gate. We additionally
              require that this is NOT a production build — in the shipped player bundle
              import.meta.env.PROD is true, so players never see this button, while dev and
              the test runner (both PROD=false) keep it. */}
          {!IS_PRODUCTION_BUILD && canUseDevTools() && (
            <>
              {/* The dev-only quick-start path now lives inside Dev Menu so this main-menu
                  surface only shows one developer entry point instead of two disjoint ones. */}
              {onOpenDevMenu && (
                <button
                  onClick={onOpenDevMenu}
                  className={BTN_SECONDARY}
                >
                  Dev Menu
                </button>
              )}
            </>
          )}
          <button
            onClick={() => { refreshSlots(); setIsLoadModalOpen(true); }}
            disabled={!hasSaveGame && saveSlots.length === 0}
            className={btnSecondary(!hasSaveGame && saveSlots.length === 0)}
            title={hasSaveGame || saveSlots.length > 0 ? t('main_menu.load_game') : t('main_menu.load_game_empty_title')}
          >
            {t('main_menu.load_game')}
          </button>
          {hasActiveRun && onAbandonRun && (
            pendingConfirm === 'abandon' ? (
              <div ref={pendingConfirmRef} data-testid="main-menu-abandon-confirm" className="w-full scroll-mb-4 rounded-lg bg-gray-700 p-3 space-y-2">
                <p className="text-sm text-amber-300 text-center">{t('main_menu.abandon_run_confirm')}</p>
                <div className="flex gap-2">
                  <button onClick={handleConfirm} className="min-h-11 flex-1 rounded-lg bg-red-700 px-3 py-2 text-sm font-bold text-red-50 transition-colors hover:bg-red-600">Confirm</button>
                  <button onClick={() => setPendingConfirm(null)} className="min-h-11 flex-1 rounded-lg bg-slate-600 px-3 py-2 text-sm font-bold text-gray-100 transition-colors hover:bg-slate-500">Cancel</button>
                </div>
              </div>
            ) : (
              <button
                onClick={() => setPendingConfirm('abandon')}
                className={BTN_DANGER}
              >
                {t('main_menu.abandon_run')}
              </button>
            )
          )}
          {(hasSaveGame || saveSlots.length > 0) && (
            pendingConfirm === 'wipe' ? (
              <div ref={pendingConfirmRef} data-testid="main-menu-wipe-confirm" className="w-full scroll-mb-4 rounded-lg bg-gray-700 p-3 space-y-2">
                <p className="text-sm text-red-300 text-center">{'Clear only this session’s saves? Chronicles supporting another active session remain protected.'}</p>
                <div className="flex gap-2">
                  <button onClick={handleConfirm} className="min-h-11 flex-1 rounded-lg bg-red-700 px-3 py-2 text-sm font-bold text-red-50 transition-colors hover:bg-red-600">Confirm</button>
                  <button onClick={() => setPendingConfirm(null)} className="min-h-11 flex-1 rounded-lg bg-slate-600 px-3 py-2 text-sm font-bold text-gray-100 transition-colors hover:bg-slate-500">Cancel</button>
                </div>
              </div>
            ) : (
              <button
                onClick={() => setPendingConfirm('wipe')}
                className={BTN_DANGER}
              >
                Clear This Session’s Saves
              </button>
            )
          )}
          <button
            onClick={onShowCompendium} // This prop now correctly opens the Glossary
            className={BTN_SECONDARY}
            title={t('main_menu.glossary_title')}
            aria-label={t('main_menu.glossary_aria')}
          >
            {t('main_menu.glossary')}
          </button>
          {/* Third-party asset credits. CC-BY 4.0 asks for a credit the
              player can see, so this entry stays on the shipped menu. */}
          <button
            onClick={() => setIsCreditsOpen(true)}
            className={BTN_SECONDARY}
            aria-label={t('main_menu.credits_aria')}
          >
            {t('main_menu.credits')}
          </button>
        </div>
        {/* M4: removed the player-facing "Powered by Gemini" branding line — an
            engineering/vendor detail that should not leak into the shipped menu. */}
      </div>

      {isSaveModalOpen && (
        <SaveSlotSelector
          slots={saveSlots}
          onSaveSlot={handleSaveSlot}
          onClose={() => setIsSaveModalOpen(false)}
          allowAutoSave
          isSavingDisabled={!onSaveGame}
        />
      )}

      {isLoadModalOpen && (
        <LoadGameModal
          slots={saveSlots}
          onLoadSlot={handleLoadSlot}
          onDeleteSlot={handleDeleteSlot}
          onDownloadSlot={handleDownloadSlot}
          maintenanceMessage={maintenanceMessage}
          onClose={() => setIsLoadModalOpen(false)}
        />
      )}

      <CreditsModal isOpen={isCreditsOpen} onClose={() => setIsCreditsOpen(false)} />

      {maintenanceMessage && <p role="status" className="mt-3 max-w-lg text-sm text-amber-200">{maintenanceMessage}</p>}
      <VersionDisplay position="main-menu" />
    </main>
  );
};

export default MainMenu;
