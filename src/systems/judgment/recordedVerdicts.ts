/**
 * @file recordedVerdicts.ts — the verdicts a person gave, filed in the repo.
 *
 * ADR 0001: a verdict lives beside its subject, moves with the code, and
 * names the subject version it judged. The Judge portal echoes a verdict
 * record after each call; an agent files it here with the version hash.
 *
 * To file one: compute `subjectVersion` over the subject's source contents
 * (verdicts.ts has the hash) and append the record. Never edit a filed
 * verdict — a re-judgment is a new record, and the latest one wins.
 */
import type { Verdict } from './verdicts';

export const RECORDED_VERDICTS: readonly Verdict[] = [
  {
    subjectId: 'understory-fern-shape',
    call: 'approved',
    by: 'Remy',
    on: '2026-08-18',
    subjectVersion: '71f9e91f',
  },
  // The three records below come from the five-look-calls question sheet,
  // answered 2026-11-05 (https://claude.ai/artifact/HuctycDgMR8AJyP6fd4wPS).
  // Each note says which option Remy picked and keeps his own words verbatim.
  {
    subjectId: 'broadleaf-trunk-thickness',
    call: 'needs-work',
    by: 'Remy',
    on: '2026-11-05',
    subjectVersion: 'c56d8647',
    note: 'Picked x3: trunk 74 cm at 0.48 m on a 7 m broadleaf (1 : 9), against 35 cm today (1 : 20). '
      + 'Made by oak branch.radius[0] x3 and radius[1] / 3, so only the trunk grows. Not built yet.',
  },
  {
    subjectId: 'bush-palette',
    call: 'needs-work',
    by: 'Remy',
    on: '2026-11-05',
    subjectVersion: 'a39df069',
    note: '"needs better quality". He picked none of the five variants shown: today, darker, '
      + 'smaller, darker and smaller, and darker and smaller with the lumpy bushGeometry mesh.',
  },
  {
    subjectId: 'emberwing-hero-dragon',
    call: 'rejected',
    by: 'Remy',
    on: '2026-11-05',
    subjectVersion: 'fc784ca3',
    note: 'Rejected the code-sculpt v6 Emberwing staged at public/creatures3d/hero/fix00000/. '
      + 'Fault named on the same day (sheet q6): the route itself. "' + "couldn't make an engine to recreate the creature "
      + "from code in a short period (can't expect players to wait 10 minutes for a creature model to appear!)" + '". See GG-672.',
  },
];

/** The latest filed verdict per subject, or undefined. */
export function latestVerdict(subjectId: string): Verdict | undefined {
  for (let i = RECORDED_VERDICTS.length - 1; i >= 0; i--) {
    if (RECORDED_VERDICTS[i].subjectId === subjectId) return RECORDED_VERDICTS[i];
  }
  return undefined;
}
