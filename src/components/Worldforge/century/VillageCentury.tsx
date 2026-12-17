// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 13/12/2026, 02:25:35
 * Dependents: components/Worldforge/LivingWorldPreview.tsx
 * Imports: 6 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useMemo, useState } from 'react';
import { Button } from '../../ui/Button';
import { currentBuildingUse } from '../../../systems/worldforge/interior/buildingEventHistory';
import { ageOf } from '../../../systems/worldforge/townsim/townSim';
import { DAYS_PER_YEAR } from '../../../systems/worldforge/townsim/constants';
import { foundVillage, villageSeed, yearsOfVillage, type Census } from './history';
import './century.css';

type Village = ReturnType<typeof foundVillage>;
const speeds = [3000, 1300, 450, 120];
const categories = {
  Highlights: ['disaster','shop_succession','shop_closed','shop_opened','role_succession','marriage','birth','death','building','came_of_age','inheritance','economy'],
  Families: ['birth','marriage','death','inheritance','courtship','came_of_age'],
  Trade: ['shop_succession','shop_closed','shop_opened','role_succession','fortune_rose','fortune_fell','economy'],
  Buildings: ['building','disaster'],
  All: [],
};
type Filter = keyof typeof categories;
const points = (polygon: number[][]) => polygon.map(p => p.join(',')).join(' ');

function Atlas({demo, frame, selected, select}: {
  demo: Village['demo']; frame: Census; selected: number | null; select: (id: number) => void;
}) {
  const {plan} = demo;
  const box = useMemo(() => {
    const corners = plan.plots.flatMap(p => p.footprint);
    const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return [x-42,y-42,Math.max(...xs)-x+84,Math.max(...ys)-y+84].join(' ');
  }, [plan]);
  return <svg className="vc-map" viewBox={box} aria-label="Village plots and roads">
    {plan.streets.map(s => <polyline key={s.id} points={points(s.centerline)} fill="none" stroke="#394a43" strokeWidth={s.widthFt} />)}
    {plan.plots.map(p => {
      const shop = frame.state.shops?.[p.id];
      const count = frame.living.filter(v => v.homePlotId === p.id).length;
      const use = currentBuildingUse(frame.state.buildingEvents?.[p.id]);
      const color = count ? '#8fd5af' : use === 'ruined' ? '#ef937a' : use === 'abandoned' ? '#958572' : '#596969';
      const [x,y] = p.footprint[0];
      return <g key={p.id} onClick={() => select(p.id)} style={{cursor:'pointer'}}>
        <title>Plot {p.id} · {p.role} · {count} residents</title>
        <polygon points={points(p.footprint)} fill={color} stroke={selected === p.id ? 'white' : '#122523'} strokeWidth={selected === p.id ? 5 : 2}/>
        {shop && <circle cx={x} cy={y} r={6} stroke="#132221" strokeWidth={2} fill={shop.keeperId === null ? '#354342' : '#ffcc73'}/>}
      </g>;
    })}
  </svg>;
}

function RecordBook({frame, frames, plot, choose, pause}: {
  frame: Census; frames: Census[]; plot: number | null; choose: (id: number | null) => void; pause: () => void;
}) {
  const [filter, setFilter] = useState<Filter>('Highlights');
  const [person, setPerson] = useState<number | null>(null);
  const {state, year} = frame;
  const shop = plot === null ? undefined : state.shops?.[plot];
  const residents = frame.living.filter(v => v.homePlotId === plot);
  const kinds: string[] = categories[filter];
  // Keep the last known record up to this year, including people since pruned from town state.
  // Key by occupant ID because the name generator can repeat a full name within one village.
  const people = useMemo(() => {
    const records = new Map<number, Census['living'][number]>();
    for (const f of frames.slice(0, year+1)) {
      for (const v of Object.values(f.state.villagers)) records.set(v.occupantId, v);
    }
    return records;
  }, [year, frames]);
  const [query, setQuery] = useState('');
  const matches = query.trim() ? [...people.values()].filter(v => v.name.toLowerCase().includes(query.trim().toLowerCase())) : [];
  const focus = person !== null && people.has(person) ? person : null;
  const subject = focus === null ? undefined : people.get(focus);
  const inspect = (id: number | null) => { pause(); setQuery(''); setPerson(id); };
  const news = focus !== null
    ? frames.slice(0, year+1).flatMap(f => f.events).filter(e => e.subjectId === focus || e.relatedIds.includes(focus)).reverse()
    : frame.events.filter(e => !kinds.length || kinds.includes(e.kind));
  if (focus === null && filter === 'Highlights') news.sort((a,b) => kinds.indexOf(a.kind)-kinds.indexOf(b.kind));
  return <section className="vc-records">
    <div className="vc-row"><h2>Village chronicle</h2>
      <select aria-label="Event category" value={filter} onChange={e => {inspect(null); setFilter(e.target.value as Filter);}}>
        {Object.keys(categories).map(k => <option key={k}>{k}</option>)}
      </select>
    </div>
    <input type="search" aria-label="Find a villager" placeholder="Find a villager, living or dead…" value={query}
      onFocus={pause} onChange={e => {setPerson(null); setQuery(e.target.value);}}/>
    {query.trim() && <div className="vc-house vc-results">{matches.length ? matches.map(v =>
      <button key={v.occupantId} onClick={() => inspect(v.occupantId)}>{v.name} · #{v.occupantId}{v.diedDay !== undefined ? ' †' : ''}</button>
    ) : 'No matches by this year.'}</div>}
    {plot !== null && !subject && <div className="vc-house">
      <div className="vc-row"><b>Plot {plot} · {residents.length} residents</b><button onClick={() => choose(null)}>Close ×</button></div>
      {shop && <div>{shop.trade} · {shop.keeperId === null ? 'closed' :
        <button onClick={() => inspect(shop.keeperId)}>{state.villagers[shop.keeperId]?.name} (keeper)</button>}</div>}
      {residents.map(v => <button key={v.occupantId} onClick={() => inspect(v.occupantId)}>{v.name} · {ageOf(v,state.lastSimDay)}</button>)}
    </div>}
    {subject && <div className="vc-house">
      <div className="vc-row"><b>{subject.name} · #{subject.occupantId}</b><button onClick={() => inspect(null)}>Back to year</button></div>
      {subject.race} · {subject.diedDay === undefined ? 'age ' : 'died at '}{ageOf(subject, subject.diedDay ?? state.lastSimDay)}
      {([['Parents',subject.parentIds],['Children',subject.childIds]] as const).map(([label,ids]) =>
        ids.length > 0 && <div key={label}>{label} · {ids.map(id => <button key={id} onClick={() => inspect(id)}>{people.get(id)?.name} #{id}</button>)}</div>)}
    </div>}
    {year === 0 && focus === null ? <p>At founding, {frame.living.length} people live in {frame.homes.size} homes. Select a plot to meet its residents. Select a name to read their history.</p> :
      news.length === 0 ? <p>No recorded events for this selection.</p> :
      <ol key={year + '-' + filter + '-' + focus}>{news.map(e => <li key={e.id}>
        <small>{focus !== null && <>Y{Math.ceil(e.day / DAYS_PER_YEAR)}<br/></>}D{(e.day-1)%DAYS_PER_YEAR+1}</small>
        <span>{e.summary}</span>
      </li>)}</ol>}
  </section>;
}

export default function VillageCentury() {
  const [village] = useState(foundVillage);
  const [frames, setFrames] = useState<Census[]>([]);
  const [year, setYear] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [plot, setPlot] = useState<number | null>(null);
  const [failure, setFailure] = useState('');

  // Let the browser paint between years. The playback clock is independent of generation.
  useEffect(() => {
    const series = yearsOfVillage(village.state);
    let timer: number;
    function next() {
      try {
        const step = series.next();
        if (step.done) return;
        setFrames(old => [...old, step.value]);
        timer = window.setTimeout(next, 0);
      } catch (error) {
        setFailure(String(error));
      }
    }
    timer = window.setTimeout(next, 0);
    return () => window.clearTimeout(timer);
  }, [village]);

  const ready = frames.length > year + 1;
  useEffect(() => {
    if (!playing || !ready) return;
    const timer = window.setTimeout(() => {
      setYear(year + 1);
      if (year === 99) setPlaying(false);
    }, speeds[speed]);
    return () => window.clearTimeout(timer);
  }, [playing, ready, speed, year]);

  const frame = frames[year];
  if (failure) return <p role="alert">Simulation stopped. {failure}</p>;
  if (!frame) return <p>Drawing the village…</p>;
  const { state, living, homes } = frame;
  const shops = Object.values(state.shops ?? {});
  const ruins = Object.values(state.buildingEvents ?? {}).filter(h => currentBuildingUse(h) === 'ruined').length;
  const founders = living.filter(v => village.state.villagers[v.occupantId]).length;
  const seek = (value: number) => { setPlaying(false); setYear(value); };
  const select = (id: number | null) => { setPlaying(false); setPlot(id); };
  const past = frames.slice(0,year+1);
  const ceiling = Math.max(100, ...past.map(f => f.living.length));
  return <main className="vc">
    <div className="vc-wrap">
      <header className="vc-row">
        <div><small>ARALIA · SEED {villageSeed}</small><h1>A village grows old</h1></div>
        <div className="vc-year"><small>YEAR</small> {year}</div>
      </header>
      <div className="vc-row vc-controls">
        <Button size="sm" onClick={() => { if(year === 100) setYear(0); setPlaying(!playing); }}>
          {year === 100 ? 'Replay' : playing ? 'Pause' : 'Play'}
        </Button>
        <button aria-label="Go to founding" onClick={() => seek(0)}>↤</button>
        <input aria-label="Year" type="range" min={0} max={frames.length-1} value={year} onChange={e => seek(Number(e.target.value))}/>
        <button onClick={() => seek(frames.length-1)}>{frames.length === 101 ? '100' : frames.length-1 + '…'}</button>
        <select aria-label="Speed" value={speed} onChange={e => setSpeed(Number(e.target.value))}>
          {['Slow','Normal','Fast','Rush'].map((s,i) => <option key={s} value={i}>{s}</option>)}
        </select>
      </div>
      <div className="vc-stats">
        {[[living.length,'Residents'],[homes.size,'Homes in use'],[ruins,'Ruins'],[shops.filter(s=>s.keeperId!==null).length,'Shops open'],[Math.round(state.prosperity ?? 50),'Prosperity']].map(([value,label]) =>
          <div key={label}><strong>{value}</strong>{label}</div>)}
      </div>
      <div className="vc-columns">
        <section>
          <Atlas demo={village.demo} frame={frame} selected={plot} select={select}/>
          <div className="vc-row vc-legend">
            <span>◆ Home</span><span>◆ Vacant</span><span>◆ Ruin</span><span>● Open shop</span>
            <select aria-label="Inspect plot" value={plot ?? ''} onChange={e => select(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Inspect plot</option>
              {village.demo.plan.plots.map(p => <option key={p.id} value={p.id}>#{p.id} · {p.role}</option>)}
            </select>
          </div>
          <div className="vc-trend">
            <svg viewBox="0 0 400 52" preserveAspectRatio="none" role="img" aria-label="Residents and occupied homes since founding">
              {[0,25,50,75,100].map(t => <path key={t} d={'M'+t*4+' 0v52'} stroke="#384643"/>)}
              {[false,true].map(home => <polyline key={String(home)} fill="none" stroke={home?'#8fd5af':'#f6dfb1'} strokeWidth="2"
                points={past.map(f => f.year*4+','+(50-48*(home?f.homes.size:f.living.length)/ceiling)).join(' ')}/>)}
            </svg>
            <div className="vc-row"><span>Residents {frames[0].living.length} → {living.length}</span><span>Homes {frames[0].homes.size} → {homes.size}</span></div>
          </div>
        </section>
        <aside>
          <div className="vc-tally">{state.totals?.births} births · {state.totals?.deaths} deaths · {frame.marriages} marriages<br/>{founders} founding residents still alive</div>
          <RecordBook key={plot} frame={frame} frames={frames} plot={plot} choose={select} pause={() => setPlaying(false)}/>
        </aside>
      </div>
      <footer>Year-end census · {past.reduce((sum,f) => sum + f.events.length,0).toLocaleString()} events since founding · Fixed street plan, changing households and shops. <a href="?phase=livingworld">Demo controls</a></footer>
    </div>
  </main>;
}
