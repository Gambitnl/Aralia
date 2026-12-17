import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detachedSitesInOrder, useStagedSiteCount } from '../useStagedSiteCount';

afterEach(() => vi.unstubAllGlobals());

function frameHarness() {
  const pending = new Map<number, FrameRequestCallback>();
  let seq = 0;
  const raf = vi.fn((cb: FrameRequestCallback) => { pending.set(++seq, cb); return seq; });
  vi.stubGlobal('requestAnimationFrame', raf);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id));
  return { raf, pending, tick() {
    const next = [...pending.values()];
    pending.clear();
    act(() => next.forEach(cb => cb(0)));
  } };
}

describe('distant detached-site staging', () => {
  it('schedules no frames for fully batched sites and keeps the original detached ordering', () => {
    const { raf } = frameHarness();
    type Site = { id: string; markerOnly?: boolean };
    const batched: Site[] = Array.from({ length: 48 }, (_, index) => ({ id: 'shell-' + index }));
    const props: Site[] = Array.from({ length: 8 }, (_, index) => ({ id: 'prop-' + index }));
    const all = batched.flatMap((site, index) => index % 6 === 0
      ? [site, props[index / 6], { id: 'marker-' + index, markerOnly: true }]
      : [site]);
    expect(detachedSitesInOrder(batched, batched)).toEqual([]);
    const detached = detachedSitesInOrder(all, batched);
    expect(detached).toEqual(props);
    const frames = renderHook(({ count }) => useStagedSiteCount(count, false), { initialProps: { count: 0 } });
    expect(frames.result.current).toBe(Infinity);
    frames.unmount();
    const mixed = renderHook(() => useStagedSiteCount(detached.length, false));
    expect(detached.slice(0, mixed.result.current)).toEqual(props);
    expect(raf).not.toHaveBeenCalled();
  });

  it('adds at most 12 detached sites per frame and completes without a trailing frame', () => {
    const { raf, pending, tick } = frameHarness();
    const counts: number[] = [];
    const view = renderHook(({ count }) => {
      const shown = useStagedSiteCount(count, false);
      counts.push(shown);
      return shown;
    }, { initialProps: { count: 29 } });
    expect(view.result.current).toBe(12);
    tick();
    expect(view.result.current).toBe(24);
    tick();
    expect(view.result.current).toBe(Infinity);
    expect(counts).toEqual([12, 24, Infinity]);
    expect(raf).toHaveBeenCalledTimes(2);
    expect(pending.size).toBe(0);
    view.rerender({ count: 45 });
    expect(view.result.current).toBe(Infinity);
    expect(raf).toHaveBeenCalledTimes(2);
  });

  it('shows the active chunk immediately and cancels outstanding far work on approach', () => {
    const { pending } = frameHarness();
    const view = renderHook(({ near }) => useStagedSiteCount(25, near), { initialProps: { near: false } });
    expect(pending.size).toBe(1);
    view.rerender({ near: true });
    expect(view.result.current).toBe(Infinity);
    expect(pending.size).toBe(0);
    view.rerender({ near: false });
    expect(view.result.current).toBe(Infinity);
  });
});
