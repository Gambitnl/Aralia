import { describe, expect, it } from 'vitest';
import { foundVillage, yearsOfVillage } from '../history';
import { DAYS_PER_YEAR } from '../../../../systems/worldforge/townsim/constants';

describe('Village century', () => {
  it('retains the complete daily story, balances each census and replays the same village', () => {
    const { state, demo } = foundVillage();
    const frames = Array.from(yearsOfVillage(state));
    expect(frames).toHaveLength(101);
    const all = frames.flatMap(frame => frame.events);
    const last = frames[100];
    expect(last.state.lastSimDay).toBe(36500);
    expect(all.length).toBeGreaterThan(last.state.chronicle.events.length);
    expect(all.map(e => e.id)).toEqual(Array.from({ length: last.state.chronicle.nextEventId-1 }, (_,i) => i+1));
    expect(last.marriages).toBe(all.filter(e => e.kind === 'marriage').length);
    expect(last.state.totals).toEqual({
      births: all.filter(e => e.kind === 'birth').length,
      deaths: all.filter(e => e.kind === 'death').length,
    });
    const plots = new Set(demo.plan.plots.map(p => p.id));
    for (const {state: town, year, events, living, homes} of frames) {
      expect(events.every(e => e.day > (year-1)*DAYS_PER_YEAR && e.day <= year*DAYS_PER_YEAR)).toBe(true);
      expect(living.length).toBe(frames[0].living.length + town.totals!.births - town.totals!.deaths);
      expect([...homes].every(p => plots.has(p))).toBe(true);
      for (const {keeperId} of Object.values(town.shops ?? {})) {
        if (keeperId !== null) expect(living.some(v => v.occupantId === keeperId)).toBe(true);
      }
    }
    const replay = Array.from(yearsOfVillage(foundVillage().state));
    expect(replay.flatMap(f => f.events)).toEqual(all);
    expect(replay[100].state).toEqual(last.state);
    expect(state.lastSimDay).toBe(0);
    expect(state.chronicle.events).toHaveLength(0);
  }, 60000);
});
