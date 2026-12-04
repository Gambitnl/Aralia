/** Native walking uses the retained Local renderer, with one feet transform
 * shared by the marker and the explicit walk request. This contract test does
 * not generate a world or move an actual party. Rendered geography is checked
 * separately against real generated source data. */
import React from 'react';
import {fireEvent, render, screen} from '@testing-library/react';
import {describe,expect,it,vi} from 'vitest';
import LocaleMovePane from '../LocaleMovePane';
import type {LocalArtifact} from '../../../systems/worldforge/artifacts';
const observed=vi.hoisted(()=>({props:null as any}));
vi.mock('../../Worldforge/LocalMapView',()=>({default:(props:any)=>{observed.props=props;return <div data-testid="retained-local-map">
  <button onClick={()=>props.onSelectPoint(1200.25,650.5)}>Select point</button>
  <button onClick={props.onAscend}>Close retained map</button>
</div>;}}));
const local={seedPath:'wf:42/cell:9/local:1250-650',bounds:{x:1000,y:500,width:500,height:300}} as LocalArtifact;
const source={local},feet={xM:30.48,zM:15.24},extent={cols:100,rows:60};

describe('Locale movement geography',()=>{
  it('shows the same retained Local and requests local feet without replacing accepted feet',()=>{
    const walk=vi.fn(),close=vi.fn(),memory={};
    render(<LocaleMovePane localeExtent={extent} groundPos={feet} onMoveTo={walk} source={source} onClose={close} viewMemory={memory}/>);
    expect(screen.getByTestId('retained-local-map')).toBeInTheDocument();
    expect(observed.props.local).toBe(local);expect(observed.props.viewMemory).toBe(memory);
    expect(observed.props.markers).toEqual([{kind:'party',x:1100,y:550,label:'You'}]);expect(walk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Select point'));expect(walk).not.toHaveBeenCalled();
    expect(observed.props.markers).toContainEqual({kind:'party',x:1100,y:550,label:'You'});
    expect(observed.props.markers).toContainEqual({kind:'destination',x:1200.25,y:650.5,label:'Selected destination'});
    fireEvent.click(screen.getByRole('button',{name:'Walk here'}));expect(walk).toHaveBeenCalledWith(200.25,150.5);
    fireEvent.click(screen.getByText('Close retained map'));expect(close).toHaveBeenCalledOnce();expect(walk).toHaveBeenCalledOnce();
    expect(feet).toEqual({xM:30.48,zM:15.24});
  });
  it('updates the marker while preserving the browsing memory and not issuing another walk',()=>{
    const walk=vi.fn(),memory={};const view=render(<LocaleMovePane localeExtent={extent} groundPos={feet} onMoveTo={walk} source={source} viewMemory={memory}/>);
    view.rerender(<LocaleMovePane localeExtent={extent} groundPos={{xM:60.96,zM:15.24}} onMoveTo={walk} source={source} viewMemory={memory}/>);
    expect(observed.props.markers[0]).toMatchObject({x:1200,y:550});expect(observed.props.viewMemory).toBe(memory);expect(walk).not.toHaveBeenCalled();
  });
});
