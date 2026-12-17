import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GamePhase } from '../../../types';
import { createMockGameState } from '../../../utils/core/factories';
import { acquirePerfSession, clearPerfSessions } from '../../../devtools/perf/perfRegistry';
import { AppShell } from '../AppShell';
import LoadGameModal from '../../SaveLoad/LoadGameModal';

vi.mock('../../providers/AppProviders', () => ({ AppProviders: ({ children }: React.PropsWithChildren) => children }));
vi.mock('../../providers/DataLoaderGate', () => ({ DataLoaderGate: ({ children }: React.PropsWithChildren) => children }));
vi.mock('../../../state/GameContext', () => ({ GameProvider: ({ children }: React.PropsWithChildren) => children }));
vi.mock('../../gameEntry/OpeningSituationGate', () => ({ OpeningSituationGate: () => null }));
vi.mock('../../ConversationPanel', () => ({ ConversationPanel: () => null }));
vi.mock('../../ui/CollapsibleBanterPanel', () => ({ CollapsibleBanterPanel: () => null }));
vi.mock('../../ui/NotificationSystem', () => ({ NotificationSystem: () => null }));
vi.mock('../../ui/CompanionReaction', () => ({ CompanionReaction: () => null }));
vi.mock('../../dice/DiceOverlay', () => ({ DiceOverlay: () => null }));
vi.mock('../GameModals', () => ({ default: () => null }));
// Test the real presenter without creating its second React root in the host.
vi.mock('../../../devtools/perf/PerfOverlayHost', async () => {
  const { PerfOverlayView } = await import('../../../devtools/perf/PerfOverlay');
  return { PerfOverlay: PerfOverlayView };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearPerfSessions();
  localStorage.clear();
});

function shell(overrides: Parameters<typeof createMockGameState>[0] = {}, mainContent = <button>Game controls</button>) {
  const gameState = { ...createMockGameState(), phase: GamePhase.PLAYING, isDevModeEnabled: true, isMapVisible: false, ...overrides };
  const props = {
    gameState, dispatch: vi.fn(), mainContent,
    ambientDialogue: {}, developerMenu: {}, worldGeneration: {},
    missingChoice: { missingChoiceModal: { isOpen: false } }, isUIInteractive: true,
  } as unknown as React.ComponentProps<typeof AppShell>;
  return <AppShell {...props} />;
}

describe('AppShell map performance focus', () => {
  it('keeps an automatic warning pointer-safe over the real Resume Journey Load action', async () => {
    localStorage.setItem('aralia.perfHud', 'pill');
    const session = acquirePerfSession('resume-focus', 'Test Surface');
    const base = session.snapshot();
    vi.spyOn(session, 'snapshot').mockReturnValue({
      ...base, live: true, frame: { ...base.frame, samples: 20, fps: 20, meanMs: 50, p95Ms: 50, worstMs: 50 },
    });
    const onLoadSlot = vi.fn();
    render(shell({ phase: GamePhase.MAIN_MENU },
      <LoadGameModal slots={[{ slotId: 'owned-auto', slotName: 'Auto-Save', lastSaved: 1, isAutoSave: true }]}
        onClose={vi.fn()} onLoadSlot={onLoadSlot} onDeleteSlot={vi.fn()} />));
    const load = await screen.findByRole('button', { name: 'Load', exact: true });
    const compact = await screen.findByRole('region', { name: 'Compact performance diagnosis' });
    expect(compact).toHaveStyle({ pointerEvents: 'none' });
    expect(screen.queryByTestId('perf-panel')).not.toBeInTheDocument();
    fireEvent.click(load);
    expect(onLoadSlot).toHaveBeenCalledExactlyOnceWith('owned-auto');
    fireEvent.keyDown(window, { key: 'p', altKey: true });
    expect(screen.getByTestId('perf-panel')).toBeInTheDocument();
  });

  it.each([
    { title: 'unobstructed 3D exploration', state: { phase: GamePhase.PLAYING }, docked: true },
    { title: 'World Map', state: { isMapVisible: true }, docked: false },
    { title: 'live Battle Map', state: { phase: GamePhase.COMBAT }, docked: true },
    { title: 'character setup', state: { phase: GamePhase.CHARACTER_CREATION }, docked: false },
  ])('keeps automatic FPS diagnostics out of $title controls without changing developer permission', async ({ state, docked }) => {
    localStorage.setItem('aralia.perfHud', 'pill');
    const session = acquirePerfSession('map-focus', 'Test Surface');
    const base = session.snapshot();
    vi.spyOn(session, 'snapshot').mockReturnValue({
      ...base, live: true, frame: { ...base.frame, samples: 20, fps: 20, meanMs: 50, p95Ms: 50, worstMs: 50 },
    });
    const view = render(shell({ phase: GamePhase.GAME_OVER }));
    expect(await screen.findByTestId('perf-panel')).toBeInTheDocument();

    view.rerender(shell(state));
    expect(screen.queryByTestId('perf-panel')).not.toBeInTheDocument();
    const compact=screen.getByRole('region', { name: 'Compact performance diagnosis' });
    expect(compact).toHaveStyle({ pointerEvents: 'none' });
    if (docked) {
      expect(compact).toHaveStyle('left: 10px; bottom: 10px; right: auto; white-space: nowrap;');
      expect(compact.textContent).toBe('Below 40 FPS · Alt+P');
    } else {
      expect(compact).toHaveStyle({ top:'10px', right:'10px', bottom:'auto' });
      expect(compact).toHaveTextContent('Alt+P for full evidence');
    }
    expect(localStorage.getItem('aralia.perfHud')).toBe('pill');
    fireEvent.keyDown(window, { key: 'p', altKey: true });
    expect(screen.getByTestId('perf-panel')).toBeInTheDocument();

    view.rerender(shell({ ...state, isDevModeEnabled: false }));
    await waitFor(() => expect(screen.queryByTestId('perf-panel')).not.toBeInTheDocument());
    fireEvent.keyDown(window, { key: 'p', altKey: true });
    expect(screen.queryByTestId('perf-panel')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Compact performance diagnosis' })).not.toBeInTheDocument();
  });
});
