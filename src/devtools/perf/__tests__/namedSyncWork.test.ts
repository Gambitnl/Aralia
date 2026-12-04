/** Checks that naming synchronous work preserves application outcomes and
 * uses the existing exclusive timeline, including nested/bypassed/failed work. */
import {afterEach,describe,expect,it} from 'vitest';
import {PerfSession} from '../perfSession';
import {beginNamedWork,connectNamedWork,endNamedWork,measureNamedWork} from '../namedSyncWork';
let release:(()=>void)|undefined;
afterEach(()=>{release?.();release=undefined;});
function fixture(){
 const f={now:100,on:true,clocks:0,rows:[] as Array<{name:string;start:number;end:number}>,costs:[] as number[]};
 release=connectNamedWork({enabled:()=>f.on,clock:()=>{f.clocks++;return f.now;},report:(name,start,end)=>{f.rows.push({name,start,end});},overhead:ms=>{f.costs.push(ms);}});
 return f;
}
describe('thin named synchronous-work bridge',()=>{
 it('is unconnected without loading a tracker and preserves return/error identity',()=>{
  expect(beginNamedWork('absent')).toBeNull();const value={same:true};let calls=0;
  expect(measureNamedWork('absent',()=>{calls++;return value;})).toBe(value);expect(calls).toBe(1);
  const error=Error('actual work');let seen:unknown;
  try{measureNamedWork('absent',()=>{throw error;});}catch(caught){seen=caught;}
  expect(seen).toBe(error);
 });
 it('records exact execution, bounded labels and one end only',()=>{
  const f=fixture(),token=beginNamedWork('x'.repeat(1000));f.now+=7;endNamedWork(token);endNamedWork(token);
  expect(f.rows).toEqual([{name:'x'.repeat(160),start:100,end:107}]);expect(f.costs).toHaveLength(2);
 });
 it('bypasses clocks and reports while still calling application work once',()=>{
  const f=fixture();f.on=false;const before=f.clocks;let calls=0;
  expect(measureNamedWork('disabled',()=>++calls)).toBe(1);expect(f.clocks).toBe(before);expect(f.rows).toEqual([]);
 });
 it('returns a Promise unchanged and times only synchronous construction',()=>{
  const f=fixture(),promise=Promise.resolve(7);
  expect(measureNamedWork('promise construction',()=>{f.now+=2;return promise;})).toBe(promise);
  expect(f.rows).toEqual([{name:'promise construction',start:100,end:102}]);
 });
 it('keeps the actual application error even when reporting throws',()=>{
  release=connectNamedWork({enabled:()=>true,clock:()=>100,report:()=>{throw Error('diagnostic');}});
  const error=Error('actual work');let seen:unknown;
  try{measureNamedWork('throwing',()=>{throw error;});}catch(caught){seen=caught;}
  expect(seen).toBe(error);
 });
 it('does not disconnect a replacement or send old tokens to it',()=>{
  const old:string[]=[],next:string[]=[];
  const stopOld=connectNamedWork({enabled:()=>true,clock:()=>100,report:name=>{old.push(name);}});
  const token=beginNamedWork('old');release=connectNamedWork({enabled:()=>true,clock:()=>100,report:name=>{next.push(name);}});
  stopOld();endNamedWork(token);measureNamedWork('new',()=>{});
  expect(old).toEqual([]);expect(next).toEqual(['new']);release();expect(beginNamedWork('released')).toBeNull();
 });
 it('cannot break application work when enabled, clock or bookkeeping callbacks fail',()=>{
  for(const sink of [{enabled:()=>{throw Error('enabled');},clock:()=>100},{enabled:()=>true,clock:()=>{throw Error('clock');}},{enabled:()=>true,clock:()=>100,overhead:()=>{throw Error('cost');}}]){
   release=connectNamedWork({...sink,report:()=>{}});expect(measureNamedWork('safe',()=>42)).toBe(42);release();
  }
 });
 it('prefers narrower named work over its parent and browser envelope without adding overlap',()=>{
  const session=new PerfSession('sync-proof','Synchronous scopes');let now=100;session.frame(now);
  release=connectNamedWork({enabled:()=>true,clock:()=>now,report:(name,start,end)=>session.recordOperation(name,end-start,end)});
  const app=beginNamedWork('App sync body');now+=5;
  measureNamedWork('current location',()=>{now+=5;});measureNamedWork('current NPCs',()=>{now+=15;});now+=5;endNamedWork(app);session.frame(150);
  let a=session.snapshot(150).attribution!;
  expect(a.outsideScriptMs).toBe(30);expect(a.unknownMs).toBe(20);
  expect(a.sources.find(s=>s.name==='current NPCs')?.ms).toBe(15);expect(a.sources.find(s=>s.name==='App sync body')?.ms).toBe(10);
  session.recordBrowserWork({startTime:100,duration:50,scripts:[{startTime:100,duration:50,sourceFunctionName:'performWorkUntilDeadline'}]});
  a=session.snapshot(150).attribution!;
  expect(a.outsideScriptMs).toBe(50);expect(a.unknownMs).toBe(0);expect(a.sources.find(s=>s.name==='React updates and scheduling')?.ms).toBe(20);
 });
});
