/** A nearby household must not disappear behind retained neighbors after a street walk. */
import {describe, expect, it, vi} from 'vitest';
import {selectInteriorBodyKeys, selectResidentBodiesForTick, type InteriorBodyCandidate} from '../InteriorOccupants';

const eye = {x: 0, y: 0, z: 0};
const resident = (key: string, x: number, extra: Partial<InteriorBodyCandidate> = {}): InteriorBodyCandidate =>
  ({key, x, y: 0, z: 0, interiorOwned: true, ...extra});

describe('nearby residents while the camera surveys the town', () => {
  const acceptedFeet = {x: 0, y: 0, z: 0};
  const overview = {x: 100, y: 100, z: 0};

  it('keeps the physically reached keeper eligible without moving them to the overhead camera', () => {
    const people = [resident('keeper', 2), resident('camera-neighbor', 100, {y:100})];
    const before = structuredClone(people);
    expect([...selectInteriorBodyKeys(people, overview, new Set(), 10, acceptedFeet)]).toEqual(['keeper']);
    expect(people).toEqual(before);
  });

  it('keeps close contact bodies ahead of ten farther commuters within the same ten-body cap', () => {
    const walkers = Array.from({length:10}, (_,i) => resident('walker-'+i, 12+i/10, {moving:true}));
    const selected = selectInteriorBodyKeys([...walkers, resident('keeper',2)], overview,
      new Set(walkers.map(p=>p.key)), 10, acceptedFeet);
    expect(selected.size).toBe(10);
    expect(selected.has('keeper')).toBe(true);
    expect(selected.has('walker-9')).toBe(false);
  });

  it('does not swap physical neighbors when only camera visibility changes', () => {
    const people = Array.from({length:12}, (_,i)=>resident('neighbor-'+i, 6+i/10, {inView:i>5}));
    const first=selectInteriorBodyKeys(people, eye, new Set(), 10, acceptedFeet);
    const turned=selectInteriorBodyKeys(people.map(p=>({...p,inView:!p.inView})), overview, new Set(),10,acceptedFeet);
    expect([...turned]).toEqual([...first]);
  });

  it('retains the existing full-height entry/exit radii around accepted feet', () => {
    const selected=selectInteriorBodyKeys([resident('new-far',19),resident('held',23),
      resident('held-far',25),resident('other-height',0,{y:25})],overview,new Set(['held','held-far']),10,acceptedFeet);
    expect([...selected]).toEqual(['held']);
  });

  it('uses the existing camera-only behavior until actual finite feet are available', () => {
    const people=[resident('near-camera',2),resident('far',100)];
    expect([...selectInteriorBodyKeys(people,eye,new Set(),10,{x:NaN,y:0,z:0})]).toEqual(['near-camera']);
  });
});

describe('nearby household body budget after walking between buildings', () => {
  it('admits the reached host before ten retained distant neighbors without raising the cap', () => {
    const neighbors = Array.from({length: 10}, (_, i) => resident('neighbor-' + i, 12 + i / 10));
    const selected = selectInteriorBodyKeys([...neighbors, resident('reached-host', 2)], eye,
      new Set(neighbors.map(person => person.key)));
    expect(selected.size).toBe(10);
    expect(selected.has('reached-host')).toBe(true);
    expect(selected.has('neighbor-9')).toBe(false);
  });

  it('gives a visible resident the final slot before an absent retained OUT placeholder', () => {
    const selected = selectInteriorBodyKeys([
      resident('absent-neighbor', 1, {interiorOwned: false}), resident('at-home', 3),
    ], eye, new Set(['absent-neighbor']), 1);
    expect([...selected]).toEqual(['at-home']);
  });

  it('retains a body through small distance jitter instead of swapping equally near people', () => {
    const selected = selectInteriorBodyKeys([resident('new-neighbor', 4.6), resident('held', 5)],
      eye, new Set(['held']), 1);
    expect([...selected]).toEqual(['held']);
  });

  it('keeps a real moving person identifiable ahead of idle residents while refusing absent motion', () => {
    const selected = selectInteriorBodyKeys([
      resident('idle', 2), resident('walking', 16, {moving: true}),
      resident('absent-motion', 1, {moving: true, interiorOwned: false}),
    ], eye, new Set(['idle', 'absent-motion']), 1);
    expect([...selected]).toEqual(['walking']);
  });
});


describe('current-view residents under a full body budget', () => {
  it('keeps the visible host instead of spending all slots on retained neighbors behind the camera', () => {
    const neighbors = Array.from({length: 7}, (_, i) => resident('behind-' + i, 7 + i / 10, {inView: false}));
    const family = Array.from({length: 3}, (_, i) => resident('family-' + i, 10 + i / 10, {inView: true}));
    const previous = new Set([...neighbors, ...family].map(person => person.key));
    const selected = selectInteriorBodyKeys([...neighbors, ...family, resident('visible-host', 12, {inView: true})], eye, previous);
    expect(selected.size).toBe(10);
    expect(selected.has('visible-host')).toBe(true);
    expect(family.every(person => selected.has(person.key))).toBe(true);
    expect(neighbors.filter(person => selected.has(person.key))).toHaveLength(6);
  });

  it('retains a real moving person ahead of idle visible people without admitting an absent placeholder', () => {
    const selected = selectInteriorBodyKeys([
      resident('visible-idle', 2, {inView: true}),
      resident('walking', 16, {inView: false, moving: true}),
      resident('absent', 1, {inView: true, interiorOwned: false}),
    ], eye, new Set(), 1);
    expect([...selected]).toEqual(['walking']);
  });

  it('keeps the existing enter and exit radii even for a visible resident', () => {
    const selected = selectInteriorBodyKeys([
      resident('visible-distant', 25, {inView: true}),
      resident('new-outside-enter-radius', 19, {inView: true}),
      resident('retained-within-exit-radius', 23, {inView: false}),
    ], eye, new Set(['retained-within-exit-radius']));
    expect([...selected]).toEqual(['retained-within-exit-radius']);
  });
});


describe('candidate work at the 2 Hz body selection tick', () => {
  const at = (x: number, y = 0, z = 0) => ({x, y, z});
  const figure = (key: string, attrs: {
    market?: ReturnType<typeof at>; retained?: ReturnType<typeof at>; target?: ReturnType<typeof at>; outside?: boolean;
  } = {}) => ({key, doorPosition: at(200), ...attrs});
  type Figure = ReturnType<typeof figure>;

  const readers = () => ({
    marketPosition: vi.fn((f: Figure) => f.market),
    retainedPosition: vi.fn((f: Figure) => f.retained),
    location: vi.fn((f: Figure) => f.outside ? null : f),
    indoorMotion: vi.fn((f: Figure) => f.target ? {position: f.target, moving: true} : null),
    streetMotion: vi.fn((f: Figure) => f.target ? {position: f.target, moving: true} : null),
    inView: vi.fn(() => true),
  });

  it('only skips definitely outside feet; preserves XYZ, hysteresis, fallback, and first street sample', () => {
    const people = [
      figure('street-sample', {retained: at(0, 24), target: eye, outside: true}),
      figure('new-boundary', {retained: at(18), target: eye}),
      figure('held-near', {retained: at(23.9), target: at(180)}),
      figure('street-rejected', {retained: at(25), target: eye, outside: true}),
      figure('near-street-unknown', {target: at(2), outside: true}),
      figure('near-indoor-unknown', {target: at(3)}),
    ];
    const previous = new Set(['street-sample', 'held-near']);
    const calls = readers();
    const picked = selectResidentBodiesForTick(people, eye, previous, at(NaN), calls);

    expect([...picked]).toEqual(['near-street-unknown', 'near-indoor-unknown', 'held-near']);
    expect(calls.indoorMotion.mock.calls.map(([f]) => f.key)).toEqual(['held-near', 'near-indoor-unknown']);
    expect(calls.streetMotion.mock.calls.map(([f]) => f.key)).toEqual(['street-sample', 'near-street-unknown']);
    expect(calls.inView).toHaveBeenCalledTimes(3);
    expect(calls.marketPosition).toHaveBeenCalledTimes(people.length);
  });

  it('reserves the first ten observed market residents in figure order, without calculating their indoor motion', () => {
    const people = [
      figure('outside-first', {market: at(100), outside: true}),
      ...Array.from({length: 9}, (_, i) => figure('market-' + i, {market: at(100 + i), retained: at(2)})),
      figure('market-overflow', {market: at(2), retained: at(200), target: eye}),
      figure('regular-near', {target: eye}),
    ];
    const calls = readers();
    const picked = selectResidentBodiesForTick(people, eye, new Set(), eye, calls);

    expect([...picked]).toEqual(people.slice(0, 10).map(f => f.key));
    expect(calls.marketPosition).toHaveBeenCalledTimes(people.length);
    expect(calls.streetMotion).toHaveBeenCalledExactlyOnceWith(people[0]);
    expect(calls.indoorMotion.mock.calls.every(([f]) => !people.slice(0, 10).includes(f))).toBe(true);
  });

  it('uses the single market observation over a nearby retained foot', () => {
    const people = [figure('merchant', {market: at(180), retained: at(2)}), figure('walker', {retained: at(2)})];
    const calls = readers();
    expect([...selectResidentBodiesForTick(people, eye, new Set(), eye, calls)]).toEqual(['merchant', 'walker']);
    expect(calls.marketPosition).toHaveBeenCalledTimes(2);
    expect(calls.indoorMotion.mock.calls.map(([f]) => f.key)).toEqual(['walker']);
  });
});
