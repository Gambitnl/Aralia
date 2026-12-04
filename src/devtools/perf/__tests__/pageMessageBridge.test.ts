/** Exercise real wrapping of native-style slots across the early/lazy boundary.
 * Callback delivery and bypass must survive even when diagnostics fail. */
import {afterEach,describe,expect,it,vi} from 'vitest';
import {installMessageWorkProbe} from '../pageWorkProbe';
import {createPageMessageBridge} from '../pageMessageBridge';
import type {PageMessageSink} from '../pageMessageBridge';
import {installMicrotaskWorkProbe} from '../timerWorkProbe';

afterEach(()=>vi.restoreAllMocks());
function setup(){
  class Port extends EventTarget {
    private slot:EventListener|null=null;
    get onmessage(){return this.slot;}
    set onmessage(handler:EventListener|null){this.slot=handler;}
    deliver(event:Event){this.slot?.call(this,event);}
  }
  let now=100;
  const clock=vi.spyOn(performance,'now').mockImplementation(()=>now);
  const install=vi.fn((report:PageMessageSink['report'],enabled:()=>boolean)=>installMessageWorkProbe(report,enabled,{port:Port}));
  return {Port,clock,install,bridge:createPageMessageBridge(install),advance:(ms:number)=>{now+=ms;}};
}

describe('early message hook with lazy reporting',()=>{
  it('also measures a queue function cached before connection without duplicate wrapping or preconnection clocks',()=>{
    const jobs:VoidFunction[]=[],clock=vi.fn(()=>now),report=vi.fn(),overhead=vi.fn();let now=100;
    const host={queueMicrotask(callback:VoidFunction){jobs.push(callback);}};
    const install=vi.fn((sink:PageMessageSink['report'],enabled:()=>boolean,cost:(ms:number)=>void)=>
      installMicrotaskWorkProbe(sink,enabled,host,clock,cost));
    const bridge=createPageMessageBridge(install);bridge.start();const cached=host.queueMicrotask;
    cached(()=>{now+=3;});jobs.shift()!();expect(clock).not.toHaveBeenCalled();
    const disconnect=bridge.connect({enabled:()=>true,report,overhead});bridge.start();
    cached(()=>{now+=7;});jobs.shift()!();
    expect(install).toHaveBeenCalledOnce();expect(report).toHaveBeenCalledWith(expect.stringContaining('queueMicrotask:'),103,110);
    expect(overhead).toHaveBeenCalledTimes(2);
    disconnect();clock.mockClear();cached(()=>{now++;});jobs.shift()!();expect(clock).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledOnce();
  });
  it('measures a scheduler slot registered before the full tracker connects',()=>{
    const s=setup(),report=vi.fn();s.bridge.start();
    const port=new s.Port(),event=new Event('message');
    const handler=vi.fn(function(this:unknown,received:Event){expect(this).toBe(port);expect(received).toBe(event);s.advance(7);});
    port.onmessage=handler;
    port.deliver(event);expect(s.clock).not.toHaveBeenCalled();
    s.bridge.connect({enabled:()=>true,report});port.deliver(event);
    expect(port.onmessage).toBe(handler);expect(handler).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledWith(expect.stringContaining('MessagePort message:'),107,114);
  });
  it('installs once even when early entry and full renderer both request it',()=>{
    const s=setup(),report=vi.fn();s.bridge.start();s.bridge.start();
    s.bridge.connect({enabled:()=>true,report});s.bridge.connect({enabled:()=>true,report});
    const port=new s.Port();port.onmessage=()=>s.advance(3);port.deliver(new Event('message'));
    expect(s.install).toHaveBeenCalledOnce();expect(report).toHaveBeenCalledOnce();
    expect(s.clock).toHaveBeenCalledTimes(2);
  });
  it('preserves listener removal and once behavior for early registered listeners',()=>{
    const s=setup(),report=vi.fn();s.bridge.start();const port=new s.Port();
    const handler=vi.fn(()=>s.advance(2));port.addEventListener('message',handler,{once:true});
    s.bridge.connect({enabled:()=>true,report});port.dispatchEvent(new Event('message'));port.dispatchEvent(new Event('message'));
    expect(handler).toHaveBeenCalledOnce();expect(report).toHaveBeenCalledOnce();
    port.addEventListener('message',handler);port.removeEventListener('message',handler);port.dispatchEvent(new Event('message'));
    expect(handler).toHaveBeenCalledOnce();
  });
  it('bypasses clocks and reporting while continuing native delivery',()=>{
    const s=setup(),report=vi.fn();let enabled=false;
    s.bridge.connect({enabled:()=>enabled,report});const port=new s.Port();
    const handler=vi.fn(()=>s.advance(2));port.onmessage=handler;
    port.deliver(new Event('message'));expect(s.clock).not.toHaveBeenCalled();expect(report).not.toHaveBeenCalled();
    enabled=true;port.deliver(new Event('message'));expect(report).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledTimes(2);
  });
  it('ignores stale owner disconnects and stops reporting after the current disconnect',()=>{
    const s=setup(),oldReport=vi.fn(),report=vi.fn();
    const oldDisconnect=s.bridge.connect({enabled:()=>true,report:oldReport});
    const disconnect=s.bridge.connect({enabled:()=>true,report});oldDisconnect();
    const port=new s.Port(),handler=vi.fn(()=>s.advance(1));port.onmessage=handler;
    port.deliver(new Event('message'));expect(report).toHaveBeenCalledOnce();expect(oldReport).not.toHaveBeenCalled();
    disconnect();s.clock.mockClear();port.deliver(new Event('message'));
    expect(handler).toHaveBeenCalledTimes(2);expect(s.clock).not.toHaveBeenCalled();expect(report).toHaveBeenCalledOnce();
  });
  it('does not publish a callback that disabled measurement before its end',()=>{
    const s=setup(),report=vi.fn();let enabled=true;
    s.bridge.connect({enabled:()=>enabled,report});const port=new s.Port();
    port.onmessage=()=>{s.advance(5);enabled=false;};port.deliver(new Event('message'));
    expect(report).not.toHaveBeenCalled();
  });
  it('keeps a new connection when a reused sink object has an older disconnect',()=>{
    const s=setup(),report=vi.fn(),sink={enabled:()=>true,report};
    const oldDisconnect=s.bridge.connect(sink);s.bridge.connect(sink);oldDisconnect();
    const port=new s.Port();port.onmessage=()=>s.advance(1);port.deliver(new Event('message'));
    expect(report).toHaveBeenCalledOnce();
  });
  it('preserves the application error even if reporting also throws',()=>{
    const s=setup(),error=Error('application failure');
    s.bridge.connect({enabled:()=>true,report:()=>{throw Error('diagnostic failure');}});
    const port=new s.Port();port.onmessage=()=>{s.advance(1);throw error;};
    expect(()=>port.deliver(new Event('message'))).toThrow(error);
  });
  it('does not break startup or callback delivery when installation or enabled checks fail',()=>{
    const install=vi.fn(()=>{throw Error('locked prototype');});
    const bridge=createPageMessageBridge(install);expect(bridge.start()).toBe(false);
    expect(()=>bridge.connect({enabled:()=>true,report:vi.fn()})).not.toThrow();
    const s=setup();s.bridge.connect({enabled:()=>{throw Error('gate failure');},report:vi.fn()});
    const port=new s.Port(),handler=vi.fn();port.onmessage=handler;
    expect(()=>port.deliver(new Event('message'))).not.toThrow();expect(handler).toHaveBeenCalledOnce();
  });
});
