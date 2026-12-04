/**
 * Rest training uses the existing racialRestChoices save field and long-rest
 * transaction. A menu selection is a plan, never an immediate proficiency.
 * Grant receipts record only training this rest actually added, so replacing a
 * temporary choice cannot erase an existing class, background or learned skill.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 17:55:53
 * Dependents: components/ui/LongRestModal.tsx, hooks/actions/handleResourceActions.ts, state/reducers/characterReducer.ts, systems/gameplay/restTiming.ts, utils/character/characterValidation.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { PlayerCharacter, RacialRestChoiceData } from '../../types';
import { ASTRAL_ELF_DATA } from '../../data/races/astral_elf';
import { SKILLS_DATA } from '../../data/skills';
import { ALL_ITEMS, WEAPONS_DATA } from '../../data/items';
import { BACKGROUNDS } from '../../data/backgrounds';

export type RestTrainingKind = 'skill' | 'tool' | 'weapon' | 'weaponOrTool' | 'season';
export interface RestChoiceDefinition {
  id: string;
  traitName: string;
  description?: string;
  options: { type: RestTrainingKind }[];
}

// These are training categories, not a second inventory catalog. Labels and
// identities still come from the existing items; packs and magic items are not
// proficiencies merely because the broad equipment import calls them tools.
const trainingToolNames = new Set([
  "Alchemist's Supplies", "Brewer's Supplies", "Calligrapher's Supplies",
  "Carpenter's Tools", "Cartographer's Tools", "Cobbler's Tools", "Cook's Utensils",
  "Glassblower's Tools", "Jeweler's Tools", "Leatherworker's Tools", "Mason's Tools",
  "Painter's Supplies", "Potter's Tools", "Smith's Tools", "Tinker's Tools",
  "Weaver's Tools", "Woodcarver's Tools", 'Disguise Kit', 'Forgery Kit',
  'Herbalism Kit', "Navigator's Tools", "Poisoner's Kit", "Thieves' Tools",
  'Dice Set', 'Dragonchess Set', 'Playing Cards', 'Three-Dragon Ante Set',
  'Bagpipes', 'Drum', 'Dulcimer', 'Flute', 'Horn', 'Lute', 'Lyre', 'Pan Flute', 'Shawm', 'Viol',
]);
export const restTrainingTools = [...new Set(Object.values(ALL_ITEMS)
  .filter(item => trainingToolNames.has(item.name)).map(item => item.name))].sort();
export const restTrainingWeapons = [...new Set(Object.values(WEAPONS_DATA)
  // The starter's rusty scimitar is an inventory variant, not another kind of training.
  .filter(item => item.id !== 'rusty_sword' && /^(Simple|Martial) /.test(item.category ?? '')).map(item => item.name))].sort();
export const restTrainingSkills = Object.values(SKILLS_DATA);
export function restChoiceOptions(type: RestTrainingKind): { value: string; label: string }[] {
  if (type === 'skill') return restTrainingSkills.map(skill => ({ value: skill.id, label: skill.name }));
  if (type === 'season') return ['Autumn', 'Winter', 'Spring', 'Summer'].map(value => ({ value, label: value }));
  if (type === 'tool') return restTrainingTools.map(value => ({ value, label: value }));
  if (type === 'weapon') return restTrainingWeapons.map(value => ({ value, label: value }));
  return [...restTrainingTools.map(value => ({ value: `tool:${value}`, label: `Tool: ${value}` })),
    ...restTrainingWeapons.map(value => ({ value: `weapon:${value}`, label: `Weapon: ${value}` }))];
}
const key = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
const skillFor = (id: string) => restTrainingSkills.find(skill => key(skill.id) === key(id) || key(skill.name) === key(id));
const labelFor = (values: string[], id: string) => values.find(value => key(value) === key(id));

/** Old saves retain their exact race object. Missing rest metadata may use the
 * authored definition for that same ancestry; no body, traits or source is replaced. */
export function racialRestChoiceDefinitions(character: PlayerCharacter): RestChoiceDefinition[] {
  return character.race.restChoices ?? (character.race.id === ASTRAL_ELF_DATA.id ? ASTRAL_ELF_DATA.restChoices : []) ?? [];
}
export function racialLongRestHours(character: PlayerCharacter): number {
  const hours = character.race.longRestHours ?? (character.race.id === ASTRAL_ELF_DATA.id ? ASTRAL_ELF_DATA.longRestHours : undefined);
  return typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? hours : 8;
}

export type PartyRestChoices = Record<string, Record<string, RacialRestChoiceData>>;

/** Validate before overnight events or costs. Other entry points cannot turn a
 * partial/forged choice into training, or charge time for an invalid plan. */
export function racialRestChoiceError(party: PlayerCharacter[], choices: PartyRestChoices = {}, denied: string[] = []): string | null {
  for (const character of party) {
    if (character.hp <= 0 || denied.includes(character.id ?? '')) continue;
    const definitions = racialRestChoiceDefinitions(character);
    const selected = choices[character.id ?? ''] ?? {};
    if (Object.keys(selected).some(id => !definitions.some(definition => definition.id === id))) {
      return `${character.name}: this rest training does not belong to an available racial trait.`;
    }
    for (const previous of Object.values(character.racialRestChoices ?? {})) {
      if ((previous.skillIds?.length || previous.toolIds?.length || previous.weaponIds?.length) && !previous.trainingGrants) {
        return `${character.name}: previous temporary training has no recorded grant ownership. Preserve it until its source is resolved.`;
      }
      const grants = previous.trainingGrants;
      if (grants && (['skillIds', 'toolIds', 'weaponIds'] as const).some(field =>
        !Array.isArray(grants[field]) || grants[field].some(id => typeof id !== 'string' || !(previous[field] ?? []).some(selectedId => key(selectedId) === key(id))))) {
        return `${character.name}: previous temporary training has unverifiable grant ownership. Preserve it until its source is resolved.`;
      }
    }
    for (const definition of definitions) {
      const choice = selected[definition.id];
      if (!choice) return `${character.name}: choose ${definition.traitName} training before resting.`;
      for (const option of definition.options) {
        const skills = choice.skillIds ?? [], tools = choice.toolIds ?? [], weapons = choice.weaponIds ?? [];
        const valid = option.type === 'skill' ? skills.length === 1 && !!skillFor(skills[0])
          : option.type === 'tool' ? tools.length === 1 && weapons.length === 0 && !!labelFor(restTrainingTools, tools[0])
          : option.type === 'weapon' ? weapons.length === 1 && tools.length === 0 && !!labelFor(restTrainingWeapons, weapons[0])
          : option.type === 'weaponOrTool' ? tools.length + weapons.length === 1 &&
            (tools.length === 1 ? !!labelFor(restTrainingTools, tools[0]) : !!labelFor(restTrainingWeapons, weapons[0]))
          : ['Autumn', 'Winter', 'Spring', 'Summer'].includes(choice.season ?? '');
        if (!valid) return `${character.name}: complete the ${definition.traitName} ${option.type === 'weaponOrTool' ? 'weapon or tool' : option.type} choice before resting.`;
      }
      if ((!definition.options.some(option => option.type === 'skill') && choice.skillIds?.length) ||
        (!definition.options.some(option => option.type === 'tool' || option.type === 'weaponOrTool') && choice.toolIds?.length) ||
        (!definition.options.some(option => option.type === 'weapon' || option.type === 'weaponOrTool') && choice.weaponIds?.length)) {
        return `${character.name}: this rest choice includes training the trait does not grant.`;
      }
    }
  }
  return null;
}

/** Called only for an eligible member after rest validation. The immutable
 * receipt survives serialization; its empty arrays also prove an overlap was
 * already owned. Unknown historical ownership is refused rather than guessed. */
export function completeRacialRestChoices(character: PlayerCharacter, selected: Record<string, RacialRestChoiceData> = {}): PlayerCharacter {
  let skills = [...character.skills];
  let tools = [...(character.toolProficiencies ?? [])];
  let weapons = [...(character.weaponProficiencies ?? [])];
  for (const previous of Object.values(character.racialRestChoices ?? {})) {
    const grants = previous.trainingGrants;
    if (!grants) continue;
    skills = skills.filter(skill => !grants.skillIds.some(id => key(id) === key(skill.id ?? skill.name)));
    tools = tools.filter(tool => !grants.toolIds.some(id => key(id) === key(tool)));
    weapons = weapons.filter(weapon => !grants.weaponIds.some(id => key(id) === key(weapon)));
  }
  const racialRestChoices: Record<string, RacialRestChoiceData> = {};
  for (const definition of racialRestChoiceDefinitions(character)) {
    const chosen = selected[definition.id];
    if (!chosen) continue;
    const grants = { skillIds: [] as string[], toolIds: [] as string[], weaponIds: [] as string[] };
    const skillIds = (chosen.skillIds ?? []).map(id => skillFor(id)!.id);
    const toolIds = (chosen.toolIds ?? []).map(id => labelFor(restTrainingTools, id)!);
    const weaponIds = (chosen.weaponIds ?? []).map(id => labelFor(restTrainingWeapons, id)!);
    for (const id of skillIds) {
      if (!skills.some(skill => key(skill.id ?? skill.name) === key(id))) {
        skills.push(skillFor(id)!); grants.skillIds.push(id);
      }
    }
    const backgroundTools = BACKGROUNDS[character.background ?? '']?.toolProficiencies ?? [];
    for (const id of toolIds) {
      if (![...tools, ...backgroundTools].some(tool => key(tool) === key(id))) { tools.push(id); grants.toolIds.push(id); }
    }
    const classWeapons = [...(character.class.weaponProficiencies ?? []), ...(character.classes?.flatMap(c => c.weaponProficiencies ?? []) ?? [])];
    for (const id of weaponIds) {
      if (![...weapons, ...classWeapons].some(weapon => key(weapon) === key(id))) { weapons.push(id); grants.weaponIds.push(id); }
    }
    racialRestChoices[definition.id] = { ...chosen, skillIds: chosen.skillIds ?? [], toolIds, weaponIds, trainingGrants: grants };
  }
  return { ...character, skills, toolProficiencies: tools, weaponProficiencies: weapons, racialRestChoices };
}
