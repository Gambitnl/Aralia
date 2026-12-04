/** Real installed node-graph proof; no GPU device or rendering is started. */
import {describe,expect,it} from 'vitest';
import {PerspectiveCamera,Scene} from 'three';
import type {WebGPURenderer} from 'three/webgpu';
import {buildWorldGpuPost,getWorldGpuPost} from '../worldGpuPost';
import {installRenderWorkProbe} from '../../../../devtools/perf/renderWorkProbe';

describe('world post input ownership',()=>{
  it('labels the real SMAA input RTT and preserves composite replacement and disposal',async()=>{
    const renderer={toneMappingExposure:1} as WebGPURenderer;
    const handle=await buildWorldGpuPost(renderer,new Scene(),new PerspectiveCamera());
    try {
      const first=handle.post.outputNode as unknown as {type:string;textureNode:{type:string;node:unknown;_quadMesh:{userData:Record<string,unknown>}}};
      expect(first.type).toBe('SMAANode');
      expect(first.textureNode.type).toBe('RTTNode');
      expect(first.textureNode._quadMesh.userData.perfGroup).toBe('world3d:post:SMAA input composite');
      // The real renderer probe must consume the owner tag, rather than group
      // this work into every other quad whose material is later named RTT.
      let clock=0;const draw={renderObject(..._args:unknown[]){clock+=3;}};
      const probe=installRenderWorkProbe(draw,()=>true,()=>clock);
      draw.renderObject(first.textureNode._quadMesh);
      expect(probe.take()).toEqual([{name:'world3d:post:SMAA input composite',ms:3,calls:1}]);
      probe.release();
      const originalInput=first.textureNode.node;
      handle.setComposite(lit=>lit.mul(.8));
      const second=handle.post.outputNode as unknown as typeof first;
      expect(second).not.toBe(first);expect(second.textureNode).not.toBe(first.textureNode);
      expect(second.textureNode.node).not.toBe(originalInput);
      expect(second.textureNode._quadMesh.userData.perfGroup).toBe('world3d:post:SMAA input composite');
      expect(handle.post.outputColorTransform).toBe(false);
      expect(getWorldGpuPost()).toBe(handle);
    } finally {handle.dispose();}
    expect(getWorldGpuPost()).toBeNull();
  });
});
