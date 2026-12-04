/**
 * @file appearance.ts — the race appearance customizer's data layer
 * (2026-11-05). Pure data, no three.js import: the character creator's eager
 * bundle reads this module (vite eager-3D-leak trap).
 *
 * What it answers:
 *   1. appearanceOptionsForRace(raceId): which looks a race OFFERS — the
 *      species swatches, the height and build bands, and which hair, beard
 *      and horn builds exist for it. The species profile is the one source;
 *      a hairless species offers no hair fields.
 *   2. applyAppearanceParts(...): the part-list edit the blueprint generator
 *      makes for a chosen look (hair part added, beard and horn parts
 *      swapped). generateEntityBlueprint owns the frame and palette edits.
 *   3. randomAppearance(options, rng): a complete random look inside the
 *      race's options, for the creator's Randomize button.
 *   4. small helpers the creator UI shares (height label, hex check).
 *
 * Every race id in the game resolves here (appearance.test.ts walks
 * ALL_RACES_DATA), so "pick ANY race" holds by test.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 05/11/2026, 22:57:44
 * Dependents: components/CharacterCreator/VisualsSelection.tsx, components/CharacterCreator/randomizeCreation.ts, components/DesignPreview/steps/PreviewEntityForge.tsx, systems/entities3d/generateEntityBlueprint.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { profileForRace } from './raceMap';
import type { SpeciesProfile } from './speciesProfiles';
import type { BeardStyleId, EntityAppearance, HairStyleId, HornStyleId, PartInstance } from './types';

export interface AppearanceOptions {
  raceId: string;
  skinTones: readonly string[];
  eyeTones: readonly string[];
  /** Empty for a hairless species: no hair color, hair style or beard choice. */
  hairTones: readonly string[];
  heightRangeFt: readonly [number, number];
  bulkRange: readonly [number, number];
  /** Empty when the species offers no hair. */
  hairStyles: readonly HairStyleId[];
  /** Empty when the species offers no beard. */
  beards: readonly BeardStyleId[];
  /** Empty when the species has no horns. */
  horns: readonly HornStyleId[];
}

export const HAIR_STYLES: readonly HairStyleId[] = ['bald', 'short', 'long', 'ponytail', 'topknot', 'mohawk'];
export const BEARD_STYLES: readonly BeardStyleId[] = ['none', 'short', 'full'];
export const HORN_STYLES: readonly HornStyleId[] = ['curved', 'straight', 'ram'];

/** Part id for each hair style; 'bald' adds no part. */
export const HAIR_PART_BY_STYLE: Readonly<Record<Exclude<HairStyleId, 'bald'>, string>> = {
  short: 'hairShort',
  long: 'hairLong',
  ponytail: 'hairPonytail',
  topknot: 'hairTopknot',
  mohawk: 'hairMohawk',
};
export const BEARD_PART_BY_STYLE: Readonly<Record<Exclude<BeardStyleId, 'none'>, string>> = {
  short: 'beardField',
  full: 'beardMesh',
};
export const HORN_PART_BY_STYLE: Readonly<Record<HornStyleId, string>> = {
  curved: 'hornsCurved',
  straight: 'hornsStraight',
  ram: 'hornsRam',
};

const HAIR_PART_IDS = new Set(Object.values(HAIR_PART_BY_STYLE));
const BEARD_PART_IDS = new Set(Object.values(BEARD_PART_BY_STYLE));
const HORN_PART_IDS = new Set(Object.values(HORN_PART_BY_STYLE));

export const HAIR_STYLE_LABELS: Readonly<Record<HairStyleId, string>> = {
  bald: 'Bald',
  short: 'Short',
  long: 'Long',
  ponytail: 'Ponytail',
  topknot: 'Topknot',
  mohawk: 'Mohawk',
};
export const BEARD_STYLE_LABELS: Readonly<Record<BeardStyleId, string>> = {
  none: 'Clean shaven',
  short: 'Short beard',
  full: 'Full beard',
};
export const HORN_STYLE_LABELS: Readonly<Record<HornStyleId, string>> = {
  curved: 'Curved horns',
  straight: 'Straight horns',
  ram: 'Ram horns',
};

const HEX_RE = /^#[0-9a-f]{6}$/i;

/** True for a '#rrggbb' string. */
export function isHexColor(value: unknown): value is string {
  return typeof value === 'string' && HEX_RE.test(value);
}

/** Throw on a malformed color. A saved look with bad data fails loud (no
 * silent fallback), the same rule the generator applies to unknown ids. */
export function assertHexColor(value: string, field: string): string {
  if (!isHexColor(value)) {
    throw new Error(`entities3d appearance: ${field} "${value}" is not a #rrggbb color`);
  }
  return value;
}

function hasHorns(profile: SpeciesProfile): boolean {
  return profile.features.some((f) => HORN_PART_IDS.has(f.partId));
}

/** The looks one race offers. Derived from its species profile only. */
export function appearanceOptionsForRace(raceId: string): AppearanceOptions {
  const profile = profileForRace(raceId);
  const hairTones = profile.hairTones ?? [];
  const hairy = hairTones.length > 0;
  return {
    raceId,
    skinTones: profile.skinTones,
    eyeTones: profile.eyeTones,
    hairTones,
    heightRangeFt: profile.heightRangeFt,
    bulkRange: profile.bulkRange,
    hairStyles: hairy ? HAIR_STYLES : [],
    beards: hairy ? BEARD_STYLES : [],
    horns: hasHorns(profile) ? HORN_STYLES : [],
  };
}

/** The style fields the species shows when the player has not chosen yet:
 * what the species profile renders today (no hair; the dwarf's beard; the
 * profile's own horn part). */
export function defaultStylesForRace(raceId: string): Pick<EntityAppearance, 'hairStyle' | 'beard' | 'horns'> {
  const profile = profileForRace(raceId);
  const options = appearanceOptionsForRace(raceId);
  const out: Pick<EntityAppearance, 'hairStyle' | 'beard' | 'horns'> = {};
  if (options.hairStyles.length > 0) {
    out.hairStyle = 'bald';
    const beardPart = profile.features.find((f) => BEARD_PART_IDS.has(f.partId));
    out.beard = beardPart ? (beardPart.partId === 'beardMesh' ? 'full' : 'short') : 'none';
  }
  if (options.horns.length > 0) {
    const hornPart = profile.features.find((f) => HORN_PART_IDS.has(f.partId));
    const entry = (Object.keys(HORN_PART_BY_STYLE) as HornStyleId[]).find((k) => HORN_PART_BY_STYLE[k] === hornPart?.partId);
    out.horns = entry ?? 'curved';
  }
  return out;
}

/**
 * Edit the species feature list for a chosen look. Called by
 * generateEntityBlueprint with the species features (gear is appended after).
 *   - horns: the profile's horn part swaps its id, keeping its params
 *     (feyfolk horn color);
 *   - beard: the profile's beard parts go, and the chosen part comes in
 *     with the hair color;
 *   - hair: one hair part is added with the hair color.
 * Fields the species does not offer are ignored: the options are the truth.
 */
export function applyAppearanceParts(
  features: readonly PartInstance[],
  look: EntityAppearance | undefined,
  options: AppearanceOptions,
  hairHex: string | undefined,
): PartInstance[] {
  if (!look) return [...features];
  let parts: PartInstance[] = features.map((f) => ({ ...f, ...(f.params ? { params: { ...f.params } } : {}) }));
  if (look.horns && options.horns.length > 0) {
    const partId = HORN_PART_BY_STYLE[look.horns];
    if (!partId) throw new Error(`entities3d appearance: unknown horn style "${look.horns}"`);
    parts = parts.map((p) => (HORN_PART_IDS.has(p.partId) ? { ...p, partId } : p));
  }
  if (look.beard && options.beards.length > 0) {
    if (!BEARD_STYLES.includes(look.beard)) throw new Error(`entities3d appearance: unknown beard style "${look.beard}"`);
    parts = parts.filter((p) => !BEARD_PART_IDS.has(p.partId));
    if (look.beard !== 'none') {
      parts.push({ partId: BEARD_PART_BY_STYLE[look.beard], anchor: 'jaw', ...(hairHex ? { params: { colorHex: hairHex } } : {}) });
    }
  }
  if (look.hairStyle && options.hairStyles.length > 0) {
    if (!HAIR_STYLES.includes(look.hairStyle)) throw new Error(`entities3d appearance: unknown hair style "${look.hairStyle}"`);
    parts = parts.filter((p) => !HAIR_PART_IDS.has(p.partId));
    if (look.hairStyle !== 'bald') {
      parts.push({ partId: HAIR_PART_BY_STYLE[look.hairStyle], anchor: 'head', ...(hairHex ? { params: { colorHex: hairHex } } : {}) });
    }
  }
  return parts;
}

/** Position t (0..1) inside [lo, hi]. */
export function lerpBand(band: readonly [number, number], t: number): number {
  const k = Math.max(0, Math.min(1, t));
  return band[0] + (band[1] - band[0]) * k;
}

/** Inverse of lerpBand: where a value sits inside its band (0..1). */
export function bandPosition(band: readonly [number, number], value: number): number {
  if (band[1] === band[0]) return 0;
  return Math.max(0, Math.min(1, (value - band[0]) / (band[1] - band[0])));
}

/** 5.92 ft → 5'11" (rounded to the inch). */
export function formatHeightFt(heightFt: number): string {
  const inches = Math.round(heightFt * 12);
  const ft = Math.floor(inches / 12);
  const inch = inches - ft * 12;
  return `${ft}'${inch}"`;
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length) % items.length];
}

/** A complete random look inside the race's options. Every offered field is
 * set, so the creator preview and the in-game body agree on every value. */
export function randomAppearance(options: AppearanceOptions, rng: () => number = Math.random): EntityAppearance {
  const look: EntityAppearance = {
    skinHex: pick(rng, options.skinTones),
    eyeHex: pick(rng, options.eyeTones),
    height: rng(),
    build: rng(),
  };
  if (options.hairTones.length > 0) {
    look.hairHex = pick(rng, options.hairTones);
    look.hairStyle = pick(rng, options.hairStyles);
    look.beard = pick(rng, options.beards);
  }
  if (options.horns.length > 0) {
    look.horns = pick(rng, options.horns);
  }
  return look;
}

/**
 * Read a look from a query string (Entity Forge proof links):
 * ?hair=short&beard=full&horns=ram&skin=%23c68642&eyes=%2333506e&hairhex=%23c8a060&height=0.8&build=0.3
 * Absent keys stay unset; a bad style id throws (no silent fallback).
 * Returns undefined when no key is present, so the recipe stays as before.
 */
export function appearanceFromQuery(q: URLSearchParams): EntityAppearance | undefined {
  const look: EntityAppearance = {};
  const hair = q.get('hair');
  if (hair) {
    if (!HAIR_STYLES.includes(hair as HairStyleId)) throw new Error(`appearance: unknown hair style "${hair}"`);
    look.hairStyle = hair as HairStyleId;
  }
  const beard = q.get('beard');
  if (beard) {
    if (!BEARD_STYLES.includes(beard as BeardStyleId)) throw new Error(`appearance: unknown beard style "${beard}"`);
    look.beard = beard as BeardStyleId;
  }
  const horns = q.get('horns');
  if (horns) {
    if (!HORN_STYLES.includes(horns as HornStyleId)) throw new Error(`appearance: unknown horn style "${horns}"`);
    look.horns = horns as HornStyleId;
  }
  const skin = q.get('skin');
  if (skin) look.skinHex = assertHexColor(skin, 'skin');
  const eyes = q.get('eyes');
  if (eyes) look.eyeHex = assertHexColor(eyes, 'eyes');
  const hairhex = q.get('hairhex');
  if (hairhex) look.hairHex = assertHexColor(hairhex, 'hairhex');
  const height = q.get('height');
  if (height !== null && height !== '') look.height = Number(height);
  const build = q.get('build');
  if (build !== null && build !== '') look.build = Number(build);
  return hasAppearance(look) ? look : undefined;
}

/** True when the look carries at least one chosen field. */
export function hasAppearance(look: EntityAppearance | undefined): look is EntityAppearance {
  return !!look && Object.values(look).some((v) => v !== undefined);
}
