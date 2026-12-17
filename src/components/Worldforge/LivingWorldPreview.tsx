/**
 * LivingWorldPreview (?phase=livingworld) — Plan F: the play-and-eyeball surface
 * (SPEC D12) for the living-world town sim.
 *
 * Generates a demo town, tags its key NPCs (Plan B), seeds the life-event sim
 * (Plan A), advances it N years (Plan C registry), and renders the resulting
 * Town Chronicle + current institution-holders. No playing session required.
 *
 * Headless proof: window.__livingWorldPreview.{ setSeed, setYears, setPopulation,
 * current() } drives it and reads back stats for automated verification.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 02:25:35
 * Dependents: components/screens/AppPhaseContent.tsx
 * Imports: 8 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useCallback, useEffect, useMemo, useState } from 'react';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';
import { foundDemo } from './century/history';
import { initTownSimState, ageOf } from '../../systems/worldforge/townsim/townSim';
import { advanceTown } from '../../systems/worldforge/townsim/townSimRegistry';
import { summarizeChronicle } from '../../systems/worldforge/townsim/chronicle';
import { DAYS_PER_YEAR } from '../../systems/worldforge/townsim/constants';
import type { InstitutionRole, LivingVillager } from '../../systems/worldforge/townsim/types';

const VillageCentury = React.lazy(() => import('./century/VillageCentury'));

const ROLE_LABEL: Record<InstitutionRole, string> = {
  lord: 'Lord',
  priest: 'Priest',
  innkeeper: 'Innkeeper',
  tavernkeeper: 'Tavernkeeper',
  marketmaster: 'Marketmaster',
  harbormaster: 'Harbormaster',
  wildcard: 'Notable',
};

const LivingWorldPreview: React.FC = () => {
  if (new URLSearchParams(window.location.search).get('century') === '1') {
    return <React.Suspense fallback={<p>Drawing the village…</p>}><VillageCentury /></React.Suspense>;
  }
  return <DemoControls />;
};

const DemoControls: React.FC = () => {
  const [seed, setSeed] = useState(7777);
  const [years, setYears] = useState(40);
  const [population, setPopulation] = useState(2000);

  const sim = useMemo(() => {
    const { roster, families, keyRoles } = foundDemo(seed, population);
    let state = initTownSimState(1, roster, families, keyRoles, 0);
    state = advanceTown(state, seed, Math.round(years * DAYS_PER_YEAR));
    return { roster, state };
  }, [seed, years, population]);

  const { roster, state } = sim;

  const stats = useMemo(() => {
    const all = Object.values(state.villagers);
    const living = all.filter((v) => v.diedDay === undefined);
    return {
      started: roster.occupants.length,
      totalEver: all.length,
      living: living.length,
      dead: all.length - living.length,
      births: state.chronicle.events.filter((e) => e.kind === 'birth').length,
      deaths: state.chronicle.events.filter((e) => e.kind === 'death').length,
      marriages: state.chronicle.events.filter((e) => e.kind === 'marriage').length,
      events: state.chronicle.events.length,
      prosperity: Math.round(state.prosperity ?? 50),
      years,
    };
  }, [state, roster, years]);

  // Current institution-holders (roles transfer via succession over time).
  const holders = useMemo(() => {
    return Object.values(state.villagers)
      .filter((v): v is LivingVillager & { role: InstitutionRole } => v.role !== undefined && v.diedDay === undefined)
      .sort((a, b) => a.role.localeCompare(b.role));
  }, [state]);

  const chronicle = useMemo(() => summarizeChronicle(state), [state]);

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__livingWorldPreview = {
      setSeed,
      setYears,
      setPopulation,
      current: () => ({ seed, ...stats, chronicleLines: chronicle.length, holders: holders.length }),
    };
    return () => { delete (window as unknown as Record<string, unknown>).__livingWorldPreview; };
  }, [seed, stats, chronicle.length, holders.length]);

  return (
    <div style={{ padding: 'clamp(12px, 4vw, 20px)', boxSizing: 'border-box', overflowX: 'hidden', color: '#e5e7eb', background: '#0b0f1a', minHeight: '100vh', fontFamily: 'ui-sans-serif, system-ui' }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 4 }}>Living-World Town Sim — Preview</h1>
      <p style={{ color: '#9ca3af', marginBottom: 16, fontSize: 13 }}>
        A demo town aged {years} years: deaths, inheritance, role succession, births, coming-of-age.
        The chronicle shows recent events. <a style={{ color: '#fbbf24' }} href="?phase=livingworld&century=1">Watch a full century →</a>
      </p>

      <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
        <label style={{ fontSize: 13 }}>Seed{' '}
          <input type="number" value={seed} onChange={(e) => setSeed(Number(e.target.value) || 0)}
            style={{ width: 90, background: '#1f2937', color: '#fff', border: '1px solid #374151', borderRadius: 4, padding: '2px 6px' }} />
        </label>
        <label style={{ fontSize: 13 }}>Population{' '}
          <input type="number" value={population} min={50} step={50} onChange={(e) => setPopulation(Math.max(50, Number(e.target.value) || 50))}
            style={{ width: 90, background: '#1f2937', color: '#fff', border: '1px solid #374151', borderRadius: 4, padding: '2px 6px' }} />
        </label>
        <label style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', maxWidth: '100%' }}>Years: {years}
          <input type="range" min={0} max={120} value={years} onChange={(e) => setYears(Number(e.target.value))} style={{ width: 'min(220px, 100%)' }} />
        </label>
        <Button type="button" variant="primary" size="sm"
          onClick={() => setSeed((s) => s + 1)}>
          Reroll
        </Button>
      </div>

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
        {([
          ['Townsfolk at start', stats.started],
          ['Living now', stats.living],
          ['Retained dead', stats.dead],
          ['Recent births', stats.births],
          ['Recent marriages', stats.marriages],
          ['Prosperity', stats.prosperity],
          ['Retained people', stats.totalEver],
          ['Recent events', stats.events],
        ] as const).map(([label, value]) => (
          <div key={label} style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: 8, padding: '8px 14px', minWidth: 96 }}>
            <div style={{ fontSize: 20, fontWeight: 700 }} data-testid={`stat-${label}`}>{value}</div>
            <div style={{ fontSize: 11, color: '#9ca3af' }}>{label}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 20, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 260px', minWidth: 0, maxWidth: '100%' }}>
          <h2 style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>Institution-holders now</h2>
          {holders.length === 0 && <div style={{ color: '#6b7280', fontSize: 13 }}>None (small town).</div>}
          {holders.map((v) => (
            <div key={v.occupantId} style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: 6, padding: '6px 10px', marginBottom: 6, fontSize: 13 }}>
              <span style={{ color: '#fbbf24', fontWeight: 600 }}>{ROLE_LABEL[v.role]}</span>{': '}
              {v.name} <span style={{ color: '#9ca3af' }}>· {v.race} · age {ageOf(v, state.lastSimDay)}</span>
            </div>
          ))}
        </div>

        <div style={{ flex: '1 1 480px', minWidth: 0, maxWidth: '100%' }}>
          <h2 style={{ fontSize: 15, fontWeight: 600, marginBottom: 8 }}>Town Chronicle</h2>
          <div data-testid="chronicle" style={{ background: '#111827', border: '1px solid #1f2937', borderRadius: 8, padding: 12, maxHeight: 520, overflowY: 'auto', fontSize: 13, lineHeight: 1.6 }}>
            {chronicle.length === 0 && <div style={{ color: '#6b7280' }}>Nothing happened yet — raise the years.</div>}
            {chronicle.map((line, i) => (
              <div key={i} style={{ paddingBottom: 4, borderBottom: '1px solid #1a2030', marginBottom: 4 }}>{line}</div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

export default LivingWorldPreview;
