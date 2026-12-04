// @vitest-environment jsdom
/** Returning from a child must restore the browsed parent, without picking a destination. */
import React from 'react';
import {render, fireEvent} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import AtlasSvgView from '../AtlasSvgView';
import RegionMapView from '../RegionMapView';
import LocalMapView from '../LocalMapView';
import type {MapViewportMemory} from '../mapViewportMemory';
import type {LocalArtifact, RegionArtifact} from '../../../systems/worldforge/artifacts';

vi.mock('../regionDraw', async original => ({...await original<typeof import('../regionDraw')>(),drawRegion:vi.fn()}));
vi.mock('../localDraw',()=>({drawLocalFeatures:vi.fn(),rasterizeLocalTerrain:vi.fn(()=>new ImageData(1,1))}));

describe('retained map view across child inspection',()=>{
  it.each(['Region','Local'])('restores %s pan/zoom after remount and keeps reset explicit',tier=>{
    const memory:MapViewportMemory<{scale:number;offsetX:number;offsetY:number}>={};
    const ascend=vi.fn(),descend=vi.fn();
    const bounds={x:1000,y:2000,width:3000,height:3000};
    const region={seedPath:'wf:42/cell:7',bounds,heightfield:{width:1,height:1,resolutionFt:100}} as RegionArtifact;
    const local={seedPath:'wf:42/cell:7/local:2500-3500',bounds,features:[],terrain:{widthCells:1,heightCells:1,materials:['grass'],materialIndex:new Uint8Array(1),elevationFt:new Float32Array(1)}} as unknown as LocalArtifact;
    const element=()=>tier==='Region'
      ?React.createElement(RegionMapView,{region,width:600,height:400,onAscend:ascend,onDescend:descend,viewMemory:memory})
      :React.createElement(LocalMapView,{local,width:600,height:400,onAscend:ascend,onEnterGround:descend,viewMemory:memory});
    const first=render(element());
    const fitted={...memory.view!};
    fireEvent.click(first.getByTitle('Zoom In'));
    const zoomed={...memory.view!};
    expect(zoomed.scale).toBeGreaterThan(fitted.scale);
    first.unmount();
    const returned=render(element());
    expect(memory.view).toEqual(zoomed);
    fireEvent.click(returned.getByTitle(tier==='Region'?'Reset View':'Recenter / Fit Map'));
    expect(memory.view).toEqual(fitted);
    expect(ascend).not.toHaveBeenCalled();expect(descend).not.toHaveBeenCalled();
  });

  it('restores Atlas transform without selection after the Region closes',()=>{
    const atlas={graphWidth:100,graphHeight:100,biomesData:{color:['#000','#11aa33']},pack:{vertices:{p:[[0,0],[10,0],[10,10],[0,10]]},cells:{h:[5,30],v:[[0,1,2],[0,1,2,3]],biome:[0,1],p:[[2,2],[7,7]]}}} as any;
    const memory:MapViewportMemory<{x:number;y:number;k:number}>={},pick=vi.fn();
    const props={atlas,width:600,height:400,viewMemory:memory,onPickCell:pick};
    const first=render(React.createElement(AtlasSvgView,props));
    fireEvent.click(first.getByRole('button',{name:'Zoom in'}));
    const zoomed={...memory.view!};first.unmount();
    render(React.createElement(AtlasSvgView,props));
    expect(memory.view).toEqual(zoomed);
    expect(pick).not.toHaveBeenCalled();
  });
});
