/** React lifecycle proof only. Transport is separately transfer-tested; this
 * harness does not claim WebGL/WebGPU or normal gameplay rendering. */
import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import VolumeGroundBubble from '../VolumeGroundBubble';
import type { BubbleRequest, BubbleVolume } from '../createVolumeBubbleClient';
import type { PreparedExcavatedBubbleSource } from '../preparedExcavatedBubble';
import type { GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import { Material, VoxelVolume } from '@/systems/worldforge/terrain/voxelVolume';
import { bakeTintField, meshSlab } from '@/systems/worldforge/terrain/volumeBubbleCore';

const transport = vi.hoisted(() => ({ build: vi.fn(), dispose: vi.fn() }));
vi.mock('../createVolumeBubbleClient', async importOriginal => ({
  ...await importOriginal<typeof import('../createVolumeBubbleClient')>(),
  createVolumeBubbleClient: () => ({ build: transport.build, dispose: transport.dispose }),
}));
vi.mock('../webgpuWorldFlag', () => ({ isWebGpuWorldEnabled: () => false }));
const three = { camera: new THREE.PerspectiveCamera(), gl: { domElement: document.createElement('canvas') }, scene: new THREE.Scene() };
vi.mock('@react-three/fiber', () => ({ useThree: () => three }));

function sourceAt(revision: string) {
  const volume = new VoxelVolume(8);
  for (let z = 0; z < 8; z++) for (let x = 0; x < 8; x++) volume.set(x, 0, z, Material.Granite);
  const originM: [number, number, number] = [0, 0, 0];
  const source: PreparedExcavatedBubbleSource = { snapshot: volume.snapshot(), originM, cellM: 1, cellsPerEdge: 8, cellsY: 8,
    meshRecipe: 'excavated-worked-v1', sourceKey: 'react-fixture', sourceRevision: revision,
    candidateKey: JSON.stringify({ source: ['react-fixture', revision], origin: originM, step: 1 }),
    originalTopY: new Float32Array(64).fill(1), stackKey: 'fixture:granite', stack: [{ substance: Material.Granite, depthM: Infinity }],
    stackCounts: { 'fixture:granite': 64 }, minorityShare: 0, tintField: bakeTintField(() => [1, 1, 1], originM, 1, 8) };
  const { snapshot: _snapshot, ...meta } = source;
  const fill: BubbleVolume = { ...meta, volume, fillMs: 0, solidCells: 64, slabCount: 1 };
  const slab = meshSlab(volume, 1, originM, () => [0.2, 0.2, 0.2], () => 1, { cx: 0, cy: 0, cz: 0 }, undefined, 'excavated-worked-v1')!;
  return { source, fill, slab };
}

describe('prepared volume React readiness', () => {
  it('waits for all slabs, clears old keys on replacement/refusal, and retires the worker on unmount', async () => {
    transport.build.mockClear(); transport.dispose.mockClear();
    const first = sourceAt('epoch:1'), second = sourceAt('epoch:2');
    const ground = { cols: 1, rows: 1, heights: [40], biomeIds: ['plains'] } as unknown as GroundWorld;
    const ready = vi.fn(), onVolume = vi.fn(), onSourceError = vi.fn();
    const props = { ground, sceneOrigin: { x: 0, z: 0 }, playerGroundPos: { xM: 2, zM: 2 },
      onMountedSource: ready, onVolume, onSourceError, hideUntilCarved: true };
    const view = render(<VolumeGroundBubble {...props} preparedSource={first.source} />);
    const request = transport.build.mock.calls.at(-1)![0] as BubbleRequest;
    expect(ready.mock.calls.at(-1)?.[0]).toBeUndefined();
    act(() => request.onFill(first.fill));
    expect(onVolume).toHaveBeenCalledWith(first.fill);
    act(() => request.onSlab(first.slab));
    await waitFor(() => expect(view.container.querySelector('mesh[name="world3d:volumeBubble"]')).not.toBeNull());
    expect(ready.mock.calls.at(-1)?.[0]).toBeUndefined();
    act(() => request.onDone({ meshMs: 1, drawnSlabs: 1 }));
    expect(ready.mock.calls.at(-1)?.[0]).toBe(first.source.candidateKey);
    view.rerender(<VolumeGroundBubble {...props} preparedSource={second.source} />);
    expect(ready.mock.calls.at(-1)?.[0]).toBeUndefined();
    const next = transport.build.mock.calls.at(-1)![0] as BubbleRequest;
    act(() => next.onError?.('prepared source refused'));
    expect(onSourceError).toHaveBeenCalledWith('prepared source refused');
    expect(view.container.querySelector('mesh[name="world3d:volumeBubble"]')).toBeNull();
    expect(ready.mock.calls.at(-1)?.[0]).toBeUndefined();
    view.unmount();
    expect(transport.dispose).toHaveBeenCalledOnce();
  });
});
