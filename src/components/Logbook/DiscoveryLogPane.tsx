/**
 * @file DiscoveryLogPane.tsx
 * This component displays the player's discovery journal in a modal.
 * It allows browsing, filtering, and searching of discovered entries.
 * Dates follow the stored game clock, with receipt-time fallback for older accounts.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 29/10/2026, 19:57:10
 * Dependents: components/Logbook/index.ts, components/layout/GameModals.tsx
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useState, useMemo, useEffect, useRef } from 'react';
import { GameState, DiscoveryEntry, DiscoveryType, NPC, KnownFact } from '../../types';
import { formatGameDate, formatGameDateTime } from '@/utils/core';
import Tooltip from '../ui/Tooltip';
import { UI_ID } from '../../styles/uiIds';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';
import { BTN_ICON, BTN_ROW } from '../../styles/buttonStyles';

interface DiscoveryLogPaneProps {
  isOpen: boolean;
  entries: DiscoveryEntry[];
  unreadCount: number; // For potential future use, though not directly displayed in this pane
  onClose: () => void;
  onMarkRead: (entryId: string) => void;
  onMarkAllRead: () => void;
  npcMemory: GameState['npcMemory'];
  allNpcs: Record<string, NPC>;
  // onUpdateRequestInLog: (payload: { questId: string; newStatus: string; newContent?: string }) => void; // For future use
}

type SortOrder = 'newest' | 'oldest' | 'title_asc' | 'title_desc';

const LOGBOOK_LIST_PAGE_SIZE = 25;

// Complete game clocks describe the world date. Older notices sometimes kept
// only a clock: show that partial knowledge without turning a host receipt into
// a fictional date. Stored entries and their receipt-based sort stay unchanged.
const entryClock = (entry: DiscoveryEntry): {date: Date; isInGame: boolean; clockOnly?: string} => {
  const raw = typeof entry.gameTime === 'string' ? entry.gameTime.trim() : '';
  const clockOnly = /^(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?:\s*[AP]M)?$/i.test(raw) ? raw : undefined;
  const played = Date.parse(raw);
  const isInGame = !clockOnly && Number.isFinite(played);
  return {date: new Date(isInGame ? played : entry.timestamp), isInGame, clockOnly};
};


const DiscoveryLogPane: React.FC<DiscoveryLogPaneProps> = ({
  isOpen,
  entries,
  onClose,
  onMarkRead,
  onMarkAllRead,
  npcMemory,
  allNpcs,
}) => {
  const [selectedEntry, setSelectedEntry] = useState<DiscoveryEntry | null>(null);
  // Library provenance stays in the save for continuity; players read the
  // named source and account rather than world seeds and engine identifiers.
  const isLibraryAccount = selectedEntry?.type === DiscoveryType.LORE_DISCOVERY
    && selectedEntry.id.startsWith('library-account:v1:')
    && selectedEntry.source?.type === 'LOCATION'
    && selectedEntry.flags?.some(flag => flag.key === 'knowledgeKind' && flag.value === 'library-account');
  const [searchTerm, setSearchTerm] = useState('');
  const [filterType, setFilterType] = useState<DiscoveryType | 'ALL'>('ALL');
  const [sortOrder, setSortOrder] = useState<SortOrder>('newest');
  const [currentPage, setCurrentPage] = useState(1);
  const firstFocusableElementRef = useRef<HTMLButtonElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const mainContainerRef = useRef<HTMLDivElement>(null);
  const detailPaneRef = useRef<HTMLDivElement>(null);

  const filteredAndSortedEntries = useMemo(() => {
    let processedEntries = [...entries];

    // Filter by type
    if (filterType !== 'ALL') {
      processedEntries = processedEntries.filter(entry => entry.type === filterType);
    }

    // Filter by search term (case-insensitive search in title and content)
    if (searchTerm.trim() !== '') {
      const lowerSearchTerm = searchTerm.toLowerCase();
      processedEntries = processedEntries.filter(entry =>
        entry.title.toLowerCase().includes(lowerSearchTerm) ||
        entry.content.toLowerCase().includes(lowerSearchTerm)
      );
    }

    // Sort
    switch (sortOrder) {
      case 'oldest':
        processedEntries.sort((a, b) => a.timestamp - b.timestamp);
        break;
      case 'title_asc':
        processedEntries.sort((a, b) => a.title.localeCompare(b.title));
        break;
      case 'title_desc':
        processedEntries.sort((a, b) => b.title.localeCompare(a.title));
        break;
      case 'newest':
      default:
        processedEntries.sort((a, b) => b.timestamp - a.timestamp);
        break;
    }
    return processedEntries;
  }, [entries, filterType, searchTerm, sortOrder]);

  const totalPages = Math.max(1, Math.ceil(filteredAndSortedEntries.length / LOGBOOK_LIST_PAGE_SIZE));
  const pagedEntries = useMemo(() => {
    // Show only one page of the matching journal list at a time. The full
    // filtered list still drives detail selection so existing read/detail
    // behavior remains intact while long campaigns avoid rendering 200 rows.
    const pageStart = (currentPage - 1) * LOGBOOK_LIST_PAGE_SIZE;
    return filteredAndSortedEntries.slice(pageStart, pageStart + LOGBOOK_LIST_PAGE_SIZE);
  }, [currentPage, filteredAndSortedEntries]);

  useEffect(() => {
    // When filtering or sorting shrinks the result list, keep the page number
    // on a valid page instead of leaving the player on an empty slice.
    setCurrentPage(page => Math.min(page, totalPages));
  }, [totalPages]);

  useEffect(() => {
    // Search, type filter, and sort change the meaning of the list, so return
    // the player to the first page where the strongest matches are visible.
    setCurrentPage(1);
  }, [filterType, searchTerm, sortOrder]);

  useEffect(() => {
    if (isOpen) {
      firstFocusableElementRef.current?.focus();
      // If opening and an entry was previously selected, try to re-select it or select first
      if (selectedEntry && !entries.find(e => e.id === selectedEntry.id)) {
        setSelectedEntry(filteredAndSortedEntries.length > 0 ? filteredAndSortedEntries[0] : null);
      } else if (!selectedEntry && filteredAndSortedEntries.length > 0) {
        setSelectedEntry(filteredAndSortedEntries[0]);
        if (filteredAndSortedEntries[0] && !filteredAndSortedEntries[0].isRead) {
          onMarkRead(filteredAndSortedEntries[0].id);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the default selection runs on the open edge only; re-running on list or selection changes would override the player's pick (C9).
  }, [isOpen]);

  const handleEntrySelect = (entry: DiscoveryEntry) => {
    setSelectedEntry(entry);
    if (!entry.isRead) {
      onMarkRead(entry.id);
    }

    // In the compact stacked layout, the list sits above the detail pane. After
    // a player chooses an entry, move the detail pane into view so the click has
    // immediate readable feedback instead of leaving the selected content below
    // the fold behind the modal footer.
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 767px)').matches
    ) {
      window.requestAnimationFrame(() => {
        const mainContainer = mainContainerRef.current;
        const detailPane = detailPaneRef.current;

        if (mainContainer && detailPane) {
          mainContainer.scrollTo({
            top: detailPane.offsetTop - mainContainer.offsetTop,
            behavior: 'auto',
          });
        }
      });
    }
  };

  useEffect(() => {
    // If no entry is selected or the selected one is no longer in the filtered list, select the first one.
    if (filteredAndSortedEntries.length > 0) {
      if (!selectedEntry || !filteredAndSortedEntries.find(e => e.id === selectedEntry.id)) {
        const firstEntry = filteredAndSortedEntries[0];
        setSelectedEntry(firstEntry);
        if (firstEntry && !firstEntry.isRead) {
          // No onMarkRead call here, as it's an automatic selection.
          // Marking read should happen on explicit click via handleEntrySelect.
        }
      }
    } else {
      setSelectedEntry(null); // No entries match filter/search
    }
  }, [filteredAndSortedEntries, selectedEntry]);


  useEffect(() => {
    const handleEsc = (event: KeyboardEvent) => {
      // The App-level hotkey handler also consumes Escape while Discoveries is open.
      // Claim or defer exactly once so the toggle cannot close and reopen the pane.
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    if (isOpen) {
      window.addEventListener('keydown', handleEsc);
    }
    return () => {
      window.removeEventListener('keydown', handleEsc);
    };
  }, [isOpen, onClose]);

  const consequences = useMemo(() => {
    if (!selectedEntry || !npcMemory) return [];

    const foundConsequences: { npc: NPC; fact: KnownFact }[] = [];
    for (const npcId in npcMemory) {
      const memory = npcMemory[npcId];
      const relevantFact = memory.knownFacts.find(
        (fact) => fact.sourceDiscoveryId === selectedEntry.id
      );
      if (relevantFact) {
        const npc = allNpcs[npcId];
        if (npc) {
          foundConsequences.push({ npc, fact: relevantFact });
        }
      }
    }
    return foundConsequences;
  }, [selectedEntry, npcMemory, allNpcs]);


  if (!isOpen) {
    return null;
  }

  const discoveryTypeOptions = Object.values(DiscoveryType);

  return (
    <div
      id={UI_ID.DISCOVERY_LOG}
      data-testid={UI_ID.DISCOVERY_LOG}
      className="fixed inset-0 bg-black bg-opacity-75 flex items-center justify-center z-[var(--z-index-modal-background)] p-4"
      aria-modal="true"
      role="dialog"
      aria-labelledby="discovery-log-title"
    >
      <div className="flex h-[calc(100dvh-2rem)] max-h-[calc(100dvh-2rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-gray-700 bg-gray-800 p-6 shadow-2xl sm:h-[90vh]">
        {/* Header keeps the journal title readable on phone-width WindowFrames while reserving a fixed close target. */}
        <div className="flex items-start justify-between gap-3 mb-4 pb-3 border-b border-gray-700">
          <h2 id="discovery-log-title" className="min-w-0 flex-1 pr-1 text-2xl sm:text-3xl leading-tight font-bold text-amber-400 font-cinzel break-words">
            Discovery Log
          </h2>
          <button
            ref={firstFocusableElementRef}
            onClick={onClose}
            className={`${BTN_ICON} h-11 w-11 flex-shrink-0 text-2xl text-gray-400 hover:text-gray-200`}
            aria-label="Close journal"
          >
            &times;
          </button>
        </div>

        {/* Controls: Search, Filter, Sort. These are primary journal navigation controls, so keep them touch-sized in compact modals. */}
        <div className="mb-4 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <div className="md:col-span-2">
            <label htmlFor="journalSearch" className="block text-sm font-medium text-sky-300 mb-1">Search</label>
            <input
              type="text"
              id="journalSearch"
              placeholder="Search entries..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full min-h-11 px-3 py-2 bg-gray-700 border border-gray-600 rounded-md text-gray-200 focus:ring-1 focus:ring-sky-500 focus:border-sky-500 outline-none"
            />
          </div>
          <div>
            <label htmlFor="journalFilterType" className="block text-sm font-medium text-sky-300 mb-1">Filter by Type</label>
            <select
              id="journalFilterType"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value as DiscoveryType | 'ALL')}
              className="w-full min-h-11 px-3 py-2 bg-gray-700 border border-gray-600 rounded-md text-gray-200 focus:ring-1 focus:ring-sky-500 focus:border-sky-500 outline-none scrollable-content"
            >
              <option value="ALL">All Types</option>
              {discoveryTypeOptions.map(type => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="journalSortOrder" className="block text-sm font-medium text-sky-300 mb-1">Sort by</label>
            <select
              id="journalSortOrder"
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value as SortOrder)}
              className="w-full min-h-11 px-3 py-2 bg-gray-700 border border-gray-600 rounded-md text-gray-200 focus:ring-1 focus:ring-sky-500 focus:border-sky-500 outline-none"
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="title_asc">Title (A-Z)</option>
              <option value="title_desc">Title (Z-A)</option>
            </select>
          </div>
        </div>


        {/* Main Content: List and Detail Panes. The footer stays reachable while this middle region owns phone-height overflow.
            Compact mode keeps extra bottom room so a selected detail card can scroll above the footer instead of stopping half-hidden. */}
        <div ref={mainContainerRef} data-testid="discovery-log-main" className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pb-48 pr-1 scrollable-content md:flex-row md:overflow-hidden md:pb-0">
          {/* Left Pane: Entry List */}
          <div ref={listContainerRef} data-testid="discovery-log-entry-list" className="min-h-28 md:w-1/3 border border-gray-700 rounded-lg bg-gray-800/50 p-2 overflow-hidden flex-shrink-0 flex flex-col md:min-h-0">
            {filteredAndSortedEntries.length === 0 ? (
              <p className="text-gray-400 italic text-center py-4">No entries match your criteria.</p>
            ) : (
              <>
                <ul className="space-y-1 flex-grow overflow-y-auto scrollable-content min-h-0">
                  {pagedEntries.map(entry => (
                    <li key={entry.id}>
                      <button
                        onClick={() => handleEntrySelect(entry)}
                        className={`${BTN_ROW} w-full min-h-11 p-2.5 rounded-md text-sm
                                      ${selectedEntry?.id === entry.id ? 'bg-sky-700 text-white shadow-md' : 'bg-gray-700 hover:bg-gray-600/70 text-gray-300'}`}
                      >
                        <div className="flex items-center">
                          {!entry.isRead && (
                            <Tooltip content="Unread">
                              <span className="w-2 h-2 bg-amber-400 rounded-full mr-2 flex-shrink-0" aria-label="Unread entry"></span>
                            </Tooltip>
                          )}
                          <span className={`flex-grow truncate ${!entry.isRead ? 'font-semibold' : ''}`}>{entry.title}</span>
                        </div>
                        <span className="text-xs text-gray-400 block mt-0.5">{entry.type} - {entryClock(entry).clockOnly ? 'Date not recorded' : formatGameDate(entryClock(entry).date)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {totalPages > 1 && (
                  <div className="mt-3 pt-3 border-t border-gray-700 flex items-center justify-between gap-2 text-xs text-gray-300">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setCurrentPage(page => Math.max(1, page - 1))}
                      disabled={currentPage === 1}
                      className="min-h-11"
                    >
                      Previous
                    </Button>
                    <span aria-live="polite">Page {currentPage} of {totalPages}</span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setCurrentPage(page => Math.min(totalPages, page + 1))}
                      disabled={currentPage === totalPages}
                      className="min-h-11"
                    >
                      Next
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>

          {/* Right Pane: Entry Detail */}
          <div ref={detailPaneRef} className="flex-shrink-0 border border-gray-700 rounded-lg bg-gray-800/50 p-4 overflow-visible scrollable-content md:w-2/3 md:flex-grow md:overflow-y-auto">
            {selectedEntry ? (
              <article>
                <h3 className="mb-2 break-words font-cinzel text-xl font-semibold leading-snug tracking-wide text-amber-300 sm:text-2xl">{selectedEntry.title}</h3>
                <div className="text-xs text-gray-400 mb-3 space-x-3">
                  <span><strong className="text-gray-400">Type:</strong> {selectedEntry.type}</span>
                  <span><strong className="text-gray-400">{entryClock(selectedEntry).clockOnly ? 'In-game time (date not recorded):' : entryClock(selectedEntry).isInGame ? 'In-game time:' : 'Recorded:'}</strong> {entryClock(selectedEntry).clockOnly ?? formatGameDateTime(entryClock(selectedEntry).date)}</span>
                </div>
                {selectedEntry.source && (
                  <p className="text-xs text-gray-400 mb-3">
                    {isLibraryAccount ? <><strong className="text-gray-400">Read at:</strong> {selectedEntry.source.name || 'a library'}</> : <>
                      <strong className="text-gray-400">Source:</strong> {selectedEntry.source.type}
                      {selectedEntry.source.name && ` - ${selectedEntry.source.name}`}
                      {selectedEntry.source.id && ` (ID: ${selectedEntry.source.id})`}
                    </>}
                  </p>
                )}
                {!isLibraryAccount && selectedEntry.flags && selectedEntry.flags.length > 0 && (
                  <div className="mb-3 text-xs">
                    <strong className="text-gray-400">Tags:</strong>
                    {selectedEntry.flags.map(flag => (
                      <span key={`${flag.key}-${flag.value}`} className="ml-1.5 inline-block bg-sky-800 text-sky-200 px-1.5 py-0.5 rounded-full text-[10px]">
                        {flag.label || `${flag.key}: ${flag.value}`}
                      </span>
                    ))}
                  </div>
                )}
                {selectedEntry.isQuestRelated && (
                  <p className="text-xs text-yellow-400 italic mb-3">
                    Related to Quest: {selectedEntry.questId || 'Unknown Quest'} (Status: {selectedEntry.questStatus || 'N/A'})
                  </p>
                )}


                <div className="prose prose-sm prose-invert max-w-none text-gray-300 whitespace-pre-wrap leading-relaxed">
                  {selectedEntry.content}
                </div>

                {consequences.length > 0 && (
                  <div className="mt-4 pt-4 border-t border-gray-600">
                    <h4 className="text-lg font-semibold text-sky-300 mb-2">Consequences</h4>
                    <ul className="list-disc list-inside space-y-2 text-sm text-gray-300">
                      {consequences.map(({ npc, fact }) => (
                        <li key={fact.id}>
                          <strong>{npc.name}</strong> learned that: <em>&quot;{fact.text}&quot;</em>
                          <span className="text-xs text-gray-400 ml-2">
                            ({fact.source === 'gossip' ? `Heard from ${allNpcs[fact.sourceNpcId!]?.name || 'a traveler'}` : 'Learned directly'})
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </article>
            ) : (
              <p className="text-gray-400 italic text-center py-10">Select an entry to view its details.</p>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="mt-4 flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-gray-700 pt-4">
          <Button
            variant="secondary"
            size="sm"
            onClick={onMarkAllRead}
            disabled={entries.every(e => e.isRead)}
            className="min-h-11"
          >
            Mark All as Read
          </Button>
          <Button
            variant="primary"
            onClick={onClose}
            className="min-h-11 whitespace-nowrap"
          >
            Close Log
          </Button>
        </div>
      </div>
    </div>
  );
};

export default DiscoveryLogPane;
