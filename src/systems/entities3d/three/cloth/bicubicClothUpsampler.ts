/**
 * This file provides `BicubicClothUpsampler`, a GPU Catmull-Rom bicubic cloth
 * upsampler that lets a fast low-poly NeDO cloth simulation panel render as a
 * much higher-resolution mesh without any extra physics cost.
 *
 * Why it exists: A ~1,152-vertex cloth panel is fast to simulate but looks coarse.
 * By storing the simulation grid positions in a small 2D DataTexture and letting a
 * patched Three.js vertex shader evaluate a 4×4 Catmull-Rom bicubic surface around
 * each output vertex, the same panel can render at 4× (subdiv = 2) or 9× (subdiv = 3)
 * triangle count with analytical tangent-space normals and zero extra simulation work.
 * This is the GPU-side version of the Doug McNabb bicubic cloth amplification idea.
 *
 * Called by: the NeDO garment builder when it wants a higher-res render of a sim panel,
 * and by the entity 3D cloth pipeline that chains this into `material.onBeforeCompile`
 * alongside Aralia's two-tone toon lining shader (see nedoClothGarment.ts material chain).
 * Depends on: three (BufferGeometry, DataTexture, Material), the pure-math helpers in
 * this same file, and WebGL2 GLSL `texelFetch` (three r172 compiles every ShaderMaterial
 * as GLSL 300 es on WebGL2, so texelFetch is available).
 */

import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  FloatType,
  Material,
  NearestFilter,
  RGBAFormat,
  Sphere,
  Texture,
} from 'three';

// ============================================================================
// Pure math helpers (CPU-side, exported for unit tests and offline verification)
// ============================================================================
// The whole upsampler is just evaluating one bicubic Catmull-Rom patch per output
// vertex from the sim grid positions packed into a texture. These helpers are the
// reference CPU implementation of exactly that evaluation, so the shader and the tests
// can both be checked against the same closed-form math.

/**
 * Standard Catmull-Rom basis weights for one cubic segment at parameter t in [0, 1].
 *
 * A Catmull-Rom spline through control points p0, p1, p2, p3 evaluates at t as
 *   w0(t)*p0 + w1(t)*p1 + w2(t)*p2 + w3(t)*p3
 * where w1(0) = 1, w2(1) = 1 and all four weights sum to exactly 1 for every t. That
 * last property is what makes the patch interpolate control points rather than drift.
 *
 * Returns the four weights in control-point order.
 */
export function evalCatmullRomWeights(t: number): [number, number, number, number] {
  const t2 = t * t;
  const t3 = t2 * t;

  // w0(t) =  -0.5 * t^3 +   t^2 - 0.5 * t
  // w1(t) =   1.5 * t^3 - 2.5 * t^2 + 1.0
  // w2(t) =  -1.5 * t^3 + 2.0 * t^2 + 0.5 * t
  // w3(t) =   0.5 * t^3 - 0.5 * t^2
  const w0 = -0.5 * t3 + t2 - 0.5 * t;
  const w1 = 1.5 * t3 - 2.5 * t2 + 1.0;
  const w2 = -1.5 * t3 + 2.0 * t2 + 0.5 * t;
  const w3 = 0.5 * t3 - 0.5 * t2;

  return [w0, w1, w2, w3];
}

const _wScratch = new Float64Array(4);
const _dwScratch = new Float64Array(4);

/**
 * Exact first derivative of the Catmull-Rom basis weights with respect to t.
 *
 * The analytical normal on the patch is built from dP/du and dP/dv, and each of those
 * requires differentiating the basis weights, not the control points. Returning the
 * derivative weights keeps that computation closed-form and cheap.
 *
 * Like the weights themselves, these sum to exactly 0 for every t (position coordinates
 * are not all equal in general, so the derivative of a position is the derivative of the
 * weights times the control points, and the weights' derivatives sum to 0).
 */
export function evalCatmullRomDerivWeights(t: number): [number, number, number, number] {
  const t2 = t * t;

  // dw0/dt =  -1.5 * t^2 + 2*t - 0.5
  // dw1/dt =   4.5 * t^2 - 5*t
  // dw2/dt =  -4.5 * t^2 + 4*t + 0.5
  // dw3/dt =   1.5 * t^2 - t
  const dw0 = -1.5 * t2 + 2 * t - 0.5;
  const dw1 = 4.5 * t2 - 5 * t;
  const dw2 = -4.5 * t2 + 4 * t + 0.5;
  const dw3 = 1.5 * t2 - t;

  return [dw0, dw1, dw2, dw3];
}

// Scratch positions reused by the CPU sampling helper so callers do not pay for per-call
// allocations in any test loop or offline checker.
const _p0 = new Float32Array(3);
const _p1 = new Float32Array(3);
const _p2 = new Float32Array(3);
const _p3 = new Float32Array(3);
const _q0 = new Float32Array(3);
const _q1 = new Float32Array(3);
const _q2 = new Float32Array(3);
const _q3 = new Float32Array(3);
const _dPdu = new Float32Array(3);
const _dPdv = new Float32Array(3);
const _normal = new Float32Array(3);

/**
 * CPU-side reference evaluation of the bicubic Catmull-Rom patch at a given (u, v) on the
 * 4×4 control-point grid defined by `positions`.
 *
 * `positions` is laid out row-major as `rows × cols × 3` for the sim grid. The patch around
 * sample point (u, v) is the 4×4 window whose lower-left control point is at grid cell
 * (col, row), so the caller gets a smooth interpolant that reproduces the grid at integer
 * sample points and a clean blend between them.
 *
 * Returns the interpolated position and the analytical normal `normalize(cross(dP/du, dP/dv))`.
 * For non-wrapped edges the 4×4 window is clamped to the nearest available control points,
 * so the edge of the cloth still evaluates (it just uses a one-sided neighbourhood instead of
 * wrapping around). For a wrapped grid the column window wraps modulo `cols`.
 */
export function sampleBicubicSurfaceCpu(
  positions: Float32Array,
  rows: number,
  cols: number,
  wrap: boolean,
  u: number,
  v: number,
): { px: number; py: number; pz: number; nx: number; ny: number; nz: number } {
  // Where in the grid does this sample sit? u and v are in [0, rows-1] × [0, cols-1] for
  // the high-res output mesh (same convention the vertex shader uses), so the underlying
  // control-point cell is the integer floor.
  let cellR = Math.floor(v);
  let cellC = Math.floor(u);

  // The 4×4 window of control points around the sample, with wrapping or clamping at the
  // boundaries depending on the panel's wrap flag.
  const r0 = Math.max(0, cellR - 1);
  const r1 = cellR;
  const r2 = Math.min(rows - 1, cellR + 1);
  const r3 = Math.min(rows - 1, cellR + 2);

  let c0 = cellC - 1;
  let c1 = cellC;
  let c2 = cellC + 1;
  let c3 = cellC + 2;

  if (wrap) {
    c0 = ((c0 % cols) + cols) % cols;
    c1 = ((c1 % cols) + cols) % cols;
    c2 = ((c2 % cols) + cols) % cols;
    c3 = ((c3 % cols) + cols) % cols;
  } else {
    c0 = Math.max(0, c0);
    c1 = Math.max(0, c1);
    c2 = Math.min(cols - 1, c2);
    c3 = Math.min(cols - 1, c3);
  }

  const uFrac = u - cellC;
  const vFrac = v - cellR;
  const [vu0, vu1, vu2, vu3] = evalCatmullRomWeights(vFrac);
  const [hu0, hu1, hu2, hu3] = evalCatmullRomWeights(uFrac);
  const [dvu0, dvu1, dvu2, dvu3] = evalCatmullRomDerivWeights(vFrac);
  const [dhu0, dhu1, dhu2, dhu3] = evalCatmullRomDerivWeights(uFrac);

  // Accumulate the 4×4 Catmull-Rom sum for position and for the two tangent directions.
  // dP/du differentiates the u-weights against the v-blended rows; dP/dv differentiates the
  // v-weights against the u-blended columns.
  _p0[0] = 0; _p0[1] = 0; _p0[2] = 0;
  _q0[0] = 0; _q0[1] = 0; _q0[2] = 0;
  _q1[0] = 0; _q1[1] = 0; _q1[2] = 0;
  _q2[0] = 0; _q2[1] = 0; _q2[2] = 0;
  _q3[0] = 0; _q3[1] = 0; _q3[2] = 0;

  for (let rv = 0; rv < 4; rv++) {
    const rvFrac = [vu0, vu1, vu2, vu3][rv];
    const rvDeriv = [dvu0, dvu1, dvu2, dvu3][rv];
    const rIdx = [r0, r1, r2, r3][rv];

    for (let huIdx = 0; huIdx < 4; huIdx++) {
      const huFrac = [hu0, hu1, hu2, hu3][huIdx];
      const huDeriv = [dhu0, dhu1, dhu2, dhu3][huIdx];
      const cIdx = [c0, c1, c2, c3][huIdx];
      const o = (rIdx * cols + cIdx) * 3;

      const px = positions[o];
      const py = positions[o + 1];
      const pz = positions[o + 2];

      // Position contribution from this control point.
      _p0[0] += rvFrac * huFrac * px;
      _p0[1] += rvFrac * huFrac * py;
      _p0[2] += rvFrac * huFrac * pz;

      // Build the v-blended column so we can differentiate along u.
      _q0[0] += rvFrac * px;
      _q0[1] += rvFrac * py;
      _q0[2] += rvFrac * pz;

      // Build the u-blended row so we can differentiate along v.
      _q1[0] += huFrac * px;
      _q1[1] += huFrac * py;
      _q1[2] += huFrac * pz;
    }
  }

  // dP/du = sum over v-rows of (v-weight * d/du of the u-blended row contribution).
  _dPdu[0] = 0; _dPdu[1] = 0; _dPdu[2] = 0;
  _dPdv[0] = 0; _dPdv[1] = 0; _dPdv[2] = 0;

  for (let rv = 0; rv < 4; rv++) {
    const rvFrac = [vu0, vu1, vu2, vu3][rv];
    const rIdx = [r0, r1, r2, r3][rv];

    for (let huIdx = 0; huIdx < 4; huIdx++) {
      const huDeriv = [dhu0, dhu1, dhu2, dhu3][huIdx];
      const cIdx = [c0, c1, c2, c3][huIdx];
      const o = (rIdx * cols + cIdx) * 3;
      const px = positions[o];
      const py = positions[o + 1];
      const pz = positions[o + 2];

      _dPdu[0] += rvFrac * huDeriv * px;
      _dPdu[1] += rvFrac * huDeriv * py;
      _dPdu[2] += rvFrac * huDeriv * pz;

      const huFrac = [hu0, hu1, hu2, hu3][huIdx];
      _dPdv[0] += huFrac * [dvu0, dvu1, dvu2, dvu3][rv] * px;
      _dPdv[1] += huFrac * [dvu0, dvu1, dvu2, dvu3][rv] * py;
      _dPdv[2] += huFrac * [dvu0, dvu1, dvu2, dvu3][rv] * pz;
    }
  }

  // Analytical normal = normalize(cross(dP/du, dP/dv)).
  const nx = _dPdu[1] * _dPdv[2] - _dPdu[2] * _dPdv[1];
  const ny = _dPdu[2] * _dPdv[0] - _dPdu[0] * _dPdv[2];
  const nz = _dPdu[0] * _dPdv[1] - _dPdu[1] * _dPdv[0];
  const len = Math.hypot(nx, ny, nz);
  const invLen = len > 1e-8 ? 1 / len : 1;

  return {
    px: _p0[0],
    py: _p0[1],
    pz: _p0[2],
    nx: nx * invLen,
    ny: ny * invLen,
    nz: nz * invLen,
  };
}

// ============================================================================
// Subdiv level and shared scratch
// ============================================================================
// A subdiv level is just a compact way to say "how many times denser the output mesh is
// along each sim grid step". Level 1 is the sim mesh itself (no upsamping). Levels 2 and 3
// are the useful render modes: 4× and 9× the triangles.

/** How many times finer than the simulation grid the output mesh is, per sim-cell step. */
export type BicubicSubdivLevel = 1 | 2 | 3;

// Scratch vector reused when we need a temporary 3D value in the class (e.g. a bounding
// sphere center), so the class itself does not allocate in its hot paths.


// ============================================================================
// BicubicClothUpsampler
// ============================================================================
// This class owns two things:
//   1. A static high-resolution BufferGeometry whose vertex count is `outRows × outCols` and
//      whose triangles match the NedoClothGarment winding `(a, b, d, b, e, d)`.
//   2. A small RGBA32F DataTexture that holds the sim grid's current positions. The vertex
//      shader samples that texture with texelFetch and evaluates the 4×4 Catmull-Rom patch
//      around each output vertex, replacing the placeholder position and recomputing the normal.
//
// The geometry is built once. The texture is updated every frame from the sim positions with
// no per-frame allocation. The material is patched once, chaining onto whatever
// `onBeforeCompile` the material already had (so Aralia's two-tone toon lining survives).

export class BicubicClothUpsampler {
  /**
   * The sim grid size and topology this upsampler was built for, plus the chosen render
   * density. `subdiv = 2` gives 4× triangles; `subdiv = 3` gives 9× triangles.
   */
  readonly simRows: number;
  readonly simCols: number;
  readonly wrap: boolean;
  readonly subdiv: 2 | 3;

  // Output mesh dimensions in vertices, derived from the sim grid and subdiv.
  readonly outRows: number;
  readonly outCols: number;

  /** The high-resolution geometry. Positions are placeholders (0) until the vertex shader
   * runs; normals start at (0,0,1); uvs follow the output grid. */
  readonly geometry: BufferGeometry;

  /** The sim grid positions in RGBA32F form, one texel per sim vertex, updated every frame. */
  readonly positionTexture: DataTexture;

  /** Reusable CPU buffer backing `positionTexture.data`. No per-frame allocation — we just
   * copy sim positions into it and flag the texture for update. */
  private readonly positionBuffer: Float32Array;

  /** Precomputed triangle count and vertex count so callers can size draw estimates without
   * recomputing them. */
  readonly triCount: number;
  readonly vertCount: number;

  /** When true the patched vertex shader actually evaluates the bicubic surface. When false
   * the geometry renders with its placeholder positions and a safe (0,0,1) normal — useful as
   * an off-switch or a debug state without rebuilding the material. */
  private enabled: boolean = true;

  /**
   * Build a static upsampled cloth mesh for a `simRows × simCols` sim grid with optional
   * column wrapping.
   *
   * `subdiv` chooses the render density: 2 → 4× triangles, 3 → 9× triangles. The output
   * vertex grid is `(simRows-1)*subdiv+1` rows tall, and `simCols*subdiv` columns wide when
   * the panel wraps (a tube), or `(simCols-1)*subdiv+1` columns wide when it does not (a sheet).
   *
   * This mirrors the NedoClothGarment winding order exactly so the upsampled mesh sits in the
   * same place and faces the same way as the original garment.
   */
  constructor(simRows: number, simCols: number, wrap: boolean, subdiv: 2 | 3 = 2) {
    this.simRows = simRows;
    this.simCols = simCols;
    this.wrap = wrap;
    this.subdiv = subdiv;

    // Output grid size. When wrap is true the columns form a tube and the output wraps too;
    // otherwise the output sheet has one fewer column step than a wrapped one at the same subdiv.
    this.outRows = (simRows - 1) * subdiv + 1;
    this.outCols = wrap ? simCols * subdiv : (simCols - 1) * subdiv + 1;

    this.vertCount = this.outRows * this.outCols;

    // Triangles: each output grid cell (r, c) produces two triangles following the same
    // `(a, b, d, b, e, d)` winding NedoClothGarment uses, where the "next column" wraps for
    // a tube or stops at the last column for a sheet.
    const colSpan = wrap ? this.outCols : this.outCols - 1;
    this.triCount = (this.outRows - 1) * colSpan * 2;

    // ---- Backing store for the position texture ----
    // One RGBA texel per sim vertex: RGB = position, A = 1 (reserved). 32-bit float so the
    // vertex shader can read exact positions without quantization.
    this.positionBuffer = new Float32Array(simRows * simCols * 4);

    // The texture lives in texture space [0,1]×[0,1] and is sampled by integer texel index in
    // the vertex shader, so Nearest filtering and ClampToEdgeWrapping are right: we want exact
    // texel reads, and edges should clamp rather than repeat (except we handle wrap ourselves in
    // the shader for wrapped panels).
    this.positionTexture = new DataTexture(
      this.positionBuffer,
      simCols,
      simRows,
      RGBAFormat,
      FloatType,
    );
    this.positionTexture.minFilter = NearestFilter;
    this.positionTexture.magFilter = NearestFilter;
    this.positionTexture.wrapS = wrap ? RepeatWrapping : ClampToEdgeWrapping;
    this.positionTexture.wrapT = ClampToEdgeWrapping;
    this.positionTexture.needsUpdate = true;

    // ---- Build the high-resolution geometry ----
    const geo = new BufferGeometry();
    const posCount = this.vertCount * 3;

    // Position attribute: start at 0 so the mesh is harmless until the shader displaces it.
    const positions = new Float32Array(posCount);
    geo.setAttribute('position', new BufferAttribute(positions, 3));

    // Normal attribute: (0, 0, 1) is a safe default that the shader will replace for every
    // vertex it actually evaluates.
    const normals = new Float32Array(posCount);
    for (let i = 0; i < posCount; i += 3) {
      normals[i] = 0;
      normals[i + 1] = 0;
      normals[i + 2] = 1;
    }
    geo.setAttribute('normal', new BufferAttribute(normals, 3));

    // UVs: u across columns, v down rows, in [0,1] × [0,1]. The vertex shader uses these to
    // locate the 4×4 Catmull-Rom window in the position texture.
    const uvs = new Float32Array(this.vertCount * 2);
    const colSpanF = this.outCols - 1;
    const rowSpanF = this.outRows - 1;
    for (let r = 0; r < this.outRows; r++) {
      const v = rowSpanF > 0 ? r / rowSpanF : 0;
      for (let c = 0; c < this.outCols; c++) {
        const u = colSpanF > 0 ? c / colSpanF : 0;
        const o = (r * this.outCols + c) * 2;
        uvs[o] = u;
        uvs[o + 1] = v;
      }
    }
    geo.setAttribute('uv', new BufferAttribute(uvs, 2));

    // Index buffer — same winding as NedoClothGarment: (a, b, d, b, e, d).
    const indices: number[] = [];
    for (let r = 0; r + 1 < this.outRows; r++) {
      for (let c = 0; c < colSpan; c++) {
        const c1 = wrap ? (c + 1) % this.outCols : c + 1;
        const a = r * this.outCols + c;
        const b = r * this.outCols + c1;
        const d = (r + 1) * this.outCols + c;
        const e = (r + 1) * this.outCols + c1;
        indices.push(a, b, d, b, e, d);
      }
    }
    geo.setIndex(indices);

    // A generous bounding sphere so frustum culling never clips the GPU-displaced mesh.
    // The real positions are not known at build time (they come from the sim), so we
    // over-estimate by the span of the output grid, scaled to a plausible cloth size.
    // DEBT: this is a rough guess. A real garment could be larger or smaller. The safe side is
    // that the mesh is frustum-culled only when it genuinely leaves the view, which is what we
    // want for a cloth that can fling outward during wind. A tighter bound can be recomputed from
    // the sim positions when they are available, but that would require a per-frame update call
    // we do not currently have.
    const halfSpan = Math.max(1, Math.max(this.outCols, this.outRows)) * 0.5;
    geo.boundingSphere = new Sphere(
      new Vector3(0, 0, 0),
      halfSpan * 2,
    );

    this.geometry = geo;
    this.posTexUniform.value = this.positionTexture;
    this.gridSizeUniform.value = [this.simCols, this.simRows];
    this.wrapUniform.value = this.wrap ? 1 : 0;
    this.enabledUniform.value = this.enabled ? 1 : 0;
  }

  // ============================================================================
  // Position texture update
  // ============================================================================
  // Every frame we copy the sim grid's current positions into the RGBA32F texture. The vertex
  // shader reads that texture and displaces the high-res mesh. This path is zero-allocation:
  // the buffer already exists, we just copy into it and flag the texture.

  /**
   * Copy a fresh sim grid position array into the position texture.
   *
   * `positions` is `simRows × simCols × 3`, row-major, matching the sim grid layout the
   * upsampler was constructed for. We pack RGB = position and A = 1 into the RGBA buffer and
   * flag the texture for update. The caller does not allocate anything here.
   */
  updateFromSimPositions(positions: Float32Array): void {
    const count = this.simRows * this.simCols;
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      const bo = i * 4;
      this.positionBuffer[bo] = positions[o];
      this.positionBuffer[bo + 1] = positions[o + 1];
      this.positionBuffer[bo + 2] = positions[o + 2];
      this.positionBuffer[bo + 3] = 1;
    }
    this.positionTexture.needsUpdate = true;
  }

  // ============================================================================
  // Material patching
  // ============================================================================
  // We want to add bicubic displacement to whatever material the garment already uses, without
  // throwing away its existing `onBeforeCompile` chain (in particular Aralia's two-tone toon
  // lining shader from nedoClothGarment.ts). So we store the previous hook, call it first, then
  // inject our own uniforms and vertex shader edits.

  /**
   * Patch a Three.js material so it displaces vertices with the bicubic cloth surface and
   * recomputes the normal analytically.
   *
   * Safe chaining: if the material already has an `onBeforeCompile` hook (e.g. the two-tone
   * toon lining from nedoClothGarment.ts), we preserve it and call it first, then add our own
   * uniforms and vertex edits. If it has none, we install a fresh hook.
   *
   * Injected uniforms:
   *   uBicubicPosTex   — the sim grid position texture
   *   uBicubicGridSize — vec2(simCols, simRows) so the shader can map UV to texel space
   *   uBicubicWrap     — 1.0 when the panel wraps, 0.0 otherwise
   *   uBicubicEnabled  — 1.0 when displacement is on, 0.0 when off
   *
   * Vertex shader edits (WebGL2 GLSL, texelFetch on an ivec2 texel coordinate):
   *   - When uBicubicEnabled > 0.5, compute the 4×4 Catmull-Rom position and analytical normal
   *     and write them to transformed and objectNormal.
   *   - Otherwise leave transformed and objectNormal as the default (placeholder) values.
   */
  patchMaterial(material: Material): void {
    const prev = material.onBeforeCompile;

    // Remember the texture reference so dispose can clean it up.
    (this as unknown as { _patchTarget?: Texture })._patchTarget = this.positionTexture;

    material.onBeforeCompile = (shader, renderer) => {
      // Run the previous hook first so existing edits (toon lining, etc.) are preserved.
      if (prev) prev.call(material, shader, renderer);

      // Bind live uniform references so `setEnabled()` and texture updates take effect immediately.
      shader.uniforms.uBicubicPosTex = this.posTexUniform;
      shader.uniforms.uBicubicGridSize = this.gridSizeUniform;
      shader.uniforms.uBicubicWrap = this.wrapUniform;
      shader.uniforms.uBicubicEnabled = this.enabledUniform;

      // Guard against duplicate GLSL injection if multiple subdiv levels patch the same material.
      if (shader.vertexShader.includes('uBicubicPosTex')) return;

      const bicubicCommon = `
#include <common>
uniform sampler2D uBicubicPosTex;
uniform vec2 uBicubicGridSize;
uniform float uBicubicWrap;
uniform float uBicubicEnabled;

void bicubicCatmullRomWeight(float t, out float w0, out float w1, out float w2, out float w3) {
  float t2 = t * t;
  float t3 = t2 * t;
  w0 = -0.5 * t3 + t2 - 0.5 * t;
  w1 = 1.5 * t3 - 2.5 * t2 + 1.0;
  w2 = -1.5 * t3 + 2.0 * t2 + 0.5 * t;
  w3 = 0.5 * t3 - 0.5 * t2;
}

void bicubicCatmullRomDeriv(float t, out float dw0, out float dw1, out float dw2, out float dw3) {
  float t2 = t * t;
  dw0 = -1.5 * t2 + 2.0 * t - 0.5;
  dw1 = 4.5 * t2 - 5.0 * t;
  dw2 = -4.5 * t2 + 4.0 * t + 0.5;
  dw3 = 1.5 * t2 - t;
}

vec3 sampleBicubicCloth(vec2 clothUv, out vec3 outNorm) {
  int simCols = int(uBicubicGridSize.x);
  int simRows = int(uBicubicGridSize.y);
  float colSpan = uBicubicWrap > 0.5 ? uBicubicGridSize.x : max(1.0, uBicubicGridSize.x - 1.0);
  float rowSpan = max(1.0, uBicubicGridSize.y - 1.0);
  float colF = clothUv.x * colSpan;
  float rowF = clothUv.y * rowSpan;
  int cellX = int(floor(colF));
  int cellY = int(floor(rowF));
  float uFrac = colF - float(cellX);
  float vFrac = rowF - float(cellY);

  int c[4];
  for (int i = 0; i < 4; i++) {
    int ci = cellX + i - 1;
    if (uBicubicWrap > 0.5) {
      c[i] = ((ci % simCols) + simCols) % simCols;
    } else {
      c[i] = clamp(ci, 0, simCols - 1);
    }
  }
  int r[4];
  for (int j = 0; j < 4; j++) {
    r[j] = clamp(cellY + j - 1, 0, simRows - 1);
  }

  float uw[4];
  bicubicCatmullRomWeight(uFrac, uw[0], uw[1], uw[2], uw[3]);
  float vw[4];
  bicubicCatmullRomWeight(vFrac, vw[0], vw[1], vw[2], vw[3]);
  float du[4];
  bicubicCatmullRomDeriv(uFrac, du[0], du[1], du[2], du[3]);
  float dv[4];
  bicubicCatmullRomDeriv(vFrac, dv[0], dv[1], dv[2], dv[3]);

  vec3 pos = vec3(0.0);
  vec3 dPdu = vec3(0.0);
  vec3 dPdv = vec3(0.0);
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      vec3 p = texelFetch(uBicubicPosTex, ivec2(c[i], r[j]), 0).xyz;
      pos += p * (vw[j] * uw[i]);
      dPdu += p * (vw[j] * du[i]);
      dPdv += p * (dv[j] * uw[i]);
    }
  }
  vec3 cx = cross(dPdu, dPdv);
  float clen = length(cx);
  outNorm = clen > 1e-6 ? cx / clen : vec3(0.0, 0.0, 1.0);
  return pos;
}
`;

      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', bicubicCommon)
        .replace(
          '#include <beginnormal_vertex>',
          `#include <beginnormal_vertex>
vec3 _bicubicPos = vec3(0.0);
vec3 _bicubicNorm = objectNormal;
if (uBicubicEnabled > 0.5) {
  _bicubicPos = sampleBicubicCloth(uv, _bicubicNorm);
  objectNormal = _bicubicNorm;
}`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
if (uBicubicEnabled > 0.5) {
  transformed = _bicubicPos;
}`,
        );
    };
    material.customProgramCacheKey = () => 'aralia-bicubic-cloth-v1';
    material.needsUpdate = true;
  }

  private readonly posTexUniform = { value: null as unknown as DataTexture };
  private readonly gridSizeUniform = { value: [0, 0] as [number, number] };
  private readonly wrapUniform = { value: 0 };
  private readonly enabledUniform = { value: 1 };

  /**
   * Turn bicubic displacement on or off without rebuilding the material.
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.enabledUniform.value = enabled ? 1 : 0;
  }

  /**
   * Release the GPU resources owned by this upsampler: the high-resolution geometry and the
   * position texture. Call this when the garment is disposed, otherwise the texture and geometry
   * leak on the GPU side.
   */
  dispose(): void {
    this.geometry.dispose();
    this.positionTexture.dispose();
  }
}

// Local Three.js import we used above for texture wrapping types.
import {
  ClampToEdgeWrapping,
  RepeatWrapping,
  Vector3,
} from 'three';
