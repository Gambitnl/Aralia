/** Read-only collision observations must not become another way to change
 * accepted bodies. These cases protect ledger ownership and fresh snapshots. */
import {describe,it,expect} from 'vitest';
import {readActorSpaceSnapshot} from '../ActorPersonalSpaceContext';
import type {ActorBody} from '../actorPersonalSpace';

const body=():ActorBody=>({xM:470.9,yM:9.94,zM:456.8,heightM:1.97,radiusM:1.07,
 marginM:.01,yielding:false,footprint:{minXM:-.53,maxXM:.53,minZM:-.92,maxZM:.52,yawRad:.4}});

describe('readActorSpaceSnapshot',()=>{
 it('copies and freezes every exposed layer without freezing the movement owner',()=>{
  const original=body(),space=new Map([['player',original]]);
  const snapshot=readActorSpaceSnapshot(space);
  expect(snapshot).toEqual([{key:'player',body:original}]);
  expect(snapshot[0].body).not.toBe(original);
  expect(snapshot[0].body.footprint).not.toBe(original.footprint);
  for(const value of [snapshot,snapshot[0],snapshot[0].body,snapshot[0].body.footprint])expect(Object.isFrozen(value)).toBe(true);
  expect(Reflect.set(snapshot[0].body,'xM',0)).toBe(false);
  expect(Reflect.set(snapshot[0].body.footprint!,'maxXM',9)).toBe(false);
  expect(original.xM).toBe(470.9);expect(original.footprint!.maxXM).toBe(.53);
  expect(Object.isFrozen(original)).toBe(false);expect(Object.isFrozen(original.footprint)).toBe(false);
 });
 it('retains a past observation while a new read follows body and membership changes',()=>{
  const original=body(),space=new Map([['player',original]]);
  const first=readActorSpaceSnapshot(space);
  original.xM=471;original.footprint!.yawRad=1.1;
  space.set('resident:379:b4:head',{...body(),xM:475});space.delete('player');
  expect(first[0].body.xM).toBe(470.9);expect(first[0].body.footprint!.yawRad).toBe(.4);
  const next=readActorSpaceSnapshot(space);
  expect(next.map(row=>row.key)).toEqual(['resident:379:b4:head']);
  space.clear();expect(readActorSpaceSnapshot(space)).toEqual([]);
 });
 it('preserves missing and malformed measurements as evidence instead of repairing them',()=>{
  const bad={xM:NaN,yM:2,zM:3,heightM:-1,radiusM:0};
  const snapshot=readActorSpaceSnapshot(new Map([['unmeasured',bad]]));
  expect(snapshot[0].body).toEqual(bad);
  expect(Object.hasOwn(snapshot[0].body,'footprint')).toBe(false);
  expect(Number.isNaN(snapshot[0].body.xM)).toBe(true);
 });
});
