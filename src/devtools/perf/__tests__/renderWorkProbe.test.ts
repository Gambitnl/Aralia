import { describe, expect, it } from 'vitest';
import { installRenderWorkProbe } from '../renderWorkProbe';

describe('named object submission timing', () => {
  it('separates owned post work by observed context without relabeling ordinary scene work',()=>{
    let clock=0,context='SMAANode.edges',reads=0;
    const r={renderObject(..._args:unknown[]){clock+=3;}};
    const probe=installRenderWorkProbe(r,()=>true,()=>clock,()=>{reads++;return context;});
    const input={userData:{perfGroup:'world3d:post:SMAA input composite'}};
    r.renderObject(input);context='SMAANode.blend';r.renderObject(input);r.renderObject({name:'tree'});
    expect(reads).toBe(2);
    expect(probe.take()).toEqual([
      {name:'world3d:post:SMAA input composite [within SMAANode.edges]',ms:3,calls:1},
      {name:'world3d:post:SMAA input composite [within SMAANode.blend]',ms:3,calls:1},
      {name:'tree',ms:3,calls:1},
    ]);
  });
  it('retains owner time and native exceptions when context fails',()=>{
    let clock=0;const failure=Error('native');
    const r={renderObject(..._args:unknown[]){clock+=2;throw failure;}};
    const probe=installRenderWorkProbe(r,()=>true,()=>clock,()=>{throw Error('context');});
    expect(()=>r.renderObject({userData:{perfGroup:'world3d:post:SMAA input composite'}})).toThrow(failure);
    expect(probe.take()).toEqual([{name:'world3d:post:SMAA input composite',ms:2,calls:1}]);
  });
  it('splits full-screen costs by existing material names while keeping explicit groups authoritative', () => {
    let clock = 0;
    const r = {renderObject(..._args: unknown[]) {clock += 3;}};
    const probe = installRenderWorkProbe(r, () => true, () => clock);
    for (const name of ['GTAO','SMAANode.edges','SMAANode.weights','PostProcessing']) {
      r.renderObject({type:'Mesh',isQuadMesh:true,material:{type:'NodeMaterial',name}});
    }
    r.renderObject({userData:{perfGroup:'explicit effect'},isQuadMesh:true,material:{type:'NodeMaterial',name:'GTAO'}});
    expect(probe.take().map(row=>[row.name,row.ms])).toEqual([
      ['unnamed QuadMesh / NodeMaterial (GTAO)',3],
      ['unnamed QuadMesh / NodeMaterial (SMAANode.edges)',3],
      ['unnamed QuadMesh / NodeMaterial (SMAANode.weights)',3],
      ['unnamed QuadMesh / NodeMaterial (PostProcessing)',3],
      ['explicit effect',3],
    ]);
  });

  it('separates unnamed observed types without inventing scene roles', () => {
    let clock = 0;
    const r = {renderObject(..._args: unknown[]) {clock += 2;}};
    const probe = installRenderWorkProbe(r, () => true, () => clock);
    r.renderObject({type:'Mesh',geometry:{type:'BoxGeometry'},material:{type:'MeshStandardMaterial'}});
    r.renderObject({type:'Mesh',isQuadMesh:true,geometry:{type:'BufferGeometry'},material:{type:'NodeMaterial'}});
    r.renderObject({type:'Mesh',material:[]});
    expect(probe.take()).toEqual([
      {name:'unnamed Mesh / BoxGeometry / MeshStandardMaterial',ms:2,calls:1},
      {name:'unnamed QuadMesh / BufferGeometry / NodeMaterial',ms:2,calls:1},
      {name:'unnamed Mesh / material array',ms:2,calls:1},
    ]);
  });

  it('keeps fallback costs when optional metadata getters fail and preserves native errors', () => {
    const failure = new Error('native failure');
    const object = {get type(): string {throw Error('metadata');},
      geometry:{type:'BufferGeometry'},get material(): never {throw Error('metadata');}};
    const r = {renderObject(..._args: unknown[]) {throw failure;}};
    const probe = installRenderWorkProbe(r, () => true, () => 1);
    expect(() => r.renderObject(object)).toThrow(failure);
    expect(probe.take()).toEqual([{name:'unnamed object / BufferGeometry',ms:0,calls:1}]);
  });

  it('preserves native receiver, arguments, returns and errors and removes nested time', () => {
    let clock = 0;
    const inner = { name:'tree' }, outer = { name:'wall' };
    const r = { renderObject(object: object, scene: object, token: string): string {
      expect(this).toBe(r); expect(token).toBe('same');
      clock += 2;
      if (object === outer) r.renderObject(inner, scene, token);
      clock += 3; return token;
    }};
    const original = r.renderObject;
    const probe = installRenderWorkProbe(r, () => true, () => clock);
    expect(r.renderObject(outer, {}, 'same')).toBe('same');
    expect(probe.take()).toEqual([{name:'tree',ms:5,calls:1},{name:'wall',ms:5,calls:1}]);
    expect(probe.take()).toEqual([]);
    probe.release(); expect(r.renderObject).toBe(original);
  });

  it('tags shadow submissions and prefers an explicit ancestor group over a leaf name', () => {
    let clock = 0;
    const r = {renderObject(..._args: unknown[]) { clock += 8; }};
    const probe = installRenderWorkProbe(r, () => true, () => clock);
    r.renderObject({name:'small roof',parent:{userData:{perfGroup:'buildings'}}}, {overrideMaterial:{isShadowNodeMaterial:true}});
    expect(probe.take()).toEqual([{name:'buildings [shadow]',ms:8,calls:1}]);
  });

  it('does not measure bypassed calls, and does not swallow native exceptions', () => {
    let enabled = false;
    const error = new Error('native draw failed');
    const r = {renderObject() {throw error;}};
    const probe = installRenderWorkProbe(r, () => enabled, () => 1);
    expect(()=>r.renderObject()).toThrow(error); expect(probe.take()).toEqual([]);
    enabled = true; expect(()=>r.renderObject()).toThrow(error);
    expect(probe.take()[0].calls).toBe(1);
  });

  it('covers WebGL object argument position and reports unsupported renderers honestly', () => {
    let clock=0;
    const r={renderBufferDirect(..._args: unknown[]){clock+=3;}};
    const probe=installRenderWorkProbe(r,()=>true,()=>clock);
    r.renderBufferDirect(null,null,null,null,{name:'WebGL wall'});
    expect(probe.take()).toEqual([{name:'WebGL wall',ms:3,calls:1}]);
    expect(installRenderWorkProbe({},()=>true).supported).toBe(false);
  });
});
