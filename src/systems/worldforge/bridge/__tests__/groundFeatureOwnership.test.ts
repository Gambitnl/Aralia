/** Exercise the real Local→Ground→targetable-object bridge. Ownership is
 * additive; existing unowned features keep their original target spelling. */
import {describe,expect,it} from 'vitest';
import type {LocalArtifact} from '../../artifacts';
import {featureIdentityKey} from '../../local/featureIdentity';
import {buildGroundVegetation,extractLocalTerrainPatch,makeGroundWorld} from '../groundChunkLoader';

describe('ground feature ownership',()=>{
  it('carries independent owners with equal numeric ids into distinct physical object targets',()=>{
    const local:LocalArtifact={layer:'local',schemaVersion:1,seedPath:'wf:42/local:test',
      bounds:{x:0,y:0,width:100,height:100},featureOwners:['tile:A','tile:B'],
      terrain:{widthCells:20,heightCells:20,elevationFt:new Float32Array(400).fill(10),materialIndex:new Uint8Array(400),materials:['grass']},
      features:[{id:7,kind:'tree',x:20,y:30,ownerKey:'tile:A'},{id:7,kind:'tree',x:50,y:60,ownerKey:'tile:B'},{id:7,kind:'tree',x:80,y:80}]};
    const original=JSON.stringify(local),ground=makeGroundWorld(local,42,undefined,{skipProps:true});
    expect(ground.features.map(featureIdentityKey)).toEqual(local.features.map(featureIdentityKey));
    expect(ground.features[2]).not.toHaveProperty('ownerKey');
    const unowned={...ground,features:ground.features.map(({ownerKey:_,...feature})=>feature)};
    const vegetation=buildGroundVegetation(ground,0,0);
    expect(vegetation.trees.positions.length).toBeGreaterThan(0);
    expect(vegetation).toEqual(buildGroundVegetation(unowned,0,0));
    const patch=extractLocalTerrainPatch(ground,15.24,15.24,'forest',42,{width:40,height:30});
    const targets=patch.targetableObjects?.filter(o=>o.source?.kind==='worldforge-feature')??[];
    expect(targets.map(o=>o.id).sort()).toEqual(local.features.map(f=>'worldforge-'+featureIdentityKey(f)).sort());
    expect(new Set(targets.map(o=>o.source?.sourceId)).size).toBe(3);
    expect(JSON.stringify(local)).toBe(original);
  });
});
