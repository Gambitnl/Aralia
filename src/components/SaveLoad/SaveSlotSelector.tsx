// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 15:15:13
 * Dependents: components/SaveLoad/index.ts
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { CHRONICLE_POLICY, currentPlaySession } from '../../services/saveLoad/playSession';
import React, { useCallback, useMemo, useState, useEffect, useRef } from 'react';
import { AUTO_SAVE_SLOT_KEY, SaveSlotSummary, getSlotStorageKey } from '../../services/saveLoadService';
import { ConfirmationModal } from '../ui/ConfirmationModal';
import { WindowFrame } from '../ui/WindowFrame';
import { WINDOW_KEYS } from '../../styles/uiIds';
import { useFocusTrap } from '../../hooks/useFocusTrap';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';
import { BTN_ROW } from '../../styles/buttonStyles';

interface SaveSlotSelectorProps {
  slots: SaveSlotSummary[];
  onSaveSlot: (slotId: string, displayName?: string, isAutoSave?: boolean) => void | Promise<void>;
  onClose: () => void;
  allowAutoSave?: boolean;
  isSavingDisabled?: boolean;
}

/**
 * SaveSlotSelector renders a lightweight dialog for choosing a manual save slot.
 * The component is intentionally stateless with respect to persistence; it
 * simply forwards the selected slotId back to the parent so the parent can
 * call the appropriate save action. This keeps save logic centralized in
 * the service/hook layer and avoids duplicating side-effects in the UI.
 */
const SaveSlotSelector: React.FC<SaveSlotSelectorProps> = ({
  slots,
  onSaveSlot,
  onClose,
  allowAutoSave = false,
  isSavingDisabled: savingUnavailable = false,
}) => {
  const [newSlotName, setNewSlotName] = useState('');
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const isSavingDisabled = savingUnavailable || isSaving;
  const close = useCallback(() => { if (!saving.current) onClose(); }, [onClose]);
  // WindowFrame marks this surface aria-modal but does not itself trap focus or
  // wire Escape, so keyboard-only players could Tab out of the dialog and had no
  // key to dismiss it. useFocusTrap keeps Tab/Shift+Tab cycling within the save
  // content, moves initial focus inside on open, restores it on close, and
  // routes Escape to onClose. The component is only mounted while open, so the
  // trap is always active (isOpen=true) for its lifetime.
  const rootRef = useFocusTrap<HTMLDivElement>(true, close);
  const [pendingOverwrite, setPendingOverwrite] = useState<{
    slotId: string;
    displayName?: string;
    isAutoSave?: boolean;
    targetName: string;
  } | null>(null);

  const manualSlots = useMemo(
    () => slots.filter(slot => !slot.isAutoSave && !slot.isCheckpoint && (!slot.sessionId || slot.sessionId === currentPlaySession()?.sessionId)),
    [slots],
  );

  const normalizedNameLookup = useMemo(() => {
    // Normalize slot names once so repeated overwrite checks during typing are cheap.
    return slots.reduce<Record<string, SaveSlotSummary>>((acc, slot) => {
      acc[slot.slotName.trim().toLowerCase()] = slot;
      return acc;
    }, {});
  }, [slots]);

  const finalizeSave = useCallback(
    (slotId: string, displayName?: string, isAutoSave?: boolean) => {
      if (saving.current) return;
      // Always send the normalized storage key forward so the invoked save flow
      // writes to the exact slot we vetted for overwrite conflicts. This avoids
      // any mismatch between UI validation and service resolution (e.g., when
      // callers pass human-readable names that need prefixing).
      const resolvedSlotId = getSlotStorageKey(slotId, isAutoSave);
      const trimmedDisplayName = displayName?.trim();
      // Keep the named entry and dialog until storage confirms the write. A
      // failed write must be visible and retryable, not look like a saved run.
      saving.current = true;
      setIsSaving(true);
      setSaveError(null);
      const complete = () => { setPendingOverwrite(null); onClose(); };
      const release = () => { saving.current = false; setIsSaving(false); };
      const fail = (cause: unknown) => {
        setPendingOverwrite(null);
        setSaveError(cause instanceof Error ? cause.message : 'The journey could not be saved.');
      };
      try {
        const result = onSaveSlot(resolvedSlotId, trimmedDisplayName || undefined, isAutoSave);
        if (result) void result.then(complete, fail).finally(release);
        else { complete(); release(); }
      } catch (cause) { fail(cause); release(); }
    },
    [onClose, onSaveSlot],
  );

  const handleSave = (slotId: string, displayName?: string, isAutoSave?: boolean) => {
    if (isSavingDisabled) return;
    const trimmedDisplayName = displayName?.trim();
    const targetName = trimmedDisplayName || slotId;
    // Normalize the requested slot so ID collision checks run against the same
    // key shape the save service ultimately uses.
    const normalizedSlotId = getSlotStorageKey(slotId, isAutoSave);
    const hasIdCollision = slots.some(slot => slot.slotId === normalizedSlotId);
    const normalizedTargetName = targetName.trim().toLowerCase();
    const hasNameCollision = Boolean(normalizedNameLookup[normalizedTargetName]);

    if (hasIdCollision || hasNameCollision) {
      // Defer the write until the player explicitly confirms to avoid accidental data loss.
      setPendingOverwrite({ slotId, displayName: trimmedDisplayName, isAutoSave, targetName });
      return;
    }

    finalizeSave(slotId, trimmedDisplayName, isAutoSave);
  };

  useEffect(() => {
    // Automated coverage lives in __tests__/SaveSlotSelector.test.tsx: the focus
    // trap and keyboard navigation are asserted there, and axe-core runs for
    // real against both dialogs. This probe is the live-browser convenience on
    // top of that, not the only check.
    // The dependency axe-core is large, so we only want to load it in development.
    // NOTE: We explicitly use import.meta.env.DEV here instead of ENV.DEV.
    // ENV.DEV is an object property and cannot be statically analyzed by Vite for tree-shaking,
    // causing the heavy 'axe-core' dependency to remain in production bundles. Do not revert.
    if (import.meta.env.DEV && rootRef.current) {
      const node = rootRef.current;
      import('../../utils/core/testUtils').then(({ runAxe }) => {
        runAxe(node);
      });
    }
  }, []);

  const renderPreview = (slot: SaveSlotSummary) => (
    <div className="text-xs text-gray-300 mt-1">
      <div>Character: {slot.characterName || 'Unknown legacy character'}</div>
      <div>Journey: {slot.journeyName || 'Unknown legacy journey'}</div>
      <div>Session: {slot.sessionId || 'Legacy — unassigned'}</div>
      <div>Last played: {slot.lastPlayed ? new Date(slot.lastPlayed).toLocaleString() : 'Unknown — protected'}</div>
      <div className="flex items-center justify-between">
        <span>Location</span>
        <span>{slot.locationName || 'Unknown'}</span>
      </div>
      <div className="flex items-center justify-between">
        <span>Party Avg. Level</span>
        <span>{slot.partyLevel ?? '—'}</span>
      </div>
      <div className="flex items-center justify-between">
        <span>Playtime</span>
        <span>{formatPlaytime(slot.playtimeSeconds)}</span>
      </div>
    </div>
  );

  return (
    <WindowFrame
      title="Chronicle Journey"
      onClose={close}
      storageKey={WINDOW_KEYS.SAVE_SLOT}
      initialMaximized={false}
    >
      <div ref={rootRef} className="flex flex-col h-full text-gray-100">
        <div className="shrink-0 px-6 pt-6 pb-3">
          <p className="text-sm text-gray-400">{CHRONICLE_POLICY}</p>
          {isSaving && <p role="status" className="mt-2 text-sm text-sky-200">Saving the journey…</p>}
          {saveError && <p role="alert" className="mt-2 text-sm text-red-300">{saveError}</p>}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-6">
        {savingUnavailable && (
          <div className="bg-red-900/40 border border-red-700 text-red-200 px-4 py-3 rounded-lg mb-4">
            The ink is dry. You cannot chronicle your journey at this moment.
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
          {manualSlots.map(slot => (
            <button
              key={slot.slotId}
              onClick={() => setSelectedSlotId(slot.slotId)}
              className={`${BTN_ROW} border rounded-lg p-3 shadow-sm ${
                selectedSlotId === slot.slotId
                  ? 'border-emerald-400 bg-emerald-900/20'
                  : 'border-gray-700 hover:border-emerald-500 hover:bg-gray-700/30'
              } ${isSavingDisabled ? 'cursor-not-allowed opacity-50' : ''}`}
              disabled={isSavingDisabled}
            >
              <div className="flex items-center justify-between">
                <span className="text-lg font-semibold text-emerald-200">{slot.slotName}</span>
                <span className="text-xs text-gray-400">{slot.lastSaved ? new Date(slot.lastSaved).toLocaleString() : 'Saved time unknown'}</span>
              </div>
              {renderPreview(slot)}
            </button>
          ))}
        </div>

        <div className="bg-gray-900 border border-gray-700 rounded-lg p-4 mb-4">
          <h3 className="text-lg font-semibold text-amber-200 mb-2">New Entry</h3>
          <div className="flex flex-col md:flex-row gap-2">
            <input
              type="text"
              value={newSlotName}
              onChange={(e) => setNewSlotName(e.target.value)}
              placeholder="Name this memory..."
              className="flex-1 bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-gray-100 focus:outline-none focus:ring-2 focus:ring-amber-400"
            />
            <Button
              variant="action"
              onClick={() => {
                const trimmed = newSlotName.trim();
                if (!trimmed) return;
                finalizeSave('aralia_rpg_slot_' + crypto.randomUUID(), trimmed);
              }}
              disabled={!newSlotName.trim() || isSavingDisabled}
            >
              Scribe Entry
            </Button>
          </div>
        </div>

        <div className="flex items-center justify-between">
          <div className="space-x-2">
            <Button
              variant="success"
              onClick={() => selectedSlotId && handleSave(selectedSlotId)}
              disabled={!selectedSlotId || isSavingDisabled}
            >
              Save to Selected
            </Button>
            {allowAutoSave && (
              <Button
                variant="primary"
                onClick={() => handleSave(AUTO_SAVE_SLOT_KEY, 'Auto-Save', true)}
                disabled={isSavingDisabled}
              >
                Update Auto-Save
              </Button>
            )}
          </div>
          <Button
            variant="secondary"
            onClick={close}
          >
            Cancel
          </Button>
        </div>
        </div>
      </div>

      <ConfirmationModal
        isOpen={!!pendingOverwrite}
        onClose={() => setPendingOverwrite(null)}
        onConfirm={() =>
          pendingOverwrite &&
          finalizeSave(pendingOverwrite.slotId, pendingOverwrite.displayName, pendingOverwrite.isAutoSave)
        }
        title="Confirm Overwrite"
        confirmLabel="Overwrite Save"
        cancelLabel="Keep Existing"
      >
        <p>
          Overwriting <span className="font-semibold text-amber-200">{pendingOverwrite?.targetName}</span> will
          replace the existing save data for that slot. This action cannot be undone.
        </p>
      </ConfirmationModal>
    </WindowFrame>
  );
};

function formatPlaytime(playtimeSeconds?: number) {
  if (!playtimeSeconds || playtimeSeconds <= 0) return '—';
  const hours = Math.floor(playtimeSeconds / 3600);
  const minutes = Math.floor((playtimeSeconds % 3600) / 60);
  return `${hours}h ${minutes.toString().padStart(2, '0')}m`;
}

export default SaveSlotSelector;
