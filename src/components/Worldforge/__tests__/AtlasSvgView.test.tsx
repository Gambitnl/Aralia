import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import AtlasSvgView, { labelBudgetForViewport } from '../AtlasSvgView';
import { requestMapCenterOnPlayer, consumeMapCenterOnPlayer } from '../mapFocusSignal';
import type { MultiModalRoute } from '../../../systems/travel/multiModalRoute';
import type { RoutePlan } from '../../../systems/travel/routePlanning';
import type { AtlasSvgModel } from '../atlasSvg';
import type { ComponentProps } from 'react';

// Parent tests cover projection state without requiring a GPU in jsdom.
// The real globe is exercised separately in the rendered browser checks.
vi.mock('../AtlasGlobeView', () => ({ default: () => <div data-testid="globe-fixture">Globe</div> }));

/**
 * These tests exercise the interactive canonical SVG atlas as a player sees it.
 * GG-40 adds rendered zoom-budget coverage while preserving the established
 * keyboard, touch, exact-cell, worker-model, and town-card contracts below.
 */

// Layer prefs persist to localStorage (real behavior); clear between tests so
// one test's coloring choice doesn't leak into the next.
beforeEach(() => { try { localStorage.clear(); } catch { /* ignore */ } });

const stub = {
  graphWidth: 100, graphHeight: 100,
  biomesData: { color: ['#000', '#11aa33'] },
  pack: { vertices: { p: [[0,0],[10,0],[10,10],[0,10]] },
          // cell 1 is lowland (h30, below the relief-glyph band) so the shared
          // stub stays isolated from the mountains T9 relief layer — relief
          // stamping is exercised in AtlasLayers.reliefGlyphs / atlasDraw tests.
          cells: { h: [5, 30], v: [[0,1,2], [0,1,2,3]], biome: [0, 1], p: [[2,2],[7,7]] } },
} as any;

describe('AtlasSvgView', () => {
  it('keeps the reviewed route drawn after pointer inspection leaves its destination', () => {
    const pick=vi.fn(), route=vi.fn((cell:number):RoutePlan|null=>cell===1
      ? {cells:[0,1],points:[[2,2],[7,7]],miles:2,minutes:60,danger:0.2}:null);
    const props={atlas:stub,width:600,height:400,travelActive:true,onPickCell:pick,planRoute:route};
    const view=render(<AtlasSvgView {...props} reviewedDestination={{cellId:1,name:'Reviewed village'}} travelActionLabel="Review journey →"/>);
    const svg=view.getByTestId('atlas-svg-view');
    vi.spyOn(svg,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:600,height:400} as DOMRect);
    fireEvent.pointerMove(svg,{clientX:1,clientY:1,pointerType:'mouse'});
    expect(route).toHaveBeenLastCalledWith(1);
    expect(svg.querySelector('polyline[stroke-dasharray="6 4"]')).toHaveAttribute('points','2.0,2.0 7.0,7.0');
    view.rerender(<AtlasSvgView {...props} reviewedDestination={null}/>);
    expect(svg.querySelector('polyline[stroke-dasharray="6 4"]')).toBeNull();
    expect(pick).not.toHaveBeenCalled();
  });

  function renderPublicPoi(keepMenuOpen = false, nearbyTown = false) {
    const pick = vi.fn();
    const plan = vi.fn<(cell: number) => RoutePlan | null>(() => ({ cells: [0, 1], points: [[2, 2], [7, 7]], miles: 2, minutes: 60, danger: 0.2 }));
    const world = { ...stub, notes: [{ id: 'marker7', name: 'The Ash Camp' }],
      pack: { ...stub.pack, markers: [{ i: 7, cell: 1, type: 'brigands' }],
        ...(nearbyTown ? { burgs: [null, {i:1,name:'Papurcurum',x:8,y:7,cell:1,population:20}] } : {}) } } as any;
    const result = render(<AtlasSvgView atlas={world} width={600} height={400} travelActive onPickCell={pick} planRoute={plan} />);
    fireEvent.click(result.getByTestId('atlas-layers-toggle'));
    fireEvent.click(result.getByRole('checkbox', { name: 'Markers' }));
    if (!keepMenuOpen) fireEvent.click(result.getByTestId('atlas-layers-toggle'));
    return { ...result, pick, plan };
  }

  it('inspects an authored public POI before explicitly choosing travel to its approximate source area', () => {
    const view = renderPublicPoi();
    fireEvent.click(view.getByRole('button', { name: 'Inspect The Ash Camp' }));
    expect(view.getByTestId('atlas-poi-card')).toHaveTextContent('brigands');
    expect(view.getByTestId('atlas-poi-card')).toHaveTextContent('Approximate map area');
    expect(view.pick).not.toHaveBeenCalled();
    const svg = view.getByTestId('atlas-svg-view');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 600, height: 400 } as DOMRect);
    fireEvent.pointerMove(svg, { clientX: 1, clientY: 1, pointerType: 'mouse' });
    expect(view.plan).toHaveBeenLastCalledWith(1);
    fireEvent.click(view.getByRole('button', { name: 'Travel to this area' }));
    expect(view.pick).toHaveBeenCalledOnce();
    expect(view.pick.mock.calls[0][0].i).toBe(1);
  });

  it.each(['Enter', ' '])('keyboard %s inspects a POI without bubbling into travel', key => {
    const view = renderPublicPoi();
    fireEvent.keyDown(view.getByRole('button', { name: 'Inspect The Ash Camp' }), { key });
    expect(view.getByTestId('atlas-poi-card')).toHaveTextContent('The Ash Camp');
    expect(view.pick).not.toHaveBeenCalled();
    fireEvent.keyDown(view.getByTestId('atlas-svg-view'), { key: 'Escape' });
    expect(view.queryByTestId('atlas-poi-card')).toBeNull();
  });

  it('inspects a POI when pointer capture delivers the completed click to the map root', () => {
    const view = renderPublicPoi();
    const svg = view.getByTestId('atlas-svg-view');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 600, height: 400 } as DOMRect);
    fireEvent.pointerDown(svg, { clientX: 128, clientY: 28, pointerId: 7, pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(svg, { clientX: 128, clientY: 28, pointerId: 7, pointerType: 'mouse', button: 0 });
    fireEvent.click(svg, { clientX: 128, clientY: 28, button: 0 });
    expect(view.getByTestId('atlas-poi-card')).toHaveTextContent('The Ash Camp');
    expect(view.pick).not.toHaveBeenCalled();
  });

  it('keeps nearby town and public-site inspection distinct after pointer capture', () => {
    const view = renderPublicPoi(false, true);
    const svg = view.getByTestId('atlas-svg-view');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({left:0,top:0,width:600,height:400} as DOMRect);
    const clickAt = (x:number) => {
      fireEvent.pointerDown(svg,{clientX:x,clientY:28,pointerId:7,pointerType:'mouse',button:0});
      fireEvent.pointerUp(svg,{clientX:x,clientY:28,pointerId:7,pointerType:'mouse',button:0});
      fireEvent.click(svg,{clientX:x,clientY:28,button:0});
    };
    clickAt(128); // Public marker center, inside the neighboring town's radius.
    expect(view.getByTestId('atlas-poi-card')).toHaveTextContent('The Ash Camp');
    expect(view.queryByRole('button',{name:'Close town details'})).toBeNull();
    clickAt(132); // Town center must still inspect the actual settlement.
    expect(view.queryByTestId('atlas-poi-card')).toBeNull();
    expect(view.getByRole('button',{name:'Close town details'})).toBeInTheDocument();
    expect(view.pick).not.toHaveBeenCalled();
  });

  it('keeps an unreachable POI inspectable while disabling the unavailable area trip', () => {
    const view = renderPublicPoi();
    view.plan.mockReturnValue(null);
    fireEvent.click(view.getByRole('button', { name: 'Inspect The Ash Camp' }));
    expect(view.getByTestId('atlas-poi-card')).toHaveTextContent('No route to here');
    const travel = view.getByRole('button', { name: 'Travel to this area' });
    expect(travel).toBeDisabled();
    fireEvent.click(travel);
    expect(view.pick).not.toHaveBeenCalled();
  });

  it('does not leave a POI card or hit target when the public marker layer is hidden', () => {
    const view = renderPublicPoi(true);
    fireEvent.click(view.getByRole('button', { name: 'Inspect The Ash Camp' }));
    fireEvent.click(view.getByRole('checkbox', { name: 'Markers' }));
    expect(view.queryByTestId('atlas-poi-card')).toBeNull();
    expect(view.queryByRole('button', { name: 'Inspect The Ash Camp' })).toBeNull();
    expect(view.pick).not.toHaveBeenCalled();
  });

  it('views a learned cell in travel mode without picking or discovering it', () => {
    const pick=vi.fn();
    const {getByTestId,rerender}=render(<AtlasSvgView atlas={stub} width={600} height={400} onPickCell={pick} travelActive />);
    const before=getByTestId('atlas-svg-view').innerHTML;
    rerender(<AtlasSvgView atlas={stub} width={600} height={400} onPickCell={pick} travelActive areaFocus={{cellId:1,token:1}} />);
    expect(getByTestId('atlas-svg-view').innerHTML).not.toBe(before);
    expect(pick).not.toHaveBeenCalled();
    expect(getByTestId('atlas-svg-view').querySelector('[data-testid="atlas-discovery-pin"]')).toBeNull();
  });
  it('switches to globe and back without losing flat-map zoom or picking a cell', async () => {
    const pick = vi.fn();
    const { getByRole, getByTestId, findByTestId } = render(<AtlasSvgView atlas={stub} onPickCell={pick} />);
    fireEvent.click(getByRole('button', { name: /^Zoom in$/ }));
    const svg = getByTestId('atlas-svg-view');
    const before = svg.innerHTML;
    fireEvent.click(getByRole('button', { name: /^Globe$/ }));
    await findByTestId('globe-fixture');
    expect(svg).not.toBeVisible();
    expect(getByRole('button', { name: /^Globe$/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(getByRole('button', { name: /^Map$/ }));
    expect(svg).toBeVisible();
    expect(svg.innerHTML).toBe(before);
    expect(pick).not.toHaveBeenCalled();
  });
  it('pauses the hidden flat layer glyph reveal while globe is shown and resumes on Map', async () => {
    const pendingFrames = new Map<number, FrameRequestCallback>();
    let nextFrameId = 1;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      const id = nextFrameId++;
      pendingFrames.set(id, callback);
      return id;
    });
    const cancelRaf = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => {
      pendingFrames.delete(id);
    });
    const flushFrame = () => {
      const callbacks = [...pendingFrames.values()];
      pendingFrames.clear();
      act(() => { callbacks.forEach(callback => callback(16)); });
    };
    try {
      const preparedModel: AtlasSvgModel = {
        width: 100, height: 100,
        layers: [{ id: 'ocean', polygons: [] }, { id: 'land', polygons: [], regions: [] }],
        labels: [], burgs: [],
        reliefGlyphs: Array.from({ length: 450 }, (_, index) => ({
          d: `M${index} 0L${index} 1`, band: 'hill' as const, snowD: '',
        })),
      };
      const view = render(<AtlasSvgView atlas={stub} preparedModel={preparedModel} width={600} height={400} />);
      const reliefPaths = () => view.getByTestId('atlas-relief-glyphs').querySelectorAll('path');
      expect(reliefPaths()).toHaveLength(0);
      expect(pendingFrames.size).toBeGreaterThan(0);

      flushFrame();
      expect(reliefPaths()).toHaveLength(150);
      expect(pendingFrames.size).toBe(1);

      fireEvent.click(view.getByRole('button', { name: /^Globe$/ }));
      await view.findByTestId('globe-fixture');
      expect(view.getByTestId('atlas-svg-view')).not.toBeVisible();
      expect(pendingFrames.size).toBe(0);
      expect(reliefPaths()).toHaveLength(150);
      const framesScheduledBeforeMap = raf.mock.calls.length;

      fireEvent.click(view.getByRole('button', { name: /^Map$/ }));
      expect(view.getByTestId('atlas-svg-view')).toBeVisible();
      expect(reliefPaths()).toHaveLength(150);
      expect(raf.mock.calls.length).toBe(framesScheduledBeforeMap + 1);

      flushFrame();
      expect(reliefPaths()).toHaveLength(300);
      flushFrame();
      expect(reliefPaths()).toHaveLength(450);
      expect(view.getByTestId('atlas-relief-glyphs')).toHaveAttribute('data-progressive-complete', 'true');
      expect(pendingFrames.size).toBe(0);
    } finally {
      raf.mockRestore();
      cancelRaf.mockRestore();
    }
  });
  it('moves terrain, labels and player pins together before the drag is released', () => {
    const model: AtlasSvgModel = {
      width: 100, height: 100,
      layers: [{ id: 'ocean', polygons: [] }, { id: 'land', polygons: [], regions: [] }],
      labels: [{ x: 50, y: 50, text: 'Test kingdom', kind: 'state' }], burgs: [],
    };
    const { getByTestId, container } = render(<AtlasSvgView atlas={stub} preparedModel={model} width={600} height={400} marker={{ x: 25, y: 25 }} />);
    const svg = getByTestId('atlas-svg-view');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 600, height: 400 } as DOMRect);
    const label = getByTestId('atlas-map-label');
    const initialX = Number(label.getAttribute('x'));
    const initialY = Number(label.getAttribute('y'));
    let frame: FrameRequestCallback | undefined;
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frame = callback; return 123; });
    try {
      fireEvent.pointerDown(svg, { clientX: 200, clientY: 200, pointerId: 1, button: 0 });
      fireEvent.pointerMove(svg, { clientX: 240, clientY: 220, pointerId: 1 });
      act(() => frame?.(16));
      expect(Number(label.getAttribute('x'))).toBe(initialX + 40);
      expect(Number(label.getAttribute('y'))).toBe(initialY + 20);
      expect(getByTestId('atlas-player-marker').getAttribute('transform')).toBe('translate(240,120)');
      expect(Array.from(container.querySelectorAll('g')).some(g => g.getAttribute('transform') === 'translate(140,20) scale(4)')).toBe(true);
    } finally { raf.mockRestore(); }
  });
  it('renders an <svg> with one merged land-region path (T2: no per-cell polygons)', () => {
    const { container } = render(<AtlasSvgView atlas={stub} width={300} height={300} />);
    expect(container.querySelector('svg')).toBeTruthy();
    const paths = container.querySelectorAll('path');
    // 1 merged biome region (filled) + 2 coastline strokes (shelf glow + crisp, T3)
    expect(paths).toHaveLength(3);
    expect(paths[0].getAttribute('fill')).toBe('rgb(17,170,51)');           // biome region
    const coasts = Array.from(paths).filter((p) => p.getAttribute('fill') === 'none');
    expect(coasts).toHaveLength(2);                                   // double-stroke coast
    expect(coasts.some((p) => p.getAttribute('stroke') === '#1a3d66')).toBe(true);
    expect(container.querySelectorAll('polygon')).toHaveLength(0);
  });

  it('renders the always-on player marker when a marker prop is given (T7)', () => {
    const { container, rerender } = render(<AtlasSvgView atlas={stub} width={300} height={300} />);
    expect(container.querySelector('[data-testid="atlas-player-marker"]')).toBeNull();
    rerender(<AtlasSvgView atlas={stub} width={300} height={300} marker={{ x: 50, y: 50 }} />);
    expect(container.querySelector('[data-testid="atlas-player-marker"]')).toBeTruthy();
  });

  it('exposes a named keyboard map whose arrows inspect real neighbors and Enter picks', () => {
    const picks: number[] = [];
    const keyboardStub = {
      ...stub,
      pack: { ...stub.pack, cells: { ...stub.pack.cells, c: [[1], [0]] } },
    };
    const { getByRole, queryByTestId } = render(
      <AtlasSvgView
        atlas={keyboardStub}
        width={300}
        height={300}
        travelActive
        onPickCell={(cell) => picks.push(cell.i)}
      />,
    );

    const map = getByRole('application', { name: /world atlas travel map/i });
    fireEvent.focus(map);
    expect(map).toHaveAttribute('tabindex', '0');
    expect(map).toHaveStyle({ outline: '3px solid #f5c542' });
    fireEvent.keyDown(map, { key: 'ArrowLeft' });
    expect(queryByTestId('atlas-cell-info')).toBeTruthy();
    expect(picks).toEqual([]);
    fireEvent.keyDown(map, { key: 'Enter' });
    expect(picks).toEqual([0]);
  });

  it('uses first-tap preview and second-tap commit for touch travel', () => {
    const picks: number[] = [];
    const { getByTestId, queryByTestId } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} travelActive onPickCell={(cell) => picks.push(cell.i)} />,
    );
    const svg = getByTestId('atlas-svg-view');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300,
      toJSON: () => ({}),
    } as DOMRect);

    const tap = () => {
      fireEvent.pointerDown(svg, { clientX: 150, clientY: 150, pointerId: 4, pointerType: 'touch' });
      fireEvent.pointerUp(svg, { clientX: 150, clientY: 150, pointerId: 4, pointerType: 'touch' });
      fireEvent.click(svg, { clientX: 150, clientY: 150 });
    };
    tap();
    expect(queryByTestId('atlas-cell-info')).toBeTruthy();
    expect(picks).toEqual([]);
    tap();
    expect(picks).toHaveLength(1);
  });

  it('shows a Find Me button only when a player marker is given, and clicking it surfaces the player cell', () => {
    const { container, queryByTestId, getByTestId, rerender } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} />,
    );
    expect(queryByTestId('atlas-center-player')).toBeNull(); // no marker → no button

    rerender(<AtlasSvgView atlas={stub} width={300} height={300} marker={{ x: 5, y: 5 }} />);
    const findMe = getByTestId('atlas-center-player');
    expect(findMe).toBeTruthy();
    expect(findMe).toHaveStyle({ minHeight: '44px' });
    fireEvent.click(findMe);
    // Clicking resolves the player's cell → info panel appears (which cell am I at).
    expect(container.querySelector('[data-testid="atlas-cell-info"]')).toBeTruthy();
  });


  it('centers an explicit marker focus without picking a cell or snapping back after a highlight', async () => {
    const pick=vi.fn(),marker={x:5,y:5};
    const {getByTestId,getByRole,rerender}=render(<AtlasSvgView atlas={stub} width={300} height={300} marker={marker} onPickCell={pick}/>);
    const focused=()=>getByTestId('atlas-player-marker').getAttribute('transform');
    rerender(<AtlasSvgView atlas={stub} width={300} height={300} marker={marker} markerFocusToken={1} onPickCell={pick}/>);
    expect(focused()).toBe('translate(150,150)');
    fireEvent.click(getByRole('button',{name:/^Fit world$/}));
    const away=focused();expect(away).not.toBe('translate(150,150)');
    rerender(<AtlasSvgView atlas={stub} width={300} height={300} marker={marker} markerFocusToken={1} pulseToken={9} onPickCell={pick}/>);
    expect(focused()).toBe(away);
    await act(async () => { fireEvent.click(getByRole('button',{name:/^Globe$/})); });
    rerender(<AtlasSvgView atlas={stub} width={300} height={300} marker={marker} markerFocusToken={2} pulseToken={9} onPickCell={pick}/>);
    expect(getByRole('button',{name:/^Map$/})).toHaveAttribute('aria-pressed','true');
    expect(focused()).toBe('translate(150,150)');
    expect(pick).not.toHaveBeenCalled();
  });

  it('renders a discovery pin per markers entry (SP4 atlas pins)', () => {
    const { container } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} markers={[{ x: 10, y: 20, label: 'Cave' }, { x: 30, y: 40 }]} />,
    );
    expect(container.querySelectorAll('[data-testid="atlas-discovery-pin"]')).toHaveLength(2);
  });

  it('draws a provisioning ring (with labeled legend) for each resource horizon prop', () => {
    const { queryByTestId } = render(<AtlasSvgView atlas={stub} width={300} height={300} />);
    // No rings without the prop.
    expect(queryByTestId('atlas-provision-ring')).toBeNull();
    expect(queryByTestId('atlas-provision-ring-legend')).toBeNull();

    const { container, getByTestId } = render(
      <AtlasSvgView
        atlas={stub}
        width={300}
        height={300}
        provisionRings={[
          { cellIds: [1], color: '#eab308', label: 'Food reach' },
          { cellIds: [1], color: '#38bdf8', label: 'Water reach' },
        ]}
      />,
    );
    expect(container.querySelectorAll('[data-testid="atlas-provision-ring"]')).toHaveLength(2);
    const legend = getByTestId('atlas-provision-ring-legend');
    expect(legend.textContent).toContain('Food reach');
    expect(legend.textContent).toContain('Water reach');
  });

  it('a pan gesture (drag) suppresses the travel-click — onPickCell is not fired', () => {
    let picks = 0;
    const { getByTestId } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} onPickCell={() => { picks += 1; }} />,
    );
    const svg = getByTestId('atlas-svg-view');
    // Grab → move beyond the slop → release → click: this is a pan, not a pick.
    fireEvent.pointerDown(svg, { clientX: 100, clientY: 100, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(svg, { clientX: 140, clientY: 130, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerUp(svg, { pointerId: 1, pointerType: 'mouse' });
    fireEvent.click(svg, { clientX: 140, clientY: 130 });
    expect(picks).toBe(0);
  });

  it('a stray move after the drag is released does not crash (drag.current null-read regression)', () => {
    const { getByTestId, container } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} onPickCell={() => {}} />,
    );
    const svg = getByTestId('atlas-svg-view');
    // Grab → pan → release → a stray move arrives after onUp nulled drag.current.
    // The setView updater used to lazily read drag.current!.x → "reading 'x' of null".
    fireEvent.pointerDown(svg, { clientX: 100, clientY: 100, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(svg, { clientX: 140, clientY: 130, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerUp(svg, { pointerId: 1, pointerType: 'mouse' });
    expect(() => fireEvent.pointerMove(svg, { clientX: 180, clientY: 160, pointerId: 1, pointerType: 'mouse' })).not.toThrow();
    // Component survives (no error boundary swap): the atlas svg is still mounted.
    expect(container.querySelector('[data-testid="atlas-svg-view"]')).toBeTruthy();
  });

  // The world content group is drawn as <g transform="translate(x,y) scale(k)">.
  // Reading k back is how we assert the zoom level survived (or was refit).
  const readScale = (container: HTMLElement): number | null => {
    for (const g of Array.from(container.querySelectorAll('g'))) {
      const m = /scale\(([-\d.]+)\)/.exec(g.getAttribute('transform') ?? '');
      if (m) return parseFloat(m[1]);
    }
    return null;
  };

  it('zooms with visible controls and keyboard, then restores fit without changing layers', () => {
    const { container, getByRole, getByTestId } = render(<AtlasSvgView atlas={stub} width={300} height={300} />);
    const initial = readScale(container)!;
    fireEvent.click(getByRole('button', { name: /^Zoom in$/ }));
    expect(readScale(container)).toBeCloseTo(initial * 1.25);
    fireEvent.keyDown(getByTestId('atlas-svg-view'), { key: '-' });
    expect(readScale(container)).toBeCloseTo(initial);
    fireEvent.keyDown(getByTestId('atlas-svg-view'), { key: '+' });
    fireEvent.keyDown(getByTestId('atlas-svg-view'), { key: 'Home' });
    expect(readScale(container)).toBeCloseTo(initial);
    fireEvent.click(getByRole('button', { name: /^Zoom in$/ }));
    const prefs = localStorage.getItem('aralia.atlas.layerPrefs.v1:global');
    expect(prefs).not.toBeNull();
    fireEvent.click(getByRole('button', { name: /^Fit world$/ }));
    expect(readScale(container)).toBeCloseTo(initial);
    expect(localStorage.getItem('aralia.atlas.layerPrefs.v1:global')).toBe(prefs);
  });

  it('pans in SVG units, ignores other pointers, and leaves click jitter still', () => {
    const { container, getByTestId } = render(<AtlasSvgView atlas={stub} width={300} height={300} />);
    const svg = getByTestId('atlas-svg-view');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 150, height: 150 } as DOMRect);
    const world = () => Array.from(container.querySelectorAll('g')).find(g => g.getAttribute('transform')?.includes('scale('))!;
    const initial = world().getAttribute('transform');
    fireEvent.pointerDown(svg, { clientX: 50, clientY: 50, pointerId: 1, button: 0 });
    fireEvent.pointerMove(svg, { clientX: 52, clientY: 51, pointerId: 1 });
    expect(world().getAttribute('transform')).toBe(initial);
    fireEvent.pointerDown(svg, { clientX: 80, clientY: 80, pointerId: 2, button: 0 });
    fireEvent.pointerUp(svg, { pointerId: 2 });
    fireEvent.pointerMove(svg, { clientX: 70, clientY: 60, pointerId: 1 });
    expect(svg).toHaveStyle({ cursor: 'grabbing' });
    fireEvent.pointerUp(svg, { pointerId: 1 });
    expect(world().getAttribute('transform')).toBe('translate(40,20) scale(3)');
    expect(svg).toHaveStyle({ cursor: 'grab' });
  });

  it('canceled gestures cannot pick a destination and the next click still works', () => {
    const pick = vi.fn();
    const { getByTestId } = render(<AtlasSvgView atlas={stub} width={300} height={300} onPickCell={pick} />);
    const svg = getByTestId('atlas-svg-view');
    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 300, height: 300 } as DOMRect);
    fireEvent.pointerDown(svg, { clientX: 21, clientY: 21, pointerId: 1, button: 0 });
    fireEvent.pointerCancel(svg, { pointerId: 1 });
    fireEvent.click(svg, { clientX: 21, clientY: 21 });
    expect(pick).not.toHaveBeenCalled();
    fireEvent.pointerDown(svg, { clientX: 21, clientY: 21, pointerId: 1, button: 0 });
    fireEvent.pointerUp(svg, { pointerId: 1 });
    fireEvent.click(svg, { clientX: 21, clientY: 21 });
    expect(pick).toHaveBeenCalledTimes(1);
  });

  it('preserves the user zoom across a viewport-size change (Travel/Explore toggle no longer resets it)', () => {
    const { container, rerender } = render(<AtlasSvgView atlas={stub} width={300} height={300} />);
    const svg = container.querySelector('[data-testid="atlas-svg-view"]')!;
    const fitK = readScale(container)!;

    // Player zooms in with the wheel.
    fireEvent.wheel(svg, { deltaY: -100 });
    const zoomedK = readScale(container)!;
    expect(zoomedK).toBeGreaterThan(fitK);

    // Toggling Travel↔Explore grows the toolbar, shrinking the measured map area.
    // Simulate that height change: the zoom must be PRESERVED, not refit to fill.
    rerender(<AtlasSvgView atlas={stub} width={300} height={240} />);
    expect(readScale(container)!).toBeCloseTo(zoomedK, 5);
  });

  it('still auto-refits on a viewport change until the player takes control of the view', () => {
    const { container, rerender } = render(<AtlasSvgView atlas={stub} width={300} height={300} />);
    const k1 = readScale(container)!;
    // No manual zoom yet → a genuine size change should refit to the new viewport.
    rerender(<AtlasSvgView atlas={stub} width={600} height={600} />);
    expect(readScale(container)!).toBeGreaterThan(k1);
  });

  it('menu exposes a Map coloring section + an Info panel detail selector', () => {
    const { getByLabelText, getByTestId, getByText, queryByTestId } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} />,
    );
    expect(queryByTestId('atlas-info-verbosity')).toBeNull(); // panel closed initially
    const toggle = getByTestId('atlas-layers-toggle');
    expect(toggle).toHaveStyle({ minHeight: '44px' });
    fireEvent.click(toggle);
    const panel = getByTestId('atlas-layers-panel');
    expect(panel).toHaveStyle({ maxHeight: '248px', overflowY: 'auto' });
    expect(getByText('Map coloring')).toBeTruthy();
    expect(getByText('Info panel')).toBeTruthy();
    // The native inputs span their 44px rows so the visible layer choices are
    // playable in cramped atlas panes, not just technically selectable by label.
    expect(getByLabelText('Biomes')).toHaveStyle({ position: 'absolute', width: '100%', height: '100%' });
    expect(panel.querySelector('input[type="checkbox"]')).toHaveStyle({ position: 'absolute', width: '100%', height: '100%' });
    const select = getByTestId('atlas-info-verbosity') as HTMLSelectElement;
    expect(select).toHaveStyle({ minHeight: '44px' });
    expect(select.value).toBe('standard');
    fireEvent.change(select, { target: { value: 'full' } });
    expect(select.value).toBe('full');
    expect(getByTestId('atlas-layers-reset')).toHaveStyle({ minHeight: '44px' });
  });

  it('dismisses the layer menu with Escape or an outside pointer press', () => {
    const { getByTestId, queryByTestId } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} />,
    );
    const outerEscapeHandler = vi.fn();
    document.addEventListener('keydown', outerEscapeHandler, true);

    try {
      fireEvent.click(getByTestId('atlas-layers-toggle'));
      expect(queryByTestId('atlas-layers-panel')).toBeTruthy();
      fireEvent.keyDown(document, { key: 'Escape', bubbles: true, cancelable: true });
      expect(queryByTestId('atlas-layers-panel')).toBeNull();
      expect(outerEscapeHandler).not.toHaveBeenCalled();

      fireEvent.click(getByTestId('atlas-layers-toggle'));
      expect(queryByTestId('atlas-layers-panel')).toBeTruthy();
      fireEvent.pointerDown(document.body);
      expect(queryByTestId('atlas-layers-panel')).toBeNull();
    } finally {
      document.removeEventListener('keydown', outerEscapeHandler, true);
    }
  });

  it('caps the layer menu to the viewport space below its trigger', () => {
    const originalInnerHeight = window.innerHeight;
    const originalVisualViewport = window.visualViewport;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 640 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined });

    try {
      const { getByTestId } = render(
        <AtlasSvgView atlas={stub} width={300} height={240} />,
      );
      const toggle = getByTestId('atlas-layers-toggle');
      toggle.getBoundingClientRect = () => ({
        x: 220,
        y: 190,
        width: 62,
        height: 30,
        top: 190,
        right: 282,
        bottom: 220,
        left: 220,
        toJSON: () => ({}),
      });

      fireEvent.click(toggle);
      const panel = getByTestId('atlas-layers-panel');
      expect(panel).toHaveStyle({
        position: 'fixed',
        top: '224px',
      });
      expect(panel.style.overflowY).toBe('auto');
      expect(Number.parseFloat(panel.style.maxHeight)).toBeLessThanOrEqual(548);
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport });
    }
  });

  it('opens the layer menu upward when the trigger is near the viewport bottom', () => {
    const originalInnerHeight = window.innerHeight;
    const originalInnerWidth = window.innerWidth;
    const originalVisualViewport = window.visualViewport;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 640 });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined });

    try {
      const { getByTestId } = render(
        <AtlasSvgView atlas={stub} width={300} height={240} />,
      );
      const toggle = getByTestId('atlas-layers-toggle');
      toggle.getBoundingClientRect = () => ({
        x: 220,
        y: 462,
        width: 62,
        height: 44,
        top: 462,
        right: 282,
        bottom: 506,
        left: 220,
        toJSON: () => ({}),
      });

      fireEvent.click(toggle);

      // A small map inside a floating window can put the layer trigger near the
      // viewport bottom. The panel should escape the clipped atlas viewport and
      // sit in the available space above the trigger instead of exposing only
      // the first few rows.
      expect(getByTestId('atlas-layers-panel')).toHaveStyle({
        position: 'fixed',
        top: '270px',
        right: '38px',
        maxHeight: '188px',
        overflowY: 'auto',
      });
    } finally {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalVisualViewport });
    }
  });

  it('previews and commits the same coastal town cell, even when its glyph is nearer another cell', () => {
    const atlas = {
      graphWidth:100, graphHeight:100,
      biomesData:{color:['#000','#11aa33'],name:['Ocean','Grassland']},
      pack:{vertices:{p:[[40,40],[60,40],[60,60],[40,60]]},
        cells:{h:[50,50],v:[[0,1,2,3],[0,1,2,3]],biome:[1,1],p:[[50,50],[58,50]],burg:[0,1]},
        burgs:[null,{i:1,name:'Coastal Town',x:50,y:50,cell:1,population:20}]},
    } as unknown as ComponentProps<typeof AtlasSvgView>['atlas'];
    const route = vi.fn((cell:number)=>({cells:[0,cell],points:[[50,50],[58,50]] as Array<[number,number]>,miles:8,minutes:cell===1?120:60,danger:0.2}));
    const multi = vi.fn(()=>null);
    const pick=vi.fn();
    const {getByTestId,getByRole,queryByTestId}=render(<AtlasSvgView atlas={atlas} width={220} height={160} travelActive planRoute={route} planMultiModalRoute={multi} onPickCell={pick}/>);
    const svg=getByTestId('atlas-svg-view');
    vi.spyOn(svg,'getBoundingClientRect').mockReturnValue({left:0,top:0,width:220,height:160} as DOMRect);
    fireEvent.pointerMove(svg,{clientX:110,clientY:80});
    expect(getByTestId('atlas-travel-readout')).toHaveTextContent('To Coastal Town');
    expect(getByTestId('atlas-travel-readout')).toHaveTextContent('2h');
    expect(queryByTestId('atlas-legend')).toBeNull();
    expect(multi).toHaveBeenLastCalledWith(1);
    fireEvent.click(svg,{clientX:110,clientY:80});
    fireEvent.pointerMove(svg,{clientX:20,clientY:20});
    expect(getByTestId('atlas-travel-readout')).toHaveTextContent('To Coastal Town');
    expect(route).toHaveBeenLastCalledWith(1);
    fireEvent.click(getByRole('button',{name:'Travel here →'}));
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({i:1}));
  });

  it('opens clicked town details as a mobile overlay above the map help area', () => {
    const burgStub = {
      graphWidth: 100,
      graphHeight: 100,
      biomesData: { color: ['#000', '#11aa33'], name: ['Ocean', 'Grassland'] },
      pack: {
        vertices: { p: [[40, 40], [60, 40], [60, 60], [40, 60]] },
        cells: {
          h: [50],
          v: [[0, 1, 2, 3]],
          biome: [1],
          p: [[50, 50]],
          burg: [1],
        },
        burgs: [null, { i: 1, name: 'Oakleigh', x: 50, y: 50, cell: 0, population: 20 }],
      },
    } as any;
    const { getByTestId } = render(
      <AtlasSvgView atlas={burgStub} width={220} height={160} onPickCell={() => {}} />,
    );
    const svg = getByTestId('atlas-svg-view');
    svg.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 220,
      bottom: 160,
      width: 220,
      height: 160,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.click(svg, { clientX: 110, clientY: 80 });

    expect(getByTestId('atlas-town-card')).toHaveStyle({
      left: '8px',
      right: '8px',
      overflowY: 'auto',
      zIndex: '60',
      background: 'rgb(28, 20, 12)',
    });
    expect(getByTestId('atlas-town-card').querySelector('button[aria-label="Close town details"]')).toHaveStyle({
      minHeight: '44px',
      minWidth: '44px',
    });
  });

  it('budgets only one overview label in phone-sized map panes', () => {
    expect(labelBudgetForViewport(300, 220)).toBe(1);
    expect(labelBudgetForViewport(246, 228)).toBe(1);
    expect(labelBudgetForViewport(640, 360)).toBe(8);
  });

  it('renders a bounded fit hierarchy and progressively reveals exact minor burgs', () => {
    const tiers = Array.from({ length: 60 }, (_, index) => (
      index < 2 ? 'capital' : index < 20 ? 'city' : index < 40 ? 'town' : 'village'
    )) as Array<'capital' | 'city' | 'town' | 'village'>;
    const preparedModel: AtlasSvgModel = {
      width: 400,
      height: 200,
      // AtlasLayers always expects the canonical ocean/land slots even when a
      // focused UI fixture has no terrain paths to paint.
      layers: [
        { id: 'ocean', polygons: [] },
        { id: 'land', polygons: [], regions: [] },
      ],
      labels: [],
      burgs: tiers.map((tier, index) => ({
        id: index + 1,
        x: 10 + (index % 20) * 12,
        y: 10 + Math.floor(index / 20) * 20,
        cell: 1000 + index,
        name: `Burg ${index + 1}`,
        capital: tier === 'capital',
        tier,
      })),
    };
    const { getByTestId, queryAllByTestId } = render(
      <AtlasSvgView atlas={stub} preparedModel={preparedModel} width={600} height={300} />,
    );
    const svg = getByTestId('atlas-svg-view');

    // Fit view is capped at twelve political anchors on this viewport.
    expect(queryAllByTestId('atlas-burg')).toHaveLength(12);
    expect(queryAllByTestId('atlas-burg').every((node) => node.dataset.tier !== 'town')).toBe(true);

    // Six wheel steps cross the tactical town threshold. The DOM keeps the
    // canonical ids/cells rather than renumbering the visible subset.
    for (let step = 0; step < 6; step += 1) {
      fireEvent.wheel(svg, { deltaY: -120, clientX: 0, clientY: 0 });
    }
    const tactical = queryAllByTestId('atlas-burg');
    expect(tactical.length).toBeGreaterThan(12);
    expect(tactical.some((node) => node.dataset.tier === 'town')).toBe(true);
    expect(tactical.some((node) => node.dataset.tier === 'village')).toBe(false);
    expect(new Set(tactical.map((node) => node.dataset.burgId)).size).toBe(tactical.length);
    expect(tactical.every((node) => Number(node.dataset.cellId) >= 1000)).toBe(true);

    // Four more steps cross the close-view village threshold.
    for (let step = 0; step < 4; step += 1) {
      fireEvent.wheel(svg, { deltaY: -120, clientX: 0, clientY: 0 });
    }
    expect(queryAllByTestId('atlas-burg').some((node) => node.dataset.tier === 'village')).toBe(true);
  });

  it('map coloring is an exclusive radio: picking "None" replaces biomes with the neutral land base', () => {
    const { container, getByTestId, getByLabelText } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} />,
    );
    const hasFill = (f: string) =>
      Array.from(container.querySelectorAll('path')).some((p) => p.getAttribute('fill') === f);
    expect(hasFill('rgb(17,170,51)')).toBe(true);  // biome region shown by default
    expect(hasFill('#d9d2bd')).toBe(false); // no neutral base while biomes is the coloring

    fireEvent.click(getByTestId('atlas-layers-toggle'));    // open the panel
    fireEvent.click(getByLabelText('None (plain land)'));   // exclusive: deselects Biomes

    expect(hasFill('rgb(17,170,51)')).toBe(false); // biome region gone
    expect(hasFill('#d9d2bd')).toBe(true);  // land still drawn (neutral base) — never blank
  });

  it('the legend reports the active coloring and hides for the plain-land mode', () => {
    const { getByTestId, getByLabelText, queryByTestId } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} />,
    );
    expect(getByTestId('atlas-legend').textContent).toContain('Biomes');

    fireEvent.click(getByTestId('atlas-layers-toggle'));
    fireEvent.click(getByLabelText('None (plain land)'));
    expect(queryByTestId('atlas-legend')).toBeNull(); // nothing to explain in plain-land mode
  });

  it('disables a coloring mode that has no data on this map (empty ⇒ not a silent no-op)', () => {
    // The stub has no culture/religion/province/climate arrays, so those modes are empty.
    const { getByTestId, getByLabelText } = render(
      <AtlasSvgView atlas={stub} width={300} height={300} />,
    );
    fireEvent.click(getByTestId('atlas-layers-toggle'));
    const cultures = getByLabelText(/Cultures/) as HTMLInputElement;
    expect(cultures.disabled).toBe(true); // empty layer is disabled, not a dead toggle
    const states = getByLabelText(/States/) as HTMLInputElement;
    expect(states.disabled).toBe(true);   // no pack.states ⇒ States coloring disabled too
  });

  // A world with two land cells under one named state, for political-coloring tests.
  const statefulStub = {
    graphWidth: 100, graphHeight: 100,
    biomesData: { color: ['#000', '#11aa33'] },
    pack: {
      vertices: { p: [[0, 0], [10, 0], [10, 10], [0, 10]] },
      cells: { h: [50, 50], v: [[0, 1, 2], [0, 1, 2, 3]], biome: [1, 1], p: [[2, 2], [7, 7]], state: [1, 1] },
      states: [{ i: 0, name: 'Neutrals' }, { i: 1, name: 'Aralia', fullName: 'Kingdom of Aralia', color: '#cc4444' }],
    },
  } as any;

  it('States coloring fills land by state color and names the state in the legend swatch', () => {
    const { container, getByTestId, getByLabelText } = render(
      <AtlasSvgView atlas={statefulStub} width={300} height={300} />,
    );
    const hasFill = (f: string) =>
      Array.from(container.querySelectorAll('path')).some((p) => p.getAttribute('fill') === f);

    fireEvent.click(getByTestId('atlas-layers-toggle'));
    const states = getByLabelText(/States/) as HTMLInputElement;
    expect(states.disabled).toBe(false); // has pack.states ⇒ enabled
    fireEvent.click(states);

    expect(hasFill('#cc4444')).toBe(true);  // land painted by the state color
    expect(hasFill('#11aa33')).toBe(false); // biome coloring replaced (exclusive)
    // Named swatch (not the generic "each tint = one state" caption).
    const swatches = getByTestId('atlas-legend-swatches');
    expect(swatches.textContent).toContain('Kingdom of Aralia');
  });

  it('Danger overlay (PROTOTYPE) hatches threatened cells over the active coloring', () => {
    // Cell 1 is the lone land cell (like the base stub) and hosts a war ⇒ the
    // danger overlay should hatch it while the biome coloring stays underneath.
    const dangerStub = {
      graphWidth: 100, graphHeight: 100,
      biomesData: { color: ['#000', '#11aa33'] },
      pack: {
        vertices: { p: [[0, 0], [10, 0], [10, 10], [0, 10]] },
        cells: { h: [5, 50], v: [[0, 1, 2], [0, 1, 2, 3]], biome: [0, 1], p: [[2, 2], [7, 7]], c: [[1], [0]] },
        zones: [{ type: 'Invasion', cells: [1] }],
      },
    } as any;
    const { container, getByTestId, getByLabelText } = render(
      <AtlasSvgView atlas={dangerStub} width={300} height={300} />,
    );
    const hatched = () =>
      Array.from(container.querySelectorAll('polygon')).filter((p) => (p.getAttribute('fill') || '').includes('danger-hatch')).length;
    expect(hatched()).toBe(0); // off by default

    fireEvent.click(getByTestId('atlas-layers-toggle'));
    const danger = getByLabelText(/Danger/) as HTMLInputElement;
    expect(danger.disabled).toBe(false); // has a zone ⇒ enabled
    fireEvent.click(danger);
    expect(hatched()).toBeGreaterThan(0); // threatened cell(s) now hatched
    // Danger is a feature toggle (blends), so the biome coloring is still present.
    expect(Array.from(container.querySelectorAll('path')).some((p) => (p.getAttribute('fill') ?? '').startsWith('rgb('))).toBe(true);
  });

  it('persists layer prefs per scope (different worlds remember different colorings)', () => {
    // World A: switch to None and remember it.
    const a = render(<AtlasSvgView atlas={stub} width={300} height={300} prefsScope="world-A" />);
    fireEvent.click(a.getByTestId('atlas-layers-toggle'));
    fireEvent.click(a.getByLabelText('None (plain land)'));
    a.unmount();

    // World B (different scope) opens at the default coloring, not World A's choice.
    const b = render(<AtlasSvgView atlas={stub} width={300} height={300} prefsScope="world-B" />);
    expect(b.getByTestId('atlas-legend').textContent).toContain('Biomes');
    b.unmount();

    // Reopening World A restores its remembered None mode (legend hidden).
    const a2 = render(<AtlasSvgView atlas={stub} width={300} height={300} prefsScope="world-A" />);
    expect(a2.queryByTestId('atlas-legend')).toBeNull();
  });
  it('renders segmented multimodal travel legs and the composite readout', () => {
    const multimodalRoute: MultiModalRoute = {
      cells: [0, 1, 2],
      points: [[2, 2], [5, 5], [7, 7]],
      segments: [
        { kind: 'land', points: [[2, 2], [5, 5]] },
        { kind: 'sea', points: [[5, 5], [7, 7]] },
      ],
      miles: 4,
      landMiles: 2,
      seaMiles: 2,
      minutes: 200,
      danger: 0.4,
    };
    const { container } = render(
      <AtlasSvgView
        atlas={stub}
        width={300}
        height={300}
        travelActive
        planRoute={() => null}
        planMultiModalRoute={() => multimodalRoute}
      />,
    );

    const svg = container.querySelector('[data-testid="atlas-svg-view"]')!;
    svg.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 300,
      width: 300, height: 300,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.pointerMove(svg, { clientX: 150, clientY: 150, pointerId: 1, pointerType: 'mouse' });

    expect(container.querySelectorAll('[data-testid="atlas-travel-segment-land"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid="atlas-travel-segment-sea"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-testid="atlas-harbor-marker"]')).toHaveLength(1);
    expect(container.querySelector('[data-testid="atlas-travel-readout"]')?.textContent).toContain('2.0 mi land');
    expect(container.querySelector('[data-testid="atlas-travel-readout"]')?.textContent).toContain('2.0 mi sea');
  });

  it('renders a tender leg with its own muted dotted style, distinct from sea and land', () => {
    const multimodalRoute: MultiModalRoute = {
      cells: [0, 1, 2, 3],
      points: [[2, 2], [5, 5], [7, 7], [7.3, 7.3]],
      segments: [
        { kind: 'land', points: [[2, 2], [5, 5]] },
        { kind: 'sea', points: [[5, 5], [7, 7]] },
        { kind: 'tender', points: [[7, 7], [7.3, 7.3]] },
      ],
      miles: 4.3,
      landMiles: 2,
      seaMiles: 2,
      tenderMiles: 0.3,
      minutes: 210,
      danger: 0.4,
    };
    const { container } = render(
      <AtlasSvgView
        atlas={stub}
        width={300}
        height={300}
        travelActive
        planRoute={() => null}
        planMultiModalRoute={() => multimodalRoute}
      />,
    );

    const svg = container.querySelector('[data-testid="atlas-svg-view"]')!;
    svg.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 300,
      width: 300, height: 300,
      toJSON: () => ({}),
    } as DOMRect);
    fireEvent.pointerMove(svg, { clientX: 150, clientY: 150, pointerId: 1, pointerType: 'mouse' });

    const tenderSeg = container.querySelector('[data-testid="atlas-travel-segment-tender"]')!;
    expect(tenderSeg).not.toBeNull();
    expect(tenderSeg.getAttribute('stroke')).toBe('#cbb48f');
    expect(tenderSeg.getAttribute('stroke-dasharray')).toBe('0.5 3');
    // Distinct from the sea leg (cyan '2 5') and the land leg ('6 4').
    const seaSeg = container.querySelector('[data-testid="atlas-travel-segment-sea"]')!;
    expect(seaSeg.getAttribute('stroke')).toBe('#38bdf8');
    expect(seaSeg.getAttribute('stroke-dasharray')).toBe('2 5');
    const landSeg = container.querySelector('[data-testid="atlas-travel-segment-land"]')!;
    expect(landSeg.getAttribute('stroke-dasharray')).toBe('6 4');
    expect(tenderSeg.getAttribute('stroke')).not.toBe(seaSeg.getAttribute('stroke'));
    expect(tenderSeg.getAttribute('stroke')).not.toBe(landSeg.getAttribute('stroke'));
    // Readout shows the tender distance alongside land + sea.
    expect(container.querySelector('[data-testid="atlas-travel-readout"]')?.textContent).toContain('0.3 mi tender');
  });

  // The 3D HUD "Cell Map" button sets a one-shot module signal, then opens this
  // map. AtlasSvgView consumes it on mount and centers on the player marker —
  // proven here without a full game world (the dev-start flows that lack a
  // player marker leave the live build unverifiable, so the contract is pinned
  // by a unit test instead).
  describe('map-center-on-player signal (3D HUD "Cell Map")', () => {
    // The player marker is drawn in SCREEN space at translate(markerX*k+viewX, …),
    // so a centered map puts it at the exact viewport middle (width/2, height/2),
    // independent of the zoom level chosen.
    const markerScreenPos = (container: HTMLElement) => {
      const el = container.querySelector('[data-testid="atlas-player-marker"]');
      const m = /translate\(([-\d.]+),\s*([-\d.]+)\)/.exec(el?.getAttribute('transform') ?? '');
      return m ? { x: parseFloat(m[1]), y: parseFloat(m[2]) } : null;
    };

    beforeEach(() => { consumeMapCenterOnPlayer(); }); // clear any stray request

    it('without the signal, the map opens at fit-view (marker NOT centered)', () => {
      const { container } = render(
        <AtlasSvgView atlas={stub} width={300} height={300} marker={{ x: 7, y: 7 }} />,
      );
      const p = markerScreenPos(container)!;
      expect(p).not.toBeNull();
      expect(Math.hypot(p.x - 150, p.y - 150)).toBeGreaterThan(20); // off-center at fit
    });

    it('with the signal set before open, the player cell is centered in the viewport', () => {
      requestMapCenterOnPlayer();
      const { container } = render(
        <AtlasSvgView atlas={stub} width={300} height={300} marker={{ x: 7, y: 7 }} />,
      );
      const p = markerScreenPos(container)!;
      expect(p.x).toBeCloseTo(150, 0); // viewport center x
      expect(p.y).toBeCloseTo(150, 0); // viewport center y
    });

    it('consumes the request once: a second open (no new request) is fit-view again', () => {
      requestMapCenterOnPlayer();
      const first = render(
        <AtlasSvgView atlas={stub} width={300} height={300} marker={{ x: 7, y: 7 }} />,
      );
      expect(markerScreenPos(first.container)!.x).toBeCloseTo(150, 0);
      first.unmount();

      const second = render(
        <AtlasSvgView atlas={stub} width={300} height={300} marker={{ x: 7, y: 7 }} />,
      );
      const p = markerScreenPos(second.container)!;
      expect(Math.hypot(p.x - 150, p.y - 150)).toBeGreaterThan(20); // one-shot consumed
    });

    it('with the signal but no marker, it no-ops (no crash, fit-view)', () => {
      requestMapCenterOnPlayer();
      const { container } = render(<AtlasSvgView atlas={stub} width={300} height={300} />);
      // No marker → centerOnPlayer guards out; the map still renders.
      expect(container.querySelector('[data-testid="atlas-svg-view"]')).toBeTruthy();
      expect(container.querySelector('[data-testid="atlas-player-marker"]')).toBeNull();
    });
  });
});
