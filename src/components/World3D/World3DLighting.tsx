/**
 * @file World3DLighting.tsx
 * @description Sun + sky + atmosphere for the streamed 3D ground world
 * (beautification wave, lighting lift — sub-spec beautification--lighting-migration.md).
 *
 * What lives here:
 * - Time-of-day sun model: `sunFromTime(hours)` maps a fractional hour to a sun
 *   direction + warm/cool color mix. Plumbed but fixed at a pleasant late-morning
 *   default by the host (no UI yet); the game clock can drive it later.
 * - Atmospheric `Sky` dome (drei / three in-tree Preetham) aligned to the same sun.
 * - Warm directional sun key + cool-sky/warm-ground hemisphere fill (battle-map
 *   parity: BattleMap3D uses the same warm-key/cool-fill split).
 * - Soft shadows (ground profile only): bounded ortho shadow camera that FOLLOWS
 *   the camera each frame with texel snapping, so a small high-res frustum covers
 *   the walking-scale neighbourhood instead of one giant acne-prone frustum over
 *   the whole streamed window. Continent profile keeps shadows off — the km-scale
 *   window is what caused the historical shadow-pass stalls.
 * - Distance fog tinted to the sky horizon so far terrain dissolves instead of
 *   ending on a flat page-background band.
 *
 * Lights and fog are standard three objects on both renderers. The gradient
 * sky dome is a GLSL `ShaderMaterial` on WebGL; under `?gpu=1` (ADR 0009 step
 * 3) it mounts the TSL twin from `gpu/worldGpuSky.ts`, same math, same uniforms.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 04:48:28
 * Dependents: components/World3D/InteriorLights.tsx, components/World3D/NightSky.tsx, components/World3D/VolumetricClouds.tsx, components/World3D/WebGPUProbeScene.tsx, components/World3D/World3DScene.tsx, components/World3D/nightLightModel.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { beginWorld3DWork, endWorld3DWork } from '@/devtools/perf/world3dLivePerf';
import * as THREE from 'three';
import { GROUND_FOG_FAR, GROUND_FOG_NEAR, type CanopyInterior } from './canopyInterior';
import { isWebGpuWorldEnabled } from './webgpuWorldFlag';
import { makeGradientSkyNodeMaterial, type GradientSkyNodes } from './gpu/worldGpuSky';
import { setWaterSkyColors } from './water/waterSkyState';
import { RIVER_MIRROR_SKY_NAME } from './water/riverMirrorAdmission';

/** ADR 0009: the renderer this page draws with, read once per page load. */
const WEBGPU_WORLD = isWebGpuWorldEnabled();

export interface SunState {
  /** Unit-ish sun direction (points FROM origin TOWARD the sun). */
  direction: [number, number, number];
  /** Sun key light color (warm near horizon, neutral-warm at noon). */
  sunColor: number;
  sunIntensity: number;
  hemiSkyColor: number;
  hemiGroundColor: number;
  hemiIntensity: number;
  /** Fog / horizon haze tint, matched to the sky so the two blend. */
  fogColor: number;
  /** Gradient-sky zenith color (deep blue high sun, indigo at dusk). */
  skyZenith: number;
  /** Gradient-sky horizon-band color, matched to the fog so they blend. */
  skyHorizon: number;
}

/**
 * Shared sun-angle geometry for the analytic time-of-day model.
 * Elevation: 0 at 6h/20h, peak ~62° at 13h (solar noon), NEGATIVE at night
 * (t continues past the [0,1] daylight window instead of clamping).
 * Azimuth swings east→south→west across the day.
 */
function sunAngles(hours: number): { elevation: number; azimuth: number; s: number } {
  const t = (hours - 6) / 14; // 0..1 across the daylight window
  const s = Math.sin(t * Math.PI); // negative at night
  const elevation = s * (62 * Math.PI) / 180;
  const azimuth = (-100 + t * 200) * (Math.PI / 180);
  return { elevation, azimuth, s };
}

/**
 * TRUE astronomical sun direction at `hours` — UNCLAMPED, may point below the
 * horizon at night. This is what the physically-based night sky consumes
 * (`NightSky` → TakramSkySystem): Bruneton scattering needs the sun to
 * genuinely set to produce sunset gradients, star visibility, and moon phase.
 * Pure; allocates a Vector3 unless `target` is given.
 */
export function trueSunVector(
  hours: number,
  target: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  const { elevation, azimuth } = sunAngles(hours);
  const cosE = Math.cos(elevation);
  return target
    .set(Math.sin(azimuth) * cosE, Math.sin(elevation), Math.cos(azimuth) * cosE)
    .normalize();
}

/** A ramp from `a` (t = 0) through `mid` (t = 0.5) to `b` (t = 1), linear in each half (see the pink band note in sunFromTime). */
function warmRamp(a: number, mid: number, b: number, t: number): THREE.Color {
  return t <= 0.5 ? new THREE.Color(a).lerp(new THREE.Color(mid), t * 2) : new THREE.Color(mid).lerp(new THREE.Color(b), t * 2 - 1);
}

/**
 * Analytic time-of-day model, now FULL 24 HOURS (night-sky port, 2026-08-26).
 * The DAYTIME curve (h in 6..20) is unchanged — pinned by
 * World3DLighting.test.ts. Only hours outside that window behave differently:
 * previously they clamped to the nearest daylight edge, which froze the whole
 * night at golden-hour dusk. Now the scene dims through a cool moonlit night.
 * Pure and deterministic so it can be tested and driven by the game clock.
 */
export function sunFromTime(hours: number): SunState {
  const { elevation, azimuth, s } = sunAngles(hours);
  const cosE = Math.cos(elevation);
  // Astronomical direction may dip below the horizon at night; the SCENE
  // LIGHTS must not follow it down there — a directional light under the
  // terrain plane lights surfaces from beneath. Floor the height component
  // and renormalise. (A "moon flip" — pointing the key opposite the sun at
  // night — was rejected: it hard-swings every shadow 180° at the horizon
  // moment. The floored dusk direction + dimmed cool key reads as moonlight
  // without any discontinuity.) During full day the floor is a no-op.
  const rawY = Math.sin(elevation);
  const flooredY = Math.max(0.12, rawY);
  const dirLen = Math.hypot(Math.sin(azimuth) * cosE, flooredY, Math.cos(azimuth) * cosE);
  const direction: [number, number, number] = [
    (Math.sin(azimuth) * cosE) / dirLen,
    flooredY / dirLen,
    (Math.cos(azimuth) * cosE) / dirLen,
  ];
  // How far the sun has dropped, 0 at solar noon and 1 at the daylight edges.
  // Note this is LINEAR IN ELEVATION (elevation = sin(t·π) · 62°), so it reads
  // 0.61 at a sun still 24° up — most of an afternoon sky.
  // Clamped to [0,1]: past dusk the warmth ramps must FREEZE at their
  // full-dusk values (not run away), because the night look is applied
  // separately below via `nightStrength`.
  const lowSun = 1 - Math.max(0, s);
  // How far into night we are: 0 while the sun is up, rising smoothly toward
  // 1 at antisolar midnight. All night colour/intensity blends ride this, so
  // the transition starts exactly at sunset and is continuous there.
  const nightStrength = THREE.MathUtils.clamp(-s, 0, 1);
  // Reddening of DIRECT sunlight is an air-mass effect: it barely exists above
  // ~15° elevation and then runs away as the sun touches the horizon. Using
  // `lowSun` raw made the whole afternoon amber, and amber light is not a tint
  // — it is a multiply. Measured at the 18.2h default, the raw ramp put the key
  // at linear (1.00, 0.58, 0.32), which turned savanna ground whose vertex
  // colour is (0.50, 0.66, 0.36) into an on-screen 105,76,59: red-dominant, the
  // green lead not just reduced but INVERTED. Cubing concentrates the amber
  // into the last hour where it belongs (0.61 → 0.22 at the default hour, still
  // 1.00 at true dusk), so grassland reads green in the afternoon and sunset
  // still burns. Rejected alternatives: lightening the biome palettes (hides a
  // lighting bug in the art, and would undo today's dark forest-litter fix) and
  // simply moving the default hour to midday (throws away the wanted low-sun
  // shadows and warm sky, and leaves the curve wrong for every other hour).
  const keyWarmth = lowSun * lowSun * lowSun;
  // Key light: creamy high sun, deep amber at true golden hour.
  const sunColor = new THREE.Color(0xfff0d0).lerp(new THREE.Color(0xff9c46), keyWarmth * 0.9);
  // Atmosphere warms EARLIER and more readily than the key does: the horizon
  // band is hazy and warm well before the sun itself reddens, and unlike the
  // key it multiplies nothing — it only sits in front of distant terrain
  // (ground fog starts at 600 m). So sky and fog keep a much gentler exponent
  // and retain the evening mood the default hour is chosen for.
  const skyWarmth = Math.pow(lowSun, 1.5);
  // Fog / horizon band: a genuinely tinted atmosphere, NOT the old near-white
  // pale blue that washed the horizon out. Deep hazy blue at noon melts into a
  // rich amber at golden hour, so distant terrain (and the low sky, which the
  // far fog also tints) dissolves into a real, saturated horizon band instead
  // of a flat grey-white edge. Rides `skyWarmth`, not the key's cubed ramp, so
  // golden hour still lands firmly in warm territory rather than a muddy
  // blue/amber midpoint.
  // THE PINK BAND (2026-10-27, agora-257c): a straight blue-to-amber mix in
  // linear color passes through rose (at the 18.2 h default: fog about
  // rgb 161,126,130, horizon 200,182,183), which Remy saw as a pink band over
  // the green plain. The ramps now pass through a warm haze at the midpoint, so
  // the hue goes blue -> pale gold -> amber and never through magenta. The end
  // colors (noon and true dusk) are unchanged.
  const fogColor = warmRamp(0x5f7ea8, 0xb3a07a, 0xcf7f34, skyWarmth);
  // Gradient-sky colours. The zenith deepens toward indigo as the sun drops;
  // the horizon band warms toward amber and is kept close to the fog tint so
  // the sky dome and the far terrain haze read as one continuous atmosphere.
  const skyZenith = new THREE.Color(0x2f6fc8).lerp(new THREE.Color(0x1e2d58), skyWarmth);
  const skyHorizon = warmRamp(0x9fc4e8, 0xe6d6b0, 0xeca457, skyWarmth);

  // Night overlay (night-sky port): everything cools toward moonlit navy as
  // `nightStrength` rises. At nightStrength = 0 every value here is exactly
  // the previous daylight result, so daytime pixels are untouched.
  if (nightStrength > 0) {
    sunColor.lerp(new THREE.Color(0x8fa8d0), nightStrength); // moonlit key
    fogColor.lerp(new THREE.Color(0x0a1122), nightStrength);
    skyZenith.lerp(new THREE.Color(0x050a18), nightStrength);
    skyHorizon.lerp(new THREE.Color(0x0c1424), nightStrength);
  }
  const hemiSky = new THREE.Color(0x89b0f0).lerp(
    new THREE.Color(0x101a30),
    nightStrength * 0.85,
  );
  const hemiGround = new THREE.Color(0x6b5a3e).lerp(
    new THREE.Color(0x0b0e14),
    nightStrength * 0.85,
  );

  return {
    direction,
    sunColor: sunColor.getHex(),
    // Stronger directional key so the scene has punch and contrast. At night
    // this fades to a moonlight floor — never zero, but note the floor looks
    // much smaller than it is: the night key direction is floored to y=0.12
    // (near-grazing), so flat ground only receives intensity × 0.12. The
    // first port shipped 0.22 here and rendered the world pitch-black
    // (measured terrain mean luminance 0.6/255 under ACES). 0.9 × grazing
    // ≈ 0.11 effective — silhouettes and ridge lines read without washing
    // out the stars overhead.
    sunIntensity: THREE.MathUtils.lerp(
      1.85 + 0.5 * Math.max(0, s),
      1.5,
      nightStrength,
    ),
    // Deeper sky-blue fill (was a pale 0xbcd6ff that flattened everything).
    hemiSkyColor: hemiSky.getHex(),
    hemiGroundColor: hemiGround.getHex(),
    // Lower ambient fill = more contrast between sunlit and shaded faces, so
    // buildings and terrain gain depth instead of hazing to a uniform flat.
    // Night floor 6.0 looks extreme next to the ~0.6 daylight value but is
    // calibrated against RENDERED pixels, not raw numbers: hex colours pass
    // through sRGB→linear conversion before multiplying, so the deep-navy
    // night hemisphere colour contributes only ~0.01 linear per unit
    // intensity. Measured ladder: floors (0.22 key / 0.06 hemi) rendered a
    // pitch-black world (terrain mean 0.6/255); (0.9 / 1.0) reached just
    // 2.3/255; (1.5 / 6.0) is the first step where ground, paths, and
    // building faces read as moonlit while staying far below daylight.
    hemiIntensity: THREE.MathUtils.lerp(
      0.38 + 0.22 * Math.max(0, s),
      6.0,
      nightStrength,
    ),
    fogColor: fogColor.getHex(),
    skyZenith: skyZenith.getHex(),
    skyHorizon: skyHorizon.getHex(),
  };
}

/**
 * Default time-of-day: late-afternoon golden hour. A lower sun gives a warmer
 * key colour, long dramatic shadows, and a richly-scattered (non-washed) sky —
 * the whole reason for shifting off the old flat late-morning default. The
 * `sunFromTime` time-of-day model stays intact and plumbed for the game clock;
 * only this tuning default changed.
 */
export const DEFAULT_TIME_OF_DAY_H = 18.2;

/** Half-extent (m) of the NEAR follow shadow frustum — walking-scale neighbourhood. */
const SHADOW_HALF_M = 140;
const SHADOW_MAP_SIZE = 1024;
/**
 * Coarse SECOND cascade: a much larger frustum on a lower-res map so shadows
 * stay legible out to town-overview distance instead of ending at ~220 m. One
 * extra shadow-casting light (three.js has no native multi-cascade per light);
 * the sun's key intensity is SPLIT between the two so total scene brightness is
 * unchanged and both cast. Far map is deliberately low-res — it only needs to
 * read as "there are shadows over there," not crisp edges.
 */
const FAR_SHADOW_HALF_M = 850;
const FAR_SHADOW_MAP_SIZE = 1024;
/** Fraction of the sun key carried by the far cascade light. */
const FAR_SHADOW_INTENSITY_SHARE = 0.35;
/**
 * The far cascade is useful only after the camera rises into a true town
 * overview. At walking and opening-diorama heights the near 440-metre-wide
 * shadow map already covers the visible play space; replaying every caster into
 * a second 1.7-kilometre map cost roughly one third of the delivered frames.
 */
export const FAR_SHADOW_ENABLE_HEIGHT_M = 90;
/**
 * A layer that only the sun's shadow cameras render (INTERIOR DAYLIGHT,
 * 2026-11-02). A roof hidden while the camera is inside its building moves
 * here: the camera and raycasts skip it, but it still shades the rooms.
 */
export const SHADOW_ONLY_LAYER = 5;
/** Sun distance from the frustum center along the sun direction. */
const SUN_DIST_M = 900;

/** Pure threshold used by the live light and its regression test. */
export function shouldUseFarShadow(cameraY: number, referenceSurfaceY: number): boolean {
  return cameraY - referenceSurfaceY >= FAR_SHADOW_ENABLE_HEIGHT_M;
}

/**
 * Custom gradient sky dome. Replaces drei's Preetham `Sky`, whose high-radiance
 * output blew out to a flat white band under the scene's ACES tone mapping (the
 * town camera tilts down, so the whole visible band was the bright near-horizon
 * zone). This dome writes its colours DIRECTLY (`toneMapped = false`), so the
 * authored zenith→horizon ramp and warm sun glow display exactly and can never
 * clip to white. A back-side sphere that follows the camera keeps the horizon
 * at eye level; depthWrite off + a huge radius keep it behind all geometry.
 */
const SKY_DOME_RADIUS = 8000;
const GradientSky: React.FC<{
  zenith: number;
  horizon: number;
  sunColor: number;
  sunDir: [number, number, number];
}> = ({ zenith, horizon, sunColor, sunDir }) => {
  const meshRef = useRef<THREE.Mesh>(null);
  // ADR 0009 step 3: under WebGPU a ShaderMaterial draws nothing, so the dome
  // is the TSL twin. The WebGL ShaderMaterial below is untouched otherwise.
  const skyNodes = useMemo<GradientSkyNodes | null>(
    () => (WEBGPU_WORLD ? makeGradientSkyNodeMaterial() : null),
    [],
  );
  const material = useMemo<THREE.Material>(() => {
    if (skyNodes) return skyNodes.material;
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uSunColor: { value: new THREE.Color() },
        uSunDir: { value: new THREE.Vector3() },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uSunColor;
        uniform vec3 uSunDir;
        void main() {
          vec3 dir = normalize(vDir);
          // Altitude 0 at horizon, 1 overhead; soft curve keeps the warm band
          // hugging the skyline and the blue filling the upper dome.
          float h = clamp(dir.y, 0.0, 1.0);
          float t = pow(h, 0.42);
          vec3 col = mix(uHorizon, uZenith, t);
          // A gentle warm glow where the sun sits, fading fast so it reads as a
          // sun rather than washing the whole sky.
          float sd = max(dot(dir, normalize(uSunDir)), 0.0);
          col += uSunColor * (pow(sd, 180.0) * 0.9 + pow(sd, 6.0) * 0.10);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    mat.toneMapped = false;
    return mat;
  }, [skyNodes]);

  // Push the latest colours into the shader uniforms (both paths take the
  // same four values).
  useEffect(() => {
    if (skyNodes) {
      skyNodes.zenith.value.setHex(zenith);
      skyNodes.horizon.value.setHex(horizon);
      skyNodes.sunColor.value.setHex(sunColor);
      skyNodes.sunDir.value.set(sunDir[0], sunDir[1], sunDir[2]);
      return;
    }
    const uniforms = (material as THREE.ShaderMaterial).uniforms;
    (uniforms.uZenith.value as THREE.Color).setHex(zenith);
    (uniforms.uHorizon.value as THREE.Color).setHex(horizon);
    (uniforms.uSunColor.value as THREE.Color).setHex(sunColor);
    (uniforms.uSunDir.value as THREE.Vector3).set(sunDir[0], sunDir[1], sunDir[2]);
  }, [material, skyNodes, zenith, horizon, sunColor, sunDir]);

  // Follow the camera so the horizon stays at eye level as the player moves.
  useFrame(({ camera }) => {
    const _t0 = beginWorld3DWork();
    try {
      meshRef.current?.position.copy(camera.position);
    } finally {
      endWorld3DWork('gameplay: lighting', _t0);
    }
  });

  useEffect(() => () => material.dispose(), [material]);

  return (
    // Identify the actual sky for reflections; actor outlines also use BackSide.
    <mesh name={RIVER_MIRROR_SKY_NAME} ref={meshRef} material={material} frustumCulled={false} renderOrder={-1}>
      <sphereGeometry args={[SKY_DOME_RADIUS, 32, 16]} />
    </mesh>
  );
};

const World3DLighting: React.FC<{
  viewProfile: 'continent' | 'ground';
  timeOfDayHours?: number;
  /**
   * Canopy atmosphere (forests Task 11): already-damped modulation values from
   * the scene — hemisphere intensity × lightMul, ground-profile fog pulled to
   * fogNear/fogFar. Null (the default) renders the exact pre-canopy values.
   */
  interior?: CanopyInterior | null;
  /** Spawn-ground elevation used to distinguish walking height from overview. */
  shadowReferenceY?: number;
}> = ({
  viewProfile,
  timeOfDayHours = DEFAULT_TIME_OF_DAY_H,
  interior = null,
  shadowReferenceY = 0,
}) => {
  const sun = useMemo(() => sunFromTime(timeOfDayHours), [timeOfDayHours]);
  // The world water reflects this sky (gpu/waterSurfaceNode.ts reads it).
  useEffect(() => setWaterSkyColors(sun.skyZenith, sun.skyHorizon), [sun.skyZenith, sun.skyHorizon]);
  const lightRef = useRef<THREE.DirectionalLight>(null);
  const farLightRef = useRef<THREE.DirectionalLight>(null);
  const castShadows = viewProfile === 'ground';
  const shadowFrameCounter = useRef(0);
  const lastShadowSunDir = useRef<readonly [number, number, number] | null>(null);
  const lastShadowCamPos = useRef<{ x: number; z: number } | null>(null);

  // R3F pierced `shadow-camera-*` props set the ortho bounds but do NOT call
  // updateProjectionMatrix(), so without this the shadow frustum silently stays
  // at the three.js default ±5 m — shadows exist in a 10 m patch and look absent.
  useEffect(() => {
    // `.shadow` is absent on the mocked light in the jsdom test environment.
    const primaryShadow = lightRef.current?.shadow;
    primaryShadow?.camera?.updateProjectionMatrix();
    farLightRef.current?.shadow?.camera?.updateProjectionMatrix();
    // Both sun shadow cameras also draw the shadow-only layer (hidden roofs).
    primaryShadow?.camera?.layers.enable(SHADOW_ONLY_LAYER);
    farLightRef.current?.shadow?.camera?.layers.enable(SHADOW_ONLY_LAYER);

    // On WebGPU, render the primary 1024x1024 directional shadow map on an
    // adaptive cadence (controlled inside useFrame) to cut shadow-pass cost
    // while keeping shadows anchored against their last texel-snapped pose.
    if (WEBGPU_WORLD && castShadows && primaryShadow) {
      primaryShadow.autoUpdate = false;
      primaryShadow.needsUpdate = true;
      shadowFrameCounter.current = 0;
      lastShadowSunDir.current = null;
      lastShadowCamPos.current = null;
    }
    return () => {
      if (primaryShadow) primaryShadow.autoUpdate = true;
    };
  }, [castShadows]);

  // Follow the camera with the shadow frustum, snapped to shadow-map texels so
  // shadow edges don't crawl/shimmer as the camera pans (standard CSM trick,
  // single cascade). Without this a static frustum either misses the player or
  // has to span the whole streamed window at mush resolution.
  useFrame(({ camera }) => {
    const _lightT0 = beginWorld3DWork();
    try {
    if (!castShadows) return;
    const useFarShadow = shouldUseFarShadow(camera.position.y, shadowReferenceY);

    // Keep the wide light as an unshadowed share of the sun at walking height,
    // preserving total brightness while skipping its expensive second caster
    // pass. The Town Cell aerial camera crosses the threshold and restores the
    // far map automatically.
    // ADR 0009 (2026-10-26): on WebGPU this toggle is left alone. three r172
    // cannot add a shadow map to a light that is already drawing: the first
    // frame after `castShadow` flips logs `Bindings._update: binding should be
    // available: NodeSampledTexture ... DepthTexture` and `Destroyed texture
    // used in a submit`, and the renderer stops producing new frames (seen
    // every time the probe camera rose past 90 m). The far cascade therefore
    // stays off under `?gpu=1` until step 5 rebuilds the shadow setup; recorded
    // as a gap in docs/architecture/domains/world3d-river-water.md.
    if (!WEBGPU_WORLD && farLightRef.current && farLightRef.current.castShadow !== useFarShadow) {
      farLightRef.current.castShadow = useFarShadow;
      farLightRef.current.shadow.needsUpdate = useFarShadow;
    }
    // INTERIOR DAYLIGHT (2026-11-02): the sun is split between the two lights
    // only while BOTH cast shadows. When the far light casts none (walking
    // height, and always under WebGPU), its 35% share was sun with no shadow:
    // it lit the inside of every house through the walls and roof, and it
    // lit every outdoor shadow at 35% sun. The near light now carries the
    // whole sun then. Past the near map's 220 m edge three treats a point as
    // lit, so the far view keeps its full brightness; inside the near map a
    // shadow now holds only sky light, as it already did in aerial view.
    const farCasting = farLightRef.current?.castShadow === true;
    if (lightRef.current) lightRef.current.intensity = sun.sunIntensity * (farCasting ? 1 - FAR_SHADOW_INTENSITY_SHARE : 1);
    if (farLightRef.current) farLightRef.current.intensity = farCasting ? sun.sunIntensity * FAR_SHADOW_INTENSITY_SHARE : 0;
    const followFrustum = (
      light: THREE.DirectionalLight | null,
      halfM: number,
      mapSize: number,
    ) => {
      if (!light) return;
      const texel = (halfM * 2) / mapSize;
      const tx = Math.round(camera.position.x / texel) * texel;
      const tz = Math.round(camera.position.z / texel) * texel;
      // Center the frustum under the camera at terrain-ish height; generous
      // near/far absorb the vertical-exaggeration height range.
      light.target.position.set(tx, 0, tz);
      light.target.updateMatrixWorld();
      light.position.set(
        tx + sun.direction[0] * SUN_DIST_M,
        sun.direction[1] * SUN_DIST_M,
        tz + sun.direction[2] * SUN_DIST_M,
      );
    };
    if (WEBGPU_WORLD) {
      shadowFrameCounter.current += 1;
      const frame = shadowFrameCounter.current;
      const prevDir = lastShadowSunDir.current;
      const sunDirChanged =
        !prevDir ||
        Math.hypot(
          sun.direction[0] - prevDir[0],
          sun.direction[1] - prevDir[1],
          sun.direction[2] - prevDir[2],
        ) > 1e-4;
      const prevCam = lastShadowCamPos.current;
      const camDelta = prevCam
        ? Math.hypot(camera.position.x - prevCam.x, camera.position.z - prevCam.z)
        : Infinity;
      // Update shadows right away on sun tilt or fast camera pans (>4.0 m),
      // every 10th frame while walking, and every 48th frame while idle so
      // shadow passes stay off the critical 60 FPS path.
      const shouldRefreshShadow =
        frame <= 3 ||
        sunDirChanged ||
        camDelta >= 4.0 ||
        (camDelta >= 0.05 && frame % 10 === 0) ||
        frame % 48 === 0;
      if (shouldRefreshShadow) {
        followFrustum(lightRef.current, SHADOW_HALF_M, SHADOW_MAP_SIZE);
        lastShadowSunDir.current = [sun.direction[0], sun.direction[1], sun.direction[2]];
        lastShadowCamPos.current = { x: camera.position.x, z: camera.position.z };
        if (lightRef.current?.shadow) {
          lightRef.current.shadow.needsUpdate = true;
        }
      }
    } else {
      followFrustum(lightRef.current, SHADOW_HALF_M, SHADOW_MAP_SIZE);
    }
    if (useFarShadow) {
      followFrustum(farLightRef.current, FAR_SHADOW_HALF_M, FAR_SHADOW_MAP_SIZE);
    }
    } finally {
      endWorld3DWork('gameplay: lighting', _lightT0);
    }
  });

  return (
    <>
      {/* Gradient sky dome — direct-colour (non-tone-mapped) zenith→horizon
          ramp + a soft warm sun glow, aligned to the directional key. Replaces
          drei's Preetham Sky, which blew out to a flat white band under this
          scene's ACES tone mapping. */}
      <GradientSky
        zenith={sun.skyZenith}
        horizon={sun.skyHorizon}
        sunColor={sun.sunColor}
        sunDir={sun.direction}
      />
      {/* Cool sky / warm ground-bounce hemisphere fill. Canopy shade dims it
          via `interior.lightMul`. Fiber replaces objects when constructor args
          change. Keep daylight on live props so the WebGPU light ID survives. */}
      <hemisphereLight
        color={sun.hemiSkyColor}
        groundColor={sun.hemiGroundColor}
        intensity={sun.hemiIntensity * (interior?.lightMul ?? 1)}
      />
      {/* Warm sun key — NEAR cascade. Carries the majority of the key so the
          walking-scale neighbourhood gets crisp, high-res shadows. */}
      <directionalLight
        ref={lightRef}
        position={[sun.direction[0] * SUN_DIST_M, sun.direction[1] * SUN_DIST_M, sun.direction[2] * SUN_DIST_M]}
        intensity={sun.sunIntensity * (1 - FAR_SHADOW_INTENSITY_SHARE)}
        color={sun.sunColor}
        castShadow={castShadows}
        shadow-mapSize-width={SHADOW_MAP_SIZE}
        shadow-mapSize-height={SHADOW_MAP_SIZE}
        shadow-camera-near={10}
        shadow-camera-far={SUN_DIST_M + SHADOW_HALF_M * 4}
        shadow-camera-left={-SHADOW_HALF_M}
        shadow-camera-right={SHADOW_HALF_M}
        shadow-camera-top={SHADOW_HALF_M}
        shadow-camera-bottom={-SHADOW_HALF_M}
        shadow-bias={-0.0004}
        // normalBias is a distance in METERS, and it was 0.6 — which is not a
        // bias, it is an eraser. It slides the shadow lookup along the surface
        // normal, so on flat ground under a sun 24° up (the default hour) it
        // displaces the sample by 0.6/tan(24°) = 1.3 m laterally. Canopy lobes
        // and the gaps between them are ~1 m across, so every scrap of tree
        // silhouette was eroded away and shadows landed as featureless blobs
        // detached from their trunks (see .agent/scratch/sunfix/before-shadow-
        // zoom.png: clearly lobed canopy, perfectly smooth shadow). At 0.08 the
        // erosion is ~0.18 m, under the 0.215 m shadow texel, so the map's own
        // resolution is once again the limit on shadow detail rather than the
        // bias. Kept non-zero because slope-scaled bias is still what keeps
        // acne off the terrain's shallow-angle faces at this low sun.
        shadow-normalBias={0.08}
      />
      {/* Coarse FAR cascade — same sun direction, much larger frustum on a
          low-res map. Carries the remaining key share and casts the distant
          shadows that the near cascade's ~220 m frustum drops, so wide town
          overviews are no longer shadowless past the neighbourhood. Larger
          biases absorb the coarse texel size (a far texel spans several meters).
          Ground profile only. */}
      {castShadows && (
        <directionalLight
          ref={farLightRef}
          position={[sun.direction[0] * SUN_DIST_M, sun.direction[1] * SUN_DIST_M, sun.direction[2] * SUN_DIST_M]}
          intensity={sun.sunIntensity * FAR_SHADOW_INTENSITY_SHARE}
          color={sun.sunColor}
          // The frame loop enables this only for a true aerial overview. The
          // near cascade is sufficient at the opening/walking camera height.
          castShadow={false}
          shadow-mapSize-width={FAR_SHADOW_MAP_SIZE}
          shadow-mapSize-height={FAR_SHADOW_MAP_SIZE}
          shadow-camera-near={10}
          shadow-camera-far={SUN_DIST_M + FAR_SHADOW_HALF_M * 4}
          shadow-camera-left={-FAR_SHADOW_HALF_M}
          shadow-camera-right={FAR_SHADOW_HALF_M}
          shadow-camera-top={FAR_SHADOW_HALF_M}
          shadow-camera-bottom={-FAR_SHADOW_HALF_M}
          shadow-bias={-0.0006}
          shadow-normalBias={1.5}
        />
      )}
      {/* Distance fog tinted to the sky horizon. Ground profile pulls it in to
          meet the artifact-edge haze; continent keeps the km-scale falloff.
          Near distances stay generous so the midground never grays out. Under
          canopy (forests Task 11) the damped interior override pulls the
          ground fog in further so the woods close around the player.
          Fog requires an initial color. Keep it constant so even a one-shade
          change reuses the scene's fog node and its cached material shaders. */}
      <fog
        attach="fog"
        args={[0xffffff]}
        color={sun.fogColor}
        near={viewProfile === 'ground' ? interior?.fogNear ?? GROUND_FOG_NEAR : 1100}
        far={viewProfile === 'ground' ? interior?.fogFar ?? GROUND_FOG_FAR : 5200}
      />
    </>
  );
};

export default World3DLighting;
