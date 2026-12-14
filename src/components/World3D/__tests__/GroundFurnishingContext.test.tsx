/** Mounted building-style consumers must not redraw for callback-only clock
 * changes, while clicks still use committed current state and access rules. */
import React, {memo, Suspense, useContext} from 'react';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {GroundFurnishingContext, StableGroundFurnishingProvider} from '../GroundFurnishingContext';
import type {FurnishingPick} from '../groundFurnishingInteraction';

afterEach(cleanup);
type Value=NonNullable<React.ContextType<typeof GroundFurnishingContext>>;
const origin={x:0,z:0};
const pick={siteId:'fixture-site'} as FurnishingPick;

describe('committed building interaction context',()=>{
  it('keeps memoized buildings quiet on clock-only callback changes and dispatches current handlers',()=>{
    const calls=vi.fn();let renders=0;
    const Building=memo(()=>{renders++;const value=useContext(GroundFurnishingContext)!;
      return <button onClick={()=>value.onSelect?.(pick)}>Examine fixture</button>;});
    const children=<Building/>;
    const view=(tick:number)=><StableGroundFurnishingProvider value={{origin,onSelect:()=>calls(tick)}}>{children}</StableGroundFurnishingProvider>;
    const root=render(view(1));root.rerender(view(2));root.rerender(view(3));
    expect(renders).toBe(1);
    fireEvent.click(screen.getByRole('button',{name:'Examine fixture'}));expect(calls).toHaveBeenCalledExactlyOnceWith(3);
  });

  it('publishes availability and real visual/source changes instead of retaining stale permissions',()=>{
    let current:Value|null=null;let renders=0;
    const Building=memo(()=>{renders++;current=useContext(GroundFurnishingContext);return null;});const children=<Building/>;
    const first=vi.fn(),second=vi.fn();
    const root=render(<StableGroundFurnishingProvider value={{origin,onDoor:first}}>{children}</StableGroundFurnishingProvider>);
    const retained=current!.onDoor!;
    root.rerender(<StableGroundFurnishingProvider value={{origin,onDoor:second}}>{children}</StableGroundFurnishingProvider>);
    retained(pick);expect(second).toHaveBeenCalledExactlyOnceWith(pick);expect(first).not.toHaveBeenCalled();expect(renders).toBe(1);
    root.rerender(<StableGroundFurnishingProvider value={{origin,focusedFurnishingId:'new-focus'}}>{children}</StableGroundFurnishingProvider>);
    expect(current!.onDoor).toBeUndefined();expect(current!.focusedFurnishingId).toBe('new-focus');
    retained(pick);expect(second).toHaveBeenCalledTimes(1);expect(renders).toBe(2);
    const nextOrigin={x:10,z:20};root.rerender(<StableGroundFurnishingProvider value={{origin:nextOrigin}}>{children}</StableGroundFurnishingProvider>);
    expect(current!.origin).toBe(nextOrigin);expect(renders).toBe(3);
  });

  it('forwards resident and entrance actions, preserving return values and thrown errors',async()=>{
    const holder={current:null as Value|null};const Building=()=>{holder.current=useContext(GroundFurnishingContext);return null;};
    const onResident=vi.fn(),onReviewEntrance=vi.fn(()=>{throw new Error('existing refusal');}),onSelect=vi.fn(async()=>42);
    render(<StableGroundFurnishingProvider value={{origin,onResident,onReviewEntrance,onSelect}}><Building/></StableGroundFurnishingProvider>);
    const read=()=>null;holder.current!.onResident!(read);expect(onResident).toHaveBeenCalledExactlyOnceWith(read);
    expect(()=>holder.current!.onReviewEntrance!(pick)).toThrow('existing refusal');expect(await holder.current!.onSelect!(pick)).toBe(42);
  });

  it('publishes replacement door, source, market and registration owners',()=>{
    let current:Value|null=null;let renders=0;
    const Building=memo(()=>{renders++;current=useContext(GroundFurnishingContext);return null;});const children=<Building/>;
    const root=render(<StableGroundFurnishingProvider value={{origin}}>{children}</StableGroundFurnishingProvider>);
    const registerResident:Value['registerResident']=()=>()=>{};
    // Only identity matters here; these detached owners are never invoked.
    const doors={} as NonNullable<Value['doors']>,marketLife={} as NonNullable<Value['marketLife']>;
    const residentLife:NonNullable<Value['residentLife']>={readObservation:()=>null};
    let value:Value={origin};
    for(const patch of [{registerResident},{doors},{marketLife},{residentLife}]){
      value={...value,...patch};root.rerender(<StableGroundFurnishingProvider value={value}>{children}</StableGroundFurnishingProvider>);
      for(const key of Object.keys(patch) as (keyof Value)[])expect(current![key]).toBe(value[key]);
    }
    expect(renders).toBe(5);
  });

  it('does not expose an uncommitted suspended render through retained actions',()=>{
    const calls=vi.fn();const retainedHolder={fn:undefined as Value['onSelect']};const waiting=new Promise<void>(()=>{});
    const Building=memo(()=>{retainedHolder.fn=useContext(GroundFurnishingContext)!.onSelect;return null;});
    function MaybeSuspend({suspend}:{suspend:boolean}){if(suspend)throw waiting;return null;}
    const view=(tick:number,suspend=false)=><Suspense fallback={<span>Pending</span>}><StableGroundFurnishingProvider value={{origin,onSelect:()=>calls(tick)}}><Building/><MaybeSuspend suspend={suspend}/></StableGroundFurnishingProvider></Suspense>;
    const root=render(view(1));const committed=retainedHolder.fn!;root.rerender(view(2,true));
    expect(screen.getByText('Pending')).toBeTruthy();committed(pick);expect(calls).toHaveBeenCalledExactlyOnceWith(1);
  });
});
