/** One seed path can describe different Region windows or fractional Local
 * frames. A newly delivered artifact must paint its own terrain while pans
 * and zooms of that artifact keep their existing offscreen raster. */
import React from 'react';
import {fireEvent,render} from '@testing-library/react';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import RegionMapView from '../RegionMapView';
import LocalMapView from '../LocalMapView';
import {drawRegion} from '../regionDraw';
import {rasterizeLocalTerrain} from '../localDraw';
import type {RegionArtifact,LocalArtifact} from '../../../systems/worldforge/artifacts';

vi.mock('../regionDraw',async importOriginal=>({...await importOriginal<typeof import('../regionDraw')>(),drawRegion:vi.fn()}));
vi.mock('../localDraw',()=>({drawLocalFeatures:vi.fn(),rasterizeLocalTerrain:vi.fn(()=>new ImageData(1,1))}));
beforeEach(()=>vi.clearAllMocks());

describe('map rasters belong to the delivered geography',()=>{
  it('repaints a different Region frame sharing the same path without rerasterizing zoom gestures',()=>{
    const a={seedPath:'wf:42/cell:9',bounds:{x:1000,y:500,width:25000,height:25000},
      heightfield:{width:1,height:1,resolutionFt:100,samples:new Float32Array([.3])},roads:[],rivers:[],townSites:[]} as unknown as RegionArtifact;
    const b={...a,bounds:{...a.bounds,x:2900},heightfield:{...a.heightfield,samples:new Float32Array([.7])}};
    const descend=vi.fn(),memory={},view=render(<RegionMapView region={a} width={500} height={400} viewMemory={memory} onAscend={vi.fn()} onDescend={descend}/>);
    expect(drawRegion).toHaveBeenCalledTimes(1);
    view.rerender(<RegionMapView region={b} width={500} height={400} viewMemory={memory} onAscend={vi.fn()} onDescend={descend}/>);
    expect(drawRegion).toHaveBeenCalledTimes(2);expect(vi.mocked(drawRegion).mock.calls.at(-1)?.[1]).toBe(b);
    fireEvent.wheel(view.container.querySelector('canvas')!,{deltaY:-100,clientX:250,clientY:200});
    expect(drawRegion).toHaveBeenCalledTimes(2);expect(descend).not.toHaveBeenCalled();
  });
  it('repaints changed Local terrain sharing the same rounded path without turning a zoom into movement',()=>{
    const a={seedPath:'wf:42/cell:9/local:1250-650',bounds:{x:1000,y:500,width:500,height:300},
      terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array([0]),materialIndex:new Uint8Array([0]),materials:['grass','water']},features:[]} as unknown as LocalArtifact;
    const b={...a,bounds:{...a.bounds,x:1000.125},terrain:{...a.terrain,materialIndex:new Uint8Array([1])}};
    const walk=vi.fn(),memory={},view=render(<LocalMapView local={a} width={500} height={300} viewMemory={memory} onAscend={vi.fn()} onSelectPoint={walk}/>);
    expect(rasterizeLocalTerrain).toHaveBeenCalledTimes(1);
    view.rerender(<LocalMapView local={b} width={500} height={300} viewMemory={memory} onAscend={vi.fn()} onSelectPoint={walk}/>);
    expect(rasterizeLocalTerrain).toHaveBeenCalledTimes(2);expect(vi.mocked(rasterizeLocalTerrain).mock.calls.at(-1)?.[0]).toBe(b);
    fireEvent.wheel(view.container.querySelector('canvas')!,{deltaY:-100,clientX:250,clientY:150});
    expect(rasterizeLocalTerrain).toHaveBeenCalledTimes(2);expect(walk).not.toHaveBeenCalled();
  });
});
