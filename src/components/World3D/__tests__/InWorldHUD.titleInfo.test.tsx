/**
 * @file InWorldHUD.titleInfo.test.tsx
 * The "3D World View" title is a plain label with dev mode off, and a
 * Controls-style disclosure button hosting the DebugHUD readout with dev mode
 * on (no permanently floating debug overlay either way).
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { vi } from 'vitest';

// ViewModeToggle reaches for GameContext, which is irrelevant to this test.
vi.mock('../ViewModeToggle', () => ({ default: () => null }));

import InWorldHUD from '../InWorldHUD';

const baseProps = {
  onOpenMap: () => {},
  onExitToMenu: () => {},
  chunkCount: 81,
  // No `fps` prop: the Debug HUD reads the shared 'world3d' perf session now.
  streamerStats: { chunksLoaded: 81, chunksUnloaded: 0, pendingRequests: 0 },
};

describe('InWorldHUD title info disclosure', () => {
  it('reads bodies only on an explicit developer request and keeps the captured result on rerender',()=>{
    const read=vi.fn(()=>({kind:'unavailable' as const,reason:'No mounted source'}));
    const {rerender}=render(<InWorldHUD {...baseProps} isDevModeEnabled readResidentMovementEvidence={read}/>);
    fireEvent.click(screen.getByTestId('hud-world-view-info'));
    expect(read).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Record resident bodies'}));
    expect(read).toHaveBeenCalledOnce();
    expect(screen.getByTestId('resident-body-snapshot')).toHaveTextContent('No mounted source');
    rerender(<InWorldHUD {...baseProps} chunkCount={82} isDevModeEnabled readResidentMovementEvidence={read}/>);
    expect(read).toHaveBeenCalledOnce();
    rerender(<InWorldHUD {...baseProps} isDevModeEnabled={false} readResidentMovementEvidence={read}/>);
    expect(screen.queryByRole('button',{name:'Record resident bodies'})).toBeNull();
    expect(read).toHaveBeenCalledOnce();
  });
  it('shows a read-only camera compass in ground mode and hides unavailable bearings', () => {
    const {rerender} = render(<InWorldHUD {...baseProps} isDevModeEnabled={false} isGroundMode cameraBearingDegrees={90} />);
    const compass = screen.getByTestId('hud-compass');
    expect(compass).toHaveTextContent('View E · 90°');
    expect(compass).toHaveStyle({pointerEvents:'auto'});
    expect(screen.getByTestId('hud-compass-north')).toHaveStyle({transform:'rotate(-90deg)'});
    rerender(<InWorldHUD {...baseProps} isDevModeEnabled={false} isGroundMode cameraBearingDegrees={0} />);
    expect(screen.getByTestId('hud-compass')).toHaveTextContent('View N · 0°');
    rerender(<InWorldHUD {...baseProps} isDevModeEnabled={false} isGroundMode cameraBearingDegrees={null} />);
    expect(screen.queryByTestId('hud-compass')).toBeNull();
    rerender(<InWorldHUD {...baseProps} isDevModeEnabled={false} cameraBearingDegrees={90} />);
    expect(screen.queryByTestId('hud-compass')).toBeNull();
  });

  it.each([false, true])('identifies the retained Gate focus as an entry anchor in dev mode %s', isDevModeEnabled => {
    const focus = { kind: 'town' as const, id: 253, label: 'Putivl — Gate 1', xFt: 1200, yFt: 2400 };
    const { rerender } = render(<InWorldHUD {...baseProps} isDevModeEnabled={isDevModeEnabled} isGroundMode groundFocus={focus} />);
    // A normal walking update changes the body, not the retained Local focus.
    // The heading must not pretend that the party is still at the named gate.
    expect(screen.getByTestId('hud-ground-place')).toHaveTextContent('Entry: Putivl — Gate 1');
    rerender(<InWorldHUD {...baseProps} isDevModeEnabled={isDevModeEnabled} isGroundMode groundFocus={focus} playerPos={{ x: 428, y: 14, z: 514 }} />);
    expect(screen.getByTestId('hud-ground-place')).toHaveTextContent('Entry: Putivl — Gate 1');
    expect(focus.label).toBe('Putivl — Gate 1');
  });

  it('opens the native world map instead of a missing continent view and retains legacy scale toggling', () => {
    const onOpenCellMap = vi.fn(), onToggleGroundMode = vi.fn();
    const {rerender} = render(<InWorldHUD {...baseProps} isDevModeEnabled={false} isGroundMode onOpenCellMap={onOpenCellMap} onToggleGroundMode={onToggleGroundMode} />);
    fireEvent.click(screen.getByRole('button',{name:'World Map'}));
    expect(onOpenCellMap).toHaveBeenCalledOnce();
    expect(onToggleGroundMode).not.toHaveBeenCalled();
    rerender(<InWorldHUD {...baseProps} isDevModeEnabled={false} isGroundMode onToggleGroundMode={onToggleGroundMode} />);
    fireEvent.click(screen.getByRole('button',{name:'Ascend to Continent'}));
    expect(onToggleGroundMode).toHaveBeenCalledOnce();
  });
  it('opens the existing rest flow on foot without switching map modes', () => {
    const onShortRest = vi.fn(), onLongRest = vi.fn(), onOpenMap = vi.fn();
    const {rerender} = render(<InWorldHUD {...baseProps} isDevModeEnabled={false} isGroundMode onShortRest={onShortRest} onLongRest={onLongRest} onOpenMap={onOpenMap} />);
    fireEvent.click(screen.getByRole('button', {name: 'Short Rest'}));
    expect(onShortRest).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', {name: 'Long Rest'}));
    expect(onLongRest).toHaveBeenCalledOnce();
    expect(onOpenMap).not.toHaveBeenCalled();
    rerender(<InWorldHUD {...baseProps} isDevModeEnabled={false} onShortRest={onShortRest} />);
    expect(screen.queryByRole('button', {name: 'Short Rest'})).toBeNull();
    expect(screen.queryByRole('button', {name: 'Long Rest'})).toBeNull();
  });
  it('renders a plain label (no button, no debug readout) when dev mode is off', () => {
    render(<InWorldHUD {...baseProps} isDevModeEnabled={false} />);
    expect(screen.getByText('3D World View')).toBeInTheDocument();
    expect(screen.queryByTestId('hud-world-view-info')).toBeNull();
    expect(screen.queryByTestId('hud-world-view-info-panel')).toBeNull();
  });

  it('renders a disclosure button whose panel hosts the DebugHUD when dev mode is on', () => {
    render(<InWorldHUD {...baseProps} isDevModeEnabled={true} />);
    const button = screen.getByTestId('hud-world-view-info');
    // Closed by default: no floating debug overlay.
    expect(screen.queryByTestId('hud-world-view-info-panel')).toBeNull();

    fireEvent.click(button);
    const panel = screen.getByTestId('hud-world-view-info-panel');
    expect(panel).toBeInTheDocument();
    // DebugHUD readout is inside the panel (chunk count comes from props).
    expect(panel.textContent).toContain('81');

    fireEvent.click(button);
    expect(screen.queryByTestId('hud-world-view-info-panel')).toBeNull();
  });

  it('shows the retained Atlas place name, source identity, and visual relationships in PLAYING', () => {
    render(
      <InWorldHUD
        {...baseProps}
        isDevModeEnabled={false}
        isGroundMode
        groundFocus={{
          kind: 'town',
          id: 31,
          label: 'Alderwatch',
          xFt: 1200,
          yFt: 2400,
        }}
        groundTownIdentity={{
          kind: 'town',
          sourceKind: 'atlas-burg',
          sourceId: 31,
          name: 'Alderwatch',
          settlementType: 'port',
          biomeId: 6,
          hasRoadAccess: true,
          hasRiverAccess: true,
          isCoastal: true,
        }}
      />,
    );

    const place = screen.getByTestId('hud-ground-place');
    expect(place).toHaveTextContent('Alderwatch');
    expect(place).toHaveTextContent('Ground / port / road-linked / river-linked / coastal');
    expect(place).toHaveTextContent('biome #6 / atlas-burg #31');
  });

  it('routes Locale map and developer inspectors through the Controls menu', () => {
    const onToggleLocaleMap = vi.fn();
    const onOpenAgentSim = vi.fn();
    const onOpenTownHistory = vi.fn();
    render(
      <InWorldHUD
        {...baseProps}
        isDevModeEnabled
        isGroundMode
        isLocaleMapAvailable
        isLocaleMapOpen={false}
        onToggleLocaleMap={onToggleLocaleMap}
        onOpenAgentSim={onOpenAgentSim}
        onOpenTownHistory={onOpenTownHistory}
      />,
    );

    const openControls = () => fireEvent.click(screen.getByRole('button', { name: /Controls/ }));
    openControls();
    fireEvent.click(screen.getByTestId('hud-toggle-locale-map'));
    expect(onToggleLocaleMap).toHaveBeenCalledTimes(1);

    openControls();
    fireEvent.click(screen.getByTestId('hud-open-agent-sim'));
    expect(onOpenAgentSim).toHaveBeenCalledTimes(1);

    openControls();
    fireEvent.click(screen.getByTestId('hud-open-town-history'));
    expect(onOpenTownHistory).toHaveBeenCalledTimes(1);
  });
});
