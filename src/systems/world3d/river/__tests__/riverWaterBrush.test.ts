import {describe,expect,it} from 'vitest';
import {planWaterBrush} from '../riverWaterBrush';

const fixture = ()=>({
  grid:{nx:20,nz:20,dx:.5,x0:-5,z0:0},
  h:new Float64Array(400), bed:new Float64Array(400),canDepositWater:()=>true,
});

describe('developer water in the live reach',()=>{
  it.each([['square',64],['circle',52],['strip',16]] as const)('distributes exact cubic metres over a %s', (shape,count)=>{
    const field=fixture();
    const {change,depth}=planWaterBrush(field,{kind:'add',x:0,z:5,shape,radius:2,volume:8});
    expect(change.cells).toBe(count);
    expect(change.volume).toBeCloseTo(8,9);
    expect(depth.reduce((a,b)=>a+b)*.25).toBeCloseTo(8,9);
    expect(field.h.some(Boolean)).toBe(false);
  });
  it('keeps a sub-cell strip on coarse floodwater local and volume correct',()=>{
    const field=fixture();
    field.grid.dx=2;
    const {change}=planWaterBrush(field,{kind:'add',shape:'strip',radius:1,x:1,z:6,volume:8});
    expect(change).toMatchObject({cells:1,depth:2,volume:8,nearEdge:true});
  });
  it('changes only the face-connected body and never overdraws shallow cells',()=>{
    const field=fixture();
    field.h[210]=1;field.h[211]=.2;field.h[232]=2;
    const hit={kind:'level' as const,x:0,z:5};
    const lower=planWaterBrush(field,{...hit,delta:-.5});
    expect(lower.change.volume).toBeCloseTo(-.175);
    expect(lower.depth[211]).toBe(0);
    expect(lower.depth[232]).toBe(2);
    expect(planWaterBrush(field,{...hit,delta:.4}).change.volume).toBeCloseTo(.2);
  });
  it('rejects dry grabs, excessive and off-grid stamps before mutating anything',()=>{
    const field=fixture();
    expect(()=>planWaterBrush(field,{kind:'level',x:0,z:5,delta:1})).toThrow(/wet/);
    const add={kind:'add',shape:'square',x:0,z:5,radius:1,volume:100} as const;
    expect(()=>planWaterBrush(field,add)).toThrow(/deep/);
    expect(()=>planWaterBrush(field,{...add,x:4.7})).toThrow(/inside/);
    expect(field.h.some(Boolean)).toBe(false);
  });
});
