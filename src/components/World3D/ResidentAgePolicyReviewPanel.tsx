/** Explicit developer review using the game's existing buttons. This surface
 * reports source checks; it cannot grant attendance, movement or trade itself.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 02:25:26
 * Dependents: components/World3D/World3DWrapper.tsx
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React from 'react';
import {Button} from '@/components/ui/Button';
import type {ResidentAgeReviewDisplay} from './useResidentAgePolicyReview';

export function ResidentAgePolicyReviewPanel(props:{display:ResidentAgeReviewDisplay|null;begin:()=>void;apply:()=>void;cancel:()=>void}){
  const {display}=props;
  return <section aria-label="Resident age review" className="rounded border border-violet-300/40 bg-slate-950 p-3 text-sm text-slate-100 shadow-xl">
    <h3 className="font-semibold text-violet-200">Resident ages · developer</h3>
    <p role="status" className="my-2">{display?.message??'Review age-appropriate bodies and routines against the saved residents. Current feet and journeys must remain valid.'}</p>
    {(!display||display.stage==='waiting')&&<Button size="sm" variant="secondary" onClick={props.begin}>Review resident ages</Button>}
    {display?.stage==='ready'&&<Button size="sm" variant="secondary" onClick={props.apply}>Apply reviewed ages</Button>}
    {display&&<Button size="sm" variant="secondary" className="ml-2" onClick={props.cancel}>{display.stage==='applied'?'Close':'Cancel'}</Button>}
  </section>;
}
