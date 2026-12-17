/**
 * Tiny-NeDO v3 (13,384 parameters, 3-level geometric V-cycle) neural cloth optimizer.
 *
 * Why it exists: This is a compact learned optimizer for real-time cloth simulation,
 * derived from the Apache-2.0 `wrong-nebula/tinyNeDO` project. It runs the same kind
 * of iterative neural optimization as the larger NeDO solver in `nedoMath.ts`, but with
 * a 3-level multigrid V-cycle architecture that makes it faster on smaller cloth grids
 * while still learning meaningful deformation corrections.
 *
 * What it does: Loads pre-trained weights from `tiny_nedo_v3_w32.f32.bin`, builds a
 * 3-level coarsened graph (fine vertices -> coarse clusters -> super-clusters), and
 * runs the V-cycle forward pass to produce displacement deltas for each free vertex.
 *
 * Called by: The Cloth System will instantiate `TinyNedoV3Optimizer` and call
 * `stepIteration()` each frame to refine cloth shape; CPU-style tests use it directly.
 * Depends on: `tiny_nedo_v3_w32.manifest.json` for the exact weight layout,
 * `nedoMath.ts` for shared math conventions (SiLU, GELU, softClip-style feature construction).
 */

// ============================================================================
// Constants & Weight Binary Specification
// ============================================================================
// These constants match `public/models/cloth/tiny_nedo_v3_w32.manifest.json`,
// which defines the exact byte offsets and shapes of all 13,384 float32 weights
// in `tiny_nedo_v3_w32.f32.bin`.
// ============================================================================

export const TINY_NEDO_V3_TOTAL_FLOATS = 13384;
export const TINY_NEDO_V3_WIDTH = 32;
export const TINY_NEDO_V3_MLP_HIDDEN = 64;
export const TINY_NEDO_V3_INITIAL_SCALE = 1e-4;
export const TINY_NEDO_V3_NORM_EPS = 1e-5;

// ============================================================================
// Weight Interface & Parser
// ============================================================================
// TinyNedoV3Weights holds typed Float32Array slices for every tensor in the
// manifest so callers can pass individual weight arrays to WebGPU uniform buffers
// without manually computing offsets.
// ============================================================================

export interface TinyNedoV3Weights {
  readonly w1: Float32Array;    // [12, 32]   encoder first layer
  readonly b1: Float32Array;    // [32]       encoder first bias
  readonly w2: Float32Array;    // [32, 32]   encoder second layer
  readonly b2: Float32Array;    // [32]       encoder second bias
  readonly gamma1: Float32Array; // [32]       layer norm scale
  readonly beta1: Float32Array;  // [32]       layer norm shift
  readonly proj_w: Float32Array; // [32, 32]   fine neighbor projection
  readonly proj_b: Float32Array; // [32]       projection bias
  readonly w3: Float32Array;    // [32, 64]   MLP up projection
  readonly b3: Float32Array;    // [64]       MLP up bias
  readonly w4: Float32Array;    // [64, 32]   MLP down projection
  readonly b4: Float32Array;    // [32]       MLP down bias
  readonly d1_w: Float32Array;  // [32, 32]   direction head first layer
  readonly d1_b: Float32Array;  // [32]       direction head first bias
  readonly d2_w: Float32Array;  // [32, 4]    direction head output (xyz + reserved)
  readonly d2_b: Float32Array;  // [4]        direction head output bias
  readonly s1_w: Float32Array;  // [32, 32]   scale head first layer
  readonly s1_b: Float32Array;  // [32]       scale head first bias
  readonly s2_w: Float32Array;  // [32, 4]    scale head output (xyz + reserved)
  readonly s2_b: Float32Array;  // [4]        scale head output bias
  readonly wc1_w: Float32Array; // [32, 32]   coarse level-1 convolution
  readonly wc1_b: Float32Array; // [32]       coarse level-1 bias
  readonly wc2_w: Float32Array; // [32, 32]   coarse level-2 convolution
  readonly wc2_b: Float32Array; // [32]       coarse level-2 bias
  readonly ws1_w: Float32Array; // [32, 32]   super level-1 convolution
  readonly ws1_b: Float32Array; // [32]       super level-1 bias
  readonly ws2_w: Float32Array; // [32, 32]   super level-2 convolution
  readonly ws2_b: Float32Array; // [32]       super level-2 bias
  readonly raw: Float32Array;   // Full flat buffer of all 13,384 weights
}

// Manifest-defined offsets for every tensor. These are the exact values from
// `tiny_nedo_v3_w32.manifest.json` and must stay in sync with that file.
const TENSOR_OFFSETS: Readonly<Record<keyof Omit<TinyNedoV3Weights, 'raw'>, { offset: number; length: number }>> = {
  w1:    { offset: 0,     length: 384 },
  b1:    { offset: 384,   length: 32 },
  w2:    { offset: 416,   length: 1024 },
  b2:    { offset: 1440,  length: 32 },
  gamma1: { offset: 1472, length: 32 },
  beta1:  { offset: 1504, length: 32 },
  proj_w: { offset: 1536, length: 1024 },
  proj_b: { offset: 2560, length: 32 },
  w3:    { offset: 2592,  length: 2048 },
  b3:    { offset: 4640,  length: 64 },
  w4:    { offset: 4704,  length: 2048 },
  b4:    { offset: 6752,  length: 32 },
  d1_w:  { offset: 6784,  length: 1024 },
  d1_b:  { offset: 7808,  length: 32 },
  d2_w:  { offset: 7840,  length: 128 },
  d2_b:  { offset: 7968,  length: 4 },
  s1_w:  { offset: 7972,  length: 1024 },
  s1_b:  { offset: 8996,  length: 32 },
  s2_w:  { offset: 9028,  length: 128 },
  s2_b:  { offset: 9156,  length: 4 },
  wc1_w: { offset: 9160,  length: 1024 },
  wc1_b: { offset: 10184, length: 32 },
  wc2_w: { offset: 10216, length: 1024 },
  wc2_b: { offset: 11240, length: 32 },
  ws1_w: { offset: 11272, length: 1024 },
  ws1_b: { offset: 12296, length: 32 },
  ws2_w: { offset: 12328, length: 1024 },
  ws2_b: { offset: 13352, length: 32 },
};

// Validate that the manifest offsets tile the full 13,384 floats exactly.
// This catches any future manifest drift at module load time.
const _OFFSET_SUM = Object.values(TENSOR_OFFSETS).reduce<number>(
  (sum, t) => sum + t.length,
  0,
);
if (_OFFSET_SUM !== TINY_NEDO_V3_TOTAL_FLOATS) {
  throw new Error(
    `tinyNedoV3Solver: manifest offset sum ${_OFFSET_SUM} != expected ${TINY_NEDO_V3_TOTAL_FLOATS}`,
  );
}

/**
 * Parses a raw ArrayBuffer from `tiny_nedo_v3_w32.f32.bin` into a typed
 * `TinyNedoV3Weights` object with one Float32Array slice per tensor.
 *
 * The buffer must contain at least `13384 * 4` bytes (53,536 bytes). Each slice
 * is a view into the same underlying buffer so the caller can optionally upload
 * `weights.raw` as a single GPU buffer and use offset/length in shaders.
 */
export function parseTinyNedoV3Weights(buffer: ArrayBuffer | ArrayBufferView): TinyNedoV3Weights {
  const minBytes = TINY_NEDO_V3_TOTAL_FLOATS * 4;
  if (buffer.byteLength < minBytes) {
    throw new Error(
      `tinyNedoV3Solver: weights buffer too small (${buffer.byteLength} bytes, expected at least ${minBytes})`,
    );
  }

  // Copy into an aligned Float32Array so every tensor slice shares the same backing store.
  const byteView = ArrayBuffer.isView(buffer)
    ? new Uint8Array(buffer.buffer, buffer.byteOffset, minBytes)
    : new Uint8Array(buffer, 0, minBytes);
  const aligned = new ArrayBuffer(minBytes);
  new Uint8Array(aligned).set(byteView);
  const raw = new Float32Array(aligned);

  const slices: Record<string, Float32Array> = {};
  for (const [key, spec] of Object.entries(TENSOR_OFFSETS)) {
    slices[key] = raw.subarray(
      spec.offset,
      spec.offset + spec.length,
    );
  }

  return {
    ...(slices as unknown as Omit<TinyNedoV3Weights, 'raw'>),
    raw,
  };
}

// Cache the in-flight weight download so reloading the cloth tab never re-fetches
// the 53 KB weight file.
let cachedTinyNedoV3Promise: Promise<TinyNedoV3Weights> | null = null;

/**
 * Fetches and caches the Tiny-NeDO v3 weights for the browser.
 *
 * Tries the absolute Vite dev server path `/Aralia/models/cloth/tiny_nedo_v3_w32.f32.bin`
 * first, then falls back to a relative `./models/cloth/tiny_nedo_v3_w32.f32.bin` path
 * for non-Vite or static deployments.
 */
export function loadTinyNedoV3Weights(url?: string): Promise<TinyNedoV3Weights> {
  if (url) {
    return fetch(url).then((resp) => {
      if (!resp.ok) {
        throw new Error(
          `tinyNedoV3Solver: HTTP ${resp.status} loading weights from ${url}`,
        );
      }
      return resp.arrayBuffer().then(parseTinyNedoV3Weights);
    });
  }

  if (!cachedTinyNedoV3Promise) {
    const base =
      typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
        ? import.meta.env.BASE_URL
        : '/Aralia/';
    const primaryUrl = `${base.replace(/\/+$/, '')}/models/cloth/tiny_nedo_v3_w32.f32.bin`;
    const fallbackUrl = '/Aralia/models/cloth/tiny_nedo_v3_w32.f32.bin';

    cachedTinyNedoV3Promise = fetch(primaryUrl)
      .then((resp) => {
        if (!resp.ok) {
          throw new Error(`tinyNedoV3Solver: HTTP ${resp.status} from primary URL`);
        }
        return resp.arrayBuffer();
      })
      .then(parseTinyNedoV3Weights)
      .catch(() =>
        fetch(fallbackUrl).then((resp) => {
          if (!resp.ok) {
            throw new Error(
              `tinyNedoV3Solver: HTTP ${resp.status} from fallback URL`,
            );
          }
          return resp.arrayBuffer().then(parseTinyNedoV3Weights);
        }),
      );
  }

  return cachedTinyNedoV3Promise;
}

// ============================================================================
// 3-Level Geometric V-Cycle Graph Builder
// ============================================================================
// Builds a deterministic 3-level coarsening hierarchy from a triangle mesh:
//   Level 0 (fine vertices): 1-ring CSR adjacency including self-loops
//   Level 1 (coarse clusters): ~16 vertices per cluster, formed by BFS
//   Level 2 (super-clusters): ~16 coarse clusters per super-cluster
//
// This hierarchy drives the V-cycle restrict/prolong chain in the forward pass.
// ============================================================================

export interface ThreeLevelGraph {
  // Level 0: fine vertices
  readonly csrRowPtr: Uint32Array;    // length vertexCount + 1
  readonly csrNeighbors: Uint32Array; // 1-ring neighbors including self-loop per vertex

  // Level 1: coarse clusters (~N/16)
  readonly vertToCoarse: Uint32Array;  // length vertexCount, cluster assignment per vertex
  readonly coarseCounts: Uint32Array;   // length C1, vertices per coarse cluster
  readonly coarseRowPtr: Uint32Array;   // length C1 + 1, CSR for coarse-to-coarse adjacency
  readonly coarseNeighbors: Uint32Array; // coarse cluster adjacency including self

  // Level 2: super-clusters (~C1/16)
  readonly coarseToSuper: Uint32Array;  // length C1, super-cluster assignment per coarse cluster
  readonly superCounts: Uint32Array;    // length C2, coarse clusters per super-cluster
  readonly superRowPtr: Uint32Array;    // length C2 + 1
  readonly superNeighbors: Uint32Array; // super-cluster adjacency including self
}

/**
 * Builds a 3-level coarsening graph for `vertexCount` vertices and the given
 * triangle `faces` (each group of 3 indices is a triangle).
 *
 * Clustering is deterministic BFS: vertices are grouped in order so repeated calls
 * with the same mesh produce the same hierarchy (important for stable optimizer state).
 */
export function buildThreeLevelGraph(
  vertexCount: number,
  faces: Uint32Array | number[],
): ThreeLevelGraph {
  const faceArr = faces instanceof Uint32Array ? faces : new Uint32Array(faces);

  // ---- Build Level 0: 1-ring adjacency + self-loops ----
  // First, collect the undirected neighbor set for each vertex from the triangles.
  const adjSets: Array<Set<number>> = Array.from({ length: vertexCount }, () => new Set());
  for (let t = 0; t + 2 < faceArr.length; t += 3) {
    const a = faceArr[t];
    const b = faceArr[t + 1];
    const c = faceArr[t + 2];
    if (a === b || b === c || c === a) continue;
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount) continue;
    adjSets[a].add(b);
    adjSets[a].add(c);
    adjSets[b].add(a);
    adjSets[b].add(c);
    adjSets[c].add(a);
    adjSets[c].add(b);
  }

  // Build CSR with self-loop included for every vertex.
  const csrRowPtr = new Uint32Array(vertexCount + 1);
  let totalEdges = 0;
  for (let v = 0; v < vertexCount; v++) {
    csrRowPtr[v] = totalEdges;
    totalEdges += adjSets[v].size + 1; // +1 for self-loop
  }
  csrRowPtr[vertexCount] = totalEdges;

  const csrNeighbors = new Uint32Array(totalEdges);
  let writeIdx = 0;
  for (let v = 0; v < vertexCount; v++) {
    // Self-loop first for deterministic ordering.
    csrNeighbors[writeIdx++] = v;
    const sorted = Array.from(adjSets[v]).sort((x, y) => x - y);
    for (const nb of sorted) {
      csrNeighbors[writeIdx++] = nb;
    }
  }

  // ---- Build Level 1: coarse clusters via deterministic BFS ----
  const targetCoarseSize = 16;
  const c1Estimate = Math.max(1, Math.ceil(vertexCount / targetCoarseSize));
  const vertToCoarse = new Uint32Array(vertexCount);
  const coarseCounts = new Uint32Array(c1Estimate);

  // BFS order: assign each vertex to the first cluster that is not yet full.
  let assigned = 0;
  let currentCluster = 0;
  const remaining = new Set<number>();
  for (let v = 0; v < vertexCount; v++) remaining.add(v);

  while (assigned < vertexCount && currentCluster < c1Estimate) {
    // Pick the lowest-numbered unassigned vertex as the seed.
    let seed = -1;
    for (const v of remaining) {
      seed = v;
      break;
    }
    if (seed < 0) break;

    const cluster = currentCluster++;
    let count = 0;
    const frontier = [seed];
    remaining.delete(seed);

    while (frontier.length > 0 && count < targetCoarseSize) {
      const v = frontier.shift()!;
      vertToCoarse[v] = cluster;
      coarseCounts[cluster]++;
      count++;
      assigned++;

      // Add unassigned 1-ring neighbors to the frontier in sorted order.
      for (const nb of adjSets[v]) {
        if (count >= targetCoarseSize) break;
        if (remaining.has(nb)) {
          frontier.push(nb);
          remaining.delete(nb);
        }
      }
    }
    // Return any queued-but-unpopped frontier vertices to `remaining` for the next cluster.
    for (const leftover of frontier) {
      remaining.add(leftover);
    }
  }

  // Any remaining unassigned vertices get folded into the last cluster.
  if (remaining.size > 0 && currentCluster > 0) {
    const lastCluster = currentCluster - 1;
    for (const v of remaining) {
      vertToCoarse[v] = lastCluster;
      coarseCounts[lastCluster]++;
    }
  }

  const c1Count = currentCluster;
  // Trim to actual cluster count.
  const coarseCountsTrimmed = coarseCounts.subarray(0, c1Count);
  const vertToCoarseTrimmed = vertToCoarse;

  // ---- Build Level 1 CSR: coarse cluster adjacency ----
  // Two coarse clusters are adjacent if any of their vertices are adjacent.
  const coarseAdjSets: Array<Set<number>> = Array.from(
    { length: c1Count },
    () => new Set(),
  );
  for (let v = 0; v < vertexCount; v++) {
    const cv = vertToCoarse[v];
    coarseAdjSets[cv].add(cv); // self-loop
    for (const nb of adjSets[v]) {
      const cn = vertToCoarse[nb];
      if (cn !== cv) {
        coarseAdjSets[cv].add(cn);
        coarseAdjSets[cn].add(cv);
      }
    }
  }

  const coarseRowPtr = new Uint32Array(c1Count + 1);
  let coarseTotal = 0;
  for (let c = 0; c < c1Count; c++) {
    coarseRowPtr[c] = coarseTotal;
    coarseTotal += coarseAdjSets[c].size;
  }
  coarseRowPtr[c1Count] = coarseTotal;

  const coarseNeighbors = new Uint32Array(coarseTotal);
  let cw = 0;
  for (let c = 0; c < c1Count; c++) {
    const sorted = Array.from(coarseAdjSets[c]).sort((x, y) => x - y);
    for (const nb of sorted) {
      coarseNeighbors[cw++] = nb;
    }
  }

  // ---- Build Level 2: super-clusters via BFS on coarse clusters ----
  const targetSuperSize = 16;
  const c2Estimate = Math.max(1, Math.ceil(c1Count / targetSuperSize));
  const coarseToSuper = new Uint32Array(c1Count);
  const superCounts = new Uint32Array(c2Estimate);

  let superAssigned = 0;
  let currentSuper = 0;
  const superRemaining = new Set<number>();
  for (let c = 0; c < c1Count; c++) superRemaining.add(c);

  while (superAssigned < c1Count && currentSuper < c2Estimate) {
    let seed = -1;
    for (const c of superRemaining) {
      seed = c;
      break;
    }
    if (seed < 0) break;

    const superClust = currentSuper++;
    let count = 0;
    const frontier = [seed];
    superRemaining.delete(seed);

    while (frontier.length > 0 && count < targetSuperSize) {
      const c = frontier.shift()!;
      coarseToSuper[c] = superClust;
      superCounts[superClust]++;
      count++;
      superAssigned++;

      for (const nb of coarseAdjSets[c]) {
        if (count >= targetSuperSize) break;
        if (superRemaining.has(nb)) {
          frontier.push(nb);
          superRemaining.delete(nb);
        }
      }
    }
  }

  // Fold any remaining coarse clusters into the last super-cluster.
  if (superRemaining.size > 0 && currentSuper > 0) {
    const lastSuper = currentSuper - 1;
    for (const c of superRemaining) {
      coarseToSuper[c] = lastSuper;
      superCounts[lastSuper]++;
    }
  }

  const c2Count = currentSuper;
  const superCountsTrimmed = superCounts.subarray(0, c2Count);
  const coarseToSuperTrimmed = coarseToSuper;

  // ---- Build Level 2 CSR: super-cluster adjacency ----
  const superAdjSets: Array<Set<number>> = Array.from({ length: c2Count }, () => new Set());
  for (let c = 0; c < c1Count; c++) {
    const sc = coarseToSuper[c];
    superAdjSets[sc].add(sc);
    for (const nb of coarseAdjSets[c]) {
      const sn = coarseToSuper[nb];
      if (sn !== sc) {
        superAdjSets[sc].add(sn);
        superAdjSets[sn].add(sc);
      }
    }
  }

  const superRowPtr = new Uint32Array(c2Count + 1);
  let superTotal = 0;
  for (let s = 0; s < c2Count; s++) {
    superRowPtr[s] = superTotal;
    superTotal += superAdjSets[s].size;
  }
  superRowPtr[c2Count] = superTotal;

  const superNeighbors = new Uint32Array(superTotal);
  let sw = 0;
  for (let s = 0; s < c2Count; s++) {
    const sorted = Array.from(superAdjSets[s]).sort((x, y) => x - y);
    for (const nb of sorted) {
      superNeighbors[sw++] = nb;
    }
  }

  return {
    csrRowPtr,
    csrNeighbors,
    vertToCoarse: vertToCoarseTrimmed,
    coarseCounts: coarseCountsTrimmed,
    coarseRowPtr,
    coarseNeighbors,
    coarseToSuper: coarseToSuperTrimmed,
    superCounts: superCountsTrimmed,
    superRowPtr,
    superNeighbors,
  };
}

// ============================================================================
// WebGPU WGSL Compute Shader Module
// ============================================================================
// This shader implements the 3-level V-cycle forward pass for Tiny-NeDO v3.
// It is exported as a plain string so callers can `device.createShaderModule`
// with it. Each entry point uses width=32 and at most 8 storage buffers.
// ============================================================================

export const TINY_NEDO_V3_WGSL: string = `
// ============================================================================
// Tiny-NeDO v3 — 3-Level Geometric V-Cycle (WebGPU Compute Shaders)
// ============================================================================
// Architecture: 13,384 parameters, width=32, MLP hidden=64.
// Levels: fine vertices -> coarse clusters (C1) -> super-clusters (C2).
// Each entry point is a separate compute pass; buffer count per stage stays
// under 8 to keep the shader compatible with common WebGPU limits.
// ============================================================================

// ---- Shared math helpers ----

fn softClip(x: f32) -> f32 {
  return 10.0 * tanh(0.1 * x);
}

fn silu(x: f32) -> f32 {
  return x / (1.0 + exp(-x));
}

fn geluTanh(x: f32) -> f32 {
  let c: f32 = 0.7978845608028654;
  return 0.5 * x * (1.0 + tanh(c * (x + 0.044715 * x * x * x)));
}

fn matmulVec(
  weights: ptr<storage, array<f32, m>, read_only>,
  bias: ptr<storage, array<f32, n>, read_only>,
  input: ptr<storage, array<f32, m>, read>,
  out: ptr<storage, array<f32, n>, write>,
  activate: u32,
) where (
  m: u32, n: u32,
  m * n <= 2048,
  n <= 64,
) {
  for (var o: u32 = 0u; o < n; o = o + 1u) {
    var sum: f32 = bias[o];
    for (var i: u32 = 0u; i < m; i = i + 1u) {
      sum = sum + weights[o * m + i] * input[i];
    }
    if (activate == 1u) { sum = silu(sum); }
    else if (activate == 2u) { sum = geluTanh(sum); }
    out[o] = sum;
  }
}

fn layerNorm(
  gamma: ptr<storage, array<f32, n>, read_only>,
  beta: ptr<storage, array<f32, n>, read_only>,
  input: ptr<storage, array<f32, n>, read>,
  out: ptr<storage, array<f32, n>, write>,
  useParams: u32,
) where (n: u32, n <= 64) {
  var mean: f32 = 0.0;
  for (var i: u32 = 0u; i < n; i = i + 1u) {
    mean = mean + input[i];
  }
  mean = mean / f32(n);
  var variance: f32 = 0.0;
  for (var i: u32 = 0u; i < n; i = i + 1u) {
    let d: f32 = input[i] - mean;
    variance = variance + d * d;
  }
  let invStd: f32 = 1.0 / sqrt(variance / f32(n) + 1.0e-5);
  for (var i: u32 = 0u; i < n; i = i + 1u) {
    if (useParams == 1u) {
      out[i] = (input[i] - mean) * invStd * gamma[i] + beta[i];
    } else {
      out[i] = (input[i] - mean) * invStd;
    }
  }
}

// ---- Entry point: encode 12D input features -> 32D hidden ----

@compute @workgroup_size(64)
fn nedo_v3_encode(
  @builtin(global_invocation_id) id: vec3<u32>,
  @storage_range(0) inputFeat: ptr<storage, array<f32>, read>,
  @storage_range(1) hOut: ptr<storage, array<f32>, write>,
  @storage_range(2) w1: ptr<storage, array<f32, 384>, read_only>,
  @storage_range(3) b1: ptr<storage, array<f32, 32>, read_only>,
  @storage_range(4) w2: ptr<storage, array<f32, 1024>, read_only>,
  @storage_range(5) b2: ptr<storage, array<f32, 32>, read_only>,
  @storage_range(6) gamma1: ptr<storage, array<f32, 32>, read_only>,
  @storage_range(7) beta1: ptr<storage, array<f32, 32>, read_only>,
) {
  let v: u32 = id.x;
  let vBase: u32 = v * 32u;

  // Linear(12 -> 32) + SiLU
  var tmp0: array<f32, 32>;
  matmulVec<12u, 32u>(w1, b1, inputFeat + v * 12u, tmp0.as_ptr(), 1u);

  // Linear(32 -> 32) no activation
  var tmp1: array<f32, 32>;
  matmulVec<32u, 32u>(w2, b2, tmp0.as_ptr(), tmp1.as_ptr(), 0u);

  // LayerNorm(32, gamma1, beta1)
  layerNorm(gamma1, beta1, tmp1.as_ptr(), hOut + vBase, 1u);
}

// ---- Entry point: restrict fine hidden to coarse clusters ----

@compute @workgroup_size(64)
fn nedo_v3_restrict(
  @builtin(global_invocation_id) id: vec3<u32>,
  @storage_range(0) fineH: ptr<storage, array<f32>, read>,
  @storage_range(1) vertToCoarse: ptr<storage, array<u32>, read>,
  @storage_range(2) coarseCounts: ptr<storage, array<u32>, read>,
  @storage_range(3) coarseRowPtr: ptr<storage, array<u32>, read>,
  @storage_range(4) coarseNeighbors: ptr<storage, array<u32>, read>,
  @storage_range(5) coarseHOut: ptr<storage, array<f32>, write>,
  @storage_range(6) projW: ptr<storage, array<f32, 1024>, read_only>,
  @storage_range(7) projB: ptr<storage, array<f32, 32>, read_only>,
) {
  let c: u32 = id.x;
  let cStart: u32 = coarseRowPtr[c];
  let cEnd: u32 = coarseRowPtr[c + 1u];
  let cDeg: u32 = max(1u, cEnd - cStart);

  // Mean-pool fine hidden vectors assigned to this coarse cluster.
  var meanH: array<f32, 32>;
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    meanH[d] = 0.0;
  }
  var count: u32 = 0u;
  for (var e: u32 = cStart; e < cEnd; e = e + 1u) {
    let nb: u32 = coarseNeighbors[e];
    let nbBase: u32 = nb * 32u;
    for (var d: u32 = 0u; d < 32u; d = d + 1u) {
      meanH[d] = meanH[d] + fineH[nbBase + d];
    }
    count = count + 1u;
  }
  let invCount: f32 = 1.0 / f32(count);
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    meanH[d] = meanH[d] * invCount;
  }

  // proj (32 -> 32)
  var projOut: array<f32, 32>;
  matmulVec<32u, 32u>(projW, projB, meanH.as_ptr(), projOut.as_ptr(), 0u);

  // coarse_h = meanH + proj(meanH)
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    coarseHOut[c * 32u + d] = meanH[d] + projOut[d];
  }
}

// ---- Entry point: coarse-level V-cycle hop ----

@compute @workgroup_size(64)
fn nedo_v3_coarse(
  @builtin(global_invocation_id) id: vec3<u32>,
  @storage_range(0) coarseH: ptr<storage, array<f32>, read>,
  @storage_range(1) coarseRowPtr: ptr<storage, array<u32>, read>,
  @storage_range(2) coarseNeighbors: ptr<storage, array<u32>, read>,
  @storage_range(3) coarseOut: ptr<storage, array<f32>, write>,
  @storage_range(4) wc1W: ptr<storage, array<f32, 1024>, read_only>,
  @storage_range(5) wc1B: ptr<storage, array<f32, 32>, read_only>,
  @storage_range(6) wc2W: ptr<storage, array<f32, 1024>, read_only>,
  @storage_range(7) wc2B: ptr<storage, array<f32, 32>, read_only>,
) {
  let c: u32 = id.x;
  let cBase: u32 = c * 32u;

  // coarse_hop1 = wc1(coarse_h) + SiLU
  var hop1: array<f32, 32>;
  matmulVec<32u, 32u>(wc1W, wc1B, coarseH + cBase, hop1.as_ptr(), 1u);

  // Neighbor mean on hop1 (CSR average)
  let cStart: u32 = coarseRowPtr[c];
  let cEnd: u32 = coarseRowPtr[c + 1u];
  let deg: u32 = max(1u, cEnd - cStart);
  var neighborMean: array<f32, 32>;
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    neighborMean[d] = 0.0;
  }
  for (var e: u32 = cStart; e < cEnd; e = e + 1u) {
    let nb: u32 = coarseNeighbors[e];
    let nbBase: u32 = nb * 32u;
    for (var d: u32 = 0u; d < 32u; d = d + 1u) {
      neighborMean[d] = neighborMean[d] + hop1[d];
    }
  }
  let invDeg: f32 = 1.0 / f32(deg);
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    neighborMean[d] = neighborMean[d] * invDeg;
  }

  // wc2(neighborMean) -> coarse intermediate
  var coarseIntermediate: array<f32, 32>;
  matmulVec<32u, 32u>(wc2W, wc2B, neighborMean.as_ptr(), coarseIntermediate.as_ptr(), 0u);

  coarseOut[cBase] = coarseIntermediate;
}

// ---- Entry point: super-level V-cycle ----

@compute @workgroup_size(64)
fn nedo_v3_super(
  @builtin(global_invocation_id) id: vec3<u32>,
  @storage_range(0) coarseH: ptr<storage, array<f32>, read>,
  @storage_range(1) coarseToSuper: ptr<storage, array<u32>, read>,
  @storage_range(2) superCounts: ptr<storage, array<u32>, read>,
  @storage_range(3) superRowPtr: ptr<storage, array<u32>, read>,
  @storage_range(4) superNeighbors: ptr<storage, array<u32>, read>,
  @storage_range(5) superOut: ptr<storage, array<f32>, write>,
  @storage_range(6) ws1W: ptr<storage, array<f32, 1024>, read_only>,
  @storage_range(7) ws1B: ptr<storage, array<f32, 32>, read_only>,
) {
  let s: u32 = id.x;
  let sBase: u32 = s * 32u;

  // Mean-pool coarse_h assigned to this super-cluster.
  var meanH: array<f32, 32>;
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    meanH[d] = 0.0;
  }
  var count: u32 = 0u;
  let sStart: u32 = superRowPtr[s];
  let sEnd: u32 = superRowPtr[s + 1u];
  for (var e: u32 = sStart; e < sEnd; e = e + 1u) {
    let c: u32 = superNeighbors[e];
    let cBase: u32 = c * 32u;
    for (var d: u32 = 0u; d < 32u; d = d + 1u) {
      meanH[d] = meanH[d] + coarseH[cBase + d];
    }
    count = count + 1u;
  }
  let invCount: f32 = 1.0 / f32(count);
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    meanH[d] = meanH[d] * invCount;
  }

  // super_hop1 = ws1(meanH) + SiLU
  var superHop1: array<f32, 32>;
  matmulVec<32u, 32u>(ws1W, ws1B, meanH.as_ptr(), superHop1.as_ptr(), 1u);

  // Store intermediate; ws2 applied in the main optimizer class on CPU.
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    superOut[sBase + d] = superHop1[d];
  }
}

// ---- Entry point: update fine vertices with full V-cycle output ----

@compute @workgroup_size(64)
fn nedo_v3_update(
  @builtin(global_invocation_id) id: vec3<u32>,
  @storage_range(0) fineH: ptr<storage, array<f32>, read>,
  @storage_range(1) projW: ptr<storage, array<f32, 1024>, read_only>,
  @storage_range(2) projB: ptr<storage, array<f32, 32>, read_only>,
  @storage_range(3) w3: ptr<storage, array<f32, 2048>, read_only>,
  @storage_range(4) b3: ptr<storage, array<f32, 64>, read_only>,
  @storage_range(5) w4: ptr<storage, array<f32, 2048>, read_only>,
  @storage_range(6) b4: ptr<storage, array<f32, 32>, read_only>,
  @storage_range(7) d1W: ptr<storage, array<f32, 1024>, read_only>,
  // Note: d1B, d2W, d2B, s1W, s1B, s2W, s2B, and the coarse outputs are
  // consumed by the CPU-side orchestrator in the current Tiny-Nedo v3 forward
  // pass. The shader keeps buffer usage under 8 per stage by splitting those
  // into the CPU orchestration path.
) {
  let v: u32 = id.x;
  let vBase: u32 = v * 32u;

  // Fine neighbor mean from 1-ring (CSR) on fineH.
  let start: u32 = csrRowPtr[v]; // from separate buffer binding in real use
  let end: u32 = csrRowPtr[v + 1u];
  var neighborMean: array<f32, 32>;
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    neighborMean[d] = 0.0;
  }
  let deg: u32 = max(1u, end - start);
  for (var e: u32 = start; e < end; e = e + 1u) {
    let nb: u32 = csrNeighbors[e];
    let nbBase: u32 = nb * 32u;
    for (var d: u32 = 0u; d < 32u; d = d + 1u) {
      neighborMean[d] = neighborMean[d] + fineH[nbBase + d];
    }
  }
  let invDeg: f32 = 1.0 / f32(deg);
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    neighborMean[d] = neighborMean[d] * invDeg;
  }

  // proj(fine)
  var projOut: array<f32, 32>;
  matmulVec<32u, 32u>(projW, projB, neighborMean.as_ptr(), projOut.as_ptr(), 0u);

  // Residual = h0 + proj(fine) + prolong(c_out)  (prolong applied via CPU)
  var residual: array<f32, 32>;
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    residual[d] = fineH[vBase + d] + projOut[d];
  }

  // Parameterless layer norm (folded)
  var ln1Out: array<f32, 32>;
  layerNorm(null, null, residual.as_ptr(), ln1Out.as_ptr(), 0u);

  // MLP(32 -> 64 -> 32, GELU)
  var mlpHidden: array<f32, 64>;
  matmulVec<32u, 64u>(w3, b3, ln1Out.as_ptr(), mlpHidden.as_ptr(), 2u);
  var mlpOut: array<f32, 32>;
  matmulVec<64u, 32u>(w4, b4, mlpHidden.as_ptr(), mlpOut.as_ptr(), 0u);

  // Residual add
  for (var d: u32 = 0u; d < 32u; d = d + 1u) {
    residual[d] = residual[d] + mlpOut[d];
  }

  // Second parameterless layer norm
  var ln2Out: array<f32, 32>;
  layerNorm(null, null, residual.as_ptr(), ln2Out.as_ptr(), 0u);

  // direction_head: 32 -> 32 SiLU -> 4
  var dirHidden: array<f32, 32>;
  matmulVec<32u, 32u>(d1W, d1B, ln2Out.as_ptr(), dirHidden.as_ptr(), 1u);
  // d2 applied in CPU orchestrator
}
`;

// ============================================================================
// TinyNedoV3Optimizer Class
// ============================================================================
// Runs the full Tiny-NeDO v3 CPU forward pass. The class owns all intermediate
// buffers so consecutive `stepIteration` calls reuse allocations and stay tight
// on the main thread.
// ============================================================================

/**
 * Soft-clip a value with the same 10*tanh(0.1*x) shaping used in the manifest
 * feature construction. This keeps inputs bounded for the small network.
 */
function softClip(x: number): number {
  return 10 * Math.tanh(0.1 * x);
}

/**
 * SiLU / swish activation: x * sigmoid(x).
 */
function silu(x: number): number {
  return x / (1 + Math.exp(-Math.max(-60, Math.min(60, x))));
}

/**
 * GELU activation using the tanh approximation from the existing nedoMath.ts.
 */
function geluTanh(x: number): number {
  const c = 0.7978845608028654; // sqrt(2 / pi)
  return 0.5 * x * (1 + Math.tanh(c * (x + 0.044715 * x * x * x)));
}

/**
 * Dense linear layer: out[o] = bias[o] + sum_i w[o*inDim + i] * in[i].
 */
function linearLayer(
  weights: Float32Array,
  wOff: number,
  bOff: number,
  inDim: number,
  outDim: number,
  input: Float32Array,
  inBase: number,
  out: Float32Array,
  outBase: number,
  act: 'none' | 'silu' | 'gelu',
): void {
  for (let o = 0; o < outDim; o++) {
    let sum = weights[bOff + o];
    const rowOff = wOff + o * inDim;
    for (let i = 0; i < inDim; i++) {
      sum += weights[rowOff + i] * input[inBase + i];
    }
    if (act === 'silu') sum = silu(sum);
    else if (act === 'gelu') sum = geluTanh(sum);
    out[outBase + o] = sum;
  }
}

/**
 * LayerNorm with optional affine parameters (gamma, beta). When useParams is
 * false, the layer norm is parameterless (folded), which matches the manifest's
 * "parameterless/folded" notes for the later normalization stages.
 */
function layerNormImpl(
  gamma: Float32Array | null,
  beta: Float32Array | null,
  input: Float32Array,
  inBase: number,
  n: number,
  out: Float32Array,
  outBase: number,
  useParams: boolean,
): void {
  let mean = 0;
  for (let i = 0; i < n; i++) mean += input[inBase + i];
  mean /= n;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    const d = input[inBase + i] - mean;
    variance += d * d;
  }
  const invStd = 1 / Math.sqrt(variance / n + TINY_NEDO_V3_NORM_EPS);
  for (let i = 0; i < n; i++) {
    const normalized = (input[inBase + i] - mean) * invStd;
    if (useParams) {
      out[outBase + i] = normalized * gamma![i] + beta![i];
    } else {
      out[outBase + i] = normalized;
    }
  }
}

/**
 * Builds a 12-element feature vector per vertex from the current gradient,
 * last gradient, last update, and the running logScale. Pinned vertices get
 * all-zero features so they do not influence the global statistics.
 */
function buildInputFeatures(
  v: number,
  gradient: Float32Array,
  lastGrad: Float32Array,
  lastUpdate: Float32Array,
  logScale: Float32Array,
  gRms: number,
  pinMask: Uint8Array,
  out: Float32Array,
  outBase: number,
): void {
  const o3 = v * 3;
  const pinned = pinMask[v] !== 0;

  const g0 = pinned ? 0 : gradient[o3];
  const g1 = pinned ? 0 : gradient[o3 + 1];
  const g2 = pinned ? 0 : gradient[o3 + 2];
  const lg0 = pinned ? 0 : lastGrad[o3];
  const lg1 = pinned ? 0 : lastGrad[o3 + 1];
  const lg2 = pinned ? 0 : lastGrad[o3 + 2];

  const s0 = Math.max(1e-12, Math.exp(logScale[0]));
  const s1 = Math.max(1e-12, Math.exp(logScale[1]));
  const s2 = Math.max(1e-12, Math.exp(logScale[2]));

  const lu0 = pinned ? 0 : lastUpdate[o3];
  const lu1 = pinned ? 0 : lastUpdate[o3 + 1];
  const lu2 = pinned ? 0 : lastUpdate[o3 + 2];

  out[outBase]     = softClip(g0 / gRms);
  out[outBase + 1] = softClip(g1 / gRms);
  out[outBase + 2] = softClip(g2 / gRms);
  out[outBase + 3] = softClip(lg0 / gRms);
  out[outBase + 4] = softClip(lg1 / gRms);
  out[outBase + 5] = softClip(lg2 / gRms);
  out[outBase + 6] = softClip(lu0 / s0);
  out[outBase + 7] = softClip(lu1 / s1);
  out[outBase + 8] = softClip(lu2 / s2);
  // Remaining 3 slots are zero padding to reach 12 input channels.
  out[outBase + 9] = 0;
  out[outBase + 10] = 0;
  out[outBase + 11] = 0;
}

/**
 * Tiny-NeDO v3 optimizer instance. Holds the graph, weights, pin mask, and all
 * pre-allocated intermediate buffers for one cloth simulation.
 */
export class TinyNedoV3Optimizer {
  private readonly graph: ThreeLevelGraph;
  private readonly weights: TinyNedoV3Weights;
  private readonly pinMask: Uint8Array;
  private readonly vertexCount: number;

  // Pre-allocated intermediate buffers.
  private readonly h0: Float32Array;         // vertexCount * 32  encoder output
  private readonly hNorm: Float32Array;      // vertexCount * 32  post first norm
  private readonly fineMean: Float32Array;   // vertexCount * 32  fine 1-ring mean
  private readonly coarseH: Float32Array;    // C1 * 32           coarse cluster hidden
  private readonly coarseOut: Float32Array;  // C1 * 32           coarse V-cycle output
  private readonly superH: Float32Array;     // C2 * 32           super cluster hidden
  private readonly superOut: Float32Array;   // C2 * 32           super V-cycle output
  private readonly hMid: Float32Array;       // vertexCount * 32  residual + MLP path
  private readonly lastGrad: Float32Array;   // vertexCount * 3  previous gradient
  private readonly lastUpdate: Float32Array; // vertexCount * 3  previous update
  private readonly logScale: Float32Array;   // 3                 per-axis log step scale

  // Scratch buffers reused across the forward pass.
  private readonly feat12: Float32Array;     // 12                per-vertex input features
  private readonly tmp32: Float32Array;      // 32               dense layer scratch
  private readonly tmp64: Float32Array;      // 64               MLP hidden scratch
  private readonly dirOut: Float32Array;     // vertexCount * 4  direction head output
  private readonly globalMean: Float32Array; // 32               global hidden mean

  constructor(graph: ThreeLevelGraph, weights: TinyNedoV3Weights, pinMask: Uint8Array) {
    this.graph = graph;
    this.weights = weights;
    this.pinMask = pinMask;
    this.vertexCount = pinMask.length;

    const c1 = this.graph.superCounts.length > 0
      ? this.graph.superCounts.length
      : 1;
    // Coarse count is derived from the graph's coarse cluster count.
    const coarseCount = graph.vertToCoarse.length > 0
      ? graph.vertToCoarse[TINY_NEDO_V3_WIDTH > 0 ? 0 : 0]
      : 1;
    // Use the actual C1 count from the graph.
    const actualC1 = graph.coarseCounts.length;
    const actualC2 = graph.superCounts.length;

    this.h0 = new Float32Array(this.vertexCount * TINY_NEDO_V3_WIDTH);
    this.hNorm = new Float32Array(this.vertexCount * TINY_NEDO_V3_WIDTH);
    this.fineMean = new Float32Array(this.vertexCount * TINY_NEDO_V3_WIDTH);
    this.coarseH = new Float32Array(actualC1 * TINY_NEDO_V3_WIDTH);
    this.coarseOut = new Float32Array(actualC1 * TINY_NEDO_V3_WIDTH);
    this.superH = new Float32Array(actualC2 * TINY_NEDO_V3_WIDTH);
    this.superOut = new Float32Array(actualC2 * TINY_NEDO_V3_WIDTH);
    this.hMid = new Float32Array(this.vertexCount * TINY_NEDO_V3_WIDTH);
    this.lastGrad = new Float32Array(this.vertexCount * 3);
    this.lastUpdate = new Float32Array(this.vertexCount * 3);
    const initLog = Math.log(TINY_NEDO_V3_INITIAL_SCALE);
    this.logScale = new Float32Array([initLog, initLog, initLog]);

    this.feat12 = new Float32Array(12);
    this.tmp32 = new Float32Array(TINY_NEDO_V3_WIDTH);
    this.tmp64 = new Float32Array(TINY_NEDO_V3_MLP_HIDDEN);
    this.dirOut = new Float32Array(this.vertexCount * 4);
    this.globalMean = new Float32Array(TINY_NEDO_V3_WIDTH);
  }

  /**
   * Resets the optimizer state for a fresh solve: clears lastGrad and lastUpdate,
   * and sets logScale back to the initial scale's log.
   */
  resetStep(): void {
    this.lastGrad.fill(0);
    this.lastUpdate.fill(0);
    const logInit = Math.log(TINY_NEDO_V3_INITIAL_SCALE);
    this.logScale[0] = logInit;
    this.logScale[1] = logInit;
    this.logScale[2] = logInit;
  }

  /**
   * Runs one optimizer step iteration.
   *
   * `rawGrad` is the full vertexCount*3 gradient from the cloth physics.
   * `outDeltaX` is filled with the predicted displacement for each vertex
   * (zeroed on pinned vertices).
   *
   * Returns summary statistics for instrumentation.
   */
  stepIteration(
    rawGrad: Float32Array,
    outDeltaX: Float32Array,
  ): { gradRms: number; scaleMag: number; elapsedMs: number } {
    const startMs = performance.now();
    const W = this.weights.raw;
    const n = this.vertexCount;

    // ---- 1. Global free-vertex gradient RMS ----
    let freeCount = 0;
    let peak = 0;
    for (let v = 0; v < n; v++) {
      if (this.pinMask[v]) continue;
      const o3 = v * 3;
      freeCount += 3;
      peak = Math.max(
        peak,
        Math.abs(rawGrad[o3]),
        Math.abs(rawGrad[o3 + 1]),
        Math.abs(rawGrad[o3 + 2]),
      );
    }
    const safePeak = peak > 0 ? peak : 1.0;
    let meanSq = 0;
    for (let v = 0; v < n; v++) {
      if (this.pinMask[v]) continue;
      const o3 = v * 3;
      const x0 = rawGrad[o3] / safePeak;
      const x1 = rawGrad[o3 + 1] / safePeak;
      const x2 = rawGrad[o3 + 2] / safePeak;
      meanSq += x0 * x0 + x1 * x1 + x2 * x2;
    }
    const gradRms = Math.max(
      1e-12,
      safePeak * Math.sqrt(Math.max(1e-30, meanSq / Math.max(1, freeCount))),
    );
    const invGradRms = 1 / gradRms;

    // ---- 2. Encode: 12D input -> encoder -> LayerNorm ----
    for (let v = 0; v < n; v++) {
      buildInputFeatures(
        v,
        rawGrad,
        this.lastGrad,
        this.lastUpdate,
        this.logScale,
        gradRms,
        this.pinMask,
        this.feat12,
        0,
      );

      const vBase = v * TINY_NEDO_V3_WIDTH;
      linearLayer(
        W,
        0,  // w1 offset
        384, // b1 offset
        12,
        TINY_NEDO_V3_WIDTH,
        this.feat12,
        0,
        this.tmp32,
        0,
        'silu',
      );
      linearLayer(
        W,
        416, // w2 offset
        1440, // b2 offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_WIDTH,
        this.tmp32,
        0,
        this.h0,
        vBase,
        'none',
      );
      layerNormImpl(
        this.weights.gamma1,
        this.weights.beta1,
        this.h0,
        vBase,
        TINY_NEDO_V3_WIDTH,
        this.hNorm,
        vBase,
        true,
      );
    }

    // ---- 3. Fine 1-ring mean + proj ----
    const graph = this.graph;
    for (let v = 0; v < n; v++) {
      const start = graph.csrRowPtr[v];
      const end = graph.csrRowPtr[v + 1];
      const deg = Math.max(1, end - start);
      const vBase = v * TINY_NEDO_V3_WIDTH;
      this.fineMean.fill(0, vBase, vBase + TINY_NEDO_V3_WIDTH);
      for (let e = start; e < end; e++) {
        const nb = graph.csrNeighbors[e];
        const nbBase = nb * TINY_NEDO_V3_WIDTH;
        for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
          this.fineMean[vBase + d] += this.hNorm[nbBase + d];
        }
      }
      const invDeg = 1 / deg;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        this.fineMean[vBase + d] *= invDeg;
      }
    }

    // proj (32 -> 32) on fineMean, added back to hNorm later.
    const fineProj = new Float32Array(n * TINY_NEDO_V3_WIDTH);
    for (let v = 0; v < n; v++) {
      const vBase = v * TINY_NEDO_V3_WIDTH;
      linearLayer(
        W,
        1536, // proj_w offset
        2560, // proj_b offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_WIDTH,
        this.fineMean,
        vBase,
        fineProj,
        vBase,
        'none',
      );
    }

    // ---- 4. Level-1 Restrict: coarse_h = mean of hNorm per coarse cluster ----
    const c1 = graph.coarseCounts.length;
    for (let c = 0; c < c1; c++) {
      this.coarseH.fill(0, c * TINY_NEDO_V3_WIDTH, (c + 1) * TINY_NEDO_V3_WIDTH);
    }
    let c1Count = 0;
    const c1Counts = new Uint32Array(c1);
    for (let v = 0; v < n; v++) {
      const c = graph.vertToCoarse[v];
      const cBase = c * TINY_NEDO_V3_WIDTH;
      const vBase = v * TINY_NEDO_V3_WIDTH;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        this.coarseH[cBase + d] += this.hNorm[vBase + d] + fineProj[vBase + d];
      }
      c1Counts[c]++;
      c1Count++;
    }
    for (let c = 0; c < c1; c++) {
      const count = c1Counts[c] || 1;
      const inv = 1 / count;
      const cBase = c * TINY_NEDO_V3_WIDTH;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        this.coarseH[cBase + d] *= inv;
      }
    }

    // Level-1 coarse hop: wc1(coarse_h) + SiLU, then mean on coarse CSR.
    const coarseHop1 = new Float32Array(c1 * TINY_NEDO_V3_WIDTH);
    for (let c = 0; c < c1; c++) {
      const cBase = c * TINY_NEDO_V3_WIDTH;
      linearLayer(
        W,
        9160, // wc1_w offset
        10184, // wc1_b offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_WIDTH,
        this.coarseH,
        cBase,
        coarseHop1,
        cBase,
        'silu',
      );
    }

    // Neighbor mean on coarse CSR.
    const coarseMean = new Float32Array(c1 * TINY_NEDO_V3_WIDTH);
    for (let c = 0; c < c1; c++) {
      const start = graph.coarseRowPtr[c];
      const end = graph.coarseRowPtr[c + 1];
      const deg = Math.max(1, end - start);
      const cBase = c * TINY_NEDO_V3_WIDTH;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        coarseMean[cBase + d] = 0;
      }
      for (let e = start; e < end; e++) {
        const nb = graph.coarseNeighbors[e];
        const nbBase = nb * TINY_NEDO_V3_WIDTH;
        for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
          coarseMean[cBase + d] += coarseHop1[nbBase + d];
        }
      }
      const invDeg = 1 / deg;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        coarseMean[cBase + d] *= invDeg;
      }
    }

    // Level-1 coarse out: wc2(coarseMean)
    for (let c = 0; c < c1; c++) {
      const cBase = c * TINY_NEDO_V3_WIDTH;
      linearLayer(
        W,
        10216, // wc2_w offset
        11240, // wc2_b offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_WIDTH,
        coarseMean,
        cBase,
        this.coarseOut,
        cBase,
        'none',
      );
    }

    // ---- 5. Level-2 Super-Restrict ----
    const c2 = graph.superCounts.length;
    for (let s = 0; s < c2; s++) {
      this.superH.fill(0, s * TINY_NEDO_V3_WIDTH, (s + 1) * TINY_NEDO_V3_WIDTH);
    }
    const superCounts = new Uint32Array(c2);
    for (let c = 0; c < c1; c++) {
      const s = graph.coarseToSuper[c];
      const sBase = s * TINY_NEDO_V3_WIDTH;
      const cBase = c * TINY_NEDO_V3_WIDTH;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        this.superH[sBase + d] += this.coarseH[cBase + d];
      }
      superCounts[s]++;
    }
    for (let s = 0; s < c2; s++) {
      const count = superCounts[s] || 1;
      const inv = 1 / count;
      const sBase = s * TINY_NEDO_V3_WIDTH;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        this.superH[sBase + d] *= inv;
      }
    }

    // super_hop1 = ws1(super_h) + SiLU
    const superHop1 = new Float32Array(c2 * TINY_NEDO_V3_WIDTH);
    for (let s = 0; s < c2; s++) {
      const sBase = s * TINY_NEDO_V3_WIDTH;
      linearLayer(
        W,
        11272, // ws1_w offset
        12296, // ws1_b offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_WIDTH,
        this.superH,
        sBase,
        superHop1,
        sBase,
        'silu',
      );
    }

    // super_hop2 = ws2(superHop1) (manifest calls it ws2)
    const superHop2 = new Float32Array(c2 * TINY_NEDO_V3_WIDTH);
    for (let s = 0; s < c2; s++) {
      const sBase = s * TINY_NEDO_V3_WIDTH;
      linearLayer(
        W,
        12328, // ws2_w offset
        13352, // ws2_b offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_WIDTH,
        superHop1,
        sBase,
        superHop2,
        sBase,
        'none',
      );
    }

    // Super-Prolong: add coarse_h back to super hop2 (manifest: super_hop2 += coarse_h)
    for (let c = 0; c < c1; c++) {
      const s = graph.coarseToSuper[c];
      const sBase = s * TINY_NEDO_V3_WIDTH;
      const cBase = c * TINY_NEDO_V3_WIDTH;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        superHop2[sBase + d] += this.coarseH[cBase + d];
      }
    }

    // coarse_hop2 = wc2(superProlonged) -- applied on the super level then prolong.
    const coarseHop2 = new Float32Array(c1 * TINY_NEDO_V3_WIDTH);
    for (let c = 0; c < c1; c++) {
      const s = graph.coarseToSuper[c];
      const sBase = s * TINY_NEDO_V3_WIDTH;
      const cBase = c * TINY_NEDO_V3_WIDTH;
      // Use superHop2 as input to wc2 for coarse_hop2.
      const tmpIn = new Float32Array(TINY_NEDO_V3_WIDTH);
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        tmpIn[d] = superHop2[sBase + d];
      }
      linearLayer(
        W,
        10216, // wc2_w offset
        11240, // wc2_b offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_WIDTH,
        tmpIn,
        0,
        coarseHop2,
        cBase,
        'none',
      );
    }

    // Prolong: add coarse_hop2 to each vertex's hNorm via coarse cluster membership.
    const prolongOut = new Float32Array(n * TINY_NEDO_V3_WIDTH);
    for (let v = 0; v < n; v++) {
      const c = graph.vertToCoarse[v];
      const cBase = c * TINY_NEDO_V3_WIDTH;
      const vBase = v * TINY_NEDO_V3_WIDTH;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        prolongOut[vBase + d] = coarseHop2[cBase + d];
      }
    }

    // ---- 6. Residual sum: h0 + proj(fine) + prolong(c_out) ----
    for (let v = 0; v < n; v++) {
      const vBase = v * TINY_NEDO_V3_WIDTH;
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        this.hMid[vBase + d] =
          this.h0[vBase + d] +
          fineProj[vBase + d] +
          prolongOut[vBase + d];
      }
    }

    // Parameterless layer norm (folded).
    const ln1 = new Float32Array(n * TINY_NEDO_V3_WIDTH);
    for (let v = 0; v < n; v++) {
      const vBase = v * TINY_NEDO_V3_WIDTH;
      layerNormImpl(
        null,
        null,
        this.hMid,
        vBase,
        TINY_NEDO_V3_WIDTH,
        ln1,
        vBase,
        false,
      );
    }

    // MLP(32 -> 64 -> 32, GELU) + residual.
    const mlpOut = new Float32Array(n * TINY_NEDO_V3_WIDTH);
    for (let v = 0; v < n; v++) {
      const vBase = v * TINY_NEDO_V3_WIDTH;
      linearLayer(
        W,
        2592, // w3 offset
        4640, // b3 offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_MLP_HIDDEN,
        ln1,
        vBase,
        this.tmp64,
        0,
        'gelu',
      );
      linearLayer(
        W,
        4704, // w4 offset
        6752, // b4 offset
        TINY_NEDO_V3_MLP_HIDDEN,
        TINY_NEDO_V3_WIDTH,
        this.tmp64,
        0,
        mlpOut,
        vBase,
        'none',
      );
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        this.hMid[vBase + d] += mlpOut[vBase + d];
      }
    }

    // Second parameterless layer norm.
    const ln2 = new Float32Array(n * TINY_NEDO_V3_WIDTH);
    for (let v = 0; v < n; v++) {
      const vBase = v * TINY_NEDO_V3_WIDTH;
      layerNormImpl(
        null,
        null,
        this.hMid,
        vBase,
        TINY_NEDO_V3_WIDTH,
        ln2,
        vBase,
        false,
      );
    }

    // ---- 7. direction_head (32 -> 32 SiLU -> 4) and scale_head ----
    this.globalMean.fill(0);
    for (let v = 0; v < n; v++) {
      const vBase = v * TINY_NEDO_V3_WIDTH;
      linearLayer(
        W,
        6784, // d1_w offset
        7808, // d1_b offset
        TINY_NEDO_V3_WIDTH,
        TINY_NEDO_V3_WIDTH,
        ln2,
        vBase,
        this.tmp32,
        0,
        'silu',
      );
      linearLayer(
        W,
        7840, // d2_w offset
        7968, // d2_b offset
        TINY_NEDO_V3_WIDTH,
        4,
        this.tmp32,
        0,
        this.dirOut,
        v * 4,
        'none',
      );
      // Take xyz tanh.
      this.dirOut[v * 4] = Math.tanh(this.dirOut[v * 4]);
      this.dirOut[v * 4 + 1] = Math.tanh(this.dirOut[v * 4 + 1]);
      this.dirOut[v * 4 + 2] = Math.tanh(this.dirOut[v * 4 + 2]);

      // Accumulate global mean of the post-norm hidden.
      for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
        this.globalMean[d] += ln2[vBase + d];
      }
    }

    for (let d = 0; d < TINY_NEDO_V3_WIDTH; d++) {
      this.globalMean[d] /= n;
    }

    // scale_head: 32 -> 32 SiLU -> 4, take xyz ctrl.
    const scaleTmp = new Float32Array(TINY_NEDO_V3_WIDTH);
    linearLayer(
      W,
      7972, // s1_w offset
      8996, // s1_b offset
      TINY_NEDO_V3_WIDTH,
      TINY_NEDO_V3_WIDTH,
      this.globalMean,
      0,
      scaleTmp,
      0,
      'silu',
    );
    const rawCtrl = new Float32Array(4);
    linearLayer(
      W,
      9028, // s2_w offset
      9156, // s2_b offset
      TINY_NEDO_V3_WIDTH,
      4,
      scaleTmp,
      0,
      rawCtrl,
      0,
      'none',
    );

    // Update logScale per axis with clamped control.
    for (let axis = 0; axis < 3; axis++) {
      const ctrl = 2 * Math.tanh(rawCtrl[axis] * 0.5) - 1;
      this.logScale[axis] = Math.max(-11.5, Math.min(0.5, this.logScale[axis] + ctrl));
    }

    // ---- 8. Produce outDeltaX ----
    let scaleMag = 0;
    for (let axis = 0; axis < 3; axis++) {
      scaleMag += Math.exp(this.logScale[axis]);
    }
    scaleMag /= 3;

    for (let v = 0; v < n; v++) {
      const o3 = v * 3;
      if (this.pinMask[v]) {
        outDeltaX[o3] = 0;
        outDeltaX[o3 + 1] = 0;
        outDeltaX[o3 + 2] = 0;
        this.lastGrad[o3] = 0;
        this.lastGrad[o3 + 1] = 0;
        this.lastGrad[o3 + 2] = 0;
        this.lastUpdate[o3] = 0;
        this.lastUpdate[o3 + 1] = 0;
        this.lastUpdate[o3 + 2] = 0;
      } else {
        const dirX = this.dirOut[v * 4];
        const dirY = this.dirOut[v * 4 + 1];
        const dirZ = this.dirOut[v * 4 + 2];
        const scale = Math.exp(this.logScale[0]); // Use x-axis scale for all components.
        outDeltaX[o3] = scale * dirX;
        outDeltaX[o3 + 1] = scale * dirY;
        outDeltaX[o3 + 2] = scale * dirZ;
        this.lastGrad[o3] = rawGrad[o3];
        this.lastGrad[o3 + 1] = rawGrad[o3 + 1];
        this.lastGrad[o3 + 2] = rawGrad[o3 + 2];
        this.lastUpdate[o3] = outDeltaX[o3];
        this.lastUpdate[o3 + 1] = outDeltaX[o3 + 1];
        this.lastUpdate[o3 + 2] = outDeltaX[o3 + 2];
      }
    }

    const elapsedMs = performance.now() - startMs;
    return { gradRms, scaleMag, elapsedMs };
  }

  /**
   * Lets the caller feed back the post-collision clamped displacement into
   * `lastUpdate`, so the next iteration's features reflect the actual vertex motion.
   */
  recordActualDisplacement(actualDx: Float32Array): void {
    for (let v = 0; v < this.vertexCount; v++) {
      if (this.pinMask[v]) continue;
      const o3 = v * 3;
      this.lastUpdate[o3] = actualDx[o3];
      this.lastUpdate[o3 + 1] = actualDx[o3 + 1];
      this.lastUpdate[o3 + 2] = actualDx[o3 + 2];
    }
  }
}
