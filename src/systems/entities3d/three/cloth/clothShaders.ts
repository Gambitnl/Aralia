/**
 * @file clothShaders.ts — the GLSL of the WebGL GPU cloth solver.
 *
 * Character cloth+armor campaign, slice 1c (2026-11-04). Four passes, each a
 * full-atlas draw (clothSystem.ts scissors it to the used rows):
 *
 *   INTEGRATE  Verlet: p' = p + (p − prev)·damping + g·dt² + wind. A new
 *              garment's points start at their rest position (the init
 *              texture), and a pinned point goes straight to its pin target.
 *              WIND is aerodynamic drag toward the air's own velocity
 *              (clothSystem `setClothWind`), not a constant push: a sheet that
 *              already travels with the air feels nothing, so a steady wind
 *              cannot keep pumping energy into the cloth.
 *   PREV       prev' = p (the position before this substep's integrate).
 *   SOLVE      run several times per substep. Each point GATHERS every
 *              distance constraint it is part of (structural, shear, bend) and
 *              moves by the averaged correction (Jacobi, over-relaxed). The
 *              constraint method is the entity-forge one (position based
 *              dynamics, after the MIT cape-physics demo); Jacobi gathering is
 *              what lets every point solve in parallel on a GPU.
 *   CONTACT    once per substep, last: push each point out of its garment's
 *              body colliders and above the floor. AND apply that same
 *              displacement to prev, so a contact adds no velocity (see
 *              CONTACT_PREV_FRAGMENT).
 *
 * WHY CONTACT IS ITS OWN PASS (GG-684, 2026-11-23). Contacts used to run inside
 * every SOLVE iteration, which meant each push-out became part of the point's
 * Verlet velocity: a walking calf swept through a cape hem and every contact
 * correction launched the sheet. Measured on the Wildkin cape: the hem was
 * carried from y 0.26 to 0.60 in one stride. A body contact should be a
 * positional correction with restitution 0 — the sheet is pushed and stays
 * pushed, and keeps only the velocity it arrived with. Running contacts last
 * also keeps them out of the constraint averaging, which is what made the
 * "pinch" overlap rule fight itself between iterations.
 *
 * Data layout: see clothAtlas.ts (per-texel static textures) and
 * bodyColliders.ts (CLOTH_COLLIDER_TEXELS = 16 texels per collider at
 * PROFILE_KNOTS = 12: A, B, X, Z, hx0-11, hz0-11, cx0-11, cz0-11; A.w = push
 * weight, B.w = section exponent). The cx/cz tail is the section's CENTRE OFFSET: a section is a
 * slab of body, and the slab is not centred on the bone that carries it (a
 * chest sits forward of a spine near the back), so the contact rule must
 * measure from the slab's own centre line. three r172 compiles every
 * ShaderMaterial as GLSL 300 es on WebGL2, so texelFetch is available and
 * gl_FragColor is mapped for us.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 26/11/2026, 00:46:27
 * Dependents: systems/entities3d/three/cloth/clothSystem.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { ATLAS_SIZE } from './clothAtlas';
import { CLOTH_COLLIDER_TEXELS, PROFILE_KNOTS } from './bodyColliders';
import { LIVE_SDF_NX, LIVE_SDF_NY, LIVE_SDF_NZ, LIVE_SDF_TILES_X } from './liveSkinnedSdf';
import { MAX_GARMENT_SDF_BRICKS, SDF_BRICK_RES, SDF_BRICK_TEXELS } from './sdfColliders';

export const COLLIDERS_PER_ROW = 16;
export const SDF_BRICKS_PER_ROW = 16;
/** Most colliders one garment tests. A cape uses 17 of the 20 body ones. */
export const MAX_GARMENT_COLLIDERS = 24;

export const PASS_VERTEX = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const COMMON = /* glsl */ `
precision highp float;
precision highp sampler2D;
precision highp sampler3D;
uniform sampler2D uPos;
uniform sampler2D uPrev;
uniform sampler2D uMeta;
uniform sampler2D uInit;
uniform sampler2D uPin;
uniform float uPinWidth;
vec4 at(sampler2D t, ivec2 p) { return texelFetch(t, p, 0); }
ivec2 self() { return ivec2(floor(gl_FragCoord.xy)); }
vec4 pinTarget(float slot) {
  int s = int(slot);
  int w = int(uPinWidth);
  return texelFetch(uPin, ivec2(s - (s / w) * w, s / w), 0);
}
`;

export const INTEGRATE_FRAGMENT = /* glsl */ `
${COMMON}
uniform float uDt;
uniform float uDtRatio;
uniform float uDamping;
uniform vec3 uGravity;
// world air velocity (m/s, 0 = still air) and drag toward it (1/s)
uniform vec3 uWind;
uniform float uWindDrag;
// direct 3D cloth grab & tug handle (anchor xyz + radius w, target xyz + strength w)
uniform vec4 uGrabAnchor;
uniform vec4 uGrabTarget;
void main() {
  ivec2 t = self();
  vec4 meta = at(uMeta, t);
  if (meta.z < 0.5) { gl_FragColor = vec4(0.0); return; }
  vec4 init = at(uInit, t);
  if (init.w > 0.5) { gl_FragColor = vec4(init.xyz, 1.0); return; }
  if (meta.y >= 0.0) { gl_FragColor = vec4(pinTarget(meta.y).xyz, 1.0); return; }
  vec3 p = at(uPos, t).xyz;
  vec3 v = (p - at(uPrev, t).xyz) * uDamping * uDtRatio;
  // A teleport (a figure placed somewhere new) would fling the cloth: any
  // point moving more than 1 m in one substep loses its velocity instead.
  if (dot(v, v) > 1.0) v = vec3(0.0);
  // p' = p + v + a·dt² with a = k·(air − v/dt), plus subtle spatial gust
  // variation so steady wind produces natural ripples instead of a flat board.
  float wWave = sin(p.x * 3.2 + p.y * 2.4 + p.z * 2.1);
  float wEddy = cos(p.z * 2.9 - p.y * 2.1 + p.x * 1.7);
  vec3 localWind = uWind * (1.0 + 0.14 * wWave) + vec3(uWind.z * 0.10 * wEddy, length(uWind) * 0.04 * wWave, -uWind.x * 0.10 * wEddy);
  vec3 drag = uWindDrag * uDt * (localWind * uDt - v);
  vec3 nextP = p + v + uGravity * uDt * uDt + drag;
  if (uGrabAnchor.w > 0.0 && uGrabTarget.w > 0.0) {
    float gDist = length(p - uGrabAnchor.xyz);
    if (gDist < uGrabAnchor.w) {
      float gFall = 1.0 - smoothstep(0.0, uGrabAnchor.w, gDist);
      vec3 gDelta = uGrabTarget.xyz - uGrabAnchor.xyz;
      float gLen = length(gDelta);
      if (gLen > 0.06) gDelta *= 0.06 / gLen;
      nextP = p + v * (1.0 - 0.55 * gFall) + uGravity * uDt * uDt * (1.0 - gFall) + drag + gDelta * (gFall * uGrabTarget.w);
    }
  }
  gl_FragColor = vec4(nextP, 1.0);
}
`;

export const PREV_FRAGMENT = /* glsl */ `
${COMMON}
void main() {
  ivec2 t = self();
  vec4 meta = at(uMeta, t);
  if (meta.z < 0.5) { gl_FragColor = vec4(0.0); return; }
  vec4 init = at(uInit, t);
  gl_FragColor = vec4(init.w > 0.5 ? init.xyz : at(uPos, t).xyz, 1.0);
}
`;

export const SOLVE_FRAGMENT = /* glsl */ `
${COMMON}
uniform sampler2D uRest;
uniform sampler2D uRest2;
uniform sampler2D uRestPos;
uniform sampler2D uGrid;
uniform float uOmega;

// Neighbor of this point at (dc, dr) in its own garment grid. False past an
// open edge; a tube wraps its columns.
bool nb(ivec2 t, vec4 grid, int dc, int dr, out ivec2 o) {
  int cols = int(abs(grid.z));
  int c = int(grid.x) + dc;
  int r = int(grid.y) + dr;
  if (r < 0 || r >= int(grid.w)) return false;
  if (grid.z < 0.0) { c = c - (c >= cols ? cols : 0) + (c < 0 ? cols : 0); }
  else if (c < 0 || c >= cols) return false;
  o = t + ivec2(c - int(grid.x), r - int(grid.y));
  return true;
}

void gather(inout vec3 acc, inout float n, vec3 p, ivec2 q, float rest, float stiff) {
  if (rest < 0.0) return;
  vec3 d = at(uPos, q).xyz - p;
  float L = length(d);
  if (L < 1e-7) return;
  // a pinned neighbor cannot move, so this point takes the whole correction
  float w = at(uMeta, q).y >= 0.0 ? 1.0 : 0.5;
  acc += d * ((L - rest) / L) * stiff * w;
  n += 1.0;
}

// Compression-only long-range flexural chord: resists curling or rolling into a
// tight paper cone narrower than the unslacked 3D rest cut (uRestPos), while
// applying zero force when flat or billowing wider under across-row slack.
// Strictly pairwise collinear (F_pq = -F_qp), so linear momentum is conserved.
void gatherFlex(inout vec3 acc, inout float n, vec3 p, ivec2 q, float rest, float stiff) {
  if (rest <= 0.0) return;
  vec3 d = at(uPos, q).xyz - p;
  float L = length(d);
  if (L < 1e-7 || L >= rest) return;
  float w = at(uMeta, q).y >= 0.0 ? 1.0 : 0.5;
  acc += d * ((L - rest) / L) * stiff * w;
  n += stiff;
}

void main() {
  ivec2 t = self();
  vec4 meta = at(uMeta, t);
  if (meta.z < 0.5) { gl_FragColor = vec4(0.0); return; }
  if (meta.y >= 0.0) { gl_FragColor = vec4(pinTarget(meta.y).xyz, 1.0); return; }
  vec3 p = at(uPos, t).xyz;
  vec4 grid = at(uGrid, t);
  vec4 rest = at(uRest, t);
  vec4 rest2 = at(uRest2, t);
  vec3 rSelf = at(uRestPos, t).xyz;
  vec3 acc = vec3(0.0);
  float n = 0.0;
  ivec2 q;
  // structural: right and down are this point's own entries; left and up are
  // the neighbor's right and down entries (each constraint stored once)
  if (nb(t, grid, 1, 0, q)) gather(acc, n, p, q, rest.x, 1.0);
  if (nb(t, grid, -1, 0, q)) gather(acc, n, p, q, at(uRest, q).x, 1.0);
  if (nb(t, grid, 0, 1, q)) gather(acc, n, p, q, rest.y, 1.0);
  if (nb(t, grid, 0, -1, q)) gather(acc, n, p, q, at(uRest, q).y, 1.0);
  // shear
  if (nb(t, grid, 1, 1, q)) gather(acc, n, p, q, rest.z, 0.5);
  if (nb(t, grid, -1, -1, q)) gather(acc, n, p, q, at(uRest, q).z, 0.5);
  if (nb(t, grid, -1, 1, q)) gather(acc, n, p, q, rest.w, 0.5);
  if (nb(t, grid, 1, -1, q)) gather(acc, n, p, q, at(uRest, q).w, 0.5);
  // bend (two apart): keep VERTICAL bend (0, ±2) soft everywhere so the cape
  // drapes over the curved shoulder crest without levering upward into fins;
  // gently firm HORIZONTAL 2-hop bend (±2, 0) across the yoke (rows 1..6) to
  // iron out small 1-2 vertex horizontal ripples on the shoulders.
  float bend = rest2.z;
  float yokeT = clamp(1.0 - max(0.0, grid.y - 1.0) / 5.0, 0.0, 1.0);
  float hBend = bend > 0.0 ? mix(bend, max(bend, 0.22), yokeT) : 0.0;
  if (nb(t, grid, 2, 0, q)) gather(acc, n, p, q, rest2.x, hBend);
  if (nb(t, grid, -2, 0, q)) gather(acc, n, p, q, at(uRest2, q).x, hBend);
  if (nb(t, grid, 0, 2, q)) gather(acc, n, p, q, rest2.y, bend);
  if (nb(t, grid, 0, -2, q)) gather(acc, n, p, q, at(uRest2, q).y, bend);
  // Multi-scale flexural unfurling chords across 4, 8, and 12 columns plus 4 rows:
  // two-hop springs alone experience < 3 percent strain when a 16-column cloak
  // rolls into a 12 cm paper cone, whereas wide chords compress by 60-90 percent
  // and smoothly unfurl the sheet back to full drape width.
  // Anti-fold horizontal chords across the shoulder yoke (rows 1..5):
  // prevents the outer shoulder edges from folding inward over or through
  // the adjacent yoke cloth while keeping vertical drape soft over the trapezius.
  if (bend > 0.0 && int(grid.y) >= 1 && int(grid.y) < 6) {
    if (nb(t, grid, 4, 0, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.65);
    if (nb(t, grid, -4, 0, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.65);
  }
  if (bend > 0.0 && int(grid.y) >= 6) {
    if (nb(t, grid, 4, 0, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.65);
    if (nb(t, grid, -4, 0, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.65);
    if (nb(t, grid, 8, 0, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.50);
    if (nb(t, grid, -8, 0, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.50);
    if (nb(t, grid, 12, 0, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.40);
    if (nb(t, grid, -12, 0, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.40);
    if (nb(t, grid, 0, 4, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.35);
    if (nb(t, grid, 0, -4, q)) gatherFlex(acc, n, p, q, distance(rSelf, at(uRestPos, q).xyz), bend * 0.35);
  }
  if (n > 0.0) p += acc * (uOmega / n);

  // tether: never farther from the nearest pin than the rest distance plus
  // a little give (clothAtlas.ts TETHER_GIVE) — stops the sheet stretching
  if (meta.w >= 0.0) {
    vec3 a = pinTarget(meta.w).xyz;
    vec3 d = p - a;
    float L = length(d);
    if (L > rest2.w && L > 1e-6) p = a + d * (rest2.w / L);
  }

  gl_FragColor = vec4(p, 1.0);
}
`;

/**
 * The body-contact rule, shared by the CONTACT pass. Kept out of SOLVE so a
 * contact correction never enters the constraint average (or the velocity).
 */
const CONTACT_RULE = /* glsl */ `
// One profile knot: PROFILE_KNOTS of them lie in four consecutive texels, four
// to a texel (bodyColliders.ts packed layout). Reading by INDEX rather than by
// unrolled component names is what let the resolution go 8 → 16 without a
// rewrite of every fetch, and it keeps one reader for hx, hz, cx and cz.
float knotAt(ivec2 base, int k) {
  vec4 v = at(uColl, base + ivec2(k / 4, 0));
  int c = k - (k / 4) * 4;
  return c == 0 ? v.x : c == 1 ? v.y : c == 2 ? v.z : v.w;
}
float profileAt(ivec2 base, float u) {
  float t = clamp(u, 0.0, 1.0) * ${PROFILE_KNOTS - 1}.0;
  int k = int(min(${PROFILE_KNOTS - 2}.0, floor(t)));
  return mix(knotAt(base, k), knotAt(base, k + 1), t - float(k));
}

// Push p out of one rounded-box collider (bodyColliders.ts contact rule).
// Returns the pushed point and, in w, the collider's push weight (A.w in the
// packed texel; clothSystem.ts pushWeight) — 0 when the point was outside.
vec4 pushOut(vec3 p, int ci) {
  ivec2 base = ivec2((ci - (ci / ${COLLIDERS_PER_ROW}) * ${COLLIDERS_PER_ROW}) * ${CLOTH_COLLIDER_TEXELS}, ci / ${COLLIDERS_PER_ROW});
  vec4 Aw = at(uColl, base);
  vec3 A = Aw.xyz;
  vec4 Be = at(uColl, base + ivec2(1, 0));
  vec3 B = Be.xyz;
  float e = Be.w;
  vec3 X = at(uColl, base + ivec2(2, 0)).xyz;
  vec3 Z = at(uColl, base + ivec2(3, 0)).xyz;
  vec3 ab = B - A;
  float len = length(ab);
  vec3 Y = len > 1e-6 ? ab / len : cross(Z, X);
  vec3 r = p - A;
  float s = dot(r, Y);
  float sc = clamp(s, 0.0, len);
  float u = len > 1e-6 ? sc / len : 0.0;
  // The section's own centre line (bodyColliders.ts FIT): a chest section sits
  // forward over the chest and stops at the real back, so the lateral/depth
  // offsets are measured from (cx, cz), not from the bone. Without this the
  // cape rests on a shell mirrored behind the spine — the 5-8 cm air gap the
  // owner reported (2026-11-24).
  // Offsets DERIVED from the knot count, never written out by hand: each
  // profile is PROFILE_KNOTS / 4 texels, so the four profiles start at
  // 4, 4 + K/4, 4 + 2K/4 and 4 + 3K/4. (Hardcoding them at 16 knots read hz
  // out of the middle of hx when the resolution went to 32 — 11 cape points
  // reported through the skin on idle, 2026-11-24.)
  float cx = profileAt(base + ivec2(${4 + (2 * PROFILE_KNOTS) / 4}, 0), u);
  float cz = profileAt(base + ivec2(${4 + (3 * PROFILE_KNOTS) / 4}, 0), u);
  float ox = dot(r, X) - cx;
  float oz = dot(r, Z) - cz;
  float al = s - sc;
  float hx = profileAt(base + ivec2(4, 0), u);
  float hz = profileAt(base + ivec2(${4 + PROFILE_KNOTS / 4}, 0), u);
  float hy = min(hx, hz);
  float qx = abs(ox / hx), qz = abs(oz / hz), qy = abs(al / hy);
  // section exponent per piece (2 ellipse .. 4 rounded box), bodyColliders.ts
  float n4 = pow(qx, e) + pow(qz, e) + pow(qy, e);
  if (n4 >= 1.0 || n4 < 1e-12) return vec4(p, 0.0);
  float k = pow(n4, -1.0 / e);
  // the push lands on the section's surface: back onto its centre line first,
  // then out along the radial the point sits on
  return vec4(A + Y * sc + X * cx + Z * cz + (X * ox + Z * oz + Y * al) * k, Aw.w);
}

// True when c is outside every collider of the garment.
bool clearOfAll(vec3 c, int start, int count) {
  for (int k = 0; k < ${MAX_GARMENT_COLLIDERS}; k++) {
    if (k >= count) break;
    if (pushOut(c, start + k).w > 0.0) return false;
  }
  return true;
}

// How many of this garment's colliders c is inside. Used to choose between two
// candidates that are both still buried: the one inside fewer solids is nearer
// to a real exit (2026-11-24).
int insideCount(vec3 c, int start, int count) {
  int n = 0;
  for (int k = 0; k < ${MAX_GARMENT_COLLIDERS}; k++) {
    if (k >= count) break;
    if (pushOut(c, start + k).w > 0.0) n++;
  }
  return n;
}

// The garment row of a point: x = first collider index, y = collider count,
// z = floor height + 5 mm, w = packed Tier-0 SDF range (sdfStart * 64 + sdfCount,
// or 0 when the garment uses Tier-1 superellipse colliders).
vec4 garmentRow(float slot) {
  int gs = int(slot);
  return texelFetch(uGarment, ivec2(gs - (gs / 256) * 256, gs / 256), 0);
}

// Fetch texel k (0..7) of SDF brick bi from uSdfMeta.
vec4 sdfAt(int bi, int k) {
  int col = (bi - (bi / ${SDF_BRICKS_PER_ROW}) * ${SDF_BRICKS_PER_ROW}) * ${SDF_BRICK_TEXELS} + k;
  return at(uSdfMeta, ivec2(col, bi / ${SDF_BRICKS_PER_ROW}));
}

// Tier-0 exact surface contact: evaluate hardware-trilinear signed distance in
// bone brick bi and push p out to d = margin along the 4-tap tetrahedral normal.
vec4 pushOutSdf(vec3 p, int bi, vec3 fallbackDir) {
  vec4 r0 = sdfAt(bi, 0);
  vec4 r1 = sdfAt(bi, 1);
  vec4 r2 = sdfAt(bi, 2);
  vec3 u = vec3(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
  const float R = ${SDF_BRICK_RES}.0;
  const float pad = 1.5 / R;
  vec4 orig = sdfAt(bi, 6);
  int xGate = int(orig.w + 0.5);
  float uMinX = float(xGate / 2048) * 0.001;
  float uMaxX = float(xGate - (xGate / 2048) * 2048) * 0.001;
  vec4 invA = sdfAt(bi, 7);
  int yGate = int(invA.w + 0.5);
  float uMinY = float(yGate / 2048) * 0.001;
  float uMaxY = float(yGate - (yGate / 2048) * 2048) * 0.001;
  if (u.x < uMinX || u.x > uMaxX || u.y < uMinY || u.y > uMaxY || u.z < pad || u.z > 1.0 - pad) {
    return vec4(p, 0.0);
  }
  vec3 uvw = (orig.xyz + u * R) * invA.xyz;
  float d = texture(uSdf, uvw).r;
  vec4 ax = sdfAt(bi, 3);
  // Add 0.8 mm above margin so R16F half-float quantization (~0.3 mm) never
  // leaves a resting point reading slightly negative on float32 CPU readback.
  float pen = (ax.w + 0.0008) - d;
  if (pen <= 0.0) return vec4(p, 0.0);
  vec3 h = 0.75 * invA.xyz;
  float d0 = texture(uSdf, uvw + vec3( h.x, -h.y, -h.z)).r;
  float d1 = texture(uSdf, uvw + vec3(-h.x, -h.y,  h.z)).r;
  float d2 = texture(uSdf, uvw + vec3(-h.x,  h.y, -h.z)).r;
  float d3 = texture(uSdf, uvw + vec3( h.x,  h.y,  h.z)).r;
  vec3 gLocal = vec3(d0 - d1 - d2 + d3, -d0 - d1 + d2 + d3, -d0 + d1 - d2 + d3);
  vec4 ay = sdfAt(bi, 4);
  vec4 az = sdfAt(bi, 5);
  vec3 gWorld = ax.xyz * gLocal.x + ay.xyz * gLocal.y + az.xyz * gLocal.z;
  float gl = length(gWorld);
  vec3 nWorld = gl > 1e-6 ? (gWorld / gl) : fallbackDir;
  return vec4(p + nWorld * pen, ay.w);
}

// Fast 1-tap clearance check across all active SDF bricks.
bool isClearSdf(vec3 c, int sdfStart, int sdfCount) {
  const float R = ${SDF_BRICK_RES}.0;
  const float pad = 1.5 / R;
  for (int k = 0; k < ${MAX_GARMENT_SDF_BRICKS}; k++) {
    if (k >= sdfCount) break;
    int bi = sdfStart + k;
    vec4 r0 = sdfAt(bi, 0);
    vec4 r1 = sdfAt(bi, 1);
    vec4 r2 = sdfAt(bi, 2);
    vec3 u = vec3(dot(r0.xyz, c) + r0.w, dot(r1.xyz, c) + r1.w, dot(r2.xyz, c) + r2.w);
    vec4 orig = sdfAt(bi, 6);
    int xGate = int(orig.w + 0.5);
    float uMinX = float(xGate / 2048) * 0.001;
    float uMaxX = float(xGate - (xGate / 2048) * 2048) * 0.001;
    vec4 invA = sdfAt(bi, 7);
    int yGate = int(invA.w + 0.5);
    float uMinY = float(yGate / 2048) * 0.001;
    float uMaxY = float(yGate - (yGate / 2048) * 2048) * 0.001;
    if (u.x < uMinX || u.x > uMaxX || u.y < uMinY || u.y > uMaxY || u.z < pad || u.z > 1.0 - pad) {
      continue;
    }
    vec3 uvw = (orig.xyz + u * R) * invA.xyz;
    if (texture(uSdf, uvw).r < sdfAt(bi, 3).w) return false;
  }
  return true;
}

// ============================================================================
// GENERAL LIVE-SKINNED MESH 3D SDF + INTRA-GARMENT SELF-COLLISION
// ============================================================================
// Samples the live 64x96x64 4-bone-skinned Signed Distance & Velocity Field
// (liveSkinnedSdf.ts) and resolves:
//   1. Swept kinematic surface carry + tangential Coulomb friction (vSurf)
//      so fast-moving calves, tunic skirts, and sword arms push/carry cloth
//      smoothly across substeps instead of tunneling through it.
//   2. True 3D intra-garment cloth self-collision (grid distance >= 3)
//      so folds have physical thickness and never pass through themselves.
//   3. Exact trilinear signed-distance projection to d = clothMargin.
// ============================================================================

ivec2 liveSdfVoxTexel(ivec3 v) {
  ivec3 c = clamp(v, ivec3(0), ivec3(${LIVE_SDF_NX - 1}, ${LIVE_SDF_NY - 1}, ${LIVE_SDF_NZ - 1}));
  int tx = c.z - (c.z / ${LIVE_SDF_TILES_X}) * ${LIVE_SDF_TILES_X};
  int ty = c.z / ${LIVE_SDF_TILES_X};
  return ivec2(tx * ${LIVE_SDF_NX} + c.x, ty * ${LIVE_SDF_NY} + c.y);
}

vec4 sampleLiveSdf(vec3 p) {
  vec3 g = (p - uLiveMin) * uLiveInvStep - 0.5;
  if (
    g.x < 0.0 || g.y < 0.0 || g.z < 0.0 ||
    g.x > ${LIVE_SDF_NX - 1}.0 || g.y > ${LIVE_SDF_NY - 1}.0 || g.z > ${LIVE_SDF_NZ - 1}.0
  ) {
    return vec4(0.5, 0.0, 0.0, 0.0);
  }
  ivec3 i0 = clamp(ivec3(floor(g)), ivec3(0), ivec3(${LIVE_SDF_NX - 2}, ${LIVE_SDF_NY - 2}, ${LIVE_SDF_NZ - 2}));
  vec3 f = clamp(g - vec3(i0), 0.0, 1.0);
  ivec3 i1 = i0 + ivec3(1);
  vec4 c000 = at(uLiveSdf, liveSdfVoxTexel(ivec3(i0.x, i0.y, i0.z)));
  vec4 c100 = at(uLiveSdf, liveSdfVoxTexel(ivec3(i1.x, i0.y, i0.z)));
  vec4 c010 = at(uLiveSdf, liveSdfVoxTexel(ivec3(i0.x, i1.y, i0.z)));
  vec4 c110 = at(uLiveSdf, liveSdfVoxTexel(ivec3(i1.x, i1.y, i0.z)));
  vec4 c001 = at(uLiveSdf, liveSdfVoxTexel(ivec3(i0.x, i0.y, i1.z)));
  vec4 c101 = at(uLiveSdf, liveSdfVoxTexel(ivec3(i1.x, i0.y, i1.z)));
  vec4 c011 = at(uLiveSdf, liveSdfVoxTexel(ivec3(i0.x, i1.y, i1.z)));
  vec4 c111 = at(uLiveSdf, liveSdfVoxTexel(ivec3(i1.x, i1.y, i1.z)));
  vec4 c00 = mix(c000, c100, f.x);
  vec4 c10 = mix(c010, c110, f.x);
  vec4 c01 = mix(c001, c101, f.x);
  vec4 c11 = mix(c011, c111, f.x);
  return mix(mix(c00, c10, f.y), mix(c01, c11, f.y), f.z);
}

vec3 liveSdfNormal(vec3 p) {
  vec3 h = 0.65 * uLiveStep;
  float d0 = sampleLiveSdf(p + vec3( h.x, -h.y, -h.z)).x;
  float d1 = sampleLiveSdf(p + vec3(-h.x, -h.y,  h.z)).x;
  float d2 = sampleLiveSdf(p + vec3(-h.x,  h.y, -h.z)).x;
  float d3 = sampleLiveSdf(p + vec3( h.x,  h.y,  h.z)).x;
  vec3 g = vec3(
    (d0 - d1 - d2 + d3) / max(1e-5, h.x),
    (-d0 - d1 + d2 + d3) / max(1e-5, h.y),
    (-d0 + d1 - d2 + d3) / max(1e-5, h.z)
  );
  float gl = length(g);
  return gl > 1e-6 ? (g / gl) : vec3(0.0, 1.0, 0.0);
}

// Exact closest point on triangle (a, b, c) to point p, with barycentrics.
vec3 closestPtTri(vec3 p, vec3 a, vec3 b, vec3 c, out vec3 bary) {
  vec3 ab = b - a;
  vec3 ac = c - a;
  vec3 ap = p - a;
  float d1 = dot(ab, ap);
  float d2 = dot(ac, ap);
  if (d1 <= 0.0 && d2 <= 0.0) {
    bary = vec3(1.0, 0.0, 0.0);
    return a;
  }
  vec3 bp = p - b;
  float d3 = dot(ab, bp);
  float d4 = dot(ac, bp);
  if (d3 >= 0.0 && d4 <= d3) {
    bary = vec3(0.0, 1.0, 0.0);
    return b;
  }
  float vc = d1 * d4 - d3 * d2;
  if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
    float v = d1 / max(1e-8, d1 - d3);
    bary = vec3(1.0 - v, v, 0.0);
    return a + ab * v;
  }
  vec3 cp = p - c;
  float d5 = dot(ab, cp);
  float d6 = dot(ac, cp);
  if (d6 >= 0.0 && d5 <= d6) {
    bary = vec3(0.0, 0.0, 1.0);
    return c;
  }
  float vb = d5 * d2 - d1 * d6;
  if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
    float w = d2 / max(1e-8, d2 - d6);
    bary = vec3(1.0 - w, 0.0, w);
    return a + ac * w;
  }
  float va = d3 * d6 - d5 * d4;
  if (va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0) {
    float w = (d4 - d3) / max(1e-8, (d4 - d3) + (d5 - d6));
    bary = vec3(0.0, 1.0 - w, w);
    return b + (c - b) * w;
  }
  float denom = 1.0 / max(1e-8, va + vb + vc);
  float v = vb * denom;
  float w = vc * denom;
  bary = vec3(1.0 - v - w, v, w);
  return a + ab * v + ac * w;
}

void collidePointTri(
  vec3 p,
  vec3 a,
  vec3 b,
  vec3 c,
  float minSep,
  inout vec3 sumDir,
  inout float maxPen
) {
  vec3 bary;
  vec3 cp = closestPtTri(p, a, b, c, bary);
  vec3 diff = p - cp;
  float d2 = dot(diff, diff);
  if (d2 >= minSep * minSep || d2 < 1e-12) return;
  float d = sqrt(d2);
  float pen = minSep - d;
  sumDir += (diff / d) * pen;
  if (pen > maxPen) maxPen = pen;
}

// Dense point-vs-triangle intra-garment cloth self-collision.
// Every vertex tests every non-adjacent triangle (material rest distance >= 2.4
// grid spacings in uRestPos) without strided 2x2 gaps, so opposing wings of a
// swinging cloak slide smoothly over continuous triangles instead of passing
// through inter-vertex holes or catching on discrete spheres.
vec3 selfCollideGarment(ivec2 selfTexel, vec3 p, float minSep) {
  if (minSep <= 0.0) return p;
  vec4 grid = at(uGrid, selfTexel);
  int selfCol = int(grid.x + 0.5);
  int selfRow = int(grid.y + 0.5);
  int cols = int(abs(grid.z) + 0.5);
  int rows = int(grid.w + 0.5);
  bool wrap = grid.z < 0.0;
  ivec2 regionBase = selfTexel - ivec2(selfCol, selfRow);

  vec4 rSelf4 = at(uRestPos, selfTexel);
  vec3 rSelf = rSelf4.xyz;
  float avgSpacing = max(0.005, rSelf4.w);

  float minRestSep = max(2.4 * avgSpacing, 1.8 * minSep);
  float minRestSep2 = minRestSep * minRestSep;
  float broadR = minSep + 1.85 * avgSpacing;
  float broadR2 = broadR * broadR;

  vec3 sumDir = vec3(0.0);
  float maxPen = 0.0;

  for (int r = 1; r < 128; r++) {
    if (r + 1 >= rows) break;
    int minDr = min(abs(r - selfRow), abs(r + 1 - selfRow));
    for (int c = 0; c < 128; c++) {
      if (!wrap && c + 1 >= cols) break;
      if (wrap && c >= cols) break;
      int c1 = (wrap && c + 1 == cols) ? 0 : (c + 1);
      int rawDc0 = abs(c - selfCol);
      int rawDc1 = abs(c1 - selfCol);
      int dc0 = wrap ? min(rawDc0, cols - rawDc0) : rawDc0;
      int dc1 = wrap ? min(rawDc1, cols - rawDc1) : rawDc1;
      int minDc = min(dc0, dc1);
      if (minDc <= 2 && minDr <= 2) continue;

      ivec2 t00 = regionBase + ivec2(c, r);
      vec3 q00 = at(uPos, t00).xyz;
      vec3 bp = p - q00;
      if (dot(bp, bp) > broadR2) continue;

      vec3 drRest = rSelf - at(uRestPos, t00).xyz;
      if (dot(drRest, drRest) < minRestSep2) continue;

      ivec2 t10 = regionBase + ivec2(c1, r);
      ivec2 t01 = regionBase + ivec2(c, r + 1);
      ivec2 t11 = regionBase + ivec2(c1, r + 1);
      vec3 q10 = at(uPos, t10).xyz;
      vec3 q01 = at(uPos, t01).xyz;
      vec3 q11 = at(uPos, t11).xyz;

      collidePointTri(p, q00, q10, q01, minSep, sumDir, maxPen);
      collidePointTri(p, q10, q11, q01, minSep, sumDir, maxPen);
    }
  }

  float sumLen = length(sumDir);
  if (maxPen > 0.0 && sumLen > 1e-7) {
    p += (sumDir / sumLen) * min(0.008, maxPen * 0.45);
  }
  return p;
}

bool liveNbTexel(ivec2 selfTexel, vec4 grid, int dc, int dr, out ivec2 outT) {
  int cols = int(abs(grid.z) + 0.5);
  int rows = int(grid.w + 0.5);
  int c = int(grid.x + 0.5) + dc;
  int r = int(grid.y + 0.5) + dr;
  if (r < 0 || r >= rows) return false;
  if (grid.z < 0.0) {
    c = c - (c >= cols ? cols : 0) + (c < 0 ? cols : 0);
  } else if (c < 0 || c >= cols) {
    return false;
  }
  outT = selfTexel + ivec2(c - int(grid.x + 0.5), r - int(grid.y + 0.5));
  return true;
}

vec3 triangleAndEdgePush(ivec2 selfTexel, vec3 p, float margin, float alpha) {
  vec4 grid = at(uGrid, selfTexel);
  ivec2 tR, tL, tD, tU, tDiag1, tDiag2;
  bool hasR = liveNbTexel(selfTexel, grid, 1, 0, tR);
  bool hasL = liveNbTexel(selfTexel, grid, -1, 0, tL);
  bool hasD = liveNbTexel(selfTexel, grid, 0, 1, tD);
  bool hasU = liveNbTexel(selfTexel, grid, 0, -1, tU);
  bool hasDiag1 = liveNbTexel(selfTexel, grid, -1, 1, tDiag1);
  bool hasDiag2 = liveNbTexel(selfTexel, grid, 1, -1, tDiag2);

  vec3 pR = hasR ? at(uPos, tR).xyz : p;
  vec3 pL = hasL ? at(uPos, tL).xyz : p;
  vec3 pD = hasD ? at(uPos, tD).xyz : p;
  vec3 pU = hasU ? at(uPos, tU).xyz : p;

  vec3 bestCorrection = vec3(0.0);
  float bestPen = 0.0;

  // Helper macro-like test over all 6 incident triangle edges + 4 incident
  // triangle face centroids so thin calves, boots, and tunic hems cannot poke
  // between cloth grid vertices!
  vec3 samples[10];
  float weights[10];
  int nS = 0;

  if (hasR) { samples[nS] = 0.5 * (p + pR); weights[nS++] = 0.65; }
  if (hasL) { samples[nS] = 0.5 * (p + pL); weights[nS++] = 0.65; }
  if (hasD) { samples[nS] = 0.5 * (p + pD); weights[nS++] = 0.65; }
  if (hasU) { samples[nS] = 0.5 * (p + pU); weights[nS++] = 0.65; }
  if (hasDiag1) { samples[nS] = 0.5 * (p + at(uPos, tDiag1).xyz); weights[nS++] = 0.65; }
  if (hasDiag2) { samples[nS] = 0.5 * (p + at(uPos, tDiag2).xyz); weights[nS++] = 0.65; }
  if (hasR && hasD) { samples[nS] = (p + pR + pD) * (1.0 / 3.0); weights[nS++] = 0.75; }
  if (hasL && hasU) { samples[nS] = (p + pL + pU) * (1.0 / 3.0); weights[nS++] = 0.75; }
  if (hasL && hasD) { samples[nS] = (p + pL + pD) * (1.0 / 3.0); weights[nS++] = 0.75; }
  if (hasR && hasU) { samples[nS] = (p + pR + pU) * (1.0 / 3.0); weights[nS++] = 0.75; }

  float localRow = at(uGrid, selfTexel).y;
  bool isBackSheet = localRow >= 6.0;

  for (int i = 0; i < 10; i++) {
    if (i >= nS) break;
    vec3 m = samples[i];
    vec4 sv = sampleLiveSdf(m);
    vec3 mRel = m + (1.0 - alpha) * sv.yzw;
    float d = sampleLiveSdf(mRel).x;
    float pen = margin - d;
    if (pen > bestPen) {
      bestPen = pen;
      vec3 pushDir = liveSdfNormal(mRel);
      // On the free-hanging back sheet, bias radial limb normals toward the
      // character's rear (-Z_chest) so a backward-sweeping forearm or kicked leg
      // pushes the cape behind it instead of parting two cloth rows apart.
      if (isBackSheet && dot(pushDir, uChestRear) < 0.25) {
        pushDir = normalize(mix(pushDir, uChestRear, 0.72));
      }
      bestCorrection = pushDir * (pen * weights[i]);
    }
  }

  // Allow stronger edge/triangle push (up to 28 mm) so a sweeping forearm or
  // shin cannot part two adjacent cloth rows and impale the sheet.
  float corrLen = length(bestCorrection);
  if (corrLen > 0.028) bestCorrection *= 0.028 / corrLen;
  return bestCorrection;
}

vec3 contactResolveLiveSdf(ivec2 selfTexel, vec3 p, vec4 g) {
  float margin = g.x;
  float minSep = g.y;
  float floorY = g.z;

  // uLivePhase: x = alpha (0..1 substep fraction), y = 1/steps, z = contactIter
  float alpha = uLivePhase.x;
  float invSteps = uLivePhase.y;
  int iterIdx = int(uLivePhase.z + 0.5);

  // 1. On the very first contact pass of the substep (iterIdx == 0), apply
  //    swept kinematic carry + light Coulomb friction from moving 4-bone meshes.
  //    A 22 mm lead-in envelope catches fast-sweeping arms/legs before they can
  //    punch past the cloth plane.
  if (iterIdx == 0) {
    vec4 sv0 = sampleLiveSdf(p);
    vec3 vFrame = sv0.yzw;
    vec3 pSub = p + (1.0 - alpha) * vFrame;
    float dSub = sampleLiveSdf(pSub).x;
    if (dSub < margin + 0.022) {
      vec3 n = liveSdfNormal(pSub);
      vec3 vSub = vFrame * invSteps;
      float vn = dot(vSub, n);
      vec3 vt = vSub - n * vn;
      float contactW = clamp(1.0 - max(0.0, dSub - margin) / 0.022, 0.0, 1.0);
      if (vn > 0.0) p += n * (vn * contactW);
      // Strong tangential surface grip (0.68) so moving arms, shoulders, and
      // legs drag resting fabric along with them instead of sliding like oil.
      p += vt * (0.68 * contactW);
    }
  }

  // 2. Run dense point-vs-triangle cloth self-collision across the first 8 of
  //    the 10 contact iterations, leaving the final 2 passes exclusively to
  //    body/outfit SDF clearance so skin clearance always wins in tight pinches.
  if (iterIdx < 8) {
    p = selfCollideGarment(selfTexel, p, minSep);
  }

  // 3. Option A: Collide incident triangle centroids and all 6 triangle edges
  //    against the live 3D SDF before vertex finalization!
  p += triangleAndEdgePush(selfTexel, p, margin * 0.92, alpha);

  // 4. Exact trilinear vertex signed-distance push-out (4 rounds with rear-biased
  //    escape on the free-hanging back sheet so fast limbs push the cape behind
  //    them instead of impaling between rows).
  bool isBackSheet = at(uGrid, selfTexel).y >= 6.0;
  for (int round = 0; round < 4; round++) {
    vec4 sv = sampleLiveSdf(p);
    vec3 pRel = p + (1.0 - alpha) * sv.yzw;
    float d = sampleLiveSdf(pRel).x;
    float pen = (margin + 0.0008) - d;
    if (pen <= 0.0) break;
    vec3 n = liveSdfNormal(pRel);
    if (isBackSheet && dot(n, uChestRear) < 0.25) {
      n = normalize(mix(n, uChestRear, 0.72));
    }
    p += n * min(0.05, pen);
  }

  p.y = max(p.y, floorY);
  return p;
}

vec3 contactResolveSdf(vec3 p, int sdfStart, int sdfCount, float floorY) {
  vec3 rawFwd = sdfAt(sdfStart + sdfCount - 1, 5).xyz;
  float rawFwdLen = length(rawFwd);
  vec3 fallbackRear = rawFwdLen > 1e-6 ? -(rawFwd / rawFwdLen) : vec3(0.0, 0.0, -1.0);

  for (int round = 0; round < 4; round++) {
    int hitSlot0 = -1, hitSlot1 = -1, hitSlot2 = -1, hitSlot3 = -1;
    vec3 hitEx0 = p, hitEx1 = p, hitEx2 = p, hitEx3 = p;
    int hits = 0;
    vec3 bodySumN = vec3(0.0);
    float bodyMaxPen = 0.0;
    float bodyWsum = 0.0;
    int bodyHits = 0;
    vec3 limbSumN = vec3(0.0);
    float limbMaxPen = 0.0;
    float limbWsum = 0.0;

    for (int k = 0; k < ${MAX_GARMENT_SDF_BRICKS}; k++) {
      if (k >= sdfCount) break;
      int bi = sdfStart + k;
      vec4 q = pushOutSdf(p, bi, fallbackRear);
      if (q.w > 0.0) {
        vec3 disp = q.xyz - p;
        float pen = length(disp);
        if (pen > 1e-6) {
          if (hits == 0) { hitSlot0 = bi; hitEx0 = q.xyz; }
          else if (hits == 1) { hitSlot1 = bi; hitEx1 = q.xyz; }
          else if (hits == 2) { hitSlot2 = bi; hitEx2 = q.xyz; }
          else if (hits == 3) { hitSlot3 = bi; hitEx3 = q.xyz; }
          hits++;
          vec3 n = disp / pen;
          if (q.w >= 0.7) {
            bodySumN += n * q.w;
            if (pen > bodyMaxPen) bodyMaxPen = pen;
            bodyWsum += q.w;
            bodyHits++;
          } else {
            limbSumN += n * q.w;
            if (pen > limbMaxPen) limbMaxPen = pen;
            limbWsum += q.w;
          }
        }
      }
    }

    if (hits == 0) break;
    if (hits == 1) {
      p = hitEx0;
      continue;
    }

    int nSlots = min(hits, 4);
    vec3 best = p;
    float bestD = 0.08;
    bool foundClear = false;
    for (int i = 0; i < 4; i++) {
      if (i >= nSlots) break;
      vec3 ci = i == 0 ? hitEx0 : i == 1 ? hitEx1 : i == 2 ? hitEx2 : hitEx3;
      for (int j = -1; j < 4; j++) {
        if (j >= nSlots) break;
        vec3 c = ci;
        if (j >= 0) {
          if (j == i) continue;
          int sj = j == 0 ? hitSlot0 : j == 1 ? hitSlot1 : j == 2 ? hitSlot2 : hitSlot3;
          vec4 qj = pushOutSdf(ci, sj, fallbackRear);
          if (qj.w <= 0.0) continue;
          c = qj.xyz;
        }
        float d = distance(c, p);
        if (d >= bestD) continue;
        if (isClearSdf(c, sdfStart, sdfCount)) {
          bestD = d;
          best = c;
          foundClear = true;
        }
      }
    }
    if (foundClear) {
      p = best;
      break;
    }

    vec3 sumN = bodyHits > 0 ? bodySumN : limbSumN;
    float maxPen = bodyHits > 0 ? bodyMaxPen : limbMaxPen;
    float wsum = bodyHits > 0 ? bodyWsum : limbWsum;
    float nLen = length(sumN);
    if (nLen > 1e-6) {
      float cosHalf = max(0.35, nLen / wsum);
      p += (sumN / nLen) * min(0.05, maxPen / cosHalf);
    }
  }

  p.y = max(p.y, floorY);
  return p;
}

// Body colliders of this garment, then the floor.
// OVERLAP RULE (2026-11-04): a point inside ONE collider takes its push.
// A point inside several (the chest and a deltoid at the shoulder; a
// deltoid and the upper arm when the arm swings back on the cape's edge)
// has no single exit: each collider's push lands inside the other, and
// their averaged push cancels where the two faces oppose. So the point
// tries every single exit and every exit PAIR (out of i, then out of j
// from there) and takes the shortest that lands clear of all of them —
// for two overlapping shapes that is the rim where their surfaces meet.
// When no try is clear, the weighted average still makes progress; the
// weight favors the body over a hand, so a hand that swings back onto
// the cape pinches it against the back instead of through it.
vec3 contactResolve(ivec2 selfTexel, vec3 p, vec4 g) {
  if (g.w < -0.5) {
    return uLiveActive > 0.5 ? contactResolveLiveSdf(selfTexel, p, g) : p;
  }
  if (uLiveActive > 0.5) {
    return p;
  }
  int packedSdf = int(g.w + 0.5);
  int sdfCount = packedSdf - (packedSdf / 64) * 64;
  if (sdfCount > 0) {
    return contactResolveSdf(p, packedSdf / 64, sdfCount, g.z);
  }
  int start = int(g.x);
  int count = int(g.y);
  for (int round = 0; round < 3; round++) {
    vec3 push = vec3(0.0);
    float wsum = 0.0;
    int inside = 0;
    for (int k = 0; k < ${MAX_GARMENT_COLLIDERS}; k++) {
      if (k >= count) break;
      vec4 q = pushOut(p, start + k);
      if (q.w > 0.0) { push += (q.xyz - p) * q.w; wsum += q.w; inside++; }
    }
    if (inside == 0) break;
    if (inside == 1) { p += push / wsum; continue; }
    vec3 best = p + push / wsum;
    float bestD = 1e9;
    for (int i = 0; i < ${MAX_GARMENT_COLLIDERS}; i++) {
      if (i >= count) break;
      vec4 qi = pushOut(p, start + i);
      if (qi.w <= 0.0) continue;
      for (int j = -1; j < ${MAX_GARMENT_COLLIDERS}; j++) {
        if (j >= count) break;
        vec3 c = qi.xyz;
        if (j >= 0) {
          if (j == i) continue;
          vec4 qj = pushOut(c, start + j);
          if (qj.w <= 0.0) continue; // c is already clear of j: the single exit covers it
          c = qj.xyz;
        }
        float d = distance(c, p);
        if (d >= bestD) continue;
        if (clearOfAll(c, start, count)) { bestD = d; best = c; }
      }
    }
    // SEQUENTIAL FALLBACK (2026-11-25). When a point sits in the 3-way crotch
    // wedge (pelvis seat + both thighs, inside >= 3) where every single exit
    // and pair exit lands inside the third solid (bestIn > 0), the averaged
    // push cancels out. Run two alternating Gauss-Seidel sweeps ONLY for 3+
    // overlapping colliders (never inside == 2, where 12 contact iterations can
    // walk a hem point across two sweeping thighs), capped to 6 cm per round.
    if (inside >= 3) {
      int bestIn = insideCount(best, start, count);
      if (bestIn > 0) {
        vec3 seq = p;
        for (int sweep = 0; sweep < 2; sweep++) {
          for (int k = 0; k < ${MAX_GARMENT_COLLIDERS}; k++) {
            if (k >= count) break;
            vec4 q = pushOut(seq, start + k);
            if (q.w > 0.0) seq = q.xyz;
          }
        }
        if (insideCount(seq, start, count) < bestIn && distance(seq, p) < 0.06) {
          best = seq;
        }
      }
    }
    p = best;
  }
  p.y = max(p.y, g.z);
  return p;
}
`;

export const CONTACT_FRAGMENT = /* glsl */ `
${COMMON}
uniform sampler2D uGarment;
uniform sampler2D uColl;
uniform sampler3D uSdf;
uniform sampler2D uSdfMeta;
uniform sampler2D uRestPos;
uniform sampler2D uGrid;
uniform sampler2D uLiveSdf;
uniform vec3 uLiveMin;
uniform vec3 uLiveStep;
uniform vec3 uLiveInvStep;
uniform vec3 uLivePhase;
uniform vec3 uChestRear;
uniform float uLiveActive;
${CONTACT_RULE}
void main() {
  ivec2 t = self();
  vec4 meta = at(uMeta, t);
  if (meta.z < 0.5) { gl_FragColor = vec4(0.0); return; }
  if (meta.y >= 0.0) { gl_FragColor = vec4(pinTarget(meta.y).xyz, 1.0); return; }
  gl_FragColor = vec4(contactResolve(t, at(uPos, t).xyz, garmentRow(meta.x)), 1.0);
}
`;

export const LIVE_CLEARANCE_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uPos;
uniform sampler2D uLiveSdf;
uniform vec3 uLiveMin;
uniform vec3 uLiveInvStep;
uniform vec2 uRegionOrigin;

ivec2 liveSdfVoxTexel(ivec3 v) {
  ivec3 c = clamp(v, ivec3(0), ivec3(${LIVE_SDF_NX - 1}, ${LIVE_SDF_NY - 1}, ${LIVE_SDF_NZ - 1}));
  int tx = c.z - (c.z / ${LIVE_SDF_TILES_X}) * ${LIVE_SDF_TILES_X};
  int ty = c.z / ${LIVE_SDF_TILES_X};
  return ivec2(tx * ${LIVE_SDF_NX} + c.x, ty * ${LIVE_SDF_NY} + c.y);
}

float sampleLiveDist(vec3 p) {
  vec3 g = (p - uLiveMin) * uLiveInvStep - 0.5;
  if (
    g.x < 0.0 || g.y < 0.0 || g.z < 0.0 ||
    g.x > ${LIVE_SDF_NX - 1}.0 || g.y > ${LIVE_SDF_NY - 1}.0 || g.z > ${LIVE_SDF_NZ - 1}.0
  ) {
    return 0.5;
  }
  ivec3 i0 = clamp(ivec3(floor(g)), ivec3(0), ivec3(${LIVE_SDF_NX - 2}, ${LIVE_SDF_NY - 2}, ${LIVE_SDF_NZ - 2}));
  vec3 f = clamp(g - vec3(i0), 0.0, 1.0);
  ivec3 i1 = i0 + ivec3(1);
  float c000 = texelFetch(uLiveSdf, liveSdfVoxTexel(ivec3(i0.x, i0.y, i0.z)), 0).x;
  float c100 = texelFetch(uLiveSdf, liveSdfVoxTexel(ivec3(i1.x, i0.y, i0.z)), 0).x;
  float c010 = texelFetch(uLiveSdf, liveSdfVoxTexel(ivec3(i0.x, i1.y, i0.z)), 0).x;
  float c110 = texelFetch(uLiveSdf, liveSdfVoxTexel(ivec3(i1.x, i1.y, i0.z)), 0).x;
  float c001 = texelFetch(uLiveSdf, liveSdfVoxTexel(ivec3(i0.x, i0.y, i1.z)), 0).x;
  float c101 = texelFetch(uLiveSdf, liveSdfVoxTexel(ivec3(i1.x, i0.y, i1.z)), 0).x;
  float c011 = texelFetch(uLiveSdf, liveSdfVoxTexel(ivec3(i0.x, i1.y, i1.z)), 0).x;
  float c111 = texelFetch(uLiveSdf, liveSdfVoxTexel(ivec3(i1.x, i1.y, i1.z)), 0).x;
  float c00 = mix(c000, c100, f.x);
  float c10 = mix(c010, c110, f.x);
  float c01 = mix(c001, c101, f.x);
  float c11 = mix(c011, c111, f.x);
  return mix(mix(c00, c10, f.y), mix(c01, c11, f.y), f.z);
}

void main() {
  ivec2 localPx = ivec2(floor(gl_FragCoord.xy));
  ivec2 originPx = ivec2(floor(uRegionOrigin + 0.5));
  vec3 p = texelFetch(uPos, originPx + localPx, 0).xyz;
  gl_FragColor = vec4(sampleLiveDist(p), p);
}
`;

/**
 * The contact displacement, applied to prev instead of pos: prev' = prev +
 * (contact-resolved − constraint-resolved).
 *
 * Verlet reads velocity as (p − prev), so moving prev by the same displacement
 * a contact moved p by leaves the point's velocity exactly as it was: the body
 * pushed the cloth, it did not throw it. Without this pass every contact
 * correction of the previous substep arrived as velocity in the next one — the
 * walking calf launched the cape hem (GG-684: hem carried y 0.26 → 0.60 in one
 * stride). Restitution stays 0, which is what a body has: cloth does not
 * bounce off skin.
 */
export const CONTACT_PREV_FRAGMENT = /* glsl */ `
${COMMON}
uniform sampler2D uContact;
void main() {
  ivec2 t = self();
  vec4 meta = at(uMeta, t);
  if (meta.z < 0.5) { gl_FragColor = vec4(0.0); return; }
  if (meta.y >= 0.0) { gl_FragColor = vec4(at(uPrev, t).xyz, 1.0); return; }
  vec3 pre = at(uPos, t).xyz;
  vec3 post = at(uContact, t).xyz;
  vec3 prev = at(uPrev, t).xyz;
  vec3 delta = post - pre;
  float dLen = length(delta);
  vec3 prevOut = prev + delta;
  if (dLen > 1e-6) {
    vec3 nDelta = delta / dLen;
    vec3 v = pre - prev;
    float vn = dot(v, nDelta);
    // Cancel inward normal velocity (vn < 0) up to the contact displacement so
    // colliding cloth layers stop pressing into each other instead of sticking,
    // while adding zero outward velocity when a moving limb pushes still cloth.
    if (vn < 0.0) {
      prevOut += nDelta * max(vn, -dLen);
    }
    // Coulomb static + kinetic tangential friction (heavy wool on chainmail/skin):
    // damp tangential slip (vt) proportionally to the normal contact push (dLen)
    // so cloth catches and rests on shoulders, raised arms, and legs instead of
    // sliding off like oiled silk.
    vec3 vt = v - nDelta * vn;
    float vtLen = length(vt);
    if (vtLen > 1e-6) {
      float staticLimit = dLen * 0.90 + 0.00035;
      if (vtLen <= staticLimit) {
        // Static stick: kill tangential creep completely while resting on a surface.
        prevOut += vt;
      } else {
        // Kinetic friction: absorb tangential slip proportional to normal force.
        float kineticFrac = clamp((dLen * 0.65) / vtLen + 0.38, 0.0, 0.82);
        prevOut += vt * kineticFrac;
      }
    }
  }
  gl_FragColor = vec4(prevOut, 1.0);
}
`;

/** Atlas edge length as a GLSL literal, for the render-side shader chunks. */
export const ATLAS_GLSL = ATLAS_SIZE.toFixed(1);
