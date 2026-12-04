/** The same Local renderer stays inspect-only unless its ground walking host
 * explicitly supplies a point-selection callback. Gestures never turn a pan, wheel,
 * canceled pointer or fit control into movement. The controller, not this map,
 * remains responsible for admitting and reaching any requested feet. */
import React from 'react';
import {fireEvent, render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import LocalMapView from '../LocalMapView';
import type {LocalArtifact} from '../../../systems/worldforge/artifacts';

vi.mock('../localDraw',()=>({drawLocalFeatures:vi.fn(),rasterizeLocalTerrain:vi.fn(()=>new ImageData(1,1))}));
const local={seedPath:'wf:42/cell:9/local:1250-650',bounds:{x:1000,y:500,width:500,height:300},
  terrain:{widthCells:1,heightCells:1,elevationFt:new Float32Array(1),materialIndex:new Uint8Array(1),materials:['grass']},features:[]} as unknown as LocalArtifact;
const pointer=(node:HTMLElement,type:string,x:number,y:number,button=0)=>fireEvent(node,new MouseEvent(type,{bubbles:true,clientX:x,clientY:y,button}));
function surface(){const canvas=document.querySelector('canvas')!;canvas.getBoundingClientRect=()=>({left:0,top:0,width:500,height:300}) as DOMRect;return canvas;}
function tap(node:HTMLElement,x=250,y=150){pointer(node,'pointerdown',x,y);pointer(node,'pointerup',x,y);}

describe('explicit walking on the retained Local map',()=>{
  it('requests exact absolute feet only for a deliberate tap in walking mode',()=>{
    const walk=vi.fn();render(<LocalMapView local={local} width={500} height={300} onAscend={vi.fn()} onSelectPoint={walk}/>);
    tap(surface());expect(walk).toHaveBeenCalledOnce();expect(walk).toHaveBeenCalledWith(1250,650);
    expect(screen.queryByText(/Local Area:/)).not.toBeInTheDocument();
    expect(screen.getByTestId('local-map-wayfinding')).toHaveTextContent('North');
  });
  it('leaves ordinary survey taps, pans and fit controls free of movement',()=>{
    const enter=vi.fn();render(<LocalMapView local={local} width={500} height={300} onAscend={vi.fn()} onEnterGround={enter}/>);
    tap(surface());fireEvent.click(screen.getByTitle('Recenter / Fit Map'));expect(enter).not.toHaveBeenCalled();
  });
  it.each(['drag','cancel','blur','wheel','secondary'])('does not walk after an interrupted %s gesture',kind=>{
    const walk=vi.fn();render(<LocalMapView local={local} width={500} height={300} onAscend={vi.fn()} onSelectPoint={walk}/>);
    const canvas=surface();pointer(canvas,'pointerdown',250,150,kind==='secondary'?2:0);
    if(kind==='drag'){pointer(canvas,'pointermove',270,150);pointer(canvas,'pointermove',250,150);}
    if(kind==='cancel')pointer(canvas,'pointercancel',250,150);
    if(kind==='blur')fireEvent(window,new Event('blur'));
    if(kind==='wheel')fireEvent.wheel(canvas,{deltaY:-100,clientX:250,clientY:150});
    pointer(canvas,'pointerup',250,150,kind==='secondary'?2:0);expect(walk).not.toHaveBeenCalled();
  });
  it('does not snap an off-survey click into a walkable-looking edge',()=>{
    const walk=vi.fn();render(<LocalMapView local={local} width={500} height={300} onAscend={vi.fn()} onSelectPoint={walk}/>);
    tap(surface(),0,0);expect(walk).not.toHaveBeenCalled();
  });
});
