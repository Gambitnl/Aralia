/**
 * @file skinVeins.ts — ONE shared appearance recipe and material tag for the
 * visible Poisoned skin cue (owner ruling 18414, agora-0519.53).
 *
 * The cue is deliberately narrow: thin, branching purple/green/dark veins on
 * exposed skin only. It is not a replacement for the shared condition palette
 * body tint and it does not touch condition rules, chips, Prone or Frozen.
 *
 * Both render paths read these numbers:
 *   - WebGL: useFresnelRim patches skin-tagged materials with a GLSL overlay.
 *   - WebGPU: bakedToonNodeMaterial builds the TSL twin for skin-tagged toon
 *     materials and exposes a live strength uniform.
 *
 * Skin is tagged at material creation, never guessed from a colour at render
 * time, so armor and clothing materials stay untouched. The vertex gate is
 * used only by the procedural smooth biped, whose trouser/boot/tunic tones are
 * baked into the same skinned body mesh as skin vertex colours.
 */
import type { Material } from 'three';

/** Marker stamped on materials that draw exposed skin. */
export const SKIN_SURFACE_USER_DATA_KEY = 'araliaSkinSurface';
/** Optional marker: fade veins out where baked vertex colour is clothing. */
export const SKIN_VERTEX_GATE_USER_DATA_KEY = 'araliaSkinVeinVertexGate';

export interface SkinVeinAppearance {
  /** Palette key this recipe belongs to. */
  conditionKey: 'poisoned';
  /** Vein accent colours (0xRRGGBB); the shader converts through THREE.Color. */
  purple: number;
  green: number;
  dark: number;
  /** Peak mix strength (0..1). Kept subtle so skin shading survives. */
  strength: number;
  /** Object-space frequency of the coarse vein network. */
  scale: number;
  /** Half-width of each vein line in sine-field units (smaller = thinner). */
  width: number;
}

/**
 * Subtle purple/green branching veins with dark cores. Colours are intentionally
 * in the same family as the ruled Poisoned chip/tint (#56d364), with purple and
 * dark tones so the skin reads as poisoned rather than painted flat green.
 */
export const POISON_SKIN_VEINS: SkinVeinAppearance = {
  conditionKey: 'poisoned',
  purple: 0x6d3aa6,
  green: 0x3f8f5a,
  dark: 0x24152e,
  strength: 0.55,
  scale: 7.5,
  width: 0.18,
};

/** Resolve the vein recipe for the palette's dominant condition key, if any. */
export function skinVeinAppearanceFor(
  conditionKey: string | null | undefined,
): SkinVeinAppearance | null {
  if (!conditionKey) return null;
  return conditionKey.toLowerCase() === POISON_SKIN_VEINS.conditionKey
    ? POISON_SKIN_VEINS
    : null;
}

/** Tag a material as an exposed-skin surface so both render paths can find it. */
export function markSkinMaterial<T extends Material>(
  material: T,
  options: { vertexGate?: boolean } = {},
): T {
  material.userData[SKIN_SURFACE_USER_DATA_KEY] = true;
  if (options.vertexGate) {
    material.userData[SKIN_VERTEX_GATE_USER_DATA_KEY] = true;
  }
  return material;
}

/** True when a material was explicitly tagged as exposed skin. */
export function isSkinMaterial(material: Material): boolean {
  return material.userData?.[SKIN_SURFACE_USER_DATA_KEY] === true;
}

/** True when the skin material carries baked clothing zones in vertex colour. */
export function skinVeinVertexGate(material: Material): boolean {
  return isSkinMaterial(material) &&
    material.userData?.[SKIN_VERTEX_GATE_USER_DATA_KEY] === true;
}
