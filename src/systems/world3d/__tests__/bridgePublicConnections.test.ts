/** Public bridge queries retain actual bends, private land and water rules. */
import {describe,expect,it} from 'vitest';
import {bridgePublicConnectionsFit,bridgeStreetConnections,bridgeStreetSideLandings} from '../bridgePublicConnections';
import {proposeBridgeApproachProfile,bridgeApproachFootprint} from '../bridgeApproachProfile';
import type {GroundWorld} from '../../worldforge/bridge/groundChunkLoader';

const cornersM=[{x:20,z:10},{x:40,z:10},{x:40,z:18},{x:20,z:18}];
const road=(points:{x:number;z:number}[])=>({points,widthM:4});
describe('public bridge street connections',()=>{
  it('finds a long crossing without interior vertices and preserves a real bend',()=>{
    const straight=[{x:10,z:14},{x:50,z:14}];
    expect(bridgeStreetConnections(cornersM,[road(straight)])).toEqual([straight]);
    expect(bridgeStreetSideLandings(cornersM,[straight])).toEqual([{left:false,right:false},{left:false,right:false}]);
    const bend=[{x:18,z:5},{x:22,z:8},{x:25,z:10},{x:25,z:14},{x:35,z:14},{x:38,z:10},{x:42,z:8},{x:45,z:6}];
    expect(bridgeStreetConnections(cornersM,[road(bend)])).toEqual([bend]);
    expect(bridgeStreetSideLandings(cornersM,[bend])).toEqual([{left:true,right:false},{left:true,right:false}]);
  });
  it('refuses one-bank grazes and invalid source geometry',()=>{
    expect(bridgeStreetConnections(cornersM,[road([{x:21,z:0},{x:21,z:14},{x:21,z:30}])])).toEqual([]);
    expect(bridgeStreetConnections([],[road([{x:10,z:14},{x:50,z:14}])])).toEqual([]);
    expect(bridgeStreetSideLandings([],[])).toEqual([{left:false,right:false},{left:false,right:false}]);
  });
  it('traces a dry public source without moving it and refuses a private starting floor',()=>{
    const deck={kind:'bridge' as const,cornersM,topY:0};
    const ground={cols:4,rows:4,heights:new Array(16).fill(0),biomeIds:new Array(16).fill('plains'),
      extentMetersX:128,extentMetersZ:128,features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],rivers:[],
      roads:[road([{x:10,z:14},{x:50,z:14}])],walls:[],waterBodies:[],decks:[deck],gatehouses:[],towns:[],buildings:[],rosters:[],occupants:[]} as GroundWorld;
    const p=proposeBridgeApproachProfile({cornersM,topY:0,sourceKey:'source',sourceRevision:'epoch',heightAt:()=>0});if(!p.ok)throw Error(p.reason);
    const candidate={cornersM,profile:p.profile,retreatM:[0,0] as [number,number],footprint:bridgeApproachFootprint(p.profile)};
    const before=JSON.stringify(ground);
    expect(bridgePublicConnectionsFit(ground,deck,candidate,{standingHeightM:1.9,radiusM:.3})).toBe(true);
    expect(JSON.stringify(ground)).toBe(before);
    const privateGround={...ground,buildings:[{id:'home',xM:10,zM:14,cornersM:[{x:9,z:13},{x:11,z:13},{x:11,z:15},{x:9,z:15}],parts:[]}]} as unknown as GroundWorld;
    expect(bridgePublicConnectionsFit(privateGround,deck,candidate,{standingHeightM:1.9,radiusM:.3})).toBe(false);
    expect(bridgePublicConnectionsFit(ground,deck,candidate,{standingHeightM:1.9,radiusM:NaN})).toBe(false);
    expect(bridgePublicConnectionsFit({...ground,rivers:[{points:[{x:10,z:14},{x:50,z:14}],widthM:4}]},deck,candidate,{standingHeightM:1.9,radiusM:.3})).toBe(false);
  });
});
