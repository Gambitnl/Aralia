import {describe,expect,it} from 'vitest';
import {FrameAttribution} from '../frameAttribution';

describe('matched frame interval attribution',()=>{
  it('carries a claim across disjoint frame ranges without losing child ownership',()=>{
    const a=new FrameAttribution();
    for(const start of [100,200,300]) a.recordFrame(start,start+50);
    a.recordCallback(110,120);a.recordCallback(140,210);a.recordCallback(240,310);
    a.recordWork('whole operation',100,350,'operation');
    a.recordWork('child operation',125,135,'operation');
    const r=a.read(350)!;
    expect(r.frames).toBe(3);expect(r.callbackMs).toBe(50/3);
    expect(r.sources.find(row=>row.name==='child operation')?.ms).toBe(10/3);
    expect(r.sources.find(row=>row.name==='whole operation')?.ms).toBe(90/3);
    expect(r.outsideScriptMs).toBe(100/3);expect(r.unknownMs).toBe(0);
    expect(r.gaps).toEqual([]);
  });
  it('preserves every uncovered fragment when claims straddle separate frames',()=>{
    const a=new FrameAttribution();
    a.recordFrame(100,150);a.recordFrame(200,250);a.recordFrame(300,350);
    a.recordCallback(110,120);a.recordCallback(140,210);a.recordCallback(240,310);
    a.recordWork('cross-frame work',125,225,'operation');
    const r=a.read(350)!;
    expect(r.gaps).toEqual([
      {startMs:310,endMs:350,durationMs:40,frameMs:50},
      {startMs:225,endMs:240,durationMs:15,frameMs:50},
      {startMs:100,endMs:110,durationMs:10,frameMs:50},
      {startMs:120,endMs:125,durationMs:5,frameMs:50},
    ]);
    expect(r.callbackMs).toBe(50/3);expect(r.outsideScriptMs).toBe(30/3);
    expect(r.unknownMs).toBe(70/3);
  });
  it('locates nearest outside and distinct inside timer points without filling the hole',()=>{
    const a=new FrameAttribution();a.recordFrame(100,200);a.recordCallback(100,120);
    for(const at of [90,118,205,150,125,180,230,150])a.recordHeartbeat(at,25);
    const r=a.read(210)!;
    expect(r.gaps![0].timerObservations).toEqual({intervalMs:25,beforeMs:118,afterMs:205,insideCount:3,firstInsideMs:125,lastInsideMs:180});
    expect(r.unknownMs).toBe(80);expect(r.callbackMs).toBe(20);
  });
  it('keeps missing timer sides missing and rejects future/reset points',()=>{
    const a=new FrameAttribution();a.recordFrame(100,150);a.recordHeartbeat(125,25);a.recordHeartbeat(250,25);
    expect(a.read(150)!.gaps![0].timerObservations).toEqual({intervalMs:25,insideCount:1,firstInsideMs:125,lastInsideMs:125});
    a.clear(150);a.recordFrame(150,200);
    expect(a.read(200)!.gaps![0].timerObservations).toBeUndefined();
    expect(a.read(200)!.unknownMs).toBe(50);
  });
  it('recomputes timer bounds when late work shrinks or fills a hole',()=>{
    const a=new FrameAttribution();a.recordFrame(100,200);a.recordCallback(100,120);
    for(const at of [110,130,170,210])a.recordHeartbeat(at,25);
    expect(a.read(220)!.gaps![0].timerObservations?.insideCount).toBe(2);
    a.recordWork('late named work',120,160,'browser');
    const r=a.read(220)!;
    expect(r.gaps![0].timerObservations).toEqual({intervalMs:25,beforeMs:130,afterMs:210,insideCount:1,firstInsideMs:170,lastInsideMs:170});
    expect(r.unknownMs).toBe(40);
    a.recordWork('late remaining work',160,200,'browser');expect(a.read(220)!.gaps).toEqual([]);
  });
  it('records responsiveness in the containing frame without turning gaps into idle time',()=>{
    const a=new FrameAttribution();a.recordFrame(100,180);a.recordCallback(100,130);
    a.recordWork('heartbeat callback',150,151,'event');a.recordHeartbeat(150.5,25);
    a.recordAnimationWait(120,180);
    const r=a.read(180)!;
    expect(r.unknownMs).toBe(49);expect(r.outsideScriptMs).toBe(1);
    expect(r.responsiveness).toEqual({intervalMs:25,framesWithHeartbeat:1,observedBeats:1});
    expect(r.gaps).toHaveLength(2);
    for(const gap of r.gaps!){
      expect(gap.frameHeartbeatAtMs).toEqual([150.5]);
      expect(150.5>gap.startMs&&150.5<gap.endMs).toBe(false);
    }
  });
  it('does not infer blockage from absent beats or reuse reset/future/invalid responsiveness evidence',()=>{
    const a=new FrameAttribution();a.recordFrame(100,150);
    expect(a.read(150)?.responsiveness).toBeUndefined();
    a.recordHeartbeat(125,25);a.clear(150);a.recordFrame(150,200);
    a.recordHeartbeat(125,25);a.recordHeartbeat(NaN,25);a.recordHeartbeat(175,0);a.recordHeartbeat(250,25);
    expect(a.read(200)?.responsiveness).toBeUndefined();
    expect(a.read(200)?.unknownMs).toBe(50);
  });
  it('shows pending animation requests as state without assigning their delay to CPU or GPU',()=>{
    const a=new FrameAttribution();a.recordFrame(100,150);a.recordCallback(100,120);
    a.recordAnimationWait(110,150);a.recordAnimationWait(115,150);
    const r=a.read(150)!;expect(r.unknownMs).toBe(30);
    expect(r.gaps?.[0].animationPendingMs).toBe(30);
    a.clear(150);a.recordFrame(150,200);
    expect(a.read(200)?.gaps?.[0].animationPendingMs).toBeUndefined();
  });
  it('lists uncovered intervals and removes them when a delayed browser report fills the hole',()=>{
    const a=new FrameAttribution();a.recordFrame(100,150);a.recordCallback(100,120);
    expect(a.read(150)?.gaps).toEqual([{startMs:120,endMs:150,durationMs:30,frameMs:50}]);
    a.recordWork('short timer',120,150,'event');
    expect(a.read(150)?.gaps).toEqual([]);expect(a.read(150)?.unknownMs).toBe(0);
  });
  it('retains accurate recent coverage for a many-pass scene within its bounded ring',()=>{
    const a=new FrameAttribution();
    for(let frame=0;frame<90;frame++){
      const start=100+frame*10;
      for(let pass=0;pass<5;pass++)a.recordCallback(start+pass*2,start+pass*2+1);
      a.recordCallback(start,start+9);a.recordFrame(start,start+10);
    }
    const r=a.read(1000)!;
    expect(r.frames).toBe(90);expect(r.callbackMs).toBe(9);expect(r.unknownMs).toBe(1);
  });
  it('clips late script reports to the same frame and excludes the render callback',()=>{
    const a=new FrameAttribution();a.recordFrame(100,160);a.recordCallback(100,120);
    a.recordBrowserFrame({startTime:90,duration:90,scripts:[
      {startTime:95,executionStart:99,duration:55,invoker:'Worker.onmessage',sourceURL:'/river.ts'}],styleAndLayoutStart:150});
    const r=a.read(160)!;
    expect(r.callbackMs).toBe(20);expect(r.outsideScriptMs).toBe(30);
    expect(r.browserRenderingMs).toBe(10);expect(r.unknownMs).toBe(0);
    expect(r.sources[0].name).toContain('Worker.onmessage');
  });
  it('counts nested operations, duplicate reports and overlapping callbacks only once',()=>{
    const a=new FrameAttribution();a.recordFrame(100,180);a.recordCallback(100,120);a.recordCallback(110,130);
    a.recordWork('reply',125,170,'operation');a.recordWork('geometry',135,155,'operation');
    a.recordWork('reply',125,170,'operation');a.recordWork('browser reply',120,175,'browser');
    const r=a.read(180)!;expect(r.callbackMs).toBe(30);expect(r.outsideScriptMs).toBe(45);expect(r.unknownMs).toBe(5);
    expect(r.sources.reduce((sum,s)=>sum+s.ms,0)).toBe(45);
    expect(r.sources.find(s=>s.name==='geometry')?.ms).toBe(20);
  });
  it('uses actual frame count rather than subtracting unrelated rolling means',()=>{
    const a=new FrameAttribution();a.recordFrame(100,140);a.recordFrame(140,220);
    a.recordCallback(100,110);a.recordCallback(140,160);a.recordWork('other RAF',160,200,'animation');
    const r=a.read(220)!;expect(r.frames).toBe(2);expect(r.meanFrameMs).toBe(60);
    expect(r.callbackMs+r.outsideScriptMs+r.browserRenderingMs+r.unknownMs).toBe(60);
    expect(r.unknownMs).toBe(25);
  });
  it('does not treat unsupported browser coverage or missing script starts as idle time',()=>{
    const a=new FrameAttribution();a.recordFrame(100,160);a.recordCallback(100,110);
    a.recordBrowserFrame({startTime:100,duration:60,scripts:[{duration:50}]});
    expect(a.read(160)?.unknownMs).toBe(50);expect(a.read(160)?.browserCoverage).toBe('unavailable');
  });
  it('drops hidden/reset evidence and rejects stale, invalid or suspension-sized frames',()=>{
    const a=new FrameAttribution();a.recordFrame(100,150);a.clear(150);
    a.recordBrowserFrame({startTime:100,duration:40,scripts:[{startTime:100,duration:40}]});
    a.recordFrame(150,200);a.recordFrame(200,2200);a.recordWork('bad',NaN,200,'browser');
    expect(a.read(200)?.unknownMs).toBe(50);expect(a.read(2200)).toBeNull();
  });
  it('includes main-thread work below the browser long-frame threshold',()=>{
    const a=new FrameAttribution();a.recordFrame(100,140);a.recordCallback(100,110);
    a.recordWork('other animation callback',112,124,'animation');a.recordWork('snapshot',125,130,'operation');
    expect(a.read(140)?.outsideScriptMs).toBe(17);expect(a.read(140)?.unknownMs).toBe(13);
  });
});
