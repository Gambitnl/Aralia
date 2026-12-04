/**
 * Review new underground household proposals in the existing Blueprint preview.
 * All geometry comes from the Worldforge generator and canonical SVG renderer.
 * These named examples are synthetic design briefs, never campaign people or
 * save imports. Changing their seed cannot touch the player's current world.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 00:47:42
 * Dependents: components/DesignPreview/steps/PreviewBlueprint.tsx
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { Suspense, useMemo, useState } from 'react';
import { proposeExcavatedHome, type ExcavatedHomeInput } from '../../systems/worldforge/interior/excavatedHome';
import { renderBlueprintSvg } from '../../systems/worldforge/interior/renderBlueprintSvg';

type Example = 'farm' | 'shop' | 'shared' | 'adult';
const ExcavatedVolumeReview = React.lazy(() => import('./ExcavatedVolumeReview'));
const EXAMPLES: Record<Example, string> = {
  farm: 'Modest farm household', shop: 'Prosperous shop household', shared: 'Mixed-age shared household',
  adult: 'Adult siblings with family',
};

function designBrief(example: Example, seed: number, walkingWidthM: number): ExcavatedHomeInput {
  const input: ExcavatedHomeInput = {
    buildingId: 7, seedPath: `wf:${seed}/excavated-design:7`, type: 'farmstead', maxWidthFt: 80, maxDepthFt: 180,
    clearHeightFt: 10, body: { walkingWidthM, heightM: 2 }, ageByTag: { 'child:0': 4, 'child:1': 10 },
    household: { homeId: 'design-example:7', trade: 'farmer', worksAtHome: true, wealth: 'poor', slots: [
      { tag: 'head', role: 'head', ageBand: 'adult' }, { tag: 'spouse', role: 'spouse', ageBand: 'adult' },
      { tag: 'child:0', role: 'child', ageBand: 'child' }, { tag: 'child:1', role: 'child', ageBand: 'child' },
    ] },
  };
  if (example === 'shop') {
    input.type = 'shop'; input.household.trade = 'shopkeeper'; input.household.wealth = 'wealthy';
    input.household.slots.push({ tag: 'servant:0', role: 'servant', ageBand: 'adult' }, { tag: 'servant:1', role: 'servant', ageBand: 'adult' });
  } else if (example === 'shared') {
    input.type = 'townhouse'; input.household.trade = 'labourer'; input.household.wealth = 'common'; input.household.worksAtHome = false;
    input.household.slots.push({ tag: 'elder:0', role: 'elder', ageBand: 'elder' }, { tag: 'kin:0', role: 'kin', ageBand: 'adult' }, { tag: 'lodger:0', role: 'lodger', ageBand: 'adult' });
  } else if (example === 'adult') {
    input.type = 'townhouse'; input.household.trade = 'labourer'; input.household.wealth = 'common'; input.household.worksAtHome = false;
    input.household.slots.push({ tag: 'child:2', role: 'child', ageBand: 'adult' }, { tag: 'child:3', role: 'child', ageBand: 'adult' });
    input.ageByTag = { ...input.ageByTag, 'child:2': 25, 'child:3': 27 };
  }
  return input;
}

/** Source-only design review; no renderer, terrain, household or save setters. */
export const ExcavatedHomePreview: React.FC = () => {
  const [example, setExample] = useState<Example>('farm');
  const [seed, setSeed] = useState(42);
  const [bodyWidth, setBodyWidth] = useState(1.2);
  const [volumeReview, setVolumeReview] = useState(false);
  const input = useMemo(() => designBrief(example, seed, bodyWidth), [example, seed, bodyWidth]);
  const result = useMemo(() => proposeExcavatedHome(input), [input]);
  const svg = useMemo(() => result.ok ? renderBlueprintSvg(result.proposal.plan, 0, { seed }) : '', [result, seed]);
  const control = 'rounded border border-slate-600 bg-slate-900 px-3 py-2 text-slate-100';
  const floor = result.ok ? result.proposal.plan.floors[0] : undefined;
  if (volumeReview) return <Suspense fallback={<p className="p-5 text-slate-100">Preparing rock shell…</p>}>
    <ExcavatedVolumeReview onBack={() => setVolumeReview(false)} />
  </Suspense>;
  // Preview panes constrain their children and hide overflow. Own the scroll
  // here so the complete floor and sleeping claims remain reachable.
  return <section className="mx-auto h-full max-w-[1500px] overflow-y-auto p-5 text-slate-100">
    <h1 className="text-3xl font-semibold">Underground home proposal</h1>
    <p className="mt-2 max-w-4xl text-slate-300">Synthetic design briefs use full-size furnishings and a shared access spine. This review does not excavate terrain or alter a campaign.</p>
    <button type="button" className={`${control} mt-4`} onClick={() => setVolumeReview(true)}>Inspect separate excavation shell</button>
    <div className="my-5 flex flex-wrap items-end gap-4">
      <label className="flex flex-col gap-1">Household example
        <select className={control} value={example} onChange={e => setExample(e.target.value as Example)}>
          {Object.entries(EXAMPLES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1">Design body width
        <select className={control} value={bodyWidth} onChange={e => setBodyWidth(Number(e.target.value))}>
          <option value={1.2}>1.2 m</option><option value={1.4}>1.4 m</option><option value={1.6}>1.6 m</option>
        </select>
      </label>
      <button className={control} type="button" onClick={() => setSeed(value => value + 1)}>New seed</button>
      <span className="pb-2 text-slate-300">Seed {seed} · {input.household.slots.length} occupants · {input.household.wealth} · {input.household.trade}</span>
    </div>
    {!result.ok ? <div role="status" className="rounded border border-amber-700 bg-amber-950/30 p-5">
      <h2 className="text-xl font-semibold">Proposal refused</h2>
      <p className="mt-2">{result.reason === 'unsupported-body-opening'
        ? 'This body needs a wider opening than the current single-cell door can provide. No smaller body or doorway is substituted.'
        : 'No complete furnished layout fits the supplied program and clearance limits.'}</p>
      {result.issues && <p className="mt-2 text-amber-200">{result.issues.join('; ')}</p>}
    </div> : <>
      <p role="status" className="mb-4 rounded border border-violet-500/50 p-3">Source proposal · {result.proposal.plan.widthFt} × {result.proposal.plan.depthFt} ft · {input.clearHeightFt} ft clear height · {floor!.furnishings.filter(p => p.kind === 'bed').length} full-size beds</p>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 overflow-auto rounded bg-slate-200 p-3 [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} />
        <aside className="min-w-0 rounded border border-slate-700 p-4">
          <h2 className="text-xl font-semibold">Room and household claims</h2>
          <ul className="mt-3 space-y-2 text-sm">{floor!.rooms.map(room => <li key={room.id}>
            <strong>{room.purpose}</strong>{room.forSlot ? ` — ${room.forSlot}` : ''}
            <span className="block text-slate-400">{room.bbox.w} × {room.bbox.d} ft</span>
          </li>)}</ul>
          <h2 className="mt-6 text-lg font-semibold">Still required</h2>
          <p className="mt-2 text-sm text-slate-300">Retained rock and structural support, actual excavation and exits, fresh air, hearth exhaust, water and drainage.</p>
          <p className="mt-3 text-sm text-slate-300">The diagram and standing-capacity checks do not prove NPC movement, seated poses, camera comfort, permissions or save/reload continuity.</p>
        </aside>
      </div>
    </>}
  </section>;
};
