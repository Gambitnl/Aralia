import { describe, expect, it } from 'vitest';
import { createMockGameState, createMockPlayerCharacter } from '../../../utils/core/factories';
import { ASTRAL_ELF_DATA } from '../../../data/races/astral_elf';
import { SKILLS_DATA } from '../../../data/skills';
import { completeRacialRestChoices, racialRestChoiceError, racialRestChoiceDefinitions, restChoiceOptions } from '../racialRestChoices';
import { getLongRestDurationSeconds } from '../restTiming';
import { validateCharacterChoices } from '../../../utils/character/characterValidation';

import { characterReducer } from '../../../state/reducers/characterReducer';

const elf = () => createMockPlayerCharacter({ id: 'olma', race: ASTRAL_ELF_DATA, skills: [SKILLS_DATA.athletics], background: 'sailor', toolProficiencies: ["Thieves' Tools"], weaponProficiencies: ['Longsword'] });
const plan = (skill = 'survival', tool = "Cartographer's Tools") => ({ astral_trance: { skillIds: [skill], toolIds: [tool] } });

describe('rest-owned Astral Trance preparation', () => {
  it('resolves only missing metadata for an old saved race and never treats training as a missing permanent pick', () => {
    const character = elf();
    const { restChoices: _choices, longRestHours: _hours, ...savedRace } = character.race;
    character.race = savedRace;
    const before = structuredClone(character);
    expect(racialRestChoiceDefinitions(character)[0].id).toBe('astral_trance');
    expect(getLongRestDurationSeconds([character])).toBe(4 * 3600);
    expect(validateCharacterChoices(character).some(choice => choice.label === 'Astral Trance')).toBe(false);
    expect(character).toEqual(before);
    expect(character.skills.some(skill => skill.id === 'survival')).toBe(false);
  });

  it('requires a complete authorized skill and exactly one real weapon or tool before commitment', () => {
    const character = elf();
    expect(racialRestChoiceError([character], {})).toContain('choose Astral Trance');
    expect(racialRestChoiceError([character], { olma: { astral_trance: { skillIds: ['survival'] } } })).toContain('weapon or tool');
    expect(racialRestChoiceError([character], { olma: { astral_trance: { ...plan().astral_trance, weaponIds: ['Longbow'] } } })).not.toBeNull();
    expect(racialRestChoiceError([character], { olma: plan('not-a-skill') })).not.toBeNull();
    expect(racialRestChoiceError([character], { olma: plan('survival', 'Backpack') })).not.toBeNull();
    expect(racialRestChoiceError([character], { olma: plan() })).toBeNull();
    expect(racialRestChoiceError([character], { olma: { astral_trance: { skillIds: ['survival'], weaponIds: ['Longbow'] } } })).toBeNull();
    expect(racialRestChoiceError([character], { olma: { free_training: { skillIds: ['survival'] } } })).not.toBeNull();
    expect(restChoiceOptions('weaponOrTool').some(option => option.value === "tool:Navigator's Tools")).toBe(true);
    expect(restChoiceOptions('weaponOrTool').some(option => option.value === 'weapon:Longbow')).toBe(true);
    expect(restChoiceOptions('weaponOrTool').some(option => option.value === 'weapon:Rusty Sword')).toBe(false);
  });

  it('replaces only grants owned by the previous rest, including after serialization', () => {
    const character = elf(), before = structuredClone(character);
    const first = completeRacialRestChoices(character, plan());
    expect(first.skills.map(skill => skill.id)).toEqual(['athletics', 'survival']);
    expect(first.racialRestChoices?.astral_trance.trainingGrants?.skillIds).toEqual(['survival']);
    expect(first.toolProficiencies).toContain("Cartographer's Tools");
    expect(character).toEqual(before);
    const loaded = JSON.parse(JSON.stringify(first));
    const second = completeRacialRestChoices(loaded, plan('athletics', "Thieves' Tools"));
    expect(second.skills.map(skill => skill.id)).toEqual(['athletics']);
    expect(second.toolProficiencies).toEqual(["Thieves' Tools"]);
    expect(second.racialRestChoices?.astral_trance.trainingGrants).toEqual({ skillIds: [], toolIds: [], weaponIds: [] });
    const third = completeRacialRestChoices(second, { astral_trance: { skillIds: ['arcana'], weaponIds: ['Longsword'] } });
    const fourth = completeRacialRestChoices(third, plan());
    expect(fourth.skills.some(skill => skill.id === 'athletics')).toBe(true);
    expect(fourth.toolProficiencies).toContain("Thieves' Tools");
    expect(fourth.weaponProficiencies).toContain('Longsword');
    expect(fourth.skills.some(skill => skill.id === 'arcana')).toBe(false);
  });

  it('does not invent ownership for legacy training and excludes denied or incapacitated members', () => {
    const character = elf();
    character.racialRestChoices = { astral_trance: { skillIds: ['athletics'] } };
    expect(racialRestChoiceError([character], { olma: plan() })).toContain('ownership');
    expect(racialRestChoiceError([{ ...character, hp: 0 }], {})).toBeNull();
    expect(racialRestChoiceError([character], {}, ['olma'])).toBeNull();
    expect(getLongRestDurationSeconds([elf(), createMockPlayerCharacter()])).toBe(8 * 3600);
  });
});

describe('rest completion uses the same clock as actual world advancement', () => {
  it('records four-hour Astral completion and admits the next rest sixteen hours after waking', () => {
    const state = createMockGameState({party: [elf()], gameTime: new Date('0351-01-01T12:46:07.000Z')});
    const action = {type: 'LONG_REST' as const, payload: {deniedCharacterIds: [], racialRestChoices: {olma: plan()}}};
    const after = characterReducer(state, action);
    expect(after.lastLongRestAt).toBe('0351-01-01T16:46:07.000Z');
    const waking = {...state, ...after, gameTime: new Date('0351-01-01T16:46:07.000Z')};
    expect(characterReducer(waking, action)).toBe(waking);
    const tooSoon = {...waking, gameTime: new Date('0351-01-02T08:46:06.000Z')};
    expect(characterReducer(tooSoon, action)).toBe(tooSoon);
    const eligible = {...waking, gameTime: new Date('0351-01-02T08:46:07.000Z')};
    expect(characterReducer(eligible, action).lastLongRestAt).toBe('0351-01-02T12:46:07.000Z');
    expect(state.lastLongRestAt).toBeNull();
  });

  it('keeps the eight-hour completion for a mixed party with a slower ordinary member', () => {
    const state = createMockGameState({party: [elf(), createMockPlayerCharacter({id:'sailor'})],
      gameTime: new Date('0351-01-01T12:46:07.000Z')});
    expect(characterReducer(state, {type:'LONG_REST', payload: {racialRestChoices:{olma:plan()}}}).lastLongRestAt)
      .toBe('0351-01-01T20:46:07.000Z');
  });
});
