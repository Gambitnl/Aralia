// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 17:39:12
 * Dependents: components/layout/DebugModals.tsx
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useMemo, useState } from 'react';
import { useGameState } from '../../state/GameContext';
import { inspectResidentPhysicalSource } from '../../services/saveLoad/residentPhysicalCapture';
import { scheduleClockFromGameTime } from '../../systems/worldforge/roster/gameClock';
import { occupantLocationAt, occupantWorkPlotId } from '../../systems/worldforge/roster/occupantSchedule';
import { WINDOW_KEYS } from '../../styles/uiIds';
import TownAgentSnapshotView from '../Worldforge/TownAgentSnapshotView';
import { WindowFrame } from '../ui/WindowFrame';
import { OPEN_AGENT_SIM_EVENT } from './devOverlayEvents';
// GG-378: shared button style and control roles.
import { BTN_FOCUS_VISIBLE } from '../../styles/buttonStyles';

/**
 * Reads the existing mounted resident source for the town being played.
 * The map is an explicitly labelled timetable, while the selected person's
 * dated accepted feet/refusals come separately from the physical ledger.
 * Scrubbing previews a plan only: no actor, clock, save or economy is changed.
 * An absent/unqualified source stays unavailable; it never becomes a demo.
 */

const AgentSimDevOverlay: React.FC = () => {
  const { state } = useGameState();
  const [open, setOpen] = useState(false);

  // A hidden inspector does not generate an unrelated town or copy its source.
  // The registry selects exactly one matching, committed campaign owner.
  const inspection=useMemo(()=>open?inspectResidentPhysicalSource(state):null,[open,state]);
  const [selection,setSelection]=useState<{source:string;burgId:number;memberId?:string}|null>(null);
  const town=inspection?.kind==='ready'?(inspection.towns.find(t=>t.source.signature===selection?.source
    &&t.source.burgId===selection.burgId)??inspection.towns[0]):undefined;
  const selectionMatches=town?.source.signature===selection?.source&&town?.source.burgId===selection?.burgId;
  const person=town&&(town.roster.occupants.find(p=>selectionMatches&&p.householdMemberId===selection?.memberId)
    ??town.roster.occupants.find(p=>town.positions.some(position=>position.memberId===p.householdMemberId))
    ??town.roster.occupants.find(p=>p.householdMemberId));
  const position=town?.positions.find(position=>position.memberId===person?.householdMemberId);
  const liveClock=inspection?.kind==='ready'?scheduleClockFromGameTime(new Date(inspection.observedAt)):0;
  const [scrub, setScrub] = useState<number | null>(null);
  const clock = scrub ?? liveClock;
  const duty=person?occupantLocationAt(person,clock):undefined;

  // GameModals and the World 3D HUD are separate React branches. This data-free
  // request reveals the existing inspector without duplicating it in the HUD or
  // adding developer-only visibility to persisted game state.
  useEffect(() => {
    const handleOpenRequest = () => {setScrub(null);setOpen(true);};
    window.addEventListener(OPEN_AGENT_SIM_EVENT, handleOpenRequest);
    return () => window.removeEventListener(OPEN_AGENT_SIM_EVENT, handleOpenRequest);
  }, []);

  if (!open) return null;

  return (
    <WindowFrame
      title={town?`Resident routines · town #${town.source.burgId}`:'Resident routines'}
      onClose={() => setOpen(false)}
      storageKey={WINDOW_KEYS.AGENT_SIM}
      minimumSize={{ width: 420, height: 480 }}
    >
      {/* The shared shell supplies close, reset, maximize, drag, and resize.
          Keep the simulation itself centered so its fixed-size diagnostic map
          remains legible when the WindowFrame grows. */}
      <div
        className="flex h-full flex-col items-center overflow-y-auto bg-gray-950 p-4 font-sans"
        data-testid="agent-sim-dev-overlay"
      >
          {!town&&<p role="status" className="text-sm text-amber-100">{inspection?.kind==='unavailable'
            ?inspection.reason:'No town is present in this mounted resident source.'}</p>}
          {town&&<>
          {inspection?.kind==='ready'&&inspection.towns.length>1&&<label className="w-full text-sm">Mounted town
            <select className="ml-2 bg-gray-900" value={town.source.burgId} onChange={event=>{
              const chosen=inspection.towns.find(t=>t.source.burgId===Number(event.target.value));
              if(chosen){setSelection({source:chosen.source.signature,burgId:chosen.source.burgId});setScrub(null);}
            }}>{inspection.towns.map(t=><option key={t.source.burgId} value={t.source.burgId}>Town #{t.source.burgId}</option>)}</select>
          </label>}
          <p className="mb-3 text-sm text-amber-100">Planned timetable. Dots show requested activities, not observed positions or completed journeys.</p>
          <TownAgentSnapshotView plan={town.plan} roster={town.roster} hour={Math.floor(clock)} clock={clock} width={300} height={300} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, width: '100%', maxWidth: 640 }}>
            <input
              type="range"
              min={0}
              max={24}
              step={0.05}
              value={clock}
              onChange={(e) => setScrub(Number(e.target.value))}
              style={{ flex: 1 }}
              aria-label="Preview timetable hour"
              data-testid="agent-sim-clock-scrub"
            />
            <button className={BTN_FOCUS_VISIBLE}
              type="button"
              onClick={() => setScrub(null)}
              style={{ background: '#21262d', color: '#c9d1d9', border: '1px solid #30363d', borderRadius: 4, fontSize: 10, cursor: 'pointer', padding: '1px 6px' }}
              title="Follow the current game clock without moving residents"
            >
              Current time
            </button>
          </div>
          <div style={{ color: '#8b949e', fontSize: 10, marginTop: 4 }}>
            {scrub === null ? 'Timetable at the current game time.' : 'Timetable preview.'} No resident or game time is changed by this slider.
          </div>
          <section className="mt-5 w-full space-y-3 text-sm text-gray-200" aria-label="Observed resident records">
            <h3 className="font-semibold text-amber-100">Observed resident records</h3>
            <p>{town.positions.length} dated position record(s) for {town.roster.occupants.length} resident(s). Missing records do not imply attendance or arrival.</p>
            <label className="block">Resident
              <select className="mt-1 w-full rounded border border-gray-600 bg-gray-900 p-2" value={person?.householdMemberId??''}
                onChange={event=>setSelection({source:town.source.signature,burgId:town.source.burgId,memberId:event.target.value})}>
                {town.roster.occupants.filter(p=>p.householdMemberId).map(p=><option key={p.householdMemberId} value={p.householdMemberId}>
                  {p.name} · {p.householdMemberId}
                </option>)}
              </select>
            </label>
            {person&&<dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
              <dt>Home</dt><dd>Plot {person.homePlotId}</dd>
              <dt>Workplace</dt><dd>{occupantWorkPlotId(person)===undefined?'No assigned workplace':`Plot ${occupantWorkPlotId(person)}`}{person.retired?' · retired':''}</dd>
              <dt>Planned activity</dt><dd>{duty?.activity} · plot {duty?.plotId}{scrub!==null?' (preview)':''}</dd>
              <dt>Last accepted feet</dt><dd>{position?`${position.xM.toFixed(2)}, ${position.yM.toFixed(2)}, ${position.zM.toFixed(2)} m`:'Not observed in this mounted source.'}</dd>
              <dt>Observed at</dt><dd>{position?.observedAt??'No dated position record.'}</dd>
              <dt>Route</dt><dd>{position?.streetRoute?`Next waypoint ${position.streetRoute.nextWaypointIndex}; arrival is not inferred.`:'No street progress was recorded.'}</dd>
              <dt>Movement refusal</dt><dd>{position?.blocked===undefined?'Unreported':position.blocked?'Blocked':'No block reported at that observation'}</dd>
              <dt>Turning refusal</dt><dd>{position?.turnBlocked===undefined?'Unreported':position.turnBlocked?'Blocked':'No turn block reported at that observation'}</dd>
            </dl>}
          </section>
          </>}
      </div>
    </WindowFrame>
  );
};

export default AgentSimDevOverlay;
