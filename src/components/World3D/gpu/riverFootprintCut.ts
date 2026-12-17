/**
 * THE RIVER'S FOOTPRINT CUT (ADR 0009 step 6, slice 10, 2026-10-26).
 *
 * The terrain owns the entire land surface. The two material passes share
 * its position and index buffers, using this predicate to choose which
 * pixels get wet bank shading. Static water yields to the live water there.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 13/12/2026, 17:38:41
 * Dependents: components/World3D/World3DScene.tsx, components/World3D/WorldDeveloperTools.tsx, components/World3D/gpu/roadSurfaceNode.ts, components/World3D/gpu/terrainSurfaceNoiseNode.ts, components/World3D/gpu/waterSurfaceNode.ts, components/World3D/water/riverWorldSite.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { Material } from 'three';
import { DataTexture, FloatType, NearestFilter, RedFormat, Vector2 } from 'three';
import { Discard, If, abs, cameraPosition, clamp, float, min, mix, normalize, positionWorld, pow, smoothstep, texture, uniform, vec2, vec3, vec4 } from 'three/tsl';
import { waterSky } from '../water/waterSkyState';
import { corridorCenterAt } from '@/systems/world3d/river/riverWorldBed';
import type { TslNode } from '@/types/tslNode';

/* TSL node graphs chain operators that @types/three 0.172 does not model. */
type N = TslNode; // Shared TSL alias (GG-588): see src/types/tslNode.ts.

/** The footprint: a rectangle in river-local m, placed in the scene by an origin and a turn. */
export interface RiverFootprintCut {
  /** The river's local origin in scene coordinates (x, z). */
  origin: { x: number; z: number };
  /** The bearing of river-local +x in the scene's xz plane, radians. */
  yaw: number;
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  /**
   * Optional CORRIDOR along the river's course (agora-257c, 2026-10-28). With
   * it, the swap between the world's ground and the river's bed happens only
   * within `halfM` of the course, not over the whole rectangle: the bed's
   * river-page material (cobbles, gravel, soil, grass by height) had covered a
   * 350 x 140 m tilted rectangle of the town in dark ground with pale blotches.
   * The bed's heights are the world's own, so the swap line has no step.
   * `course` is river-local [x, z] points along the river.
   */
  corridor?: { course: ReadonlyArray<readonly [number, number]>; halfM: number; waterHalfM?: number };
}

const uOn = uniform(0);
const uOrigin = uniform(new Vector2());
/** (cos yaw, sin yaw). */
const uTurn = uniform(new Vector2(1, 0));
const uMin = uniform(new Vector2());
const uMax = uniform(new Vector2());

/** Corridor: on/off, half width (m), and the course's z center per local x. */
const uCorridorOn = uniform(0);
const uCorridorHalf = uniform(0);
/** Half width of the river's water inside the corridor, m (roads stop there). */
const uWaterHalf = uniform(0);
const CORRIDOR_SAMPLES = 512;
const corridorCenter = new DataTexture(new Float32Array(CORRIDOR_SAMPLES), CORRIDOR_SAMPLES, 1, RedFormat, FloatType);
corridorCenter.minFilter = NearestFilter;
corridorCenter.magFilter = NearestFilter;
corridorCenter.needsUpdate = true;

let active: RiverFootprintCut | null = null;
type Ends = import('@/systems/world3d/river/riverWorldJoin').RiverEnds;
let levels: Ends = [null,null];
const endListeners = new Set<(cut:RiverFootprintCut|null,ends:Ends)=>void>();
export function subscribeRiverEnds(listener:(cut:RiverFootprintCut|null,ends:Ends)=>void) {
  endListeners.add(listener);
  listener(active,levels);
  return ()=>{endListeners.delete(listener);};
}
export function publishRiverEnds(cut:RiverFootprintCut|null,ends:Ends) {
  if(cut!==active)return;
  levels=ends;
  endListeners.forEach(listener=>listener(active,ends));
}

// Publish the material only when a reach becomes active. Its texture updates
// do not need React renders. Only chunks touching the reach use both groups.
const listeners = new Set<() => void>();
let bank: Material | null = null;
export function subscribeRiverBank(update: () => void): () => void {
  listeners.add(update);
  return () => { listeners.delete(update); };
}

export function riverBankForChunk(x: number, z: number, size: number): Material | null {
  if (!active || !bank) return null;
  const { origin, yaw, x0, x1, z0, z1 } = active;
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const dx = x + size / 2 - origin.x, dz = z + size / 2 - origin.z;
  const lx = dx * cos + dz * sin, lz = dz * cos - dx * sin;
  const radius = (Math.abs(cos) + Math.abs(sin)) * size / 2;
  return lx + radius < Math.min(x0,x1) || lx - radius > Math.max(x0,x1)
    || lz + radius < Math.min(z0,z1) || lz - radius > Math.max(z0,z1) ? null : bank;
}

// The corridor's center line moved to riverWorldBed.ts (agora-257c, 2026-10-29):
// the river's bed blends to the drawn ground on the same line the cut uses, so
// both read one function. Re-exported here for the callers that import it here.
export { corridorCenterAt };

/** Set the cut, or clear it with null. */
export function setRiverFootprintCut(cut: RiverFootprintCut | null, material: Material | null = null): void {
  active = cut;
  publishRiverEnds(cut,[null,null]);
  bank = material;
  listeners.forEach(update => update());
  uOn.value = cut ? 1 : 0;
  uCorridorOn.value = cut?.corridor ? 1 : 0;
  if (!cut) return;
  uOrigin.value.set(cut.origin.x, cut.origin.z);
  uTurn.value.set(Math.cos(cut.yaw), Math.sin(cut.yaw));
  uMin.value.set(Math.min(cut.x0, cut.x1), Math.min(cut.z0, cut.z1));
  uMax.value.set(Math.max(cut.x0, cut.x1), Math.max(cut.z0, cut.z1));
  if (cut.corridor) {
    const data = corridorCenter.image.data as Float32Array;
    const x0 = uMin.value.x;
    const span = uMax.value.x - x0;
    for (let i = 0; i < CORRIDOR_SAMPLES; i++) {
      data[i] = corridorCenterAt(cut.corridor.course, x0 + ((i + 0.5) / CORRIDOR_SAMPLES) * span);
    }
    corridorCenter.needsUpdate = true;
    uCorridorHalf.value = cut.corridor.halfM;
    uWaterHalf.value = cut.corridor.waterHalfM ?? 0;
  }
}

export function getRiverFootprintCut(): RiverFootprintCut | null {
  return active;
}

/** Is a scene point inside the active cut? (CPU twin of the shader test, for tests and probes.) */
export function insideRiverFootprintCut(x: number, z: number, cut: RiverFootprintCut | null = active): boolean {
  if (!cut) return false;
  const c = Math.cos(cut.yaw);
  const s = Math.sin(cut.yaw);
  const dx = x - cut.origin.x;
  const dz = z - cut.origin.z;
  const lx = c * dx + s * dz;
  const lz = -s * dx + c * dz;
  const inside = lx >= Math.min(cut.x0, cut.x1) && lx <= Math.max(cut.x0, cut.x1) && lz >= Math.min(cut.z0, cut.z1) && lz <= Math.max(cut.z0, cut.z1);
  if (!inside || !cut.corridor) return inside;
  return Math.abs(lz - corridorCenterAt(cut.corridor.course, lx)) < cut.corridor.halfM;
}

/**
 * Discard the fragment when its world position lies in the footprint. Call
 * inside a material's color function (a TSL `Fn` body) before the color is
 * returned: the `If` joins that function's statement stack. (Not a `Fn` of
 * its own: a call whose result nothing reads is never built, so its
 * statements would never reach the shader.) The local position is
 * worldToRiverLocal (riverWorldBed.ts): x' = c dx + s dz, z' = -s dx + c dz.
 */
export function riverFootprintDiscard(): void {
  If(uOn.greaterThan(0.5), () => {
    If(riverOwned(), () => { Discard(); });
  });
}

// The close pass reflects the scene, while distant water estimates the sky.
// At a shared cross section both must return the same radiance. Use the
// horizontal water Fresnel term there, easing back to each shader over 16 m.
// This operates on shading only. Each pass still owns its side of the cut.
const horizon = uniform(waterSky.horizon);
const zenith = uniform(waterSky.zenith);
export function riverEndShading(color: N, riverLocal: boolean): N {
  const d: N = (positionWorld as N).xz.sub(uOrigin);
  const x: N = riverLocal ? positionWorld.x : d.x.mul(uTurn.x).add(d.y.mul(uTurn.y));
  const z: N = riverLocal ? positionWorld.z : d.y.mul(uTurn.x).sub(d.x.mul(uTurn.y));
  const span: N = uMax.x.sub(uMin.x).max(0.001);
  const u: N = clamp(x.sub(uMin.x).div(span), 0, 1);
  const center: N = texture(corridorCenter, vec2(u, 0.5)).r;
  const edge: N = min(abs(x.sub(uMin.x)), abs(x.sub(uMax.x)));
  const lateral: N = abs(z.sub(center));
  const along: N = float(1).sub(smoothstep(0, 16, edge));
  const across: N = float(1).sub(smoothstep(uWaterHalf, uWaterHalf.add(2), lateral));
  const weight: N = along.mul(across).mul(uOn).mul(uCorridorOn);
  const eye: N = normalize(cameraPosition.sub(positionWorld));
  const facing: N = clamp(abs(eye.y), 0, 1);
  const fresnel: N = float(0.02).add(pow(float(1).sub(facing), 5).mul(0.98));
  const sky: N = mix(horizon, zenith, smoothstep(0, 0.6, facing));
  const scatter: N = vec3(0.012, 0.02, 0.014).mul(mix(horizon, zenith, 0.5));
  return mix(color, vec4(scatter.add(sky.mul(fresnel)), 1), weight);
}

/**
 * Is this fragment's world position the river's: inside the rectangle and, when
 * a corridor is set, within the corridor's half width of the course.
 */
function riverCoverage() {
  const d: N = (positionWorld as N).xz.sub(uOrigin);
  const lx: N = d.x.mul(uTurn.x).add(d.y.mul(uTurn.y));
  const lz: N = d.x.mul(uTurn.y).negate().add(d.y.mul(uTurn.x));
  const inside: N = lx.greaterThanEqual(uMin.x).and(lx.lessThanEqual(uMax.x)).and(lz.greaterThanEqual(uMin.y)).and(lz.lessThanEqual(uMax.y));
  const u: N = clamp(lx.sub(uMin.x).div(uMax.x.sub(uMin.x)), 0, 1);
  const center: N = texture(corridorCenter, vec2(u, 0.5)).r;
  const margin: N = uCorridorHalf.sub(abs(lz.sub(center)));
  const inCorridor: N = uCorridorOn.lessThan(0.5).or(margin.greaterThan(0));
  const end: N = min(lx.sub(uMin.x), uMax.x.sub(lx));
  return { owned: inside.and(inCorridor), margin, end };
}

function riverOwned(): N {
  return riverCoverage().owned;
}

/**
 * Discard a ROAD fragment over the river's water (agora-257c, 2026-10-28): a
 * road ribbon that runs on through the channel drew paving on the river bed
 * under its bridge. The test is narrower than the corridor (the water's half
 * width, `waterHalfM`), so a road still reaches its bridge's ends on the banks.
 * Off unless a corridor with a water half width is set.
 */
export function riverWaterDiscard(): void {
  If(uOn.greaterThan(0.5).and(uCorridorOn.greaterThan(0.5)).and(uWaterHalf.greaterThan(0)), () => {
    const d: N = (positionWorld as N).xz.sub(uOrigin);
    const lx: N = d.x.mul(uTurn.x).add(d.y.mul(uTurn.y));
    const lz: N = d.x.mul(uTurn.y).negate().add(d.y.mul(uTurn.x));
    const inside: N = lx.greaterThanEqual(uMin.x).and(lx.lessThanEqual(uMax.x)).and(lz.greaterThanEqual(uMin.y)).and(lz.lessThanEqual(uMax.y));
    const u: N = clamp(lx.sub(uMin.x).div(uMax.x.sub(uMin.x)), 0, 1);
    const center: N = texture(corridorCenter, vec2(u, 0.5)).r;
    If(inside.and(abs(lz.sub(center)).lessThan(uWaterHalf)), () => { Discard(); });
  });
}

/**
 * Bank shading uses the exact complement of the dry terrain pass.
 */
export function riverBedOutsideDiscard(): N {
  const { owned, margin, end } = riverCoverage();
  If(uOn.lessThan(0.5).or(owned.not()), () => { Discard(); });
  // The cut decides which shader draws a triangle fragment. Its edge has
  // no physical meaning, so return to the local soil before reaching it.
  const side: N = smoothstep(0, uCorridorHalf.mul(0.65).max(0.1), margin);
  return mix(float(1), side.mul(smoothstep(0, 12, end)), uCorridorOn);
}
