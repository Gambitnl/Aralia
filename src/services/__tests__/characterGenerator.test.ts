/**
 * Validation boundary for generateCharacterFromConfig.
 *
 * GameGuideModal feeds raw LLM JSON into this factory and the recruit
 * reducer appends the result unvalidated, so supplied ability scores and
 * skillIds must obey the same rules as the wizard: legal point-buy sets
 * pass through verbatim; anything illegal safely falls back to the
 * standard array, and skills are limited to the class list/count.
 */
import { describe, expect, it } from 'vitest';
import { generateCharacterFromConfig, type CharacterGenerationConfig } from '../characterGenerator';
import type { AbilityScores } from '../../types';

const config = (over: Partial<CharacterGenerationConfig> = {}): CharacterGenerationConfig => ({
  name: 'Test Fighter',
  raceId: 'human',
  classId: 'fighter',
  ...over,
});

// Fighter priorities: Strength, Constitution, Dexterity, Wisdom, Charisma,
// Intelligence (src/data/classes/index.ts) -> standard array 15/14/13/12/10/8.
const FIGHTER_STANDARD_ARRAY: AbilityScores = {
  Strength: 15, Dexterity: 13, Constitution: 14, Intelligence: 8, Wisdom: 12, Charisma: 10,
};

describe('generateCharacterFromConfig ability-score validation', () => {
  it('uses the standard array by class priority when no scores are supplied', () => {
    const character = generateCharacterFromConfig(config());
    expect(character?.abilityScores).toEqual(FIGHTER_STANDARD_ARRAY);
  });

  it('preserves a legal point-buy score set verbatim', () => {
    // Cost: 15(9) + 14(7) + 13(5) + 12(4) + 10(2) + 8(0) = 27.
    const legal: AbilityScores = {
      Strength: 15, Dexterity: 14, Constitution: 13, Intelligence: 12, Wisdom: 10, Charisma: 8,
    };
    const character = generateCharacterFromConfig(config({ abilityScores: legal }));
    expect(character?.abilityScores).toEqual(legal);
  });

  it('falls back to the standard array for an out-of-range score', () => {
    const illegal = { ...FIGHTER_STANDARD_ARRAY, Strength: 20 };
    const character = generateCharacterFromConfig(config({ abilityScores: illegal }));
    expect(character?.abilityScores).toEqual(FIGHTER_STANDARD_ARRAY);
  });

  it('falls back when the supplied set costs more than the point-buy budget', () => {
    const overBudget: AbilityScores = {
      Strength: 15, Dexterity: 15, Constitution: 15, Intelligence: 15, Wisdom: 15, Charisma: 15,
    };
    const character = generateCharacterFromConfig(config({ abilityScores: overBudget }));
    expect(character?.abilityScores).toEqual(FIGHTER_STANDARD_ARRAY);
  });

  it('falls back for non-integer or incomplete supplied scores', () => {
    const fractional = { ...FIGHTER_STANDARD_ARRAY, Dexterity: 12.5 };
    expect(generateCharacterFromConfig(config({ abilityScores: fractional }))?.abilityScores)
      .toEqual(FIGHTER_STANDARD_ARRAY);

    const incomplete = { Strength: 15 } as unknown as AbilityScores;
    expect(generateCharacterFromConfig(config({ abilityScores: incomplete }))?.abilityScores)
      .toEqual(FIGHTER_STANDARD_ARRAY);
  });
});

describe('generateCharacterFromConfig skill validation', () => {
  const skillIdsOf = (character: ReturnType<typeof generateCharacterFromConfig>) =>
    character?.skills.map((s) => s.id);

  it('keeps supplied class skills, drops out-of-class/unknown/duplicate ids', () => {
    // Fighter grants 2 from acrobatics/animal_handling/athletics/history/
    // insight/intimidation/perception/survival. 'stealth' is a real skill but
    // not a fighter option; duplicates and unknown ids must not enter.
    const character = generateCharacterFromConfig(config({
      skillIds: ['athletics', 'stealth', 'perception', 'athletics', 'not_a_skill'],
    }));
    expect(skillIdsOf(character)).toEqual(['athletics', 'perception']);
  });

  it('caps supplied skills at the class proficiency count', () => {
    const character = generateCharacterFromConfig(config({
      skillIds: ['athletics', 'perception', 'survival', 'insight'],
    }));
    expect(skillIdsOf(character)).toEqual(['athletics', 'perception']);
  });

  it('tops up valid supplied skills to the class count from class defaults', () => {
    const character = generateCharacterFromConfig(config({ skillIds: ['survival'] }));
    expect(skillIdsOf(character)).toEqual(['survival', 'acrobatics']);
  });

  it('falls back to class defaults when every supplied skill is invalid', () => {
    const character = generateCharacterFromConfig(config({ skillIds: ['stealth', 'not_a_skill'] }));
    expect(skillIdsOf(character)).toEqual(['acrobatics', 'animal_handling']);
  });
});

describe('generateCharacterFromConfig identity validation (unchanged)', () => {
  it('returns null for an unknown race or class', () => {
    expect(generateCharacterFromConfig(config({ raceId: 'no_such_race' }))).toBeNull();
    expect(generateCharacterFromConfig(config({ classId: 'no_such_class' }))).toBeNull();
  });
});
