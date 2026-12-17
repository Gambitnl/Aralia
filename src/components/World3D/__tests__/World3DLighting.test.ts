/**
 * This file protects the performance boundary between walking-scale and aerial
 * World3D shadows.
 *
 * The near shadow map is always available in ground mode. The much wider
 * second map should activate only when the camera rises far enough to show a
 * whole town, because running both maps near the ground needlessly replays
 * every shadow caster and can make the opening scene unplayable.
 */
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { act, createRoot, extend } from '@react-three/fiber';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import World3DLighting, {
  DEFAULT_TIME_OF_DAY_H,
  FAR_SHADOW_ENABLE_HEIGHT_M,
  shouldUseFarShadow,
  sunFromTime,
  trueSunVector,
} from '../World3DLighting';
import { GROUND_FOG_FAR, GROUND_FOG_NEAR } from '../canopyInterior';

it('updates daylight and canopy values without replacing shader inputs', async () => {
  // Use Fiber's real reconciler. Mocking the JSX tags would miss reconstruction
  // on a change to constructor args, the source of the WebGPU rebuild burst.
  // Vitest loads Fiber's CJS entry. Register the same Three constructors
  // so Fiber's instanceof Color check treats hex numbers as colors.
  const { Scene, Fog, HemisphereLight, DirectionalLight, Mesh, SphereGeometry } =
    createRequire(import.meta.url)('three') as typeof THREE;
  extend({ Fog, HemisphereLight, DirectionalLight, Mesh, SphereGeometry });
  const scene = new Scene();
  const root = createRoot(document.createElement('canvas'));
  const gl = { render() {}, setSize() {}, setPixelRatio() {} };
  await root.configure({
    scene, frameloop: 'never', gl,
  });
  const render = async (props: React.ComponentProps<typeof World3DLighting>) => {
    await act(async () => { root.render(createElement(World3DLighting, props)); });
  };
  try {
    await render({ viewProfile: 'ground', timeOfDayHours: 6 });
    const fog = scene.fog as THREE.Fog;
    const fill = scene.getObjectByProperty('type', 'HemisphereLight') as THREE.HemisphereLight;
    expect([fog.near, fog.far]).toEqual([GROUND_FOG_NEAR, GROUND_FOG_FAR]);
    expect(fog.color.getHex()).toBe(sunFromTime(6).fogColor);
    const noon = sunFromTime(12);
    expect(noon.fogColor).not.toBe(fog.color.getHex());
    await render({
      viewProfile: 'ground', timeOfDayHours: 12,
      interior: { fogNear: 35, fogFar: 180, lightMul: 0.6 },
    });
    expect(scene.fog === fog).toBe(true);
    expect(scene.getObjectByProperty('type', 'HemisphereLight') === fill).toBe(true);
    expect([fog.color.getHex(), fog.near, fog.far]).toEqual([noon.fogColor, 35, 180]);
    expect(fill.color.getHex()).toBe(noon.hemiSkyColor);
    expect(fill.groundColor.getHex()).toBe(noon.hemiGroundColor);
    expect(fill.intensity).toBeCloseTo(noon.hemiIntensity * 0.6);
    await render({ viewProfile: 'continent', timeOfDayHours: 12 });
    expect(scene.fog === fog).toBe(true);
    expect([fog.near, fog.far]).toEqual([1100, 5200]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});

/**
 * Ground vertex colour of the savanna control window (`?dcell=1558`), sampled
 * from the live scene. Green-dominant by a clear margin, which is the whole
 * point: it is the thing the key light must not invert.
 */
const GRASSLAND_ALBEDO = [0.5, 0.66, 0.36] as const;

/** Linear-space RGB the key light multiplies surface albedo by. */
const keyLinear = (hours: number) => {
  const c = new THREE.Color(sunFromTime(hours).sunColor);
  return [c.r, c.g, c.b] as const;
};

describe('World3D far-shadow height policy', () => {
  it('keeps the wide shadow pass off at walking and opening-camera heights', () => {
    expect(shouldUseFarShadow(3, 0)).toBe(false);
    expect(shouldUseFarShadow(46, 12)).toBe(false);
  });

  it('restores the wide shadow pass for a true town overview', () => {
    expect(shouldUseFarShadow(12 + FAR_SHADOW_ENABLE_HEIGHT_M, 12)).toBe(true);
    expect(shouldUseFarShadow(260, 12)).toBe(true);
  });

  it('uses height above the local ground instead of absolute world elevation', () => {
    expect(shouldUseFarShadow(530, 500)).toBe(false);
    expect(shouldUseFarShadow(600, 500)).toBe(true);
  });
});

/**
 * Amber sunlight is a multiply, not a tint, so a key that is warm enough can
 * drive green terrain past brown and into red-dominant. That is what shipped:
 * the warmth ramp was linear in sun elevation, so at the default hour — a sun
 * still 24° up — the key sat at linear (1.00, 0.58, 0.32) and grassland
 * rendered 105,76,59 on screen. Red led green on grass. These tests pin the
 * shape of the ramp so a future warmth tweak cannot quietly re-invert it.
 */
describe('World3D sun warmth ramp', () => {
  it('leaves grassland green-dominant at the default hour', () => {
    const [kr, kg, kb] = keyLinear(DEFAULT_TIME_OF_DAY_H);
    const lit = [kr * GRASSLAND_ALBEDO[0], kg * GRASSLAND_ALBEDO[1], kb * GRASSLAND_ALBEDO[2]];
    expect(lit[1]).toBeGreaterThan(lit[0]);
  });

  it('keeps the afternoon key close to neutral instead of amber', () => {
    // The broken ramp was already down to 0.82 by 15h and 0.58 by the 18.2h
    // default. Under ~0.7 the key starts pulling green terrain toward brown.
    expect(keyLinear(15)[1]).toBeGreaterThan(0.85);
    expect(keyLinear(DEFAULT_TIME_OF_DAY_H)[1]).toBeGreaterThan(0.7);
  });

  it('still burns amber at true dusk — golden hour is wanted, not a bug', () => {
    const [, dg, db] = keyLinear(20);
    expect(dg).toBeLessThan(0.45);
    expect(db).toBeLessThan(0.2);
  });

  it('warms monotonically as the sun drops', () => {
    // Never strictly, because SunState carries the colour as a hex int: around
    // noon the cubed ramp is small enough that neighbouring hours quantize to
    // the same 8-bit value. Non-increasing is the real invariant.
    const greens = [12, 15, 17, 18.2, 19, 20].map((h) => keyLinear(h)[1]);
    for (let i = 1; i < greens.length; i += 1) {
      expect(greens[i]).toBeLessThanOrEqual(greens[i - 1]);
    }
    expect(greens[greens.length - 1]).toBeLessThan(greens[0]);
  });
});

/**
 * Night extension (2026-08-26 night-sky port). `sunFromTime` used to clamp
 * hours outside 6..20 to the daylight edges, freezing midnight at golden-hour
 * dusk. It now dims through a moonlit night. These tests pin the NIGHT side;
 * the daytime pins above double as the regression guard that the extension
 * did not disturb the day curve.
 */
describe('World3D night extension', () => {
  it('lets the true astronomical sun dip below the horizon at night', () => {
    // The SCENE light stays above ground (floored + renormalised) but low.
    const sceneY = sunFromTime(2).direction[1];
    expect(sceneY).toBeGreaterThan(0);
    expect(sceneY).toBeLessThan(0.25);
    // The unclamped vector is what the night sky consumes — it must go truly
    // negative so Bruneton scattering produces stars/moon.
    expect(trueSunVector(2).y).toBeLessThan(-0.3);
    expect(trueSunVector(13).y).toBeGreaterThan(0.8); // near solar-noon peak
  });

  it('dims to a positive moonlight floor instead of going black or negative', () => {
    // Deepest night sits just after 0h (the curve anchors dawn at 6h, so
    // the pre-dawn side of midnight is the darkest stretch).
    // Floor values are calibrated against RENDERED luminance (see
    // World3DLighting.tsx for the measured ladder — raw intensities mislead
    // because hex night colours convert to ~10× darker linear values, and the
    // night key is near-grazing). h=0 is near-but-not-exactly the curve's
    // deepest point, so assert the floor neighbourhood.
    const night = sunFromTime(0);
    expect(night.sunIntensity).toBeGreaterThan(1.4);
    expect(night.sunIntensity).toBeLessThan(1.6);
    expect(night.hemiIntensity).toBeGreaterThan(5.7);
    expect(night.hemiIntensity).toBeLessThan(6.0);
    // And strictly dimmer than the brightest daylight state.
    const noon = sunFromTime(13);
    expect(night.sunIntensity).toBeLessThan(noon.sunIntensity);
  });

  it('cools the key toward moonlight at night while keeping dusk warmest-red', () => {
    const dusk = new THREE.Color(sunFromTime(20).sunColor);
    const midnight = new THREE.Color(sunFromTime(2).sunColor);
    // Moonlit key is blue-heavy relative to amber dusk.
    expect(midnight.b / midnight.r).toBeGreaterThan(dusk.b / dusk.r);
  });

  it('keeps the night transition continuous across sunset', () => {
    // Just before and just after the horizon crossing the state must be
    // nearly identical — no pops in intensity or colour.
    const before = sunFromTime(19.99);
    const after = sunFromTime(20.01);
    expect(Math.abs(before.sunIntensity - after.sunIntensity)).toBeLessThan(0.02);
    // Tolerance scales with the lerp span: the night hemi floor is 6.0 vs
    // daylight's ~0.6, so the same 0.02h step moves it ~4× more.
    expect(Math.abs(before.hemiIntensity - after.hemiIntensity)).toBeLessThan(0.05);
  });
});
