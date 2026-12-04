/** Protocol fixtures verify ownership/geometry, not inhabited-world admission. */
import { describe, expect, it, vi } from 'vitest';
import { prepareExcavatedBubble, emitPreparedExcavatedBubble, validatePreparedExcavatedBubble, type PreparedBubbleMessage } from '../preparedExcavatedBubble';
import { createVolumeBubbleClient, type BubbleVolume } from '../createVolumeBubbleClient';
import { Material, VoxelVolume } from '@/systems/worldforge/terrain/voxelVolume';
import { bakeTintField, planSlabs, meshSlab } from '@/systems/worldforge/terrain/volumeBubbleCore';
import { volumeBed } from '@/systems/worldforge/terrain/volumeSurface';
import type { ExcavatedVolumeCandidate } from '@/systems/worldforge/town/excavateSettlementVolume';

function fixture() {
  const volume = new VoxelVolume(16, 8), originM: [number, number, number] = [10, -5, 20];
  for (let y = 0; y < 4; y++) for (let z = 0; z < 16; z++) for (let x = 0; x < 16; x++) volume.set(x, y, z, Material.Granite);
  const originalTopY = volumeBed({ volume, originM, cellM: 1 }).bedY;
  const base: BubbleVolume = { volume, originM, cellM: 1, cellsPerEdge: 16, cellsY: 8, originalTopY,
    fillMs: 1, solidCells: 16 * 16 * 4, slabCount: planSlabs(16, 8).length, stackKey: 'fixture:granite',
    stack: [{ substance: Material.Granite, depthM: Infinity }], stackCounts: { 'fixture:granite': 256 }, minorityShare: 0,
    tintField: bakeTintField(() => [1, 1, 1], originM, 1, 16) };
  const carved = VoxelVolume.fromSnapshot(volume.snapshot()); carved.set(7, 2, 7, Material.Air);
  const candidate: ExcavatedVolumeCandidate = { kind: 'excavated-cavity-candidate-v1', sourceKey: 'fixture', sourceRevision: 'epoch:1',
    candidateKey: JSON.stringify({ source: ['fixture', 'epoch:1'], origin: originM, step: 1 }), volume: carved, originM, cellM: 1,
    changedCells: 1, removedByMaterial: { [Material.Granite]: 1 }, removedVolumeM3: 1,
    approach: { outsideFootM: [17, -1, 27], insideFootM: [17, -1, 28] }, chamberRoutes: [],
    materialSurvey: { kind: 'excavated-material-survey-v1', sourceKey: 'fixture', revision: 'epoch:1', voxelVisits: 0, uniqueVoxels: 0, rockVoxels: {} } };
  return { candidate, base, identity: { sourceKey: 'fixture', revision: 'epoch:1' } };
}

describe('prepared excavation worker handoff', () => {
  it('ignores superseded worker fills, preserves returned source keys and disposes the one live worker', () => {
    const { candidate, base, identity } = fixture();
    const source = prepareExcavatedBubble(candidate, base, identity);
    const posted: Array<{ type: string; id: number; preparedSource: typeof source }> = [];
    const worker = { onmessage: null as ((e: MessageEvent) => void) | null, onerror: null, onmessageerror: null,
      terminate: vi.fn(), postMessage: vi.fn((m: never) => posted.push(structuredClone(m))) };
    const client = createVolumeBubbleClient({ cols: 1, rows: 1, heights: [40], biomeIds: ['plains'] }, () => worker as unknown as Worker);
    const first = vi.fn(), fill = vi.fn(), done = vi.fn();
    const request = { centerXM: 18, centerZM: 28, extentM: 16, cellM: 1, preparedSource: source,
      onFill: first, onSlab: vi.fn(), onDone: vi.fn() };
    client.build(request);
    candidate.sourceRevision = 'epoch:2';
    candidate.candidateKey = JSON.stringify({ source: ['fixture', 'epoch:2'], origin: candidate.originM, step: 1 });
    const nextSource = prepareExcavatedBubble(candidate, base, { ...identity, revision: 'epoch:2' });
    client.build({ ...request, preparedSource: nextSource, onFill: fill, onDone: done });
    expect(() => client.build({ ...request, preCut: { xM: 0, zM: 0, radiusM: 1, depthM: 1, lengthM: 2, axis: 'x' } })).toThrow('rig cut');
    const builds = posted.filter(m => m.type === 'build');
    const send = (message: PreparedBubbleMessage, transfer: Transferable[] = []) => worker.onmessage?.({ data: structuredClone(message, { transfer }) } as MessageEvent);
    emitPreparedExcavatedBubble(builds[0].preparedSource, builds[0].id, send);
    expect(first).not.toHaveBeenCalled(); expect(fill).not.toHaveBeenCalled();
    emitPreparedExcavatedBubble(builds[1].preparedSource, builds[1].id, send);
    expect(fill).toHaveBeenCalledOnce(); expect(done).toHaveBeenCalledOnce();
    expect(fill.mock.calls[0][0]).toMatchObject({ meshRecipe: 'excavated-worked-v1', sourceKey: 'fixture', sourceRevision: 'epoch:2', candidateKey: nextSource.candidateKey });
    const refused = vi.fn();
    client.build({ ...request, preparedSource: nextSource, onFill: fill, onError: refused });
    const last = posted.filter(m => m.type === 'build').at(-1)!;
    worker.onmessage?.({ data: { type: 'refused', id: builds[0].id, reason: 'obsolete' } } as MessageEvent);
    expect(refused).not.toHaveBeenCalled();
    worker.onmessage?.({ data: { type: 'refused', id: last.id, reason: 'source refused' } } as MessageEvent);
    expect(refused).toHaveBeenCalledExactlyOnceWith('source refused');
    expect(fill).toHaveBeenCalledOnce();
    const returned = fill.mock.calls[0][0] as BubbleVolume;
    const { volume: returnedVolume, ...returnedMeta } = returned;
    const failed = vi.fn(), incompleteDone = vi.fn();
    const begin = () => {
      client.build({ ...request, preparedSource: nextSource, onFill: vi.fn(), onDone: incompleteDone, onError: failed });
      return posted.filter(m => m.type === 'build').at(-1)!.id;
    };
    const wrongId = begin();
    worker.onmessage?.({ data: { ...returnedMeta, type: 'fill', id: wrongId, snapshot: returnedVolume.snapshot(), candidateKey: 'wrong-source' } } as MessageEvent);
    expect(failed.mock.calls.at(-1)![0]).toContain('source does not match');
    const wrongSnapshotId = begin();
    const wrongSnapshot = returnedVolume.snapshot(); wrongSnapshot.cellsPerEdge = 1024;
    worker.onmessage?.({ data: { ...returnedMeta, type: 'fill', id: wrongSnapshotId, snapshot: wrongSnapshot } } as MessageEvent);
    expect(failed.mock.calls.at(-1)![0]).toContain('source does not match');
    const partialId = begin();
    worker.onmessage?.({ data: { ...returnedMeta, type: 'fill', id: partialId, snapshot: returnedVolume.snapshot() } } as MessageEvent);
    worker.onmessage?.({ data: { type: 'done', id: partialId, meshMs: 0, drawnSlabs: 1 } } as MessageEvent);
    expect(failed.mock.calls.at(-1)![0]).toContain('complete slab set');
    expect(incompleteDone).not.toHaveBeenCalled();
    const duplicateId = begin();
    worker.onmessage?.({ data: { ...returnedMeta, type: 'fill', id: duplicateId, snapshot: returnedVolume.snapshot() } } as MessageEvent);
    const oneSlab = meshSlab(returnedVolume, returned.cellM, returned.originM, () => [1, 1, 1], () => 0,
      { cx: 0, cy: 0, cz: 0 }, undefined, 'excavated-worked-v1')!;
    worker.onmessage?.({ data: { type: 'slab', id: duplicateId, slab: oneSlab } } as MessageEvent);
    worker.onmessage?.({ data: { type: 'slab', id: duplicateId, slab: oneSlab } } as MessageEvent);
    expect(failed.mock.calls.at(-1)![0]).toContain('duplicated');
    const retiredDelivery = worker.onmessage!;
    client.dispose(); client.dispose();
    expect(worker.terminate).toHaveBeenCalledOnce();
    retiredDelivery({ data: { type: 'done', id: builds[1].id, meshMs: 0, drawnSlabs: 1 } } as MessageEvent);
    expect(done).toHaveBeenCalledOnce();
  });

  it('retains original metadata and bytes while transferring a complete worked fill then slabs then done', () => {
    const { candidate, base, identity } = fixture(), before = base.volume.snapshot();
    const source = prepareExcavatedBubble(candidate, base, identity);
    expect(source.originalTopY).not.toBe(base.originalTopY);
    expect(source.tintField.index).not.toBe(base.tintField.index);
    expect(source.stack).toEqual(base.stack);
    expect(base.volume.snapshot()).toEqual(before);
    expect(validatePreparedExcavatedBubble(source)).toBe(base.solidCells - 1);
    const workerSource = structuredClone(source), messages: PreparedBubbleMessage[] = [];
    emitPreparedExcavatedBubble(workerSource, 42, (m, transfer = []) => {
      messages.push(structuredClone(m, { transfer }));
    });
    expect(workerSource.snapshot.brickUniform.byteLength).toBe(0);
    expect(workerSource.originalTopY.byteLength).toBe(0);
    expect(source.snapshot.brickUniform.byteLength).toBeGreaterThan(0);
    expect(messages[0].type).toBe('fill'); expect(messages.at(-1)!.type).toBe('done');
    const fill = messages[0]; if (fill.type !== 'fill') throw new Error('Missing fill');
    expect(fill.solidCells).toBe(base.solidCells - 1);
    expect(fill.meshRecipe).toBe('excavated-worked-v1'); expect(fill.candidateKey).toBe(candidate.candidateKey);
    const received = VoxelVolume.fromSnapshot(fill.snapshot);
    expect(received.snapshot()).toEqual(candidate.volume.snapshot());
    expect(received).not.toBe(candidate.volume);
    const slabs = messages.filter(m => m.type === 'slab');
    expect(slabs.length).toBeGreaterThan(0);
    for (const m of slabs) {
      expect(m.slab.positions.every(Number.isFinite)).toBe(true);
      expect(m.slab.colors.every(Number.isFinite)).toBe(true);
      // All worked planes stay at the exact integer source lattice, even
      // after fill buffers have detached from the worker's message owner.
      expect(m.slab.positions.every(v => Math.abs(v - Math.round(v)) < 1e-6)).toBe(true);
    }
    received.set(7, 2, 7, Material.Limestone);
    expect(candidate.volume.get(7, 2, 7)).toBe(Material.Air);
    expect(base.volume.snapshot()).toEqual(before);
  });

  it('refuses wrong source epochs, frames, damaged snapshots and missing tint instead of refilling terrain', () => {
    const { candidate, base, identity } = fixture();
    expect(() => prepareExcavatedBubble(candidate, base, { ...identity, revision: 'epoch:2' })).toThrow('source mismatch');
    const source = prepareExcavatedBubble(candidate, base, identity);
    const corrupt = structuredClone(source); corrupt.snapshot.brickCells = new Uint8Array(1);
    expect(() => validatePreparedExcavatedBubble(corrupt)).toThrow('sparse cells');
    const displaced = structuredClone(source); displaced.originM[0]++;
    expect(() => validatePreparedExcavatedBubble(displaced)).toThrow('identity mismatch');
    const lostTint = structuredClone(source); lostTint.tintField.index = new Uint8Array();
    expect(() => validatePreparedExcavatedBubble(lostTint)).toThrow('source tint');
    const oversized = structuredClone(source); oversized.snapshot.cellsPerEdge = 1024;
    expect(() => validatePreparedExcavatedBubble(oversized)).toThrow('Invalid prepared');
  });
});
