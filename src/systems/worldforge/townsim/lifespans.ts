/**
 * @file lifespans.ts — Per-race lifespan data and the death/fertility curves.
 *
 * Net-new for the living-world sim: the existing roster/family layer only
 * snapshots an age band, it never ages anyone or models death. These curves
 * drive aging-to-death and childbearing in townSim.rollTownDay.
 *
 * Lore lifespans follow common 5e conventions (elves ~750, dwarves ~350,
 * humans ~80). Unknown races fall back to a human-like default.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 03:41:09
 * Dependents: components/World3D/physicalMerchantAccess.ts, systems/economy/businessAttendance.ts, systems/worldforge/bridge/buildingOccupancy.ts, systems/worldforge/roster/agentLife.ts, systems/worldforge/town/household.ts, systems/worldforge/townsim/shopLife.ts, systems/worldforge/townsim/townSim.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { DAYS_PER_YEAR, BASELINE_DAILY_DEATH } from './constants';
import type { AgeBand } from '../roster/types';

export interface Lifespan {
  /** Age (years) at which a villager becomes an adult / can marry & bear children. */
  comingOfAge: number;
  /** Typical natural lifespan (years); death chance ramps to near-certainty past it. */
  maxAge: number;
}

export const RACE_LIFESPAN: Record<string, Lifespan> = {
  Human: { comingOfAge: 16, maxAge: 80 },
  Elf: { comingOfAge: 100, maxAge: 750 },
  Dwarf: { comingOfAge: 40, maxAge: 350 },
  Halfling: { comingOfAge: 20, maxAge: 150 },
  Gnome: { comingOfAge: 40, maxAge: 425 },
  'Half-Elf': { comingOfAge: 18, maxAge: 180 },
  Greenskins: { comingOfAge: 14, maxAge: 60 },
  Goliath: { comingOfAge: 16, maxAge: 90 },
  Tiefling: { comingOfAge: 16, maxAge: 96 },
  Aasimar: { comingOfAge: 16, maxAge: 160 },
  'Draconic Kin': { comingOfAge: 15, maxAge: 80 },
  Beastfolk: { comingOfAge: 14, maxAge: 70 },
};

export const DEFAULT_LIFESPAN: Lifespan = { comingOfAge: 16, maxAge: 80 };

/** Historical physical sources keep their original human age bands until a
 * separately qualified source transition. Live readers use ancestry adulthood. */
export type ResidentAgeBandPolicy = 'ancestry' | 'legacy-human' | 'ancestry-lifespan-v1';

/** Explicit new-source policy: old age starts after 70% of the ancestry's
 * adult lifespan. The retained ancestry/human readers keep age 58. */
export function residentElderAge(race:string):number {
  const life=lifespanForRace(race);
  return Math.ceil(life.comingOfAge+.7*(life.maxAge-life.comingOfAge));
}

/** A person's ancestry owns adulthood. Retained readers keep elder age 58;
 * only the explicit lifespan-v1 reader scales it. Neither reader appoints
 * a worker or overrides explicit retirement.
 * This read changes no age, genealogy, occupation, ownership or saved source. */
export function residentAgeBand(age: number, race: string, policy: ResidentAgeBandPolicy = 'ancestry'): AgeBand {
  const adultAt = policy === 'legacy-human' ? 16 : lifespanForRace(race).comingOfAge;
  if (age < adultAt) return 'child';
  return age >= (policy === 'ancestry-lifespan-v1' ? residentElderAge(race) : 58) ? 'elder' : 'adult';
}

export function lifespanForRace(race: string): Lifespan {
  return RACE_LIFESPAN[race] ?? DEFAULT_LIFESPAN;
}

/**
 * Per-DAY death probability for a villager of the given age and race.
 * Negligible (baseline illness/accident) until ~60% of maxAge, then ramps
 * quadratically, approaching near-certainty past maxAge.
 */
export function dailyDeathProbability(age: number, race: string): number {
  const { maxAge } = lifespanForRace(race);
  const rampStart = maxAge * 0.6;
  if (age < rampStart) return BASELINE_DAILY_DEATH;
  const t = Math.min(1.5, (age - rampStart) / (maxAge - rampStart)); // 0 .. 1.5
  const annual = Math.min(0.95, 0.01 + t * t * 0.55);
  const daily = 1 - Math.pow(1 - annual, 1 / DAYS_PER_YEAR);
  return Math.max(BASELINE_DAILY_DEATH, daily);
}

/** Age window (years) in which a villager can produce children. */
export function childbearingWindow(race: string): { min: number; max: number } {
  const { comingOfAge, maxAge } = lifespanForRace(race);
  return { min: comingOfAge, max: comingOfAge + 0.4 * (maxAge - comingOfAge) };
}

/** Age window (years) in which a villager can marry (wider than childbearing —
 * allows later-life and second marriages). */
export function marriageableWindow(race: string): { min: number; max: number } {
  const { comingOfAge, maxAge } = lifespanForRace(race);
  return { min: comingOfAge, max: comingOfAge + 0.7 * (maxAge - comingOfAge) };
}
