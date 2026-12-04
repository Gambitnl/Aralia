import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PerfSession } from '../perfSession';
import { explainSlowFrame, slowFrameReport } from '../slowFrameDiagnosis';
import { PerfOverlayView } from '../PerfOverlay';
import { acquirePerfSession, clearPerfSessions } from '../perfRegistry';
import { budgetMsFor } from '../diagnose';
import { ReactRenderCollector } from '../reactRenderProbe';

afterEach(()=>{cleanup();clearPerfSessions();localStorage.clear();vi.restoreAllMocks();});
function windowFor(ms=50) {
  const s=new PerfSession('test','Test');s.frame(100);
  for(let i=1;i<=4;i++){const start=100+(i-1)*ms;s.recordRenderWindow(start,start+ms/2);s.frame(start+ms);}
  return s.snapshot(100+4*ms);
}
describe('sub-40 FPS explanation contract',()=>{
  it('shows exact retained-interval browser evidence directly in the compact card without adding its costs',()=>{
    localStorage.setItem('aralia.perfHud','panel');localStorage.setItem('aralia.perfPanelSize','minified');
    const session=acquirePerfSession('retained-browser-ui','Retained browser evidence');session.frame(100);
    session.recordSevereBrowserFrame(102,1490,[{name:'setTimeout: generateTownPlan in townEngine.ts',ms:1320}]);
    session.frame(1600);const reading=session.snapshot(1800);
    const baseline=explainSlowFrame({...reading,severeFrames:[]})!;
    const explanation=explainSlowFrame(reading)!;
    expect(explanation.context.join('\n')).toContain('1490.0 ms overlaps this interval');
    expect(explanation.context.join('\n')).toContain('generateTownPlan in townEngine.ts: 1320.0 ms/report');
    expect(explanation.context.join('\n')).toContain('not additive');
    expect(explanation.accounting).toBe(baseline.accounting);
    expect(explanation.contributors).toEqual(baseline.contributors);
    expect(slowFrameReport(reading).join('\n')).toContain('1320.0 ms/report');
    vi.spyOn(session,'snapshot').mockReturnValue(reading);render(React.createElement(PerfOverlayView));
    expect(screen.getByTestId('perf-slow-explanation').textContent).toContain('generateTownPlan in townEngine.ts');
    expect(screen.getByText('Reported browser script: setTimeout: generateTownPlan in townEngine.ts: 1320.0 ms/report').closest('details')).toBeNull();
    expect(screen.getByText(/Browser report page-time 102\.0–1592\.0/).closest('details')).toBeNull();
  });
  it('does not substitute an older severe frame browser report for the latest interval',()=>{
    const session=new PerfSession('exact-browser','Exact browser');session.frame(100);session.frame(1600);
    const reading=session.snapshot(1800);
    reading.severeFrames![0].atMs=1599;
    reading.severeFrames![0].browserFrames=[{startMs:102,durationMs:1490,overlapMs:1490,parts:[{name:'stale script',ms:1000}]}];
    expect(explainSlowFrame(reading)!.context.join('\n')).not.toContain('stale script');
  });
  it('shows a matching browser report with no named scripts without inventing a contributor',()=>{
    const session=new PerfSession('unnamed-browser','Unnamed browser');session.frame(100);
    session.recordSevereBrowserFrame(102,1490,[]);session.frame(1600);
    const explanation=explainSlowFrame(session.snapshot(1800))!;
    expect(explanation.context.join('\n')).toContain('No named script durations in this browser report');
    expect(explanation.contributors).toEqual([]);
  });
  it('keeps the current phase readable when the five worst history entries are all older and longer',()=>{
    localStorage.setItem('aralia.perfHud','panel');localStorage.setItem('aralia.perfPanelSize','minified');
    const session=acquirePerfSession('latest-phase-ui','Latest captured phase');let at=100;session.frame(at);
    const costs=session.snapshot(at).costs.lastSecond;
    for(const delta of [2000,3000,4000,5000,6000]){
      session.recordCpuFrame(70);session.recordFrameParts([],costs,['Renderer phases (older): setup 999.0 ms'],at);
      at+=delta;session.frame(at);
    }
    const note='Renderer phases (current output): setup 40.0 ms before method; method 10.0 ms; other span 0.0 ms (nested, not additive).';
    const upload='Slow buffer write #7 (positions): 4.0 ms; allocation age unknown.';
    session.recordCpuFrame(50);session.recordFrameParts([{name:'draw: 634 objects → output',ms:50}],costs,[note,upload],at);
    at+=1500;session.frame(at);const reading=session.snapshot(at+200);
    expect(reading.severeFrames!.some(frame=>frame.atMs===at)).toBe(false);
    const explanation=explainSlowFrame(reading)!;
    expect(explanation.context).toContain(note);
    expect(explanation.context).toContain(upload);
    expect(explanation.context.join(' ')).not.toContain('(older)');
    expect(explanation.accounting).toContain('one completed interval');
    expect(slowFrameReport(reading).join('\n')).toContain(note);
    expect(slowFrameReport(reading).join('\n')).toContain(upload);
    vi.spyOn(session,'snapshot').mockReturnValue(reading);render(React.createElement(PerfOverlayView));
    expect(screen.getByTestId('perf-slow-explanation').textContent).toContain(note);
  });
  it('shows only phase notes from the exact retained callback without changing its accounting',()=>{
    localStorage.setItem('aralia.perfHud','panel');
    localStorage.setItem('aralia.perfPanelSize','minified');
    const session=acquirePerfSession('phase-context-ui','Captured phases');
    session.frame(100);session.recordCpuFrame(50);
    const note='Renderer phases (output): setup 40.0 ms before method; method 10.0 ms (nested, not additive).';
    session.recordFrameParts([{name:'draw: 634 objects → output',ms:50}],session.snapshot(100).costs.lastSecond,[note],100);
    session.frame(1600);const reading=session.snapshot(1800);
    delete reading.recentSlowFrame!.notes; // Older snapshots rely on exact-frame history fallback.
    reading.severeFrames!.push({...reading.severeFrames![0],atMs:1500,notes:['Renderer phases (stale): setup 999.0 ms']});
    const baseline=explainSlowFrame({...reading,severeFrames:[]})!;
    const explanation=explainSlowFrame(reading)!;
    expect(explanation.context).toContain(note);
    expect(explanation.context.join(' ')).not.toContain('stale');
    expect(explanation.accounting).toBe(baseline.accounting);
    expect(explanation.contributors).toEqual(baseline.contributors);
    expect(slowFrameReport(reading).join('\n')).toContain(note);
    vi.spyOn(session,'snapshot').mockReturnValue(reading);
    render(React.createElement(PerfOverlayView));
    expect(screen.getByTestId('perf-slow-explanation').textContent).toContain(note);
  });
  it('labels severe captured parts as one callback rather than rolling per-frame averages',()=>{
    localStorage.setItem('aralia.perfHud','panel');
    localStorage.setItem('aralia.perfPanelSize','minified');
    const session=acquirePerfSession('severe-compact-ui','Severe captured scene');
    session.frame(536150.9);session.recordCpuFrame(17053.2);
    const parts=[{name:'draw: 634 objects → output',ms:11633.7},
      {name:'draw: 634 objects → ½ target',ms:5194.9},
      {name:'draw: 634 objects → 2048×2048 target',ms:183.7}];
    session.recordFrameParts(parts,session.snapshot(536150.9).costs.lastSecond,[],536150.9);
    session.frame(553204.1);
    const reading=session.snapshot(553404.1),report=slowFrameReport(reading).join('\n');
    expect(explainSlowFrame(reading)?.retained).toBe(true);
    vi.spyOn(session,'snapshot').mockReturnValue(reading);
    render(React.createElement(PerfOverlayView));
    for(const label of ['Scene draw · output','Scene draw · ½ target','Scene draw · 2048×2048 target'])
      expect(screen.getByText(label)).toBeTruthy();
    for(const cost of ['11633.7 ms captured','5194.9 ms captured','183.7 ms captured'])
      expect(screen.getByText(cost)).toBeTruthy();
    const card=screen.getByTestId('perf-slow-explanation');
    expect(card.textContent).toContain('elapsed ms in one render callback');
    expect(card.textContent).toContain('not additive frame time');
    expect(card.textContent).not.toContain('separate rolling ms/sample');
    expect(card.textContent).toContain('current FPS unavailable');
    for(const part of parts){
      expect(screen.getByTitle(part.name).textContent).toContain(part.name);
      expect(report).toContain(`${part.name}: ${part.ms.toFixed(1)} ms in the captured callback`);
    }
    expect(slowFrameReport(reading).join('\n')).toBe(report);
  });
  it('shows readable compact labels while retaining exact source evidence and costs',()=>{
    localStorage.setItem('aralia.perfHud','panel');
    localStorage.setItem('aralia.perfPanelSize','minified');
    const session=acquirePerfSession('readable-ui','Readable scene');
    const reading={...windowFor(),id:session.id,label:session.label};
    reading.cpuParts=[{name:'draw: 634 objects → output',ms:15.8},
      {name:'draw: 634 objects → ½ target',ms:6.9},
      {name:'draw: 634 objects → 2048×2048 target',ms:4.9}];
    reading.attribution!.sources=[
      {name:'MessagePort message: performWorkUntilDeadline in chunk-GUQHL3N7.js:150:33',ms:7.5,source:'event'},
      {name:'Worker message: riverLiveClient.ts:64:27',ms:1.9,source:'event'},
      {name:'setInterval: tick in PerfOverlay.tsx:1728:26',ms:.5,source:'event'},
    ];
    vi.spyOn(session,'snapshot').mockReturnValue(reading);
    const report=slowFrameReport(reading).join('\n');
    render(React.createElement(PerfOverlayView));
    for(const label of ['Scene draw · output','Scene draw · ½ target','Scene draw · 2048×2048 target',
      'Scheduler callback','River reply handler','Tracker polling']) expect(screen.getByText(label)).toBeTruthy();
    for(const cost of ['15.8 ms/sample','6.9 ms/sample','4.9 ms/sample','7.5 ms/frame','1.9 ms/frame','0.5 ms/frame'])
      expect(screen.getByText(cost)).toBeTruthy();
    for(const name of [...reading.cpuParts.map(row=>row.name),...reading.attribution!.sources.map(row=>row.name)]){
      expect(screen.getByTitle(name).textContent).toContain(name);
      expect(report).toContain(name);
    }
    expect(slowFrameReport(reading).join('\n')).toBe(report);
  });
  it('keeps contributor rows available while a polling update changes only their costs',async()=>{
    localStorage.setItem('aralia.perfHud','panel');
    localStorage.setItem('aralia.perfPanelSize','minified');
    const session=acquirePerfSession('stable-label-ui','Stable labels');
    const raw='draw: 634 objects → output';
    let reading={...windowFor(),id:session.id,label:session.label,cpuParts:[{name:raw,ms:8.1}]};
    vi.spyOn(session,'snapshot').mockImplementation(()=>reading);
    render(React.createElement(PerfOverlayView));
    const row=screen.getByTitle(raw).parentElement;
    reading={...reading,cpuParts:[{name:raw,ms:8.2}]};
    await waitFor(()=>expect(screen.getByText('8.2 ms/sample')).toBeTruthy());
    expect(screen.getByTitle(raw).parentElement).toBe(row);
    expect(row?.isConnected).toBe(true);
  });
  it('exports committed React subtree durations as overlapping page-wide context without altering unknown time',()=>{
    const s=windowFor(),before=explainSlowFrame(s)!.accounting,c=new ReactRenderCollector(true);
    c.record('app-root','mount',12,20,100,150);c.record('world3d-scene','update',8,9,110,150);
    s.reactRender=c.read(200);
    const e=explainSlowFrame(s)!,report=slowFrameReport(s).join('\n');
    expect(e.accounting).toBe(before);expect(e.accounting).toContain('coverage gap 25.0');
    expect(e.context.join(' ')).toContain('page-wide, up to10 s / at most256 observations');expect(e.context.join(' ')).toContain('Scopes may overlap');
    expect(report).toContain('React app-root: 12.0 ms / 1 commit;');expect(report).toContain('React world3d-scene: 8.0 ms / 1 commit;');
    expect(report).toContain('Start-to-commit is not CPU duration');expect(report).not.toContain('render 20.0');
    s.reactRender={status:'off',windowMs:10000,rows:[]};
    s.attribution!.sources=[{name:'MessagePort performWorkUntilDeadline',source:'event',ms:10}];
    expect(explainSlowFrame(s)!.investigation.join(' ')).toContain('optional React subtree profiling');
  });
  it('exports every retained hole once while keeping only two on the compact card',()=>{
    const s=windowFor();
    s.attribution!.gaps=Array.from({length:5},(_,i)=>({startMs:100+i*50,endMs:125+i*50,durationMs:25,frameMs:50,
      timerObservations:{intervalMs:25,insideCount:0,beforeMs:99+i*50}}));
    const e=explainSlowFrame(s)!,visible=e.investigation.join('\n'),report=slowFrameReport(s).join('\n');
    expect(e.investigation.filter(line=>line.startsWith('Uncovered page-time'))).toHaveLength(2);
    expect(visible).toContain('two largest of 5 retained');expect(visible).toContain('not all uncovered time');
    expect(report.match(/INVESTIGATE Uncovered page-time/g)).toHaveLength(5);
    for(let i=0;i<5;i++)expect(report).toContain(`Uncovered page-time ${(100+i*50).toFixed(1)}–${(125+i*50).toFixed(1)}`);
    expect(report).toContain('before @299.0 (-1.0 ms); after not observed');
    expect(e.accounting).toContain('coverage gap 25.0');expect(e.status).toBe('incomplete');
    s.frame={...s.frame,meanMs:16,fps:62.5};expect(slowFrameReport(s)).toEqual([]);
  });
  it('publishes hole-specific timer bounds without treating responsive points as idle duration',()=>{
    const s=windowFor(),gap=s.attribution!.gaps![0];
    gap.timerObservations={intervalMs:25,beforeMs:gap.startMs-2,afterMs:gap.endMs+3,insideCount:2,firstInsideMs:gap.startMs+5,lastInsideMs:gap.endMs-5};
    const e=explainSlowFrame(s)!,text=e.investigation.join(' ');
    expect(text).toContain('2 inside hole');expect(text).toContain('(-2.0 ms)');expect(text).toContain('(+3.0 ms)');
    expect(text).toContain('not idle duration');expect(e.accounting).toContain('coverage gap 25.0');expect(e.status).toBe('incomplete');
    expect(slowFrameReport(s).join(' ')).toContain('observed timer points');
    gap.timerObservations={intervalMs:25,insideCount:0,beforeMs:gap.startMs-1};
    expect(explainSlowFrame(s)!.investigation.join(' ')).toContain('after not observed');
  });
  it('shows each helper cost once in supporting evidence while exporting every submission group',()=>{
    const s=windowFor(),name='world3d:post:SMAA input composite [within edge stage → SMAANode.edges]';
    s.renderWork={supported:true,frames:4,groups:[{name,ms:6,calls:1},{name:'terrain',ms:3,calls:10}]};
    const e=explainSlowFrame(s)!;
    expect(e.context.filter(line=>line.includes(name))).toHaveLength(1);
    expect(e.context.join(' ')).toContain('6.00 ms / 1.00 calls');
    expect(e.context.join(' ')).toContain('terrain: 3.0 ms CPU');
    expect(slowFrameReport(s).join('\n')).toContain('OBJECT SUBMISSION '+name+': 6.000 ms');
  });
  it('headlines dominant missing evidence instead of a small named render cost',()=>{
    const s=windowFor();s.cpuParts=[{name:'Small render part',ms:2}];
    Object.assign(s.attribution!,{callbackMs:10,unknownMs:40});
    const e=explainSlowFrame(s)!;
    expect(e.summary).toContain('Unattributed elapsed time is the largest matched bucket (40.0 ms/frame)');
    expect(e.summary).toContain('main cause remains unresolved');
    expect(e.summary).not.toContain('Small render part');
    expect(e.contributors.join(' ')).toContain('Small render part');
    expect(e.status).toBe('incomplete');
    expect(slowFrameReport(s).join(' ')).toContain(e.summary);
  });
  it('does not headline a gap smaller than the matched render work',()=>{
    const s=windowFor();s.cpuParts=[{name:'Measured render cost',ms:35}];
    Object.assign(s.attribution!,{callbackMs:35,unknownMs:15});
    expect(explainSlowFrame(s)!.summary).toContain('Largest measured matched bucket: render callbacks/submission (35.0 ms/frame)');
    expect(explainSlowFrame(s)!.summary).not.toContain('largest matched bucket');
  });
  it('headlines the native matched page-work bucket rather than stale startup pass or GPU/span windows',()=>{
    const s=windowFor(51.5);s.cpuParts=[{name:'draw: 604 objects → output',ms:474.9}];s.cpuMs=100.5;s.gpu.meanMs=34;
    s.spans=[{name:'Old scene callback',ms:600}];
    Object.assign(s.attribution!,{callbackMs:18.9,outsideScriptMs:22.8,browserRenderingMs:.2,unknownMs:9.6});
    s.attribution!.sources=[{name:'React scheduler',source:'event',ms:15.6},{name:'Timer',source:'event',ms:3.6}];
    const e=explainSlowFrame(s)!;
    expect(e.summary).toContain('Largest measured matched bucket: other page work (22.8 ms/frame)');
    expect(e.summary).not.toMatch(/474[.]9|Old scene callback|GPU work/);
    expect(e.contributors.join(' ')).toContain('474.9 ms/present sample');
    expect(e.contributors.join(' ')).toContain('React scheduler: 15.6 ms/frame');
    expect(e.context.join(' ')).toContain('GPU 34.0 ms');expect(e.accounting).toContain('coverage gap 9.6');
    Object.assign(s.attribution!,{callbackMs:2,outsideScriptMs:3,browserRenderingMs:37,unknownMs:9.5});
    expect(explainSlowFrame(s)!.summary).toContain('browser rendering (37.0 ms/frame)');
  });
  it('exposes sampled stack evidence without subtracting it from unmatched time, and exports it after recovery',()=>{
    const snapshot=windowFor();
    snapshot.jsProfile={surfaceId:snapshot.id,status:'complete',startMs:100,endMs:300,intervalMs:8,samples:20,gapSamples:3,missingStackSamples:1,observedGaps:2,
      stacks:[{name:'promiseContinuation @local.ts:5:2',samples:2}]};
    const before=explainSlowFrame(windowFor())!;
    const explanation=explainSlowFrame(snapshot)!;
    expect(explanation.accounting).toBe(before.accounting);
    expect(explanation.investigation).toEqual(before.investigation);
    expect(explanation.context.join(' ')).toContain('promiseContinuation');
    expect(explanation.context.join(' ')).toContain('not CPU duration');
    expect(slowFrameReport(snapshot).join(' ')).toContain('SAMPLED JS');
    snapshot.frame={...snapshot.frame,meanMs:16,fps:62.5};
    expect(explainSlowFrame(snapshot)).toBeNull();
    expect(slowFrameReport(snapshot).join(' ')).toContain('promiseContinuation');
  });
  it('does not label a conditional rolling render-part sample as matched per-frame time',()=>{
    const s=windowFor();s.cpuParts=[{name:'draw: 576 objects → output',ms:665.5}];
    const e=explainSlowFrame(s)!;
    expect(e.contributors[0]).toContain('665.5 ms/present sample');
    expect(e.contributors[0]).toContain('separate rolling window');
    expect(e.contributors[0]).not.toContain('ms/frame');
    expect(e.accounting).toContain('render 25.0');expect(e.accounting).not.toContain('665.5');
  });

  it('explains a zero-frame reset from the actual captured interval without inventing live FPS or GPU work',()=>{
    const s=new PerfSession('held','Held');s.frame(100);
    s.recordCpuFrame(75);
    s.recordFrameParts([{name:'GTAO',ms:70}],s.snapshot(100).costs.lastSecond,[],100);
    s.frame(1600);
    const snapshot=s.snapshot(2200),e=explainSlowFrame(snapshot)!;
    expect(snapshot.frame.samples).toBe(0);expect(e.retained).toBe(true);
    expect(e.summary).toContain('current FPS unavailable');expect(e.summary).toContain('1500.0 ms');
    expect(e.accounting).toContain('100.0–1600.0');expect(e.contributors.join(' ')).toContain('GTAO: 70.0 ms');
    expect(e.investigation.join(' ')).toContain('excluded from rolling FPS');
    expect(e.context.join(' ')).toContain('does not establish ongoing CPU/GPU work');
    expect(slowFrameReport(snapshot)[0]).toContain('RECENT SLOW FRAME EVIDENCE');
    s.frame(1616);expect(explainSlowFrame(s.snapshot(1616))).toBeNull();
    s.suspend();expect(explainSlowFrame(s.snapshot(2200))).toBeNull();
  });

  it('keeps recent excluded-interval evidence outside disclosures even when the stored UI is a pill',()=>{
    localStorage.setItem('aralia.perfHud','pill');
    vi.spyOn(performance,'now').mockReturnValue(10_000);
    const s=acquirePerfSession('held-ui','Held UI');s.frame(8300);s.recordCpuFrame(80);s.frame(9800);
    render(React.createElement(PerfOverlayView));
    const card=screen.getByTestId('perf-slow-explanation');
    expect(card.textContent).toContain('RECENT SLOW FRAME · current FPS unavailable');
    expect(card.textContent).toContain('1500.0 ms');expect(card.closest('details')).toBeNull();
    expect(localStorage.getItem('aralia.perfHud')).toBe('pill');
    const sampler=screen.getByText('Investigate uncovered JS (optional sampling)').closest('details')!;
    expect(card.compareDocumentPosition(sampler) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps smaller full-screen effects visible below the top three groups and exports every group',()=>{
    const s=windowFor();
    s.renderWork={supported:true,frames:4,groups:[
      {name:'buildings',ms:12,calls:500},{name:'shadows',ms:8,calls:400},{name:'terrain',ms:3,calls:10},
      {name:'unnamed QuadMesh / BufferGeometry / NodeMaterial (GTAO)',ms:.2,calls:1},
      {name:'unnamed QuadMesh / BufferGeometry / NodeMaterial (SMAANode.weights)',ms:.004,calls:.25},
      {name:'world3d:post:SMAA input composite',ms:.03,calls:2},
      {name:'small named prop',ms:.001,calls:1},
    ]};
    const e=explainSlowFrame(s)!,line=e.context.find(x=>x.startsWith('Full-screen submissions'))!;
    expect(line).toContain('GTAO: 0.20 ms / 1.00 calls');
    expect(line).toContain('SMAANode.weights: <0.01 ms / 0.25 calls');
    expect(line).toContain('world3d:post:SMAA input composite: 0.03 ms / 2.00 calls');
    expect(line).toContain('Not additive to frame accounting');
    const report=slowFrameReport(s).join('\n');
    expect(report).toContain('OBJECT SUBMISSION small named prop: 0.001 ms');
    expect(report).toContain('4 rolling frames, nested render context');
    expect(report.match(/^OBJECT SUBMISSION /gm)).toHaveLength(7);
  });

  it('moves only the tracker with focused arrow keys, clamps it and resets through docking',()=>{
    localStorage.setItem('aralia.perfHud','panel');
    const s=acquirePerfSession('move-slow','Move slow'),now=performance.now();
    vi.spyOn(performance,'now').mockReturnValue(now);
    for(let i=0;i<5;i++)s.frame(now-200+i*50);
    render(React.createElement(PerfOverlayView));
    const panel=screen.getByTestId('perf-panel'),diagnosis=screen.getByTestId('perf-slow-explanation');
    vi.spyOn(panel,'getBoundingClientRect').mockReturnValue({left:900,top:900,width:420,height:600} as DOMRect);
    const gameKeys=vi.fn();window.addEventListener('keydown',gameKeys);
    try {
      const handle=screen.getByRole('button',{name:'Move performance monitor freely'});
      fireEvent.keyDown(handle,{key:'ArrowRight'});
      expect(panel.dataset.dock).toBe('free');
      expect(parseFloat(panel.style.left)).toBeLessThanOrEqual(window.innerWidth-20);
      expect(parseFloat(panel.style.top)).toBeLessThanOrEqual(window.innerHeight-180);
      expect(gameKeys).not.toHaveBeenCalled();
      expect(screen.getByTestId('perf-slow-explanation')).toBe(diagnosis);
      fireEvent.keyDown(handle,{key:'a'});expect(gameKeys).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button',{name:'Move performance monitor to left'}));
      expect(panel.dataset.dock).toBe('left');expect(panel.style.left).toBe('10px');
      expect(screen.getByTestId('perf-slow-explanation')).toBe(diagnosis);
    } finally {window.removeEventListener('keydown',gameKeys);}
  });

  it('isolates a single pointer handle gesture and stops moving after release',()=>{
    localStorage.setItem('aralia.perfHud','panel');
    const s=acquirePerfSession('drag-slow','Drag slow'),now=performance.now();
    vi.spyOn(performance,'now').mockReturnValue(now);
    for(let i=0;i<5;i++)s.frame(now-200+i*50);
    render(React.createElement(PerfOverlayView));
    const panel=screen.getByTestId('perf-panel'),handle=screen.getByRole('button',{name:'Move performance monitor freely'});
    vi.spyOn(panel,'getBoundingClientRect').mockReturnValue({left:100,top:100,width:340,height:500} as DOMRect);
    const pointer=(type:string,values:Record<string,number>)=>{
      const event=new Event(type,{bubbles:true,cancelable:true});Object.assign(event,values);fireEvent(handle,event);
    };
    pointer('pointerdown',{button:2,pointerId:2,clientX:200,clientY:200});
    pointer('pointermove',{pointerId:2,clientX:300,clientY:200});expect(panel.dataset.dock).toBe('right');
    pointer('pointerdown',{button:0,pointerId:1,clientX:200,clientY:200});
    pointer('pointermove',{pointerId:2,clientX:600,clientY:600});expect(panel.dataset.dock).toBe('right');
    pointer('pointermove',{pointerId:1,clientX:400,clientY:250});
    expect(panel.dataset.dock).toBe('free');expect(panel.style.left).toBe('300px');expect(panel.style.top).toBe('150px');
    pointer('pointerup',{pointerId:1});pointer('pointermove',{pointerId:1,clientX:500,clientY:400});
    expect(panel.style.left).toBe('300px');expect(screen.getByTestId('perf-slow-explanation')).toBeTruthy();
  });

  it('uses measured submission groups when pass and CPU rolling samples are absent',()=>{
    const s=windowFor();s.cpuParts=[];s.cpuMs=null;
    s.renderWork={supported:true,frames:4,groups:[{name:'unnamed QuadMesh / BufferGeometry / NodeMaterial',ms:20,calls:1}]};
    const e=explainSlowFrame(s)!;
    expect(e.summary).not.toContain('No named cost yet');
    expect(e.summary).toContain('render callbacks/submission (25.0 ms/frame)');
    expect(e.contributors).toContain('Render callbacks/submission: 25.0 ms/frame (matched timeline)');
    expect(e.context.join(' ')).toContain('Full-screen submissions (nested CPU elapsed, per frame)');
    expect(e.context.join(' ')).toContain('20.00 ms / 1.00 calls');
    expect(slowFrameReport(s).join(' ')).toContain('OBJECT SUBMISSION unnamed QuadMesh');
    s.attribution=undefined;
    expect(explainSlowFrame(s)!.summary).toContain('Largest measured object-submission group: unnamed QuadMesh');
  });

  it('preserves center placement when a slow diagnosis is explicitly collapsed and reopened',()=>{
    localStorage.setItem('aralia.perfHud','panel');
    const s=acquirePerfSession('dock-slow','Dock slow');const now=performance.now();vi.spyOn(performance,'now').mockReturnValue(now);
    for(let i=0;i<5;i++)s.frame(now-200+i*50);
    render(React.createElement(PerfOverlayView));
    fireEvent.click(screen.getByRole('button',{name:'Move performance monitor to left'}));
    fireEvent.click(screen.getByRole('button',{name:'Move performance monitor to center'}));
    expect(screen.getByTestId('perf-panel').dataset.dock).toBe('center');
    expect(screen.getByTestId('perf-panel').style.transform).toBe('translateX(-50%)');
    fireEvent.click(screen.getByRole('button',{name:'Collapse performance monitor'}));
    expect(screen.queryByTestId('perf-panel')).toBeNull();
    fireEvent.click(screen.getByTitle('Performance (Alt+P)'));
    expect(screen.getByTestId('perf-panel').dataset.dock).toBe('center');
    expect(screen.getByTestId('perf-slow-explanation')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Move performance monitor to right'}));
    expect(screen.getByTestId('perf-panel').dataset.dock).toBe('right');
    expect(screen.getByTestId('perf-panel').style.transform).toBe('');
  });
  it('Alt+P collapses and explicitly reopens a slow diagnosis',()=>{
    localStorage.setItem('aralia.perfHud','panel');
    const s=acquirePerfSession('key-slow','Key slow');const now=performance.now();vi.spyOn(performance,'now').mockReturnValue(now);
    for(let i=0;i<5;i++)s.frame(now-200+i*50);
    render(React.createElement(PerfOverlayView));fireEvent.keyDown(window,{key:'p',altKey:true});
    expect(screen.queryByTestId('perf-panel')).toBeNull();
    fireEvent.keyDown(window,{key:'p',altKey:true});
    expect(screen.getByTestId('perf-slow-explanation')).toBeTruthy();
    expect(screen.getByRole('button',{name:'Collapse performance monitor'})).toBeTruthy();
  });

  for(const meanMs of [25,25.00001,25.01,25.04,25.1,50]){
    it('keeps the raw threshold logical at '+meanMs+' ms/frame',()=>{
      const s=windowFor(meanMs),e=explainSlowFrame(s);
      if(meanMs===25){expect(e).toBeNull();return;}
      expect(e).not.toBeNull();expect(e!.summary).not.toMatch(/^40[.]0 FPS|; 0[.]0 ms over/);
      if(meanMs<25.03)expect(e!.summary).toContain('<40 FPS; <0.1 ms over');
      if(meanMs===50)expect(e!.summary).toContain('20.0 FPS; 25.0 ms over');
    });
  }

  it('keeps the responsible code unresolved even when a task envelope fills the remaining timeline',()=>{
    const s=windowFor();s.attribution!.outsideScriptMs=25;s.attribution!.unknownMs=0;
    s.attribution!.sources=[{name:'Long main-thread task (source unavailable)',ms:25,source:'task'}];
    const e=explainSlowFrame(s)!;
    expect(e.accounting).toContain('other page work 25.0');expect(e.accounting).toContain('coverage gap 0.0');
    expect(e.investigation.join(' ')).toContain('script/microtask/native/browser shares remain unresolved');
    expect(e.status).toBe('incomplete');expect(slowFrameReport(s).join(' ')).toContain('not a named root cause');
  });
  it('shows tracker clocks as page-wide context without changing frame accounting or hiding smaller report clocks',()=>{
    const s=windowFor();const before=explainSlowFrame(s)!.accounting;
    s.toolOverhead=[{kind:'probe',totalMs:90,calls:100,meanMs:.9,windowMs:10000},{kind:'HUD sampling',totalMs:60,calls:10,meanMs:6,windowMs:10000},{kind:'React render',totalMs:30,calls:10,meanMs:3,windowMs:10000},{kind:'inventory',totalMs:2,calls:2,meanMs:1,windowMs:10000}];
    const e=explainSlowFrame(s)!;
    expect(e.accounting).toBe(before);expect(e.context.join(' ')).toContain('page-wide, up to10 s');
    expect(e.context.join(' ')).toContain('probe 90.0 ms');expect(e.context.join(' ')).toContain('excludes clock-call/layout/paint cost');
    expect(e.context.join(' ')).not.toContain('inventory 2.0');
    expect(slowFrameReport(s).join(' ')).toContain('TOOL CLOCK inventory: 2.0 ms / up to 10 s');
    s.toolOverhead=[];expect(explainSlowFrame(s)?.context.join(' ')).toContain('zero overhead is not established');
  });
  for (const unavailable of [undefined,{writeText:vi.fn().mockRejectedValue(new Error('denied'))}]) {
    it('exposes a selectable full report when clipboard is '+(unavailable?'rejected':'missing'),async()=>{
      const descriptor=Object.getOwnPropertyDescriptor(navigator,'clipboard');
      Object.defineProperty(navigator,'clipboard',{value:unavailable,configurable:true});
      try {
        localStorage.setItem('aralia.perfHud','panel');
        const s=acquirePerfSession('copy-slow','Copy slow scene');const now=performance.now();vi.spyOn(performance,'now').mockReturnValue(now);
        for(let i=0;i<5;i++)s.frame(now-200+i*50);
        render(React.createElement(PerfOverlayView));
        fireEvent.click(screen.getByRole('button',{name:'copy'}));
        const report=await screen.findByRole('textbox',{name:'Performance report text'});
        expect((report as HTMLTextAreaElement).value).toContain('SUB-40 FPS DIAGNOSIS');
        expect((report as HTMLTextAreaElement).value).toContain('Uncovered page-time');
        expect(screen.queryByRole('button',{name:'copied'})).toBeNull();
        fireEvent.click(screen.getByRole('button',{name:'Dismiss report'}));
        expect(screen.queryByRole('textbox',{name:'Performance report text'})).toBeNull();
      } finally { if(descriptor)Object.defineProperty(navigator,'clipboard',descriptor);else Reflect.deleteProperty(navigator,'clipboard'); }
    });
  }
  it('reports copied only after the browser write resolves',async()=>{
    const descriptor=Object.getOwnPropertyDescriptor(navigator,'clipboard');
    let finish!:()=>void;const writeText=vi.fn((_text:string)=>new Promise<void>(resolve=>{finish=resolve;}));
    Object.defineProperty(navigator,'clipboard',{value:{writeText},configurable:true});
    try {
      localStorage.setItem('aralia.perfHud','panel');const s=acquirePerfSession('copy-ok','Copy working');const now=performance.now();vi.spyOn(performance,'now').mockReturnValue(now);
      for(let i=0;i<5;i++)s.frame(now-200+i*50);render(React.createElement(PerfOverlayView));
      fireEvent.click(screen.getByRole('button',{name:'copy'}));
      expect(screen.queryByRole('button',{name:'copied'})).toBeNull();
      expect(writeText.mock.calls[0][0]).toContain('SUB-40 FPS DIAGNOSIS');
      expect((screen.getByRole('textbox',{name:'Performance report text'}) as HTMLTextAreaElement).value).toContain('SUB-40 FPS DIAGNOSIS');
      expect(screen.getByText('Report ready to select. Clipboard write pending.')).toBeTruthy();
      finish();await waitFor(()=>expect(screen.getByRole('button',{name:'copied'})).toBeTruthy());
      expect((screen.getByRole('textbox',{name:'Performance report text'}) as HTMLTextAreaElement).value).toBe(writeText.mock.calls[0][0]);
      expect(screen.getByText('Report ready to select. Clipboard result is shown on the copy button.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button',{name:'Dismiss report'}));
      expect(screen.queryByRole('textbox',{name:'Performance report text'})).toBeNull();
    } finally { if(descriptor)Object.defineProperty(navigator,'clipboard',descriptor);else Reflect.deleteProperty(navigator,'clipboard'); }
  });
  it('distinguishes a sufficient measured budget overrun from an overrun still dependent on missing evidence',()=>{
    const s=windowFor();
    expect(explainSlowFrame(s)?.context.join(' ')).toContain('remaining evidence is needed');
    s.attribution!.callbackMs=35;s.attribution!.unknownMs=15;
    const e=explainSlowFrame(s)!;
    expect(e.context.join(' ')).toContain('Covered elapsed work alone exceeds the 25 ms budget: 35.0 ms/frame');
    expect(e.context.join(' ')).toContain('Resource saturation is not established');
    expect(e.status).toBe('incomplete');expect(e.accounting).toContain('coverage gap 15.0');
  });
  it('exposes input coverage limits and queue/presentation context without claiming that context as work',()=>{
    const s=windowFor();s.inputTiming={coverage:'event-timing-16ms',events:[{name:'Input click dispatch',atMs:200,processingMs:12,queueMs:18,presentationTailMs:24}]};
    const e=explainSlowFrame(s)!;
    expect(e.context.join(' ')).toContain('total latency >=16 ms');
    expect(e.context.join(' ')).toContain('12.0 ms processing; 18.0 ms input queue; ~24.0 ms presentation tail');
    expect(e.accounting).toContain('coverage gap 25.0');
    expect(slowFrameReport(s).join(' ')).toContain('separate context, not additive CPU');
    s.inputTiming.coverage='unavailable';
    expect(explainSlowFrame(s)?.context.join(' ')).toContain('missing reports do not rule out input work');
  });
  it('publishes responsiveness instants without declaring uncovered duration idle or explained',()=>{
    const s=windowFor();s.attribution!.responsiveness={intervalMs:25,framesWithHeartbeat:2,observedBeats:2};
    s.attribution!.gaps![0].frameHeartbeatAtMs=[135];
    const e=explainSlowFrame(s)!;
    expect(e.context.join(' ')).toContain('Page heartbeat ran in 2/4 matched frames');
    expect(e.investigation.join(' ')).toContain('containing frame responsive @135.0 ms');
    expect(e.accounting).toContain('coverage gap 25.0');expect(e.status).toBe('incomplete');
    expect(slowFrameReport(s).join(' ')).toContain('responsive @135.0');
  });
  it('reveals a current threshold failure even when the stored layout is hidden',()=>{
    localStorage.setItem('aralia.perfHud','hidden');
    const s=acquirePerfSession('hidden-slow','Hidden slow scene');const now=performance.now();
    for(let i=0;i<5;i++)s.frame(now-200+i*50);
    render(React.createElement(PerfOverlayView));
    expect(screen.getByTestId('perf-slow-explanation')).toBeTruthy();
    expect(localStorage.getItem('aralia.perfHud')).toBe('hidden');
  });
  it('only diagnoses live throughput strictly below40FPS, including a preliminary first interval',()=>{
    expect(budgetMsFor('40',windowFor().vsync)).toBe(25);
    expect(explainSlowFrame(windowFor(25))).toBeNull();expect(explainSlowFrame(windowFor(16))).toBeNull();
    const s=windowFor();s.frame.samples=1;expect(explainSlowFrame(s)?.status).toBe('incomplete');
    s.live=false;expect(explainSlowFrame(s)).toBeNull();
  });
  it('exposes actual uncovered timestamps and next investigation instead of fabricating an idle/GPU cause',()=>{
    const s=windowFor();s.cpuParts=[{name:'draw: town output',ms:25}];
    const e=explainSlowFrame(s)!;
    expect(e.accounting).toContain('coverage gap 25.0');
    expect(e.investigation.join(' ')).toContain('Uncovered page-time');
    expect(e.investigation.join(' ')).toContain('not an established cause');
    expect(e.investigation.join(' ')).toContain('Next:');
    expect(slowFrameReport(s).join('\n')).toContain('INVESTIGATE');
    expect(e.status).toBe('incomplete');
  });
  it('shows named group timing as nested context and never assumes triangle share is CPU share',()=>{
    const s=windowFor();s.renderWork={supported:true,frames:4,groups:[{name:'building',ms:14,calls:700}]};
    const e=explainSlowFrame(s)!;
    expect(e.context.join(' ')).toContain('building: 14.0 ms CPU / 700 object submissions');
    expect(e.accounting).not.toContain('14.0');
  });
  it('recognizes a slow GPU clock and a named callback without hiding them behind a small draw',()=>{
    const s=windowFor();s.cpuMs=4;s.cpuParts=[{name:'draw',ms:3}];s.gpu.meanMs=34;
    expect(explainSlowFrame(s)?.summary).toContain('render callbacks/submission (25.0 ms/frame)');
    expect(explainSlowFrame(s)?.context.join(' ')).toContain('GPU 34.0 ms');
    s.attribution=undefined;
    expect(explainSlowFrame(s)?.summary).toContain('GPU work exceeds 25 ms');
    s.gpu.meanMs=2;s.spans=[{name:'physics update',ms:40}];
    expect(explainSlowFrame(s)?.summary).toContain('physics update');
    expect(explainSlowFrame(s)?.context.join(' ')).toContain('nested CPU');
  });
  it('includes zero-work frames in group averages and clears them when measurement resets',()=>{
    const s=new PerfSession('x','X');s.frame(100);s.frame(150);
    s.recordRenderWork([{name:'tree',ms:20,calls:8}],true,150);s.recordRenderWork([],true,200);
    expect(s.snapshot(200).renderWork?.groups[0]).toEqual({name:'tree',ms:10,calls:4});
    s.reset();expect(s.snapshot(200).renderWork?.groups).toEqual([]);
  });
  it('keeps the complete diagnosis outside disclosures in compact mode and overrides a pill only while slow',()=>{
    localStorage.setItem('aralia.perfHud','pill');
    const s=acquirePerfSession('slow-ui','Slow scene');const now=performance.now();
    for(let i=0;i<5;i++)s.frame(now-200+i*50);
    render(React.createElement(PerfOverlayView));
    const explanation=screen.getByTestId('perf-slow-explanation');
    expect(explanation.closest('details')).toBeNull();
    expect(screen.getByTestId('perf-panel')).toBeTruthy();
    fireEvent.click(screen.getByRole('button',{name:'Minify performance monitor'}));
    expect(screen.getByTestId('perf-panel').dataset.minified).toBe('true');
    expect(screen.getByTestId('perf-slow-explanation')).toBeTruthy();
    expect(screen.getByText('Missing evidence / next investigation')).toBeTruthy();
    const record=screen.getByRole('link',{name:'Investigation record · measured controls and limits'});
    expect(record.closest('[data-testid="perf-slow-explanation"]')).toBeTruthy();
    expect(record.getAttribute('href')).toMatch(/docs\/architecture\/domains\/perf-tools\.md#agent-readable-diagnosis-below-40-fps$/);
    expect(record.getAttribute('target')).toBe('_blank');
    expect(slowFrameReport(s.snapshot(now)).join(' ')).toContain('SUB-40 FPS DIAGNOSIS');
  });
});
