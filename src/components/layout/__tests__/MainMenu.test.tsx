import { installBrowserLocksFixture } from '../../../services/saveLoad/__tests__/browserLocksFixture';
import { ensurePlaySession, releasePlaySession, rememberSavedChronicle } from '../../../services/saveLoad/playSession';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import MainMenu from '../MainMenu';
import * as saves from '../../../services/saveLoadService';

/**
 * Tests for the MainMenu component.
 *
 * The MainMenu is the primary title screen for Aralia. It hosts the options
 * for New Game, Continue / Load Game, Compendium / Glossary, and Credits.
 * It also supports developer menu triggers when dev tools are enabled.
 *
 * Connected to: MainMenuScreen, App, SaveLoad
 * Tests: Title rendering, New Game click, Load Game modal trigger, Glossary open, Credits modal open.
 */

// ============================================================================
// Setup and Render Tests
// ============================================================================

describe('MainMenu', () => {
  beforeEach(async () => {
    releasePlaySession(); localStorage.clear(); sessionStorage.clear(); installBrowserLocksFixture();
    await ensurePlaySession();
    vi.spyOn(saves, 'initializeStorage').mockResolvedValue(undefined);
    vi.spyOn(saves, 'expireInactiveChronicles').mockResolvedValue({ expired: [], failures: [] });
    vi.spyOn(saves, 'refreshSaveSlotIndex').mockImplementation(() => saves.getSaveSlots());
  });
  afterEach(() => { releasePlaySession(); vi.restoreAllMocks(); });
  it('reads newly recovered chronicles when Resume opens without a changed newest timestamp', async () => {
    const old = { slotId: 'aralia_rpg_autosave', slotName: 'Auto-Save', isAutoSave: true, lastSaved: 1000 };
    const named = { slotId: 'aralia_rpg_slot_evening', slotName: 'Earned evening', lastSaved: 500 };
    const metadata = vi.spyOn(saves, 'getSaveSlots').mockReturnValue([old]);
    try {
      render(<MainMenu onNewGame={vi.fn()} onLoadGame={vi.fn()} onShowCompendium={vi.fn()}
        hasSaveGame latestSaveTimestamp={1000} isDevDummyActive={false} onSkipCharacterCreator={vi.fn()} />);
      // Startup can recover an older named save without changing the latest
      // autosave timestamp, so the existing prop-driven effect cannot see it.
      metadata.mockReturnValue([old, named]);
      fireEvent.click(screen.getByRole('button', { name: 'Resume Journey' }));
      expect(await screen.findByRole('heading', { name: 'Earned evening' })).toBeInTheDocument();
    } finally { metadata.mockRestore(); }
  });

  it('refreshes delayed metadata and continues the intended session despite a newer peer save', async () => {
    const own = await ensurePlaySession();
    await rememberSavedChronicle('aralia_rpg_session_own_autosave', false);
    const metadata = vi.spyOn(saves, 'getSaveSlots').mockReturnValue([]);
    const onLoadGame = vi.fn();
    const props = { onNewGame: vi.fn(), onLoadGame, onShowCompendium: vi.fn(), isDevDummyActive: false, onSkipCharacterCreator: vi.fn() };
    const { rerender } = render(<MainMenu {...props} hasSaveGame={false} latestSaveTimestamp={null} />);
    metadata.mockReturnValue([
      { slotId: 'aralia_rpg_session_peer_autosave', slotName: 'Peer', sessionId: 'peer', isAutoSave: true, lastSaved: 9000 },
      { slotId: 'aralia_rpg_session_own_autosave', slotName: 'Own', sessionId: own.sessionId, isAutoSave: true, lastSaved: 1000 },
    ]);
    rerender(<MainMenu {...props} hasSaveGame latestSaveTimestamp={1000} />);
    await waitFor(() => expect(screen.getByRole('button', { name: /Continue Journey/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Continue Journey/ }));
    expect(onLoadGame).toHaveBeenCalledWith('aralia_rpg_session_own_autosave');
  });

  it('asks a fresh tab to choose a session instead of continuing the global newest save', async () => {
    vi.spyOn(saves, 'getSaveSlots').mockReturnValue([{ slotId: 'peer', slotName: 'Peer', sessionId: 'peer', lastSaved: 9000 }]);
    render(<MainMenu onNewGame={vi.fn()} onLoadGame={vi.fn()} onShowCompendium={vi.fn()} hasSaveGame latestSaveTimestamp={9000} isDevDummyActive={false} onSkipCharacterCreator={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resume Journey' })).toBeEnabled());
    expect(screen.queryByRole('button', { name: /Continue Journey/ })).not.toBeInTheDocument();
  });

  it('renders title and primary menu options', () => {
    const onNewGame = vi.fn();
    const onLoadGame = vi.fn();
    const onShowCompendium = vi.fn();

    render(
      <MainMenu
        onNewGame={onNewGame}
        onLoadGame={onLoadGame}
        onShowCompendium={onShowCompendium}
        hasSaveGame={false}
        latestSaveTimestamp={null}
        isDevDummyActive={false}
        onSkipCharacterCreator={vi.fn()}
      />
    );

    // Verify title is displayed
    expect(screen.getByText('Aralia RPG')).toBeInTheDocument();

    // Verify primary buttons exist
    expect(screen.getByRole('button', { name: /Begin a new legend/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /View game glossary/i })).toBeInTheDocument();
  });

  // ============================================================================
  // Action Callback Tests
  // ============================================================================

  it('triggers onNewGame callback when New Game button is clicked', () => {
    const onNewGame = vi.fn();
    const onLoadGame = vi.fn();
    const onShowCompendium = vi.fn();

    render(
      <MainMenu
        onNewGame={onNewGame}
        onLoadGame={onLoadGame}
        onShowCompendium={onShowCompendium}
        hasSaveGame={false}
        latestSaveTimestamp={null}
        isDevDummyActive={false}
        onSkipCharacterCreator={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Begin a new legend/i }));
    expect(onNewGame).toHaveBeenCalledTimes(1);
  });

  it('triggers onShowCompendium callback when Compendium button is clicked', () => {
    const onNewGame = vi.fn();
    const onLoadGame = vi.fn();
    const onShowCompendium = vi.fn();

    render(
      <MainMenu
        onNewGame={onNewGame}
        onLoadGame={onLoadGame}
        onShowCompendium={onShowCompendium}
        hasSaveGame={false}
        latestSaveTimestamp={null}
        isDevDummyActive={false}
        onSkipCharacterCreator={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /View game glossary/i }));
    expect(onShowCompendium).toHaveBeenCalledTimes(1);
  });
});
