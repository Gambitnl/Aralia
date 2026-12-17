// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 15:15:13
 * Dependents: components/SaveLoad/index.ts
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { CHRONICLE_POLICY, currentPlaySession } from '../../services/saveLoad/playSession';
/**
 * This window presents every recoverable moment in a saved journey.
 *
 * It separates short-lived rapid autosaves, longer checkpoint history, and
 * player-created chronicles so players understand what each record protects.
 * The main menu supplies slot metadata and owns the actual load/delete work;
 * this file only organizes the choices and confirms destructive deletion.
 */

import React, { useState } from 'react';
import { SaveSlotSummary } from '../../services/saveLoadService';
import { ConfirmationModal } from '../ui/ConfirmationModal';
import { WindowFrame } from '../ui/WindowFrame';
import { WINDOW_KEYS } from '../../styles/uiIds';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';

interface LoadGameModalProps {
  slots: SaveSlotSummary[];
  onClose: () => void;
  onLoadSlot: (slotId: string) => void;
  onDeleteSlot: (slotId: string) => void | Promise<void>;
  maintenanceMessage?: string;
  /** Copy the original stored text without entering or changing this journey. */
  onDownloadSlot?: (slotId: string) => Promise<void>;
}

/**
 * Modal for browsing and loading saves. This component focuses purely on
 * presentation/selection; persistence and side-effects remain in the caller.
 */
const LoadGameModal: React.FC<LoadGameModalProps> = ({ slots, onClose, onLoadSlot, onDeleteSlot, onDownloadSlot, maintenanceMessage }) => {
  const [slotToDelete, setSlotToDelete] = useState<SaveSlotSummary | null>(null);
  const [copyingSlot,setCopyingSlot]=useState<string|null>(null);
  const [copyStatus,setCopyStatus]=useState('');
  const [copyError,setCopyError]=useState('');
  const [deleteError,setDeleteError]=useState('');

  const handleDownloadClick=async(slot:SaveSlotSummary)=>{
    if(!onDownloadSlot||copyingSlot!==null)return;
    setCopyingSlot(slot.slotId);setCopyStatus('');setCopyError('');
    try {
      await onDownloadSlot(slot.slotId);
      // Browser download completion is outside this window's authority.
      setCopyStatus('Download started for '+slot.slotName+'.');
    } catch(error) {
      setCopyError(error instanceof Error?error.message:'The saved copy could not be downloaded.');
    } finally {setCopyingSlot(null);}
  };

  // Checkpoints are also autosaves at the storage layer, so separate them first.
  // Without this ordering they disappear into the rapid-save list and their
  // longer recovery horizon is invisible to the player.
  const checkpointSlots = slots.filter(slot => slot.isCheckpoint);
  const autoSlots = slots.filter(slot => slot.isAutoSave && !slot.isCheckpoint);
  const manualSlots = slots.filter(slot => !slot.isAutoSave && !slot.isCheckpoint);

  const handleDeleteClick = (slot: SaveSlotSummary) => {
    // Clear stale deletion errors before opening the modal for a new slot.
    setDeleteError('');
    setSlotToDelete(slot);
  };

  const handleConfirmDelete = async () => {
    if (!slotToDelete) return;
    setDeleteError('');
    try { await onDeleteSlot(slotToDelete.slotId); setSlotToDelete(null); }
    catch (error) { setDeleteError(error instanceof Error ? error.message : 'The Chronicle could not be deleted.'); }
  };

  const handleCancelDelete = () => {
    // Clear any prior deletion failure when dismissing the confirmation modal.
    setDeleteError('');
    setSlotToDelete(null);
  };

  const renderSlotCard = (slot: SaveSlotSummary) => {
    const activeSessionId = currentPlaySession()?.sessionId;
    const isOwnSession = !!slot.sessionId && !!activeSessionId && slot.sessionId === activeSessionId;
    return (
    <div key={slot.slotId} className="border border-gray-700 rounded-lg p-4 bg-gray-800 flex flex-col shadow-sm">
      {/* Long Chronicle names wrap within the available desktop window width.
          Keep Load and Delete distinct, with the same existing save handlers. */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="break-words text-lg font-semibold text-amber-200">{slot.slotName}</h3>
            {isOwnSession && (
              // Clearly mark saves owned by this active tab vs historical/other-tab sessions.
              <span className="rounded bg-emerald-900/60 border border-emerald-700/60 px-2 py-0.5 text-[11px] font-medium text-emerald-200">
                This session
              </span>
            )}
            {!isOwnSession && slot.sessionId && (
              <span className="rounded bg-slate-700/70 border border-slate-600/60 px-2 py-0.5 text-[11px] font-medium text-slate-300">
                Other session
              </span>
            )}
          </div>
          <p className="text-xs text-gray-400">Saved {slot.lastSaved ? new Date(slot.lastSaved).toLocaleString() : 'unknown'}</p>
          <p className="text-xs text-gray-300">Character: {slot.characterName || 'Unknown legacy character'}</p>
          <p className="text-xs text-gray-300">Journey: {slot.journeyName || 'Legacy journey — identity not yet established'}</p>
          <p className="break-all text-xs text-gray-300">Session: {slot.sessionId || 'Legacy — unassigned'}</p>
          <p className="text-xs text-gray-300">Last played: {slot.lastPlayed ? new Date(slot.lastPlayed).toLocaleString() : 'Unknown — protected from expiration'}</p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="success"
            size="sm"
            disabled={copyingSlot!==null}
            onClick={() => onLoadSlot(slot.slotId)}
          >
            {slot.sessionId && slot.sessionId !== currentPlaySession()?.sessionId ? 'Load a copy' : 'Load'}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={copyingSlot!==null}
            onClick={() => handleDeleteClick(slot)}
            aria-label={`Delete save ${slot.slotName}`}
          >
            Delete
          </Button>
        </div>
      </div>
      {onDownloadSlot&&(
        <div className="mt-3 flex justify-end">
          <Button variant="secondary" size="sm" disabled={copyingSlot!==null}
            onClick={()=>void handleDownloadClick(slot)} aria-label={'Download copy of '+slot.slotName}>
            {copyingSlot===slot.slotId?'Preparing copy…':'Download copy'}
          </Button>
        </div>
      )}
      <div className="grid grid-cols-3 gap-2 text-xs text-gray-300 mt-3">
        <div className="flex flex-col">
          <span className="text-gray-400">Location</span>
          <span>{slot.locationName || 'Unknown'}</span>
        </div>
        <div className="flex flex-col">
          <span className="text-gray-400">Avg. Level</span>
          <span>{slot.partyLevel ?? '—'}</span>
        </div>
        <div className="flex flex-col">
          <span className="text-gray-400">Playtime</span>
          <span>{formatPlaytime(slot.playtimeSeconds)}</span>
        </div>
      </div>
    </div>
    );
  };

  return (
    <WindowFrame
      title="Resume Journey"
      onClose={onClose}
      storageKey={WINDOW_KEYS.LOAD_GAME}
      initialMaximized={false}
    >
      <div className="flex flex-col h-full text-gray-100">
        <div className="shrink-0 px-6 pt-6 pb-3">
          <p className="text-sm text-gray-400">Choose a moment in time to return to.</p>
          {onDownloadSlot&&<p className="mt-1 text-xs text-gray-400">Download copy preserves a saved moment without loading it.</p>}
          {copyStatus&&<p role="status" className="mt-2 text-sm text-sky-200">{copyStatus}</p>}
          {copyError&&<p role="alert" className="mt-2 text-sm text-red-200">{copyError}</p>}
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-6">
          {checkpointSlots.length > 0 && (
            <section className="mb-6" aria-labelledby="checkpoint-history-heading">
              <div className="flex items-center justify-between gap-4 mb-2">
                <h3 id="checkpoint-history-heading" className="text-lg font-semibold text-violet-200">
                  Waystones (Checkpoints)
                </h3>
                <span className="text-xs text-gray-400 text-right">
                  Longer recovery points preserved at one minute through one hour.
                </span>
              </div>
              <div className="space-y-3">
                {checkpointSlots.map(renderSlotCard)}
              </div>
            </section>
          )}

          {/* Inspection never refreshes last-played dates. */}
        <p className="mb-3 text-sm text-gray-300">{CHRONICLE_POLICY}</p>
        {maintenanceMessage && <p role="status" className="mb-3 text-sm text-amber-200">{maintenanceMessage}</p>}
        {deleteError && <p role="alert" className="mb-3 text-sm text-red-300">{deleteError}</p>}
        {autoSlots.length > 0 && (
            <section className="mb-6" aria-labelledby="rapid-autosaves-heading">
              <div className="flex items-center justify-between gap-4 mb-2">
                <h3 id="rapid-autosaves-heading" className="text-lg font-semibold text-sky-200">
                  Echoes (Rapid Auto-Saves)
                </h3>
                <span className="text-xs text-gray-400 text-right">The latest moment preserved during active play.</span>
              </div>
              <div className="space-y-3">
                {autoSlots.map(renderSlotCard)}
              </div>
            </section>
          )}

          <section aria-labelledby="manual-chronicles-heading">
            <div className="flex items-center justify-between gap-4 mb-2">
              <h3 id="manual-chronicles-heading" className="text-lg font-semibold text-amber-200">Chronicles</h3>
              <span className="text-xs text-gray-400 text-right">Manual moments follow the inactivity policy above.</span>
            </div>
            {manualSlots.length > 0 ? (
              <div className="space-y-3">
                {manualSlots.map(renderSlotCard)}
              </div>
            ) : (
              <div className="border border-dashed border-gray-700 rounded-lg p-6 text-center text-gray-400 italic">
                The archives are silent. Begin your journey and use &quot;Chronicle Journey&quot; to chronicle your deeds.
              </div>
            )}
          </section>
        </div>
      </div>

      <ConfirmationModal
        isOpen={!!slotToDelete}
        onClose={handleCancelDelete}
        onConfirm={handleConfirmDelete}
        title="Erase Chronicle"
        confirmLabel="Erase Forever"
        cancelLabel="Keep Memory"
      >
        <p>
          Are you sure you want to strike <span className="font-semibold text-amber-200">{slotToDelete?.slotName}</span> from the archives?
        </p>
        <p className="mt-2 text-red-300">
          This timeline will be lost to the void. This action cannot be undone.
        </p>
        {deleteError && (
          // Surface deletion refusals (e.g. active/peer session protection) inside the modal instead of behind it.
          <p role="alert" className="mt-3 rounded border border-red-700/60 bg-red-950/60 px-3 py-2 text-xs text-red-200">
            {deleteError}
          </p>
        )}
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

export default LoadGameModal;
