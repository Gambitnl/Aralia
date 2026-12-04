import React from 'react';
import {describe,expect,it} from 'vitest';
import {ReactRenderBoundary,ReactRenderCollector,reactRenderLines} from '../reactRenderProbe';

describe('optional committed React render evidence',()=>{
  it('keeps overlapping scopes separate and does not convert yielded elapsed time into work',()=>{
    const c=new ReactRenderCollector(true);
    c.record('app-root','mount',12,20,10,110);
    c.record('app-root','update',8,20,120,200);
    c.record('world3d-scene','nested-update',6,9,130,200);
    const r=c.read(210);
    expect(r.status).toBe('recorded');expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({scope:'app-root',commits:2,totalMs:20,meanMs:10,maxMs:12,mountMs:12,updateMs:8,lastStartMs:120,lastCommitMs:200});
    expect(r.rows[1]).toMatchObject({scope:'world3d-scene',totalMs:6,nestedUpdateMs:6});
    expect(reactRenderLines(r).join(' ')).toContain('Scopes may overlap');
    expect(reactRenderLines(r).join(' ')).toContain('Start-to-commit is not CPU duration');
  });
  it('exposes expensive scene children independently of their overlapping parent',()=>{
    const c=new ReactRenderCollector(true);
    c.record('world3d-scene','update',100,100,10,130);
    for(const scope of ['world3d-interiors','world3d-chunks','world3d-vegetation','world3d-agents','world3d-props'])
      c.record(scope,'update',20,20,15,130);
    const reading=c.read(140);
    expect(reading.rows).toHaveLength(6);
    expect(reading.rows.find(row=>row.scope==='world3d-scene')?.totalMs).toBe(100);
    expect(reading.rows.filter(row=>row.scope!=='world3d-scene').map(row=>row.totalMs)).toEqual([20,20,20,20,20]);
    expect(reactRenderLines(reading).join(' ')).toContain('React world3d-agents: 20.0 ms / 1 commit');
    expect(reactRenderLines(reading).join(' ')).toContain('Not additive to frame accounting');
  });
  it('ignores disabled, future and expired observations and rejects invalid input',()=>{
    let enabled=true;const c=new ReactRenderCollector(true,()=>enabled);
    c.record('app-root','update',3,0,100,110);
    c.record('performance-panel','update',4,0,200,210);
    c.record('unknown','update',4,0,100,110);
    c.record('app-root','update',NaN,0,100,110);
    c.record('app-root','update',-1,0,100,110);
    c.record('app-root','update',1,0,200,110);
    expect(c.read(150).rows.map(row=>row.scope)).toEqual(['app-root']);
    enabled=false;c.record('world3d-scene','update',50,0,120,130);
    expect(c.read(150)).toMatchObject({status:'bypassed',rows:[]});
    expect(reactRenderLines(c.read(150)).join(' ')).toContain('profiling boundaries remain mounted');
    enabled=true;expect(c.read(150).rows).toHaveLength(1);
    expect(c.read(10211)).toMatchObject({status:'waiting',rows:[]});
  });
  it('bounds retained events and keeps zero-duration commits as observations',()=>{
    const c=new ReactRenderCollector(true);
    for(let i=0;i<400;i++)c.record('app-root','update',0,0,i,i+1);
    expect(c.read(400).rows[0]).toMatchObject({commits:256,totalMs:0,meanMs:0,lastCommitMs:400});
    const off=new ReactRenderCollector(false);off.record('app-root','mount',10,0,0,10);
    expect(off.read(20)).toMatchObject({status:'off',rows:[]});expect(reactRenderLines(off.read(20))).toEqual([]);
  });
  it('returns the identical child element when the startup opt-in is absent',()=>{
    const child=<span>unchanged child</span>;
    expect(ReactRenderBoundary({id:'app-root',children:child})).toBe(child);
  });
});
