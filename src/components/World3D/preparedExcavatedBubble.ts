/** Prepared excavation travels through the existing bubble worker, with the
 * original source's geology/tint/depth metadata. This creates no live editor
 * and never admits a save or relocates accepted feet. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 01:52:39
 * Dependents: components/World3D/VolumeGroundBubble.tsx, components/World3D/createVolumeBubbleClient.ts, components/World3D/volumeBubbleWorker.ts, devtools/excavatedHome/ExcavatedVolumeReview.tsx
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BubbleVolume } from './createVolumeBubbleClient';
import type { ExcavatedVolumeCandidate } from '@/systems/worldforge/town/excavateSettlementVolume';
import { BRICK, BRICK_ALLOCATED, Material, VoxelVolume, type VolumeSnapshot } from '@/systems/worldforge/terrain/voxelVolume';
import { substance, colorAtDepth } from '@/systems/worldforge/terrain/materials';
import { depthDatumFor, meshSlab, planSlabs, transfersOfSlab, transfersOfTintField, type BubbleSlab } from '@/systems/worldforge/terrain/volumeBubbleCore';

export interface PreparedExcavatedBubbleSource extends Omit<BubbleVolume, 'volume' | 'fillMs' | 'solidCells' | 'slabCount'> {
  snapshot: VolumeSnapshot;
  meshRecipe: 'excavated-worked-v1';
  candidateKey: string;
  sourceKey: string;
  sourceRevision: string;
}
export type PreparedBubbleMessage =
  | (Omit<BubbleVolume, 'volume'> & { type: 'fill'; id: number; snapshot: VolumeSnapshot })
  | { type: 'slab'; id: number; slab: BubbleSlab }
  | { type: 'done'; id: number; meshMs: number; drawnSlabs: number };

// Real structured clones can cross realms. instanceof would reject a valid
// transferred Uint8Array from another window; retain the native view check.
const byteArray = (value: unknown): value is Uint8Array => ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]';
const floatArray = (value: unknown): value is Float32Array => ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Float32Array]';

/** Bound and validate sparse storage BEFORE the volume constructor allocates.
 * Count actual solids rather than carrying the pre-excavation cell count. */
export function validatePreparedExcavatedBubble(source: PreparedExcavatedBubbleSource): number {
  const s = source.snapshot, n = s.cellsPerEdge, ny = s.cellsY ?? n;
  if (source.meshRecipe !== 'excavated-worked-v1' || !source.candidateKey || !source.sourceKey || !source.sourceRevision ||
      ![n, ny].every(v => Number.isSafeInteger(v) && v >= BRICK && v % BRICK === 0) || n * n * ny > 2_000_000 ||
      source.cellsPerEdge !== n || source.cellsY !== ny || ![...source.originM, source.cellM].every(Number.isFinite) || source.cellM <= 0 ||
      !byteArray(s.brickUniform) || !byteArray(s.brickCells) || s.brickUniform.length !== (n / BRICK) ** 2 * (ny / BRICK) ||
      !floatArray(source.originalTopY) || source.originalTopY.length !== n * n || !source.originalTopY.every(Number.isFinite) || !source.stackKey || !source.stack.length ||
      !Number.isFinite(source.minorityShare) || source.minorityShare < 0 || source.minorityShare > 1) throw new Error('Invalid prepared excavation source');
  const key = JSON.parse(source.candidateKey);
  if (key.source?.[0] !== source.sourceKey || key.source?.[1] !== source.sourceRevision || key.step !== source.cellM ||
      JSON.stringify(key.origin) !== JSON.stringify(source.originM)) throw new Error('Prepared excavation source identity mismatch');
  for (const band of source.stack) { substance(band.substance); if (!(band.depthM > 0)) throw new Error('Invalid source strata'); }
  const tint = source.tintField;
  if (!byteArray(tint.index) || !floatArray(tint.palette) || tint.cellsPerEdge !== n || tint.cellM !== source.cellM || JSON.stringify(tint.originM) !== JSON.stringify(source.originM) ||
      tint.index.length !== n * n || tint.palette.length < 3 || tint.palette.length > 768 || tint.palette.length % 3 ||
      !tint.palette.every(Number.isFinite) || tint.index.some(i => i * 3 >= tint.palette.length)) throw new Error('Invalid retained source tint');
  let allocated = 0, solids = 0;
  for (const m of s.brickUniform) {
    if (m === BRICK_ALLOCATED) { allocated++; continue; }
    substance(m); if (m !== Material.Air) solids += BRICK ** 3;
  }
  if (s.brickCells.length !== allocated * BRICK ** 3) throw new Error('Invalid prepared excavation sparse cells');
  for (const m of s.brickCells) { substance(m); if (m !== Material.Air) solids++; }
  return solids;
}

/** The source owner supplies the unchanged base bubble and its retained epoch.
 * Copies are preparation buffers. Once onFill returns, the renderer's returned
 * volume is the sole live editing owner; retire the preparation candidate. */
export function prepareExcavatedBubble(candidate: ExcavatedVolumeCandidate, base: BubbleVolume,
  source: { sourceKey: string; revision: string }): PreparedExcavatedBubbleSource {
  if (candidate.sourceKey !== source.sourceKey || candidate.sourceRevision !== source.revision ||
      candidate.cellM !== base.cellM || candidate.volume.cells !== base.cellsPerEdge || candidate.volume.cellsY !== base.cellsY ||
      JSON.stringify(candidate.originM) !== JSON.stringify(base.originM)) throw new Error('Excavation base source mismatch');
  const { volume: _volume, fillMs: _fill, solidCells: _solid, slabCount: _slabs, ...metadata } = base;
  const prepared: PreparedExcavatedBubbleSource = { ...metadata, originM: [...base.originM],
    originalTopY: base.originalTopY.slice(), stack: base.stack.map(band => ({ ...band })), stackCounts: { ...base.stackCounts },
    tintField: { ...base.tintField, originM: [...base.tintField.originM], index: base.tintField.index.slice(), palette: base.tintField.palette.slice() },
    snapshot: candidate.volume.snapshot(), meshRecipe: 'excavated-worked-v1', candidateKey: candidate.candidateKey,
    sourceKey: candidate.sourceKey, sourceRevision: candidate.sourceRevision };
  validatePreparedExcavatedBubble(prepared);
  return prepared;
}

/** Pure worker branch, also tested with real structured-clone transfers. The
 * temporary meshing volume dies after this call; main-thread onFill owns edits. */
export function emitPreparedExcavatedBubble(source: PreparedExcavatedBubbleSource, id: number,
  post: (message: PreparedBubbleMessage, transfers?: Transferable[]) => void): void {
  const start = Date.now(), solidCells = validatePreparedExcavatedBubble(source);
  const volume = VoxelVolume.fromSnapshot(source.snapshot), slabs = planSlabs(volume.cells, volume.cellsY);
  // Posting transfers these arrays. Retain only the private read-only datum
  // needed while this build emits its slabs, exactly like the natural worker.
  const datum = depthDatumFor(source.originalTopY.slice(), source.originM, source.cellM, source.cellsPerEdge);
  post({ ...source, type: 'fill', id, fillMs: Date.now() - start, solidCells, slabCount: slabs.length },
    [source.snapshot.brickUniform.buffer, source.snapshot.brickCells.buffer, source.originalTopY.buffer, ...transfersOfTintField(source.tintField)]);
  const meshStart = Date.now(); let drawnSlabs = 0;
  for (const coord of slabs) {
    const slab = meshSlab(volume, source.cellM, source.originM, d => colorAtDepth(d, source.stack), datum, coord, undefined, 'excavated-worked-v1');
    if (slab) { drawnSlabs++; post({ type: 'slab', id, slab }, transfersOfSlab(slab)); }
  }
  post({ type: 'done', id, meshMs: Date.now() - meshStart, drawnSlabs });
}
