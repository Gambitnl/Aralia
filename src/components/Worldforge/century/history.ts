/** Shared founding recipe from Living World. Only the century run opts into shop and building histories. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 02:25:35
 * Dependents: components/Worldforge/LivingWorldPreview.tsx, components/Worldforge/century/VillageCentury.tsx
 * Imports: 12 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { SeededRandom } from '../../../utils/random/seededRandom';
import { makeSeedPath, seedFromPath } from '../../../systems/worldforge/seedPath';
import { buildDemoTownPlan } from '../../../systems/worldforge/town/demoTownPlan';
import { generateTownRoster } from '../../../systems/worldforge/roster/generateTownRoster';
import { assignFamilies } from '../../../systems/worldforge/roster/family';
import { assignKeyNpcs } from '../../../systems/worldforge/townsim/keyNpcs';
import { initTownSimState } from '../../../systems/worldforge/townsim/townSim';
import { advanceTown } from '../../../systems/worldforge/townsim/townSimRegistry';
import { DAYS_PER_YEAR } from '../../../systems/worldforge/townsim/constants';
import { seedShopsFromRoster } from '../../../systems/worldforge/townsim/shopLife';
import { buildingEvolutionForTown } from '../../../systems/worldforge/townsim/townSimRegistration';
import type { TownSimState } from '../../../systems/worldforge/townsim/types';

const GIVEN = ['Ada', 'Bryn', 'Cael', 'Dara', 'Edda', 'Finn', 'Gwen', 'Hale', 'Isa', 'Joss', 'Kael', 'Lira', 'Maro', 'Nessa', 'Orin', 'Pell', 'Rhys', 'Sable', 'Tam', 'Vesna'];
const SUR = ['Ash', 'Brook', 'Crane', 'Dale', 'Frost', 'Gale', 'Holt', 'Lark', 'Mire', 'Quill', 'Reed', 'Stone', 'Thorn', 'Vale', 'Wren'];

function pickName(rng: { next(): number }): string {
  return `${GIVEN[Math.floor(rng.next() * GIVEN.length)]} ${SUR[Math.floor(rng.next() * SUR.length)]}`;
}

export function foundDemo(seed: number, population: number) {
  const demo = buildDemoTownPlan(seed, { burgId: 1, population });
  const roster = generateTownRoster(demo.plan, makeSeedPath(seed, 'burg:1', 's:roster'), {
    nameFor: pickName,
  });
  const families = assignFamilies(roster.occupants, makeSeedPath(seed, 'burg:1', 's:family'));
  const keyRng = new SeededRandom(seedFromPath(makeSeedPath(seed, 'burg:1', 's:keynpc')));
  const keyRoles = assignKeyNpcs(demo.plan, roster, { rng: keyRng });
  return { demo, roster, families, keyRoles };
}

export const villageSeed = 7777;

export function foundVillage() {
  // 2000 scales the preview's layout. Only the named roster can age or be counted.
  const { demo, roster, families, keyRoles } = foundDemo(villageSeed, 2000);
  const evolution = buildingEvolutionForTown(demo.plan, makeSeedPath(villageSeed, 'burg:1'),
    { climate: 'temperate', cultureType: 'Generic' });
  const state = initTownSimState(1, roster, families, keyRoles, 0, evolution);
  state.shops = seedShopsFromRoster(demo.plan, roster, 0);
  return { demo, state };
}

/** Keep each year's new entries before the registry prunes them. Seeking never rolls new dice. */
export function* yearsOfVillage(initial: TownSimState) {
  let state = initial;
  let marriages = 0;
  for (let year = 0; year <= 100; year++) {
    const firstId = state.chronicle.nextEventId;
    state = advanceTown(state, villageSeed, year * DAYS_PER_YEAR);
    const events = state.chronicle.events.filter(e => e.id >= firstId);
    marriages += events.filter(e => e.kind === 'marriage').length;
    const living = Object.values(state.villagers).filter(v => v.diedDay === undefined);
    const homes = new Set(living.map(v => v.homePlotId));
    yield { year, state, events, living, homes, marriages };
  }
}

export type Census = Extract<ReturnType<ReturnType<typeof yearsOfVillage>['next']>['value'], object>;
