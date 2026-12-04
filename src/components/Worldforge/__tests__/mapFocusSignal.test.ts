/**
 * @file mapFocusSignal.test.ts — one-shot semantics of the cross-tree map-open signals.
 *
 * Both signals are module singletons: a producer (3D HUD button) sets a flag and
 * the next fresh map mount reads-and-clears it. The contract that matters is
 * "true at most once per request, and the two requests don't interfere."
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  requestMapCenterOnPlayer,
  consumeMapCenterOnPlayer,
  requestMapDrillToPlayerTown,
  consumeMapDrillToPlayerTown,
  requestMapDrillToGroundLocale,
  consumeMapDrillToGroundLocale,
  requestTerrainSurvey,
  consumeTerrainSurvey,
  subscribeTerrainSurvey,
  subscribeGroundLocaleMap,
  pendingExplicitMapOpening,
} from '../mapFocusSignal';

describe('mapFocusSignal', () => {
  beforeEach(() => {
    // Clear any stray request leaked from another test/order.
    consumeMapCenterOnPlayer();
    consumeMapDrillToPlayerTown();
    consumeMapDrillToGroundLocale();
    consumeTerrainSurvey();
  });

  it('defaults to not-wanted when nothing requested', () => {
    expect(consumeMapCenterOnPlayer()).toBe(false);
    expect(consumeMapDrillToPlayerTown()).toEqual({ wanted: false, burgId: null });
  });

  it('delivers the exact survey selection once to a mounted inspector and unsubscribes cleanly',()=>{
    let observed:unknown=null;
    const stop=subscribeTerrainSurvey(()=>{observed=consumeTerrainSurvey();});
    const request={worldSeed:2**32+42,cellId:9,sourceBurgId:7};
    requestTerrainSurvey(request);expect(observed).toBe(request);expect(consumeTerrainSurvey()).toBeNull();
    stop();observed=null;requestTerrainSurvey(request);expect(observed).toBeNull();expect(consumeTerrainSurvey()).toBe(request);
  });

  it('consumes the exact retained Local once without starting its walking capability',()=>{
    const request={worldSeed:42,cellId:9,source:{local:{} as never},requestWalk:()=>{throw Error('Inspection must not walk');}};
    requestMapDrillToPlayerTown(7);requestMapCenterOnPlayer();requestMapDrillToGroundLocale(request);
    expect(consumeMapDrillToGroundLocale()).toBe(request);expect(consumeMapDrillToGroundLocale()).toBeNull();
    expect(consumeMapCenterOnPlayer()).toBe(false);expect(consumeMapDrillToPlayerTown()).toEqual({wanted:false,burgId:null});
  });

  it('delivers a late fresh reader to an already mounted map without calling its walk capability',()=>{
    let observed:unknown=null;
    const stop=subscribeGroundLocaleMap(()=>{observed=consumeMapDrillToGroundLocale();});
    const request={worldSeed:42,cellId:9,source:{local:{} as never},requestWalk:()=>{throw Error('Reading cannot walk');}};
    requestMapDrillToGroundLocale(request);expect(observed).toBe(request);expect(consumeMapDrillToGroundLocale()).toBeNull();
    stop();observed=null;requestMapDrillToGroundLocale(request);expect(observed).toBeNull();expect(consumeMapDrillToGroundLocale()).toBe(request);
  });

  it.each(['center','town','terrain','reader'])('reader restoration cannot replace an explicit %s opening',kind=>{
    const fresh={worldSeed:42,cellId:9,source:{local:{} as never},requestWalk:()=>{throw Error('No walking');}};
    if(kind==='center')requestMapCenterOnPlayer();else if(kind==='town')requestMapDrillToPlayerTown(7);
    else if(kind==='terrain')requestTerrainSurvey({worldSeed:42,cellId:9});else requestMapDrillToGroundLocale(fresh);
    expect(pendingExplicitMapOpening()).toBe(kind);
    requestMapDrillToGroundLocale({...fresh,restoration:{frameKey:'saved-frame'}});
    expect(pendingExplicitMapOpening()).toBe(kind);
    expect(consumeMapDrillToGroundLocale()).toBe(kind==='reader'?fresh:null);
  });

  it('a newer restored session replaces an older restored capability without consuming explicit intent',()=>{
    const first={worldSeed:42,cellId:9,source:{local:{} as never},requestWalk:()=>{throw Error('Old callback');},restoration:{frameKey:'saved-frame'}};
    const second={...first,requestWalk:()=>{throw Error('New callback must not run during restore');}};
    requestMapDrillToGroundLocale(first);expect(pendingExplicitMapOpening()).toBeNull();
    requestMapDrillToGroundLocale(second);expect(consumeMapDrillToGroundLocale()).toBe(second);
  });

  it('drill request carries the burg id, true exactly once, then clears', () => {
    requestMapDrillToPlayerTown(588);
    expect(consumeMapDrillToPlayerTown()).toEqual({ wanted: true, burgId: 588 });
    expect(consumeMapDrillToPlayerTown()).toEqual({ wanted: false, burgId: null });
  });

  it.each(['center', 'town'])('a later %s opening discards an unconsumed Local capability', kind => {
    requestMapDrillToGroundLocale({worldSeed:42,cellId:9,source:{local:{} as never},requestWalk:()=>{throw Error('stale');}});
    if(kind==='center')requestMapCenterOnPlayer();else requestMapDrillToPlayerTown(7);
    expect(consumeMapDrillToGroundLocale()).toBeNull();
  });

  it('drill request without a burg id is still a request', () => {
    requestMapDrillToPlayerTown();
    expect(consumeMapDrillToPlayerTown()).toEqual({ wanted: true, burgId: null });
  });

  it('center request is true exactly once, then clears', () => {
    requestMapCenterOnPlayer();
    expect(consumeMapCenterOnPlayer()).toBe(true);
    expect(consumeMapCenterOnPlayer()).toBe(false);
  });

  it('the two signals are independent (drill does not set center, and vice versa)', () => {
    requestMapDrillToPlayerTown(7);
    expect(consumeMapCenterOnPlayer()).toBe(false);
    expect(consumeMapDrillToPlayerTown()).toEqual({ wanted: true, burgId: 7 });

    requestMapCenterOnPlayer();
    expect(consumeMapDrillToPlayerTown()).toEqual({ wanted: false, burgId: null });
    expect(consumeMapCenterOnPlayer()).toBe(true);
  });
});
