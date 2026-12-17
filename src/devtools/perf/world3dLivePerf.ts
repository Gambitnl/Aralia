/**
 * @file world3dLivePerf.ts
 *
 * This file powers the dedicated **Live Gameplay** performance tracker for
 * Aralia's streamed 3D world.
 *
 * Why it exists: The generic renderer probe lumps all per-frame game scripts
 * (villager Wildkin skeletons, bounding-box walks, crowd AI, camera, lights,
 * nameplates) into one opaque `"page script before the first draw"` number.
 * During live town play that single bucket can eat 35+ ms per frame without
 * telling you *which* gameplay system actually caused it. This file splits
 * that work into named per-frame gameplay buckets, counts active Wildkin
 * models/bones once per second, and turns a snapshot into a plain-English list
 * of top FPS causes so the FPS panel explains the real bottleneck immediately.
 *
 * Called by: `World3DScene.tsx`, `OccupantFigure.tsx`, `InteriorOccupants.tsx`,
 *            `GroundAgents.tsx`, `PlayerAvatar.tsx`, `PartyGroundActors.tsx`,
 *            `World3DNameplates.tsx`, `FreeRoamCameraController.tsx`,
 *            `World3DLighting.tsx`, `InteriorLights.tsx`,
 *            `NearbyBuildingDoor.tsx`, `NearbyFurnishing.tsx`,
 *            `worldLocomotionDriver.ts`, and `PerfOverlay.tsx`
 * Depends on: `perfControl.ts`, `perfRegistry.ts`, `rendererProbe.ts`, `perfSession.ts`
 */

import type { Object3D } from 'three';
import { isPerfMeasurementEnabled } from './perfControl';
import { getPerfSession } from './perfRegistry';
import { perfSessionForRenderer } from './rendererProbe';
import type { PassReading, PerfSnapshot } from './perfSession';

// ============================================================================
// Per-Frame Gameplay Buckets & Zero-Allocation Timing Helpers
// ============================================================================
// Each gameplay system wraps its frame work in `beginWorld3DWork()` /
// `endWorld3DWork(bucket, t0)`. Multiple components sharing a bucket (such as
// 12 villagers) add into the same slot and flush as ONE combined span per
// frame, preventing double-counting against `page script before the first draw`.
// ============================================================================

export const WORLD3D_WORK_BUCKETS = [
  'gameplay: villager rigs',
  'gameplay: villager bounds',
  'gameplay: resident movement',
  'gameplay: resident body selection',
  'gameplay: resident labels',
  'gameplay: crowd agents',
  'gameplay: player avatar',
  'gameplay: player bounds',
  'gameplay: party actors',
  'gameplay: nameplates',
  'gameplay: camera',
  'gameplay: lighting',
  'gameplay: interior lights',
  'gameplay: nearby probes',
] as const;

export type World3DWorkBucket = (typeof WORLD3D_WORK_BUCKETS)[number];

const BUCKET_INDEX = new Map<World3DWorkBucket, number>(
  WORLD3D_WORK_BUCKETS.map((name, idx) => [name, idx]),
);

const bucketMs = new Float64Array(WORLD3D_WORK_BUCKETS.length);
const bucketCalls = new Int32Array(WORLD3D_WORK_BUCKETS.length);
const lastFlushedMs = new Float64Array(WORLD3D_WORK_BUCKETS.length);
const lastFlushedCalls = new Int32Array(WORLD3D_WORK_BUCKETS.length);

let lastSpike: { name: string; ms: number; atMs: number } | null = null;
let lastCensusAtMs = -Infinity;

const WORLD3D_CENSUS_INTERVAL_MS = 1000;
const SPIKE_RETAIN_MS = 10_000;

/** Starts timing a synchronous live-gameplay block, or returns -1 when measurement is off. */
export function beginWorld3DWork(): number {
  if (!isPerfMeasurementEnabled()) return -1;
  if (!getPerfSession('world3d')) return -1;
  return performance.now();
}

/** Adds elapsed duration into a pre-allocated gameplay bucket for the current frame. */
export function endWorld3DWork(
  bucket: World3DWorkBucket,
  startedAtMs: number,
  count = 1,
): void {
  if (startedAtMs < 0) return;
  const elapsed = performance.now() - startedAtMs;
  const idx = BUCKET_INDEX.get(bucket);
  if (idx === undefined) return;
  if (Number.isFinite(elapsed) && elapsed > 0) {
    bucketMs[idx] += elapsed;
  }
  bucketCalls[idx] += Math.max(1, count);
}

export const RESIDENT_PHASE_DETAILS = import.meta.env.DEV && typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('residentPhases') === '1';
export enum ResidentWorkPhase { Schedule, Street, Market, Interior, YieldWalk, Placement, RoutineLog, Ledger, MarketPrep }
const residentPhaseLabels = ['schedule/receipt', 'street', 'market', 'interior', 'yield/walk', 'placement', 'routine log', 'ledger', 'market preparation'] as const;
const residentMovementIndex = BUCKET_INDEX.get('gameplay: resident movement')!;
const residentPhaseMs = new Float64Array(residentPhaseLabels.length);
const residentSlowestMs = new Float64Array(residentPhaseLabels.length);
const residentPhaseCalls = new Uint32Array(residentPhaseLabels.length);
const residentSlowestCalls = new Uint32Array(residentPhaseLabels.length);
let residentPhasesPending = false;
let residentSlowest: { owner: NonNullable<ReturnType<typeof getPerfSession>>; total: number; actors: number; at: number } | null = null;

/** End one exclusive segment and reuse that instant as the next start. */
export function cutResidentWorkPhase(phase: ResidentWorkPhase, start: number): number {
  if (start < 0) return -1;
  const now = performance.now(), elapsed = now - start;
  if (Number.isFinite(elapsed) && elapsed > 0) {
    residentPhaseMs[phase] += elapsed;
    residentPhaseCalls[phase]++;
    residentPhasesPending = true;
  }
  return now;
}

/** Records a burst gameplay operation (such as MotionBricks neural retargeting) on the World3D session. */
export function noteWorld3DGameplaySpike(name: string, ms: number): void {
  if (!isPerfMeasurementEnabled() || !Number.isFinite(ms) || ms < 0) return;
  const now = performance.now();
  lastSpike = { name, ms, atMs: now };
  getPerfSession('world3d')?.recordOperation(name, ms, now);
}

/** Publishes accumulated gameplay spans once per frame and clears buckets for the next frame. */
export function flushWorld3DFrameWork(renderer: unknown): void {
  const session = perfSessionForRenderer(renderer) ?? getPerfSession('world3d');
  if (!session) {
    bucketMs.fill(0);
    bucketCalls.fill(0);
    if (residentPhasesPending) { residentPhaseMs.fill(0); residentPhaseCalls.fill(0); }
    residentPhasesPending = false;
    residentSlowest = null;
    return;
  }

  if (residentPhasesPending) {
    const total = bucketMs[residentMovementIndex];
    if (total > 0 && (!residentSlowest || residentSlowest.owner !== session || total > residentSlowest.total)) {
      residentSlowest = { owner: session, total, actors: bucketCalls[residentMovementIndex], at: performance.now() };
      residentSlowestMs.set(residentPhaseMs);
      residentSlowestCalls.set(residentPhaseCalls);
    }
    residentPhaseMs.fill(0);
    residentPhaseCalls.fill(0);
    residentPhasesPending = false;
  }

  for (let i = 0; i < WORLD3D_WORK_BUCKETS.length; i++) {
    const ms = bucketMs[i];
    const calls = bucketCalls[i];
    lastFlushedMs[i] = ms;
    lastFlushedCalls[i] = calls;
    bucketMs[i] = 0;
    bucketCalls[i] = 0;
    if (ms >= 0.05) {
      session.span(WORLD3D_WORK_BUCKETS[i], ms);
    }
  }
}

/** Resets in-memory accumulators (used only by unit tests for clean isolation). */
export function resetWorld3DLivePerfForTests(): void {
  bucketMs.fill(0);
  bucketCalls.fill(0);
  lastFlushedMs.fill(0);
  lastFlushedCalls.fill(0);
  lastSpike = null;
  lastCensusAtMs = -Infinity;
  residentPhaseMs.fill(0);
  residentSlowestMs.fill(0);
  residentPhaseCalls.fill(0);
  residentSlowestCalls.fill(0);
  residentPhasesPending = false;
  residentSlowest = null;
}

// ============================================================================
// Throttled Live Gameplay Scene Census
// ============================================================================
// Runs about once per second so the FPS panel shows active Wildkin rigs,
// bone totals, chunk count, and MotionBricks status without slowing each frame.
// ============================================================================

interface SceneNodeLike {
  visible?: boolean;
  name?: string;
  isSkinnedMesh?: boolean;
  skeleton?: { bones?: unknown[] };
  userData?: { isWildkin?: boolean; isOccupant?: boolean };
  children?: SceneNodeLike[];
}

/** Publishes gameplay-focused scene stats onto the World3D perf session once per second. */
export function publishWorld3DGameplayCensus(
  renderer: unknown,
  scene: Object3D | null | undefined,
  loadedChunkCount: number,
  nowMs = performance.now(),
): void {
  if (!scene || !isPerfMeasurementEnabled()) return;
  if (nowMs - lastCensusAtMs < WORLD3D_CENSUS_INTERVAL_MS) return;
  lastCensusAtMs = nowMs;

  const session = perfSessionForRenderer(renderer) ?? getPerfSession('world3d');
  if (!session) return;

  let wildkinActors = 0;
  let occupantActors = 0;
  let buildingSites = 0;
  const skeletons = new Set<unknown>();
  let totalBones = 0;

  const walk = (node: SceneNodeLike): void => {
    if (node.visible === false) return;
    if (node.userData?.isWildkin) wildkinActors += 1;
    if (node.userData?.isOccupant) occupantActors += 1;
    if (node.name === 'world3d:site-building') buildingSites += 1;
    if (node.isSkinnedMesh && node.skeleton && !skeletons.has(node.skeleton)) {
      skeletons.add(node.skeleton);
      totalBones += node.skeleton.bones?.length ?? 0;
    }
    const children = node.children;
    if (children) {
      for (let i = 0; i < children.length; i++) walk(children[i]);
    }
  };
  walk(scene as unknown as SceneNodeLike);

  const rigIdx = BUCKET_INDEX.get('gameplay: villager rigs')!;
  const boundsIdx = BUCKET_INDEX.get('gameplay: villager bounds')!;
  const villagerRigCount = lastFlushedCalls[rigIdx];
  const villagerRigMs = lastFlushedMs[rigIdx];
  const villagerBoundsMs = lastFlushedMs[boundsIdx];

  // Metadata for the slowest inclusive resident callback frame in this
  // census window. Never submit the phases as additional frame spans.
  if (residentSlowest?.owner === session) {
    const sample = residentSlowest;
    const breakdown = residentPhaseLabels.map((label, i) => `${label} ${residentSlowestMs[i].toFixed(1)} ms (${residentSlowestCalls[i]})`).join(', ');
    session.setStat('gameplay:resident-phases', `peak resident frame @${sample.at.toFixed(1)} ms: ${sample.total.toFixed(1)} ms inclusive, ${sample.actors} actor callbacks; ${breakdown}`);
  } else if (RESIDENT_PHASE_DETAILS) session.clearStat('gameplay:resident-phases');
  residentSlowest = null;

  session.setStat('gameplay:chunks', `${loadedChunkCount} loaded`);
  session.setStat(
    'gameplay:wildkin',
    `${wildkinActors} Wildkin (${totalBones.toLocaleString()} bones)`,
  );
  const villagerPrefix = occupantActors > 0 ? `${occupantActors} mounted · ` : '';
  session.setStat(
    'gameplay:villagers',
    `${villagerPrefix}${villagerRigCount} active (${villagerRigMs.toFixed(1)} ms rigs · ${villagerBoundsMs.toFixed(1)} ms bounds)`,
  );
  session.setStat('gameplay:buildings', `${buildingSites} visible`);

  const win = typeof window !== 'undefined'
    ? (window as Window & {
        __wf3dPlayerModel?: {
          motionBricks?: {
            enabled: boolean;
            sidecarOnline: boolean;
            active: boolean;
            mode: string;
            chunkCount: number;
            lastLatencyMs: number | null;
          } | null;
        };
      })
    : undefined;
  const mb = win?.__wf3dPlayerModel?.motionBricks;
  const mbLabel = !mb
    ? 'inactive'
    : !mb.enabled
      ? 'disabled (?motionbricks=0)'
      : mb.active
        ? `live · ${mb.mode} (${mb.chunkCount}c${mb.lastLatencyMs !== null ? `, ${mb.lastLatencyMs}ms` : ''})`
        : mb.sidecarOnline
          ? 'online · warming'
          : 'offline (procedural)';
  session.setStat('gameplay:motionbricks', mbLabel);

  if (lastSpike && nowMs - lastSpike.atMs <= SPIKE_RETAIN_MS) {
    session.setStat('gameplay:last-spike', `${lastSpike.name}: ${lastSpike.ms.toFixed(1)} ms`);
  } else {
    session.setStat('gameplay:last-spike', 'none');
  }
}

// ============================================================================
// Plain-English Summary Builder for the Live Gameplay Tracker UI
// ============================================================================
// Converts a raw `PerfSnapshot` into ranked, non-overlapping FPS causes,
// rolled-up triangle hogs, and headline metrics ready for immediate reading.
// ============================================================================

export type GameplayCauseCategory =
  | 'Gameplay JS'
  | 'Shadows'
  | 'Draw'
  | 'React / Page'
  | 'GPU';

export interface GameplayCauseRow {
  label: string;
  detail: string;
  ms: number;
  category: GameplayCauseCategory;
}

export interface TriangleHogRow {
  label: string;
  triangles: number;
  shadowTriangles: number;
  sharePct: number;
}

export interface LivePassRow {
  name: string;
  kind: PassReading['kind'];
  target: string;
  cpuMs: number;
  gpuMs: number | null;
  drawCalls: number;
  triangles: number;
  runShare: number;
}

export interface LiveDrawGroupRow {
  name: string;
  calls: number;
  ms: number;
  isShadow: boolean;
}

export interface LivePageSourceRow {
  label: string;
  rawSource: string;
  ms: number;
  kind: 'timer' | 'react' | 'operation' | 'page';
}

export interface LiveGameplaySummary {
  headline: string;
  frameBudgetMs: number;
  causes: GameplayCauseRow[];
  triangleHogs: TriangleHogRow[];
  renderPasses: LivePassRow[];
  drawCallGroups: LiveDrawGroupRow[];
  timerAndPageSources: LivePageSourceRow[];
  metrics: {
    chunks: string;
    wildkin: string;
    villagers: string;
    motionBricks: string;
    lastSpike: string;
    trackerOverhead: string;
    drawCalls: number;
    triangles: number;
    gpuMs: number | null;
    resolution: string;
  };
}

const BUCKET_LABELS: Record<string, string> = {
  'gameplay: villager rigs': 'Villager Wildkin rigs',
  'gameplay: villager bounds': 'Villager mesh bounds',
  'gameplay: interior occupants': 'Interior occupants loop',
  'gameplay: resident movement': 'Resident routines & movement',
  'gameplay: resident body selection': 'Resident detail selection',
  'gameplay: resident labels': 'Resident name labels',
  'gameplay: crowd agents': 'Crowd agents loop',
  'gameplay: player avatar': 'Player avatar update',
  'gameplay: player bounds': 'Player mesh bounds',
  'gameplay: party actors': 'Party companions loop',
  'gameplay: nameplates': 'Floating nameplates',
  'gameplay: camera': 'Camera controller',
  'gameplay: lighting': 'Lighting & sun',
  'gameplay: interior lights': 'Interior lights',
  'gameplay: nearby probes': 'Nearby doors & props',
};

/**
 * Parses an attribution source string into a crisp readable label while keeping
 * its `file:line` origin intact for X-ray investigation.
 */
function parsePageSource(rawName: string): {
  label: string;
  detail: string;
  kind: LivePageSourceRow['kind'];
} {
  const withoutMicrotaskNote = rawName.replace(/\s*\(incl\. microtasks\)$/, '');
  const inIdx = withoutMicrotaskNote.indexOf(' in ');
  const rawHead = (inIdx >= 0 ? withoutMicrotaskNote.slice(0, inIdx) : withoutMicrotaskNote).trim();
  const rawFile = inIdx >= 0 ? withoutMicrotaskNote.slice(inIdx + 4).trim() : '';
  const cleanFile = rawFile.split('/').pop()?.replace(/\?[^:]*/, '') ?? '';
  const tailSuffix = rawName.endsWith('(incl. microtasks)') ? ' (incl. microtasks)' : '';
  const fullClean = (cleanFile ? `${rawHead} in ${cleanFile}` : withoutMicrotaskNote) + tailSuffix;

  if (rawName.includes('performWorkUntilDeadline') || rawName.includes('React updates and scheduling')) {
    return {
      label: 'React scheduler updates',
      detail: cleanFile ? `React commit · ${cleanFile}` : 'page work between frames',
      kind: 'react',
    };
  }
  if (rawName.includes('PerfOverlay')) {
    return {
      label: 'Perf HUD tick',
      detail: cleanFile ? `overlay refresh · ${cleanFile}` : 'overlay refresh',
      kind: 'timer',
    };
  }
  if (
    rawName.startsWith('setTimeout:')
    || rawName.startsWith('setInterval:')
    || rawName.startsWith('queueMicrotask:')
    || rawName.includes('TimerHandler:')
  ) {
    return {
      label: cleanFile ? `Timer · ${cleanFile}` : rawHead.slice(0, 44),
      detail: fullClean.slice(0, 84),
      kind: 'timer',
    };
  }
  if (rawName.includes('indexedDBStorageService')) {
    return {
      label: 'Save storage callbacks',
      detail: cleanFile || 'indexedDB callback',
      kind: 'page',
    };
  }
  return {
    label: cleanFile ? `${rawHead.slice(0, 26)} (${cleanFile})` : rawHead.slice(0, 48),
    detail: fullClean.slice(0, 84),
    kind: 'page',
  };
}

function isTrackerSelfSource(rawName: string): boolean {
  return (
    rawName.includes('pageWorkProbe')
    || rawName.includes('PerfOverlay')
    || rawName.includes('perfSession')
    || rawName.includes('renderWorkProbe')
  );
}

/**
 * Translates raw Three.js render pass names and targets into concise, human-readable
 * pass labels for the Live Gameplay Tracker UI.
 */
function friendlyPassName(name: string, target: string): { name: string; target: string } {
  if (target === 'output') return { name: 'Main scene', target: 'screen' };
  if (target.includes('½') || target.toLowerCase().includes('half')) {
    return { name: 'River reflection', target: '½ res' };
  }
  if (target.includes('1024') || target.includes('2048')) {
    return { name: 'Sun shadow map', target: target.replace(/\s*target$/, '') };
  }
  if (name.includes('SMAA')) return { name: 'SMAA antialiasing', target: 'post' };
  if (name.includes('GTAO')) return { name: 'GTAO occlusion', target: 'post' };
  if (name.includes('Mesh · Node · Buffer')) {
    return { name: 'Post composite', target: target.replace(/\s*target$/, '') };
  }
  return { name, target };
}

function statValue(snapshot: PerfSnapshot, key: string, fallback = '—'): string {
  return snapshot.stats.find((s) => s.name === key)?.value ?? fallback;
}

function rollupFamilyLabel(raw: string): string {
  const base = raw.replace(/\s*\(parent\)$/, '');
  if (base.startsWith('world3d:bushes')) return 'Bushes';
  if (base.startsWith('world3d:trees') || base === 'trees') return 'Trees';
  if (base.startsWith('world3d:understory') || base === 'understory') return 'Understory';
  if (base === 'sites' || base.startsWith('world3d:site-building')) return 'Buildings';
  if (base === 'ground-props') return 'Ground props';
  if (base === 'world3d:terrain' || base === 'world3d:terrain-skirt') return 'Terrain';
  if (base === 'world3d:roads' || base === 'world3d:road-verges') return 'Roads & plazas';
  if (base === 'world3d:water' || base.includes('water')) return 'Water';
  if (base === 'world3d:clouds' || base.includes('cloud')) return 'Clouds';
  if (base.includes('wildkin') || base.includes('occupant')) return 'Characters';
  if (base === 'grass' || base.startsWith('world3d:grass')) return 'Grass';
  if (base === 'agents') return 'Crowd agents';
  return base.replace(/^world3d:/, '');
}

/** Builds a concise, gameplay-only bottleneck ranking from a World3D snapshot. */
export function buildLiveGameplaySummary(
  snapshot: PerfSnapshot,
  budgetMs = 25,
): LiveGameplaySummary {
  const causes: GameplayCauseRow[] = [];

  // 1. Collect causes into a keyed accumulator so React keys (`category:label`) are
  // strictly unique and frame-to-frame object-count label variations in `cpuParts`
  // average together rather than duplicating or inflating totals.
  const causeMap = new Map<
    string,
    { label: string; detail: string; sumMs: number; count: number; maxVariantMs: number; mode: 'avg' | 'sum'; category: GameplayCauseCategory }
  >();
  const addCause = (
    row: GameplayCauseRow,
    mode: 'avg' | 'sum' = 'sum',
  ) => {
    const key = `${row.category}:${row.label}`;
    const prev = causeMap.get(key);
    if (!prev) {
      causeMap.set(key, {
        label: row.label,
        detail: row.detail,
        sumMs: row.ms,
        count: 1,
        maxVariantMs: row.ms,
        mode,
        category: row.category,
      });
      return;
    }
    prev.sumMs += row.ms;
    prev.count += 1;
    if (row.ms > prev.maxVariantMs) {
      prev.maxVariantMs = row.ms;
      prev.detail = row.detail;
    }
  };

  // Instrumented gameplay systems (split out from pre-draw JS)
  for (const sp of snapshot.spans) {
    if (sp.ms < 0.2) continue;
    const isGameplay = sp.name.startsWith('gameplay:');
    addCause({
      label: BUCKET_LABELS[sp.name] ?? sp.name.replace(/^gameplay:\s*/, ''),
      detail: isGameplay ? 'per-frame gameplay script' : 'scene script span',
      ms: sp.ms,
      category: 'Gameplay JS',
    }, 'sum');
  }

  // 2. Renderer draw passes + residual unattributed pre-draw JS
  const shadowGroup = snapshot.renderWork?.groups
    .filter((g) => g.name.includes('[shadow]'))
    .sort((a, b) => b.ms - a.ms)[0];

  for (const part of snapshot.cpuParts) {
    if (part.ms < 0.5) continue;
    if (part.name === 'page script before the first draw') {
      if (part.ms >= 1.0) {
        addCause({
          label: 'Other pre-draw JS',
          detail: 'uninstrumented frame callbacks',
          ms: part.ms,
          category: 'Gameplay JS',
        }, 'avg');
      }
      continue;
    }
    if (part.name.includes('2048') || part.name.includes('1024') || part.name.toLowerCase().includes('shadow')) {
      const detail = shadowGroup
        ? `${shadowGroup.name.replace(' [shadow]', '')}: ${shadowGroup.calls.toFixed(0)} shadow draws`
        : part.name;
      addCause({
        label: 'Shadow map pass',
        detail,
        ms: part.ms,
        category: 'Shadows',
      }, 'avg');
      continue;
    }
    if (part.name.startsWith('draw:')) {
      const targetName = part.name.split('→')[1]?.trim() || 'scene output';
      const isRiverMirror = targetName.includes('½') || targetName.toLowerCase().includes('half');
      const matchedPass = snapshot.passes.find((p) => p.target === targetName);
      const callsLabel = matchedPass ? matchedPass.drawCalls.toLocaleString() : snapshot.counters.drawCalls.toLocaleString();
      const trisLabel = matchedPass && matchedPass.triangles >= 1000
        ? ` · ${(matchedPass.triangles / 1_000_000).toFixed(1)}m tris`
        : '';
      const detail = `${callsLabel} draw calls${trisLabel} → ${targetName}`;
      addCause({
        label: targetName === 'output'
          ? 'Main scene draw'
          : isRiverMirror
            ? 'River mirror reflection'
            : `Draw (${targetName})`,
        detail,
        ms: part.ms,
        category: 'Draw',
      }, 'avg');
    }
  }

  // 3. React / async page work outside the render loop (exclude perf tracker self-noise)
  for (const src of snapshot.attribution?.sources ?? []) {
    if (src.ms < 1.0 || isTrackerSelfSource(src.name)) continue;
    const parsed = parsePageSource(src.name);
    addCause({
      label: parsed.label,
      detail: parsed.detail,
      ms: src.ms,
      category: 'React / Page',
    }, 'sum');
  }

  // 4. GPU time if above 10 ms, summarizing top GPU passes instead of generic overlap text
  const sortedGpuPasses = snapshot.passes
    .filter((p) => (p.gpuMs ?? 0) >= 0.05)
    .sort((a, b) => (b.gpuMs ?? 0) - (a.gpuMs ?? 0));
  const gpuPassSummary = sortedGpuPasses
    .slice(0, 2)
    .map((p) => `${friendlyPassName(p.name, p.target).name} ${(p.gpuMs ?? 0).toFixed(1)} ms`)
    .join(' · ');
  if (snapshot.gpu.meanMs !== null && snapshot.gpu.meanMs >= 10) {
    addCause({
      label: 'GPU frame execution',
      detail: gpuPassSummary || 'overlaps CPU submission',
      ms: snapshot.gpu.meanMs,
      category: 'GPU',
    }, 'avg');
  }

  // Surface heavy 0-draw CPU prep groups explicitly in Causes instead of polluting TOP DRAW-CALL GROUPS.
  for (const g of snapshot.renderWork?.groups ?? []) {
    if (g.calls > 0 || g.ms < 1.0) continue;
    const cleanPrep = g.name.replace(/^world3d:/, '');
    addCause({
      label: `CPU prep: ${cleanPrep}`,
      detail: '0 draws · per-frame CPU overhead',
      ms: g.ms,
      category: 'Gameplay JS',
    }, 'sum');
  }

  for (const entry of causeMap.values()) {
    causes.push({
      label: entry.label,
      detail: entry.detail,
      ms: entry.mode === 'avg' ? entry.sumMs / entry.count : entry.sumMs,
      category: entry.category,
    });
  }

  causes.sort((a, b) => b.ms - a.ms);

  // 5. Roll up triangle hogs cleanly by readable gameplay family (prefer live 1s
  // `inventory.groups` over one-shot `scene.families` so dynamically built/mounted
  // geometry shows its true triangle share).
  const rolledTriangles = new Map<string, { triangles: number; shadowTriangles: number }>();
  const shadowTrisByLabel = new Map<string, number>();
  const rawFamilies = snapshot.scene?.families ?? [];
  for (const fam of rawFamilies) {
    const key = rollupFamilyLabel(fam.family);
    shadowTrisByLabel.set(key, (shadowTrisByLabel.get(key) ?? 0) + fam.shadowTriangles);
  }
  const invGroups = snapshot.inventory?.groups ?? [];
  const useInventory = invGroups.length > 0;
  const totalMountedTris = useInventory
    ? (snapshot.inventory?.mountedTriangles || snapshot.counters.triangles)
    : (snapshot.scene?.triangles ?? snapshot.counters.triangles);
  if (useInventory) {
    for (const grp of invGroups) {
      const key = rollupFamilyLabel(grp.name);
      const cur = rolledTriangles.get(key) ?? {
        triangles: 0,
        shadowTriangles: shadowTrisByLabel.get(key) ?? 0,
      };
      cur.triangles += grp.triangles;
      rolledTriangles.set(key, cur);
    }
  } else {
    for (const fam of rawFamilies) {
      const key = rollupFamilyLabel(fam.family);
      const cur = rolledTriangles.get(key) ?? { triangles: 0, shadowTriangles: 0 };
      cur.triangles += fam.triangles;
      cur.shadowTriangles += fam.shadowTriangles;
      rolledTriangles.set(key, cur);
    }
  }
  const triangleHogs: TriangleHogRow[] = [...rolledTriangles.entries()]
    .filter(([, v]) => v.triangles >= 20_000)
    .sort((a, b) => b[1].triangles - a[1].triangles)
    .slice(0, 6)
    .map(([label, v]) => ({
      label,
      triangles: v.triangles,
      shadowTriangles: v.shadowTriangles,
      sharePct: totalMountedTris > 0 ? Math.round((v.triangles / totalMountedTris) * 100) : 0,
    }));

  // 6. Per-pass render breakdown with friendly names so WebGPU post/shadow/river passes are scannable.
  const renderPasses: LivePassRow[] = snapshot.passes
    .filter((p) => p.drawCalls > 0 || p.cpuMs >= 0.05 || (p.gpuMs ?? 0) >= 0.05)
    .map((p) => {
      const friendly = friendlyPassName(p.name, p.target);
      return {
        name: friendly.name,
        kind: p.kind,
        target: friendly.target,
        cpuMs: p.cpuMs,
        gpuMs: p.gpuMs,
        drawCalls: p.drawCalls,
        triangles: p.triangles,
        runShare: p.runShare,
      };
    })
    .sort((a, b) => (b.gpuMs ?? b.cpuMs) - (a.gpuMs ?? a.cpuMs))
    .slice(0, 6);

  // 7. Top object draw-call groups (aggregate per-species vegetation, strip noisy `[within ...]` suffixes,
  // and skip 0-draw CPU prep buckets so real GPU draw owners stay clear).
  const drawGroupMap = new Map<string, LiveDrawGroupRow>();
  for (const g of snapshot.renderWork?.groups ?? []) {
    if (g.calls <= 0) continue;
    const isShadow = g.name.includes(' [shadow]');
    const stripped = g.name
      .replace(' [shadow]', '')
      .replace(/\s*\[within [^\]]+\]/g, '')
      .replace(/^world3d:/, '');
    const cleanName = stripped.startsWith('bushes:')
      ? 'bushes'
      : stripped.startsWith('trees:')
        ? 'trees'
        : stripped.startsWith('understory:')
          ? 'understory'
          : stripped === 'post:SMAA input composite'
            ? 'SMAA post-process'
            : stripped;
    const mapKey = `${isShadow ? 's' : 'd'}:${cleanName}`;
    const prev = drawGroupMap.get(mapKey);
    if (prev) {
      prev.calls += g.calls;
      prev.ms += g.ms;
    } else {
      drawGroupMap.set(mapKey, {
        name: cleanName,
        calls: g.calls,
        ms: g.ms,
        isShadow,
      });
    }
  }
  const drawCallGroups: LiveDrawGroupRow[] = [...drawGroupMap.values()]
    .sort((a, b) => (b.ms - a.ms) || (b.calls - a.calls))
    .slice(0, 6);

  // 8. Unstripped timers, named operations, and React commit scopes
  const pageSourceMap = new Map<string, LivePageSourceRow>();
  const addPageSource = (row: LivePageSourceRow) => {
    const prev = pageSourceMap.get(row.label);
    if (!prev) {
      pageSourceMap.set(row.label, row);
      return;
    }
    prev.ms += row.ms;
    if (row.rawSource.length > prev.rawSource.length) prev.rawSource = row.rawSource;
  };
  for (const src of snapshot.attribution?.sources ?? []) {
    if (src.ms < 0.4 || isTrackerSelfSource(src.name)) continue;
    const parsed = parsePageSource(src.name);
    addPageSource({
      label: parsed.label,
      rawSource: parsed.detail,
      ms: src.ms,
      kind: parsed.kind,
    });
  }
  for (const op of snapshot.operations ?? []) {
    if (op.meanMs < 0.5) continue;
    addPageSource({
      label: op.name,
      rawSource: `${op.callsPerSecond.toFixed(1)}/s · worst ${op.worstMs.toFixed(1)} ms`,
      ms: op.meanMs,
      kind: 'operation',
    });
  }
  for (const r of snapshot.reactRender?.rows ?? []) {
    if (r.totalMs < 1) continue;
    addPageSource({
      label: `React · ${r.scope}`,
      rawSource: `${r.commits} commits · max ${r.maxMs.toFixed(1)} ms`,
      ms: r.meanMs,
      kind: 'react',
    });
  }
  const timerAndPageSources = [...pageSourceMap.values()]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 5);

  // 9. Tracker self-overhead summary over its sampling window
  const overheadRows = (snapshot.toolOverhead ?? [])
    .filter((o) => o.totalMs > 0 && o.windowMs > 0)
    .map((o) => ({ kind: o.kind, msPerSec: (o.totalMs * 1000) / o.windowMs }))
    .sort((a, b) => b.msPerSec - a.msPerSec);
  const totalOverheadMsPerSec = overheadRows.reduce((s, r) => s + r.msPerSec, 0);
  const trackerOverhead = overheadRows.length === 0
    ? '0.0 ms/s'
    : `${totalOverheadMsPerSec.toFixed(1)} ms/s (${overheadRows.slice(0, 2).map((r) => `${r.kind} ${r.msPerSec.toFixed(1)}`).join(', ')})`;

  const top = causes[0];
  const topCpu = causes.find((c) => c.category !== 'GPU') ?? top;
  const cpuMs = snapshot.cpuMs;
  const gpuMs = snapshot.gpu.meanMs;
  let headline: string;
  if (!snapshot.live) {
    headline = 'Gameplay paused or stopped — move or focus the 3D view for live causes.';
  } else if (snapshot.frame.meanMs <= budgetMs) {
    headline = `Running smoothly (${snapshot.frame.fps.toFixed(0)} fps, ${snapshot.frame.meanMs.toFixed(1)} ms/frame).`;
  } else if (cpuMs !== null && cpuMs > 0 && gpuMs !== null && gpuMs > 0 && cpuMs > gpuMs + 2) {
    headline = `CPU-bound (${cpuMs.toFixed(1)} ms CPU vs ${gpuMs.toFixed(1)} ms GPU) — top: ${topCpu.label} (${topCpu.ms.toFixed(1)} ms)`;
  } else if (cpuMs !== null && cpuMs > 0 && gpuMs !== null && gpuMs > 0 && gpuMs > cpuMs + 2) {
    headline = `GPU-bound (${gpuMs.toFixed(1)} ms GPU vs ${cpuMs.toFixed(1)} ms CPU) — top: ${gpuPassSummary || top.label}`;
  } else if (top) {
    headline = `Main bottleneck: ${top.label} (${top.ms.toFixed(1)} ms/frame · ${top.detail})`;
  } else {
    headline = `Frame time ${snapshot.frame.meanMs.toFixed(1)} ms/frame — waiting for cause breakdown.`;
  }

  const resStr =
    snapshot.surface.width > 0 && snapshot.surface.height > 0
      ? `${snapshot.surface.width}×${snapshot.surface.height} @${snapshot.surface.dpr}x`
      : '—';

  return {
    headline,
    frameBudgetMs: budgetMs,
    causes: causes.slice(0, 6),
    triangleHogs,
    renderPasses,
    drawCallGroups,
    timerAndPageSources,
    metrics: {
      chunks: statValue(snapshot, 'gameplay:chunks'),
      wildkin: statValue(snapshot, 'gameplay:wildkin'),
      villagers: statValue(snapshot, 'gameplay:villagers'),
      motionBricks: statValue(snapshot, 'gameplay:motionbricks'),
      lastSpike: statValue(snapshot, 'gameplay:last-spike'),
      trackerOverhead,
      drawCalls: snapshot.counters.drawCalls,
      triangles: snapshot.counters.triangles,
      gpuMs: snapshot.gpu.meanMs,
      resolution: resStr,
    },
  };
}
