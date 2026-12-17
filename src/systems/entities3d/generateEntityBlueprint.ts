/**
 * @file generateEntityBlueprint.ts — recipe → fully resolved EntityBlueprint.
 *
 * Pure data, deterministic. Randomness comes only from seedPath streams, one
 * per concern, so adding draws to one concern never perturbs another:
 *   frame    — height/bulk jitter inside the species or size band
 *   palette  — skin and eye tone picks
 *   anatomy  — per-individual creature proportion jitter, identity picks,
 *              and garnish part variants (horns/ears); humanoids never draw
 * Gear and features are data joins (race profile + class kit), not draws.
 *
 * Race appearance customizer (2026-11-05): a humanoid recipe may carry an
 * EntityAppearance. The draws above still happen in the same order (so an
 * unset field keeps today's seeded value), then each chosen field replaces
 * its draw: height and build land inside the species band, the three colors
 * replace the palette picks, and the part list takes the chosen hair, beard
 * and horn builds (appearance.ts). NPCs carry no appearance and are unchanged.
 */
import { ALL_RACES_DATA } from '../../data/races';
import { CLASSES_DATA } from '../../data/classes';
import { makeSeedPath, rngFromPath, streamPath, fnv1a } from '../worldforge/seedPath';
import type { SeedPath } from '../worldforge/seedPath';
import type { EntityBlueprint, EntityRecipe } from './types';
import { deriveFrame } from './types';
import { profileForRace } from './raceMap';
import { appearanceOptionsForRace, applyAppearanceParts, assertHexColor, lerpBand } from './appearance';
import { kitForClass } from './classKits';
import { profileForCreature } from './creatureProfiles';
import { bellyToneFor, CREATURE_PART_VARIANTS, PLAN_REPLACED_PARTS, planForCreature } from './creaturePlans';
import { compilePlan } from './textPlan/compilePlan';

function entityPath(seed: string): SeedPath {
  // Seed strings are user-facing; hash them into one clean path segment.
  return makeSeedPath(fnv1a(seed), `entity:${fnv1a(`salt:${seed}`)}`);
}

function uniform(rng: { next(): number }, lo: number, hi: number): number {
  return lo + rng.next() * (hi - lo);
}

function pick<T>(rng: { next(): number }, items: readonly T[]): T {
  return items[Math.floor(rng.next() * items.length) % items.length];
}

export function generateEntityBlueprint(recipe: EntityRecipe): EntityBlueprint {
  if (recipe.kind === 'planned') {
    // Text-to-creature: the stored plan is the source of truth; compiling is
    // pure. The seed only drives per-instance variation (blink/idle offsets)
    // downstream — never the shape.
    return { ...compilePlan(recipe.plan) };
  }

  const base = entityPath(recipe.seed);
  const frameRng = rngFromPath(streamPath(base, 'frame'));
  const paletteRng = rngFromPath(streamPath(base, 'palette'));

  if (recipe.kind === 'humanoid') {
    const race = ALL_RACES_DATA[recipe.raceId];
    if (!race) {
      throw new Error(`entities3d: unknown race id "${recipe.raceId}"`);
    }
    const cls = CLASSES_DATA[recipe.classId];
    if (!cls) {
      throw new Error(`entities3d: unknown class id "${recipe.classId}"`);
    }
    const profile = profileForRace(recipe.raceId);
    const kit = kitForClass(recipe.classId);
    const look = recipe.appearance;
    const options = look ? appearanceOptionsForRace(recipe.raceId) : null;
    let heightFt = uniform(frameRng, profile.heightRangeFt[0], profile.heightRangeFt[1]);
    let bulk = uniform(frameRng, profile.bulkRange[0], profile.bulkRange[1]);
    if (look?.height !== undefined) heightFt = lerpBand(profile.heightRangeFt, look.height);
    if (look?.build !== undefined) bulk = lerpBand(profile.bulkRange, look.build);
    let headScale = profile.headScale;
    if (recipe.ageBand === 'child') {
      heightFt *= 0.62;
      bulk *= 0.9;
      headScale *= 1.3;
    } else if (recipe.ageBand === 'elder') {
      heightFt *= 0.96;
    }
    // round 9 (humanoid-anatomy): race frame character — parametric
    // multipliers on top of the shared derivation (speciesProfiles.frameMods).
    const frame = deriveFrame(profile.gait, heightFt, bulk, headScale);
    if (profile.frameMods) {
      frame.shoulderWidthFt *= profile.frameMods.shoulder ?? 1;
      frame.limbLengthFt *= profile.frameMods.limb ?? 1;
      frame.armLengthFt *= profile.frameMods.arm ?? 1;
    }
    // round 18 (humanoid-anatomy): per-species idle posture (orc hunch)
    if (profile.hunch) frame.hunch = profile.hunch;
    // the palette draws run first and in their old order, so a look with
    // one color set still leaves the other seeded colors as they were
    const seededSkin = pick(paletteRng, profile.skinTones);
    const seededEye = pick(paletteRng, profile.eyeTones);
    const seededHair = profile.hairTones ? pick(paletteRng, profile.hairTones) : undefined;
    const skinHex = look?.skinHex !== undefined ? assertHexColor(look.skinHex, 'skinHex') : seededSkin;
    const eyeHex = look?.eyeHex !== undefined ? assertHexColor(look.eyeHex, 'eyeHex') : seededEye;
    const hairHex = look?.hairHex !== undefined && options && options.hairTones.length > 0 ? assertHexColor(look.hairHex, 'hairHex') : seededHair;
    const features = options ? applyAppearanceParts(profile.features, look, options, hairHex) : profile.features;
    const hasNonEmptyLook = Boolean(look && Object.keys(look).length > 0);
    return {
      gait: profile.gait,
      frame,
      palette: {
        skinHex,
        eyeHex,
        accentHex: kit.accentHex,
        secondaryHex: kit.secondaryHex,
        hairHex,
        leatherHex: kit.leatherHex,
        metalHex: kit.metalHex,
      },
      parts: [...features, ...(recipe.gearOverride ?? kit.gear)],
      label: `${race.name} ${cls.name}`,
      characterMeta: {
        raceId: recipe.raceId,
        classId: recipe.classId,
        seed: recipe.seed,
        ...(look?.sex ? { sex: look.sex } : {}),
        ...(recipe.equippedItems ? { equippedItems: recipe.equippedItems } : {}),
        ...(hasNonEmptyLook ? { appearance: look } : {}),
        ...(recipe.isCommoner ? { isCommoner: true } : {}),
      },
    };
  }

  const resolved = profileForCreature(recipe.creatureType, recipe.size, recipe.cues ?? []);
  const heightFt = resolved.frame.heightFt * uniform(frameRng, 0.92, 1.08);
  const bulk = resolved.frame.bulk * uniform(frameRng, 0.9, 1.1);
  // Creature-quality pass: types with a plan template compile through the
  // universal body language (swept bodies, sculpted heads, real tails). Types
  // without one (Ooze, frog/bird cues) keep their legacy segment gaits. The
  // anatomy stream gives each individual its own proportions and identity
  // picks (two same-size dragons from different seeds are not clones).
  const anatomyRng = rngFromPath(streamPath(base, 'anatomy'));
  const template = planForCreature(recipe.creatureType, recipe.size, recipe.cues ?? [], heightFt, bulk, anatomyRng);
  if (template) {
    const skinHex = pick(paletteRng, resolved.skinTones);
    const compiled = compilePlan({
      ...template,
      palette: {
        bodyHex: skinHex,
        accentHex: resolved.palette.accentHex,
        bellyHex: bellyToneFor(skinHex),
        eyeHex: resolved.palette.eyeHex,
      },
    });
    return {
      ...compiled,
      parts: resolved.parts
        .filter((p) => !PLAN_REPLACED_PARTS.has(p.partId))
        .map((p) => {
          const variants = CREATURE_PART_VARIANTS[p.partId];
          return variants ? { ...p, partId: pick(anatomyRng, variants) } : p;
        }),
      label: `${recipe.size} ${recipe.creatureType}`,
    };
  }
  return {
    gait: resolved.gait,
    frame: deriveFrame(resolved.gait, heightFt, bulk, resolved.frame.headScale),
    palette: {
      ...resolved.palette,
      skinHex: pick(paletteRng, resolved.skinTones),
    },
    parts: resolved.parts,
    label: `${recipe.size} ${recipe.creatureType}`,
  };
}
