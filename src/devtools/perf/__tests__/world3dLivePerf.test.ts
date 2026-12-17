/**
 * @file world3dLivePerf.test.ts
 *
 * Tests the dedicated Live Gameplay FPS tracker (`world3dLivePerf.ts`) and its
 * rendering inside `PerfOverlayView`:
 *   1. Summing multiple villager/gameplay callbacks into one per-frame span and
 *      resetting cleanly for the next frame.
 *   2. Ranking gameplay JS spans, shadow passes, draw passes, React work, and
 *      triangle hogs into a clear headline bottleneck verdict.
 *   3. Hiding irrelevant non-gameplay `Page (all drawing)` tabs during live
 *      World3D play while rendering `LIVE GAMEPLAY TRACKER` up front.
 */

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquirePerfSession, clearPerfSessions } from '../perfRegistry';
import { PAGE_PERF_ID } from '../pageFrameProbe';
import { PerfOverlayView } from '../PerfOverlay';
import {
  beginWorld3DWork,
  buildLiveGameplaySummary,
  cutResidentWorkPhase,
  endWorld3DWork,
  flushWorld3DFrameWork,
  publishWorld3DGameplayCensus,
  ResidentWorkPhase,
  resetWorld3DLivePerfForTests,
} from '../world3dLivePerf';

beforeEach(() => {
  resetWorld3DLivePerfForTests();
  clearPerfSessions();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetWorld3DLivePerfForTests();
  clearPerfSessions();
  localStorage.clear();
});

describe('world3dLivePerf', () => {
  it('sums multi-actor gameplay work into one per-frame span and resets each frame', () => {
    const session = acquirePerfSession('world3d', 'Live Gameplay');
    const nowSpy = vi.spyOn(performance, 'now');
    let t = 100;
    nowSpy.mockImplementation(() => t);

    // Simulate 12 villagers each spending 1.5 ms inside one frame (= 18 ms total).
    for (let i = 0; i < 12; i++) {
      const started = beginWorld3DWork();
      t += 1.5;
      endWorld3DWork('gameplay: villager rigs', started);
    }
    const camStart = beginWorld3DWork();
    t += 0.5;
    endWorld3DWork('gameplay: camera', camStart);

    flushWorld3DFrameWork(null);

    const snapAfterFrame1 = session.snapshot(t);
    const villagerSpan = snapAfterFrame1.spans.find((s) => s.name === 'gameplay: villager rigs');
    const camSpan = snapAfterFrame1.spans.find((s) => s.name === 'gameplay: camera');
    expect(villagerSpan?.ms).toBeCloseTo(18.0, 2);
    expect(camSpan?.ms).toBeCloseTo(0.5, 2);
    expect(session.takeSpanFrameMs()).toBeCloseTo(18.5, 2);

    // Frame 2 with zero calls must flush cleanly without carrying Frame 1 values forward.
    session.reset();
    flushWorld3DFrameWork(null);
    const snapAfterFrame2 = session.snapshot(t + 16);
    expect(snapAfterFrame2.spans).toEqual([]);
  });

  it('separately attributes resident simulation, detailed-body selection, and labels without double counting', () => {
    const session = acquirePerfSession('world3d', 'Live Gameplay');
    let t = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => t);
    const record = (bucket: Parameters<typeof endWorld3DWork>[0], ms: number) => {
      const start = beginWorld3DWork();
      t += ms;
      endWorld3DWork(bucket, start);
    };
    record('gameplay: resident movement', 20);
    record('gameplay: resident body selection', 5);
    record('gameplay: resident labels', 2);
    flushWorld3DFrameWork(null);
    const snapshot = session.snapshot(t);
    expect(snapshot.spans).toEqual(expect.arrayContaining([
      { name: 'gameplay: resident movement', ms: 20 },
      { name: 'gameplay: resident body selection', ms: 5 },
      { name: 'gameplay: resident labels', ms: 2 },
    ]));
    expect(session.takeSpanFrameMs()).toBeCloseTo(27);
    expect(buildLiveGameplaySummary(snapshot, 17).causes.map(cause => cause.label)).toEqual(expect.arrayContaining([
      'Resident routines & movement', 'Resident detail selection', 'Resident name labels',
    ]));
  });

  it('records only the peak same-frame resident detail in the census and never adds new spans', () => {
    const session = acquirePerfSession('world3d', 'Live Gameplay');
    const scene = {} as Parameters<typeof publishWorld3DGameplayCensus>[1];
    let t = 100;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => t);
    expect(cutResidentWorkPhase(ResidentWorkPhase.Schedule, -1)).toBe(-1);
    expect(clock).not.toHaveBeenCalled();
    const actor = (phase: ResidentWorkPhase, duration: number) => {
      const start = beginWorld3DWork();
      t += 2;
      const middle = cutResidentWorkPhase(ResidentWorkPhase.Schedule, start);
      t += duration;
      cutResidentWorkPhase(phase, middle);
      endWorld3DWork('gameplay: resident movement', start);
    };
    actor(ResidentWorkPhase.Interior, 10);
    actor(ResidentWorkPhase.MarketPrep, 5);
    flushWorld3DFrameWork(null);
    expect(session.takeSpanFrameMs()).toBe(19);
    actor(ResidentWorkPhase.YieldWalk, 2);
    flushWorld3DFrameWork(null);
    expect(session.takeSpanFrameMs()).toBe(4);
    publishWorld3DGameplayCensus(null, scene, 1, 200);
    expect(session.snapshot(t).stats.find(s => s.name === 'gameplay:resident-phases')?.value).toBe(
      'peak resident frame @119.0 ms: 19.0 ms inclusive, 2 actor callbacks; schedule/receipt 4.0 ms (2), street 0.0 ms (0), market 0.0 ms (0), interior 10.0 ms (1), yield/walk 0.0 ms (0), placement 0.0 ms (0), routine log 0.0 ms (0), ledger 0.0 ms (0), market preparation 5.0 ms (1)',
    );
    actor(ResidentWorkPhase.Market, 3);
    flushWorld3DFrameWork(null);
    publishWorld3DGameplayCensus(null, scene, 1, 1300);
    expect(session.snapshot(t).stats.find(s => s.name === 'gameplay:resident-phases')?.value).toContain(
      '5.0 ms inclusive, 1 actor callbacks; schedule/receipt 2.0 ms (1), street 0.0 ms (0), market 3.0 ms (1), interior 0.0 ms (0)',
    );
  });

  it('ranks top gameplay FPS causes, shadow calls, and rolled-up triangle hogs', () => {
    const session = acquirePerfSession('world3d', 'Live Gameplay');
    const base = session.snapshot();
    const reading = {
      ...base,
      live: true,
      api: 'webgpu' as const,
      frame: { ...base.frame, samples: 16, fps: 14, meanMs: 71.5, p95Ms: 140, worstMs: 145 },
      gpu: { ...base.gpu, meanMs: 19.7, worstMs: 32 },
      counters: { ...base.counters, drawCalls: 557, triangles: 8_200_000 },
      surface: { width: 1400, height: 1200, dpr: 1 },
      spans: [
        { name: 'gameplay: villager rigs', ms: 26.4 },
        { name: 'gameplay: villager bounds', ms: 4.1 },
        { name: 'gameplay: crowd agents', ms: 2.8 },
      ],
      cpuParts: [
        { name: 'draw: 557 objects → 2048×2048 target', ms: 22.1 },
        { name: 'draw: 557 objects → output', ms: 11.4 },
        { name: 'page script before the first draw', ms: 3.2 },
      ],
      renderWork: {
        supported: true,
        frames: 16,
        groups: [{ name: 'world3d:site-building [shadow]', ms: 12.1, calls: 428 }],
      },
      scene: {
        meshes: 557,
        instances: 3020,
        triangles: 14_000_000,
        shadowMeshes: 430,
        shadowTriangles: 2_500_000,
        geometries: 180,
        materials: 45,
        families: [
          { family: 'world3d:bushes:Common Box:foliage', meshes: 1, instances: 800, triangles: 3_300_000, shadowMeshes: 0, shadowTriangles: 0 },
          { family: 'world3d:bushes:Satsuki Azalea:foliage', meshes: 1, instances: 400, triangles: 1_500_000, shadowMeshes: 0, shadowTriangles: 0 },
          { family: 'sites', meshes: 185, instances: 185, triangles: 1_500_000, shadowMeshes: 185, shadowTriangles: 1_500_000 },
        ],
      },
      stats: [
        { name: 'gameplay:chunks', value: '81 loaded' },
        { name: 'gameplay:wildkin', value: '13 Wildkin (2,119 bones)' },
        { name: 'gameplay:villagers', value: '12 mounted · 12 rig ticks (26.4 ms rigs · 4.1 ms bounds)' },
        { name: 'gameplay:motionbricks', value: 'live · idle_natural (1c, 610ms)' },
      ],
    };

    const summary = buildLiveGameplaySummary(reading, 25);
    expect(summary.headline).toContain('Villager Wildkin rigs');
    expect(summary.causes[0].label).toBe('Villager Wildkin rigs');
    expect(summary.causes[0].ms).toBeCloseTo(26.4, 1);
    expect(summary.causes[1].label).toBe('Shadow map pass');
    expect(summary.causes[1].detail).toContain('428 shadow draws');
    expect(summary.triangleHogs[0].label).toBe('Bushes');
    expect(summary.triangleHogs[0].triangles).toBe(4_800_000);
    expect(summary.metrics.chunks).toBe('81 loaded');
    expect(summary.metrics.motionBricks).toContain('idle_natural');
  });

  it('hides Page (all drawing) by default in PerfOverlayView when Live Gameplay is active', () => {
    localStorage.setItem('aralia.perfHud', 'panel');
    const pageSession = acquirePerfSession(PAGE_PERF_ID, 'Page (all drawing)');
    const worldSession = acquirePerfSession('world3d', 'Live Gameplay');

    const baseWorld = worldSession.snapshot();
    const basePage = pageSession.snapshot();
    vi.spyOn(worldSession, 'snapshot').mockReturnValue({
      ...baseWorld,
      live: true,
      frame: { ...baseWorld.frame, samples: 12, fps: 14, meanMs: 71.4, p95Ms: 100, worstMs: 120 },
      spans: [{ name: 'gameplay: villager rigs', ms: 21.5 }],
      cpuParts: [{ name: 'draw: 557 objects → 2048×2048 target', ms: 18.0 }],
    });
    vi.spyOn(pageSession, 'snapshot').mockReturnValue({
      ...basePage,
      live: true,
      frame: { ...basePage.frame, samples: 12, fps: 14, meanMs: 71.4, p95Ms: 100, worstMs: 120 },
    });

    render(React.createElement(PerfOverlayView));

    expect(screen.getByTestId('perf-live-gameplay')).toBeTruthy();
    expect(screen.getByText(/LIVE GAMEPLAY TRACKER/)).toBeTruthy();
    expect(screen.getAllByText(/Villager Wildkin rigs/).length).toBeGreaterThanOrEqual(1);

    // Non-gameplay page tracker tab stays hidden until explicitly toggled.
    expect(screen.queryByRole('button', { name: 'Page (all drawing)' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '+ page tracker' }));
    expect(screen.getByRole('button', { name: 'Page (all drawing)' })).toBeTruthy();
  });

  it('deduplicates multi-count shadow/draw cpuParts and sorts strictly descending', () => {
    const session = acquirePerfSession('world3d', 'Live Gameplay');
    const base = session.snapshot();
    const summary = buildLiveGameplaySummary({
      ...base,
      live: true,
      frame: { ...base.frame, samples: 10, fps: 11, meanMs: 93, p95Ms: 162, worstMs: 162 },
      counters: { ...base.counters, drawCalls: 1631, triangles: 29_500_000 },
      spans: [
        { name: 'gameplay: villager bounds', ms: 76.1 },
        { name: 'gameplay: villager rigs', ms: 4.9 },
      ],
      cpuParts: [
        { name: 'draw: 442 objects → 2048×2048 target', ms: 30.1 },
        { name: 'draw: 572 objects → 2048×2048 target', ms: 26.3 },
        { name: 'draw: 468 objects → 2048×2048 target', ms: 32.0 },
        { name: 'draw: 1631 objects → output', ms: 19.9 },
        { name: 'draw: 1640 objects → output', ms: 18.1 },
      ],
      renderWork: {
        supported: true,
        frames: 10,
        groups: [{ name: 'world3d:site-building [shadow]', ms: 12.1, calls: 468 }],
      },
    }, 17);

    const keys = summary.causes.map((c) => `${c.category}:${c.label}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(summary.causes[0].label).toBe('Villager mesh bounds');
    expect(summary.causes[0].ms).toBeCloseTo(76.1, 1);

    const shadowRows = summary.causes.filter((c) => c.label === 'Shadow map pass');
    expect(shadowRows).toHaveLength(1);
    expect(shadowRows[0].ms).toBeCloseTo((30.1 + 26.3 + 32.0) / 3, 2);

    const mainDrawRows = summary.causes.filter((c) => c.label === 'Main scene draw');
    expect(mainDrawRows).toHaveLength(1);
    expect(mainDrawRows[0].ms).toBeCloseTo((19.9 + 18.1) / 2, 2);

    for (let i = 1; i < summary.causes.length; i++) {
      expect(summary.causes[i - 1].ms).toBeGreaterThanOrEqual(summary.causes[i].ms);
    }
  });

  it('keeps timer file:line provenance, render passes, draw groups, and tracker overhead in summary and UI', () => {
    localStorage.setItem('aralia.perfHud', 'panel');
    const worldSession = acquirePerfSession('world3d', 'Live Gameplay');
    const base = worldSession.snapshot();
    const reading = {
      ...base,
      live: true,
      api: 'webgpu' as const,
      frame: { ...base.frame, samples: 12, fps: 19, meanMs: 53.2, p95Ms: 90, worstMs: 92 },
      counters: { ...base.counters, drawCalls: 766, triangles: 17_900_000 },
      passes: [
        {
          key: 'main',
          name: 'MainScenePass',
          kind: 'render' as const,
          depth: 0,
          sceneKey: 1,
          target: 'output',
          cpuMs: 12.4,
          gpuMs: 14.2,
          triangles: 14_500_000,
          drawCalls: 620,
          lines: 0,
          points: 0,
          runShare: 1,
        },
        {
          key: 'shadow',
          name: 'SunShadowCascade0',
          kind: 'shadow' as const,
          depth: 1,
          sceneKey: 1,
          target: '2048x2048',
          cpuMs: 6.1,
          gpuMs: 4.9,
          triangles: 2_100_000,
          drawCalls: 104,
          lines: 0,
          points: 0,
          runShare: 1,
        },
      ],
      renderWork: {
        supported: true,
        frames: 12,
        groups: [
          { name: 'world3d:bushes:Common Box:foliage', ms: 4.8, calls: 24 },
          { name: 'world3d:site-building [shadow]', ms: 3.9, calls: 104 },
        ],
      },
      attribution: {
        windowMs: 1000,
        frames: 12,
        meanFrameMs: 53.2,
        callbackMs: 12,
        outsideScriptMs: 8,
        browserRenderingMs: 0,
        unknownMs: 0,
        browserCoverage: 'long-animation-frame' as const,
        gaps: [],
        sources: [
          { name: 'setTimeout: flushChunks in World3DScene.tsx?t=12345:1862', ms: 10.8, source: 'event' as const },
          { name: 'MessagePort message: performWorkUntilDeadline in chunk-XYZ.js:420', ms: 5.2, source: 'browser' as const },
        ],
      },
      toolOverhead: [
        { kind: 'probe' as const, totalMs: 24, calls: 100, meanMs: 0.24, windowMs: 10_000 },
      ],
      scene: {
        meshes: 766,
        instances: 2000,
        triangles: 17_900_000,
        shadowMeshes: 104,
        shadowTriangles: 2_100_000,
        geometries: 140,
        materials: 40,
        families: [
          { family: 'world3d:trees:English Oak', meshes: 1, instances: 300, triangles: 6_200_000, shadowMeshes: 1, shadowTriangles: 900_000 },
          { family: 'world3d:bushes:Common Box', meshes: 1, instances: 500, triangles: 3_800_000, shadowMeshes: 0, shadowTriangles: 0 },
          { family: 'ground-props', meshes: 10, instances: 10, triangles: 1_900_000, shadowMeshes: 0, shadowTriangles: 0 },
          { family: 'world3d:understory:sapling', meshes: 1, instances: 400, triangles: 1_900_000, shadowMeshes: 0, shadowTriangles: 0 },
          { family: 'sites', meshes: 10, instances: 10, triangles: 1_500_000, shadowMeshes: 5, shadowTriangles: 1_200_000 },
          { family: 'world3d:water:river', meshes: 2, instances: 2, triangles: 400_000, shadowMeshes: 0, shadowTriangles: 0 },
        ],
      },
    };

    const summary = buildLiveGameplaySummary(reading, 17);
    expect(summary.renderPasses).toHaveLength(2);
    expect(summary.renderPasses[0].name).toBe('Main scene');
    expect(summary.drawCallGroups).toHaveLength(2);
    expect(summary.timerAndPageSources[0].label).toBe('Timer · World3DScene.tsx:1862');
    expect(summary.timerAndPageSources[0].rawSource).toContain('World3DScene.tsx:1862');
    expect(summary.triangleHogs).toHaveLength(6);
    expect(summary.metrics.trackerOverhead).toContain('2.4 ms/s');

    vi.spyOn(worldSession, 'snapshot').mockReturnValue(reading);
    render(React.createElement(PerfOverlayView));
    expect(screen.getByText(/RENDER PASSES/)).toBeTruthy();
    expect(screen.getByText(/TOP DRAW-CALL GROUPS/)).toBeTruthy();
    expect(screen.getByText(/TIMERS & PAGE WORK/)).toBeTruthy();
    expect(screen.getAllByText(/World3DScene\.tsx:1862/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/Main scene/).length).toBeGreaterThanOrEqual(1);
  });

  it('aggregates per-species vegetation draw groups and prefers live inventory.groups for triangle hogs', () => {
    const session = acquirePerfSession('world3d', 'Live Gameplay');
    const base = session.snapshot();
    const summary = buildLiveGameplaySummary({
      ...base,
      live: true,
      renderWork: {
        supported: true,
        frames: 10,
        groups: [
          { name: 'world3d:bushes:Common Box:foliage', ms: 3.1, calls: 1 },
          { name: 'world3d:bushes:Satsuki Azalea:foliage', ms: 2.2, calls: 1 },
          { name: 'world3d:site-building [shadow]', ms: 3.9, calls: 104 },
        ],
      },
      inventory: {
        at: 1000,
        tookMs: 1.1,
        objects: 1400,
        mountedTriangles: 16_000_000,
        inViewTriangles: 14_000_000,
        unnamed: [],
        scenes: [],
        nearestWater: null,
        waterNamed: false,
        groups: [
          { name: 'world3d:trees:English Oak', source: 'name', meshes: 1, instances: 200, triangles: 9_000_000, inViewTriangles: 8_500_000, shadowCasters: 1 },
          { name: 'world3d:bushes:Common Box', source: 'name', meshes: 1, instances: 400, triangles: 4_000_000, inViewTriangles: 3_500_000, shadowCasters: 0 },
        ],
      },
      scene: {
        meshes: 500,
        instances: 600,
        triangles: 5_000_000,
        shadowMeshes: 10,
        shadowTriangles: 900_000,
        geometries: 50,
        materials: 20,
        families: [
          { family: 'world3d:trees:English Oak', meshes: 1, instances: 200, triangles: 700_000, shadowMeshes: 1, shadowTriangles: 700_000 },
        ],
      },
    }, 17);

    const bushDraw = summary.drawCallGroups.find((g) => g.name === 'bushes' && !g.isShadow);
    expect(bushDraw?.ms).toBeCloseTo(5.3, 1);
    expect(bushDraw?.calls).toBe(2);
    expect(summary.triangleHogs[0].label).toBe('Trees');
    expect(summary.triangleHogs[0].triangles).toBe(9_000_000);
    expect(summary.triangleHogs[0].shadowTriangles).toBe(700_000);
  });

  it('gives CPU-vs-GPU headline diagnosis, strips group noise, and filters tracker self-sources', () => {
    const session = acquirePerfSession('world3d', 'Live Gameplay');
    const base = session.snapshot();
    const summary = buildLiveGameplaySummary({
      ...base,
      live: true,
      frame: { ...base.frame, samples: 20, fps: 34, meanMs: 29.0, p95Ms: 81.6, worstMs: 84.1 },
      cpuMs: 22.4,
      gpu: { ...base.gpu, meanMs: 15.0, worstMs: 16.5 },
      spans: [{ name: 'gameplay: resident body selection', ms: 4.4 }],
      passes: [
        { key: 'main', name: '355 objects', kind: 'render' as const, depth: 0, sceneKey: 1, target: 'output', cpuMs: 12.1, gpuMs: 12.7, drawCalls: 307, triangles: 11_000_000, lines: 0, points: 0, runShare: 1 },
        { key: 'smaa', name: 'world3d:post:SMAA input composite', kind: 'render' as const, depth: 0, sceneKey: 2, target: 'full target', cpuMs: 0.3, gpuMs: 1.6, drawCalls: 1, triangles: 1, lines: 0, points: 0, runShare: 1 },
      ],
      renderWork: {
        supported: true,
        frames: 20,
        groups: [
          { name: 'world3d:post:SMAA input composite [within Mesh · Node · Buffer → SMAANode.edges]', ms: 2.7, calls: 1 },
          { name: 'world3d:prepOnly', ms: 1.8, calls: 0 },
        ],
      },
      attribution: {
        windowMs: 1000,
        frames: 20,
        meanFrameMs: 29.0,
        callbackMs: 22.4,
        outsideScriptMs: 5.3,
        browserRenderingMs: 0,
        unknownMs: 1.8,
        browserCoverage: 'long-animation-frame' as const,
        gaps: [],
        sources: [
          { name: 'MessagePort.onmessage in pageWorkProbe.ts:88', ms: 1.4, source: 'browser' as const },
          { name: 'MessagePort message: performWorkUntilDeadline in chunk-XYZ.js:150', ms: 3.3, source: 'browser' as const },
        ],
      },
    }, 20);

    expect(summary.headline).toContain('CPU-bound (22.4 ms CPU vs 15.0 ms GPU)');
    expect(summary.causes.some((c) => c.detail.includes('Main scene 12.7 ms'))).toBe(true);
    expect(summary.drawCallGroups[0].name).toBe('SMAA post-process');
    expect(summary.timerAndPageSources.some((s) => s.rawSource.includes('pageWorkProbe'))).toBe(false);
    expect(summary.timerAndPageSources[0].label).toBe('React scheduler updates');
  });
});
