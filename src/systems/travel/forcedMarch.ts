/**
 * @file forcedMarch.ts — resolve a committed trip's forced-march exhaustion risk
 * (travel G1) into per-member Constitution saving throws.
 *
 * MapPane computes WHETHER a trip is a forced march (its duration crosses the
 * safe 8-hour day) and the resulting save DC via
 * {@link calculateForcedMarchStatus}, stamping `forcedMarch` onto the trip meta.
 * App's executor then calls this pure resolver after the move: each party member
 * rolls a Constitution save vs the DC, and those who fail are worn down. Keeping
 * the roll pure (the d20 source is injected) mirrors {@link buildProvisionActions}
 * — App wires the real dice util; tests inject a deterministic roll.
 *
 * This reuses the EXISTING condition mechanism: App applies the party-wide
 * 'exhaustion' condition (the same `SET_PARTY_CONDITION` path as travel's
 * 'fatigued'/'starving') when the march bites. No new exhaustion system is
 * invented here — only the per-member save resolution the gap requires.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 09/11/2026, 00:31:31
 * Dependents: components/MapPane.tsx, hooks/app/useAppTravelActions.ts, state/reducers/characterReducer.ts, systems/worldforge/travel/localGroundJourney.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { PlayerCharacter } from '../../types/character';
import { calculateForcedMarchStatus } from './TravelCalculations';
import { getAbilityModifierValue } from '../../utils/character/statUtils';
import { calculateProficiencyBonus, hasSavingThrowProficiency } from '../../utils/character/savingThrowUtils';
import {
  calculateExhaustionEffects,
  getExhaustionD20Penalty,
  EXHAUSTION_CONDITION,
  exhaustionLevelFromConditions,
} from '../../utils/combat/physicsUtils';

export { EXHAUSTION_CONDITION };

/** Saved fatigue does not wrap when the supply ledger reaches 24 hours. */
export type TravelFatigueState = {
  travelFatigue?: { minutes: number; restCompletedAt: string | null } | null;
  travelMinutesRemainder?: number;
  lastLongRestAt?: string | null;
  gameTime?: Date | string;
};

/** Read recorded debt without pretending that a wrapped legacy day was zero.
 * A legacy remainder is exact only inside a known, shorter-than-24-hour rest
 * window. Older ambiguous saves can still load; a normal long rest starts a
 * qualified ledger before their next journey. No past penalty is reconstructed. */
export function readTravelFatigue(state: TravelFatigueState): { known: true; minutes: number } | { known: false; reason: string } {
  const restCompletedAt = state.lastLongRestAt ?? null;
  if (state.travelFatigue !== undefined) {
    const ledger = state.travelFatigue;
    if (ledger && Number.isFinite(ledger.minutes) && ledger.minutes >= 0 && ledger.restCompletedAt === restCompletedAt)
      return { known: true, minutes: ledger.minutes };
  } else {
    const carry = state.travelMinutesRemainder;
    const restMs = restCompletedAt ? Date.parse(restCompletedAt) : NaN;
    const nowMs = state.gameTime instanceof Date ? state.gameTime.getTime() : Date.parse(state.gameTime ?? '');
    const elapsed = (nowMs - restMs) / 60000;
    if (Number.isFinite(carry) && carry! >= 0 && carry! < 1440 && elapsed >= 0 && elapsed < 1440 && carry! <= elapsed + 1e-8)
      return { known: true, minutes: carry! };
  }
  return { known: false, reason: 'Travel fatigue since your last long rest could not be verified. Complete a normal long rest before setting out; your saved journey has not changed.' };
}

/** Each newly completed hour beyond eight owns one existing Constitution check.
 * Tiny split legs cannot reset the day or repeat a check for the same hour. */
export function planForcedMarch(previousMinutes: number, seconds: number): { hours: number; saveDC: number; checks: Array<{ hour: number; saveDC: number }> } | undefined {
  if (!Number.isFinite(previousMinutes) || previousMinutes < 0 || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const minutes = previousMinutes + seconds / 60;
  const firstHour = Math.max(1, Math.floor((previousMinutes + 1e-8) / 60) + 1);
  const lastHour = Math.floor((minutes + 1e-8) / 60);
  const checks = [];
  for (let hour = firstHour; hour <= lastHour; hour++) {
    const status = calculateForcedMarchStatus(hour);
    if (status.isForcedMarch && status.constitutionSaveDC > 0) checks.push({ hour, saveDC: status.constitutionSaveDC });
  }
  return checks.length ? { hours: minutes / 60, saveDC: checks[checks.length - 1].saveDC, checks } : undefined;
}

/** One member's forced-march Constitution save outcome. */
export interface ForcedMarchSaveResult {
  /** Character id (when present). */
  id?: string;
  /** Character name, for the adventure-log announcement. */
  name: string;
  /** Raw d20 roll. */
  roll: number;
  /** Roll + Constitution modifier (+ proficiency when proficient). */
  total: number;
  /** The DC the save had to meet or beat. */
  dc: number;
  /** True when the member failed (total < dc) and is worn down. */
  failed: boolean;
}

/** The party-level result of a forced march's Constitution saves. */
export interface ForcedMarchOutcome {
  /** Per-member save results, in party order. */
  results: ForcedMarchSaveResult[];
  /** Names of members who failed their save (worn down by the march). */
  failedNames: string[];
  /** True when at least one member failed — the march exhausts the party. */
  anyFailed: boolean;
}

/**
 * Roll each party member's Constitution save against a forced-march DC.
 *
 * @param party    The travelling party.
 * @param saveDC   The Constitution save DC (from {@link calculateForcedMarchStatus}).
 * @param rollD20  A d20 source returning 1–20. App passes the real dice util;
 *                 tests inject a deterministic sequence.
 */
export function resolveForcedMarch(
  party: readonly PlayerCharacter[],
  saveDC: number,
  rollD20: () => number,
): ForcedMarchOutcome {
  const results: ForcedMarchSaveResult[] = party.map((pc) => {
    const conScore = (pc.finalAbilityScores as { Constitution?: number } | undefined)?.Constitution ?? 10;
    let mod = getAbilityModifierValue(conScore);
    // Native Fighter saves must include the class grant shown on the sheet.
    // The shared owner also normalizes extra grants and adds proficiency once.
    const proficient = hasSavingThrowProficiency(pc, 'Constitution');
    if (proficient) mod += calculateProficiencyBonus(pc.level ?? 1);
    // A later march must retain an already-earned exhaustion penalty. The
    // existing log reads total minus raw face, so its displayed bonus stays exact.
    mod -= getExhaustionD20Penalty(pc);
    const roll = rollD20();
    const total = roll + mod;
    return {
      id: pc.id,
      name: pc.name ?? 'A traveler',
      roll,
      total,
      dc: saveDC,
      failed: total < saveDC,
    };
  });
  const failedNames = results.filter((r) => r.failed).map((r) => r.name);
  return { results, failedNames, anyFailed: failedNames.length > 0 };
}
// ── Exhaustion's travel cost (travel G1, second half) ───────────────────────
// Failing the march was already wired: App sets the party-wide 'exhaustion'
// condition. What was missing is the OTHER half the rule asks for — an exhausted
// party moves slower. The 5e exhaustion penalty (−5 ft of speed per level) already
// lives in `calculateExhaustionEffects`; these two helpers translate it into the
// overland mph the route planner speaks, so the toll shows up as longer trips
// instead of a cosmetic chip. Nothing about the condition mechanism changes.

/** Overland mph per foot of speed (D&D: 30 ft ≈ 3 mph, so 10 ft ≈ 1 mph). */
const MPH_PER_SPEED_FOOT = 1 / 10;

/** Slowest a worn-out party can still be said to travel, so time stays finite. */
const MIN_EXHAUSTED_MPH = 0.5;

/**
 * Exhaustion level carried by the party, as travel reads it: the WORST member's
 * level, since the group moves at its slowest member's pace.
 *
 * Uses the canonical exhaustionLevelFromConditions parser (GG-217).
 */
export function partyExhaustionLevel(party: readonly { conditions?: string[] }[]): number {
  let worst = 0;
  for (const pc of party) {
    worst = Math.max(worst, exhaustionLevelFromConditions(pc.conditions));
  }
  return worst;
}

/**
 * Overland speed (mph) after exhaustion. Level 0 returns the input untouched, so
 * a rested party is never penalized and every existing call site is unaffected
 * until a caller opts in by passing a level.
 *
 * Level 6 means death in the combat rules, and `calculateExhaustionEffects`
 * stops reporting a speed penalty there; for travel we clamp to level 5 so a
 * doomed party is still the slowest party rather than accidentally the fastest.
 */
export function exhaustedSpeedMph(baseMph: number, level: number): number {
  if (!(level > 0)) return baseMph;
  const { speedPenalty } = calculateExhaustionEffects(Math.min(level, 5));
  return Math.max(MIN_EXHAUSTED_MPH, baseMph - speedPenalty * MPH_PER_SPEED_FOOT);
}
