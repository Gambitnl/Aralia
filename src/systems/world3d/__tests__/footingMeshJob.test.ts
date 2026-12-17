import { describe, expect, it, vi } from 'vitest';
import { buildFootingMeshes, footingMeshTransfers, type FootingMeshRequest } from '../footingMeshJob';
import { WORLD3D_CONFIG } from '../config';
import { refineTerrainForDetails } from '../terrainFootingDetail';
import { refineRoadMeshForFooting, refineRoadMeshesForFooting } from '../roadGeometry';
import { groundSurfaceY, type GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';

describe('worker standing-ground drawing', () => {
  it('transfers only changed chunks and replaces the whole drawing on the next batch', async () => {
    const mesh = { positions: new Float32Array([0, 0, 0, 16, 0, 0, 0, 0, 16, 16, 0, 16]),
      indices: new Uint32Array([0, 2, 1, 1, 2, 3]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), colors: new Float32Array(12).fill(.5) };
    const roads = { ...mesh, road: new Float32Array(16).fill(1), terrainLift: new Float32Array(4) };
    const ground = { cols: 32, rows: 32, heights: Array.from({length: 1024}, () => 50) } as GroundWorld;
    const heightAt = (x: number, z: number) => groundSurfaceY(ground, x, z);
    const spec = { centerX: 8, centerZ: 8, innerRadius: 3, outerRadius: 6, maxEdgeM: 1 };
    const offset = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
    const overhang = { ...roads, positions: roads.positions.map((v, i) => i % 3 === 1 ? v : v - offset) };
    const chunks: FootingMeshRequest['chunks'] = [
      { key: 'center', cx: 0, cy: 0, terrain: mesh, roads },
      { key: 'stripe', cx: 0, cy: 1, terrain: mesh, roadVerges: roads },
      { key: 'remote', cx: 1, cy: 1, terrain: mesh, roads, roadVerges: roads },
      { key: 'empty-road', cx: 2, cy: 2, terrain: mesh },
      { key: 'verge-overhang', cx: 1, cy: 1, terrain: mesh, roadVerges: overhang },
    ];
    const request = { id: 8, chunks, terrainDetails: [spec], roadDetails: [spec], refineVerges: true };
    // Node's structuredClone yields host-realm buffers in jsdom, unlike a
    // browser worker's delivery. Copy each input into the test worker realm.
    const copyMesh = <T extends typeof mesh>(source: T): T => ({...source, positions: new Float32Array(source.positions),
      indices: new Uint32Array(source.indices), colors: new Float32Array(source.colors), normals: new Float32Array(source.normals)});
    const copyRoad = (source: typeof roads) => ({...copyMesh(source), road: new Float32Array(source.road), terrainLift: new Float32Array(source.terrainLift)});
    const workerInput = (batch: typeof request) => ({...batch, chunks: batch.chunks.map(chunk => ({...chunk,
      terrain: copyMesh(chunk.terrain as typeof mesh), roads: chunk.roads ? copyRoad(chunk.roads as typeof roads) : undefined,
      roadVerges: chunk.roadVerges ? copyRoad(chunk.roadVerges as typeof roads) : undefined}))});
    const baseline = buildFootingMeshes(workerInput(request), heightAt);
    const bytes = (value: unknown) => JSON.stringify(value, (_key, v) => ArrayBuffer.isView(v)
      ? Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) : v);
    const received = vi.fn();
    const scope = { onmessage: undefined as ((event: {data: unknown}) => void) | undefined, postMessage: received };
    vi.stubGlobal('self', scope);
    try {
      await import('../../../components/World3D/footingMeshWorker');
      scope.onmessage!({data: {type: 'init', ground}});
      scope.onmessage!({data: {type: 'build', request: workerInput(request)}});
      const [reply, options] = received.mock.calls[0];
      expect(reply.id).toBe(8);
      expect(reply.outputs.map((entry: {key: string}) => entry.key)).toEqual(['center', 'stripe', 'verge-overhang']);
      const transferBytes = (buffers: ArrayBuffer[]) => buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0);
      expect(transferBytes(options.transfer)).toBeLessThan(transferBytes(footingMeshTransfers(baseline)));
      const delivered = structuredClone(reply, options);
      let prepared = new Map<string, typeof baseline[number]>(delivered.outputs.map((entry: typeof baseline[number]) => [entry.key, entry]));
      const renderFallback = () => chunks.map(({key, terrain, roads, roadVerges}) => prepared.get(key)
        ?? {key, terrain, roads: roads ? [roads] : [], roadVerges});
      expect(bytes(renderFallback())).toBe(bytes(baseline));
      expect(renderFallback()[2].terrain).toBe(mesh);

      const next = {...request, id: 9, terrainDetails: [], roadDetails: []};
      scope.onmessage!({data: {type: 'build', request: workerInput(next)}});
      const [newReply, newOptions] = received.mock.calls[1];
      expect(newReply).toEqual({id: 9, outputs: []});
      expect(newOptions.transfer).toEqual([]);
      // The hook replaces (never merges) its map from the latest whole reply.
      prepared = new Map(newReply.outputs);
      expect(bytes(renderFallback())).toBe(bytes(buildFootingMeshes(workerInput(next), heightAt)));
      expect(renderFallback()[0].terrain).toBe(mesh);
    } finally { vi.unstubAllGlobals(); }
  });

  it('matches the inline terrain, road partitions and verge bytes without detaching scene inputs', () => {
    const terrain = { positions: new Float32Array([0, 0, 0, 16, 0, 0, 0, 0, 16, 16, 0, 16]),
      indices: new Uint32Array([0, 2, 1, 1, 2, 3]),
      normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), colors: new Float32Array(12).fill(.5) };
    const roads = { ...terrain, positions: terrain.positions.map((v, i) => i % 3 === 1 ? .3 : v),
      road: new Float32Array([0, 0, 2, 0, 1, 0, 2, 0, 0, 1, 2, 0, 1, 1, 2, 0]), terrainLift: new Float32Array(4).fill(.3) };
    const ground = { cols: 32, rows: 32, heights: Array.from({ length: 1024 }, (_, i) => 50 + Math.sin(i / 32) * .01) } as GroundWorld;
    const heightAt = (x: number, z: number) => groundSurfaceY(ground, x, z);
    const spec = { centerX: 8, centerZ: 8, innerRadius: 3, outerRadius: 6, maxEdgeM: 1 };
    const request: FootingMeshRequest = { id: 1, chunks: [{ key: '0|0', cx: 0, cy: 0, terrain, roads, roadVerges: roads }],
      terrainDetails: [spec], roadDetails: [spec], refineVerges: true };
    const sourceBytes = () => JSON.stringify(request, (_key, value) => ArrayBuffer.isView(value)
      ? Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) : value);
    const before = sourceBytes();
    // The browser clones requests; only buffers owned by the worker are returned
    // by transfer. Check all typed-array bytes against the original algorithms.
    const output = buildFootingMeshes(structuredClone(request), heightAt);
    const detail = { ...spec, heightAt }, at = { x: 0, z: 0 };
    expect(output).toEqual([{ key: '0|0', terrain: refineTerrainForDetails(terrain, at, [detail]),
      roads: refineRoadMeshesForFooting(roads, at, detail), roadVerges: refineRoadMeshForFooting(roads, at, detail) }]);
    const transfer = footingMeshTransfers(output);
    expect(new Set(transfer).size).toBe(transfer.length);
    const delivered = structuredClone(output, { transfer });
    expect(delivered[0].terrain.positions.length).toBeGreaterThan(terrain.positions.length);
    expect(sourceBytes()).toBe(before);
    expect(terrain.positions.buffer.byteLength).toBe(48);
  });
});
