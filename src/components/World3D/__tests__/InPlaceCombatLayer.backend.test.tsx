/** The live World canvas must select compatible actor materials before the
 * first draw. Probe the R3F backend, then use the real actor and garment assembly. */
import React from 'react';
import {render} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import type {Object3D, Mesh} from 'three';
import type {CombatCharacter} from '../../../types/combat';
import type {GroundWorld} from '../../../systems/worldforge/bridge/groundChunkLoader';
import InPlaceCombatLayer from '../combat/InPlaceCombatLayer';

const fixture=vi.hoisted(()=>({gl:{isWebGPURenderer:false},built:[] as {root:Object3D;garments?:string}[],
  adapted:[] as {root:Object3D;transparentWater:boolean}[]}));
vi.mock('@react-three/fiber',()=>({
  useFrame:()=>undefined,
  useThree:(select:(store:{gl:typeof fixture.gl})=>unknown)=>select({gl:fixture.gl}),
}));
vi.mock('@react-three/drei',()=>({Html:({children}:{children:React.ReactNode})=><div>{children}</div>}));
vi.mock('../terrain/groundSurfaceYM',()=>({groundSurfaceYM:()=>0}));
vi.mock('@/components/entities3d/useWildkinEntityHandle',()=>({useWildkinEntityHandle:()=>({handle:null})}));
vi.mock('@/systems/entities3d/three/assembleEntity',async importOriginal=>{
  const real=await importOriginal<typeof import('@/systems/entities3d/three/assembleEntity')>();
  return {...real,assembleEntity:(...args:Parameters<typeof real.assembleEntity>)=>{
    const handle=real.assembleEntity(...args);
    fixture.built.push({root:handle.group,garments:args[1]?.garments});
    return handle;
  }};
});
vi.mock('../worldEntityGpu',()=>({
  adaptWorldEntityForWebGpu:(root:Object3D)=>{
    let transparentWater=false;
    root.traverse(node=>{
      const mesh=node as Mesh;
      if(mesh.isMesh)for(const m of Array.isArray(mesh.material)?mesh.material:[mesh.material]){
        if(m.type==='MeshStandardMaterial'&&m.transparent&&m.opacity===.62)transparentWater=true;
      }
    });
    fixture.adapted.push({root,transparentWater});
  },
}));

const character=(water=false):CombatCharacter=>({
  id:'fixture',name:water?'Water Weird':'Cloaked fighter',class:{id:'paladin',name:'Paladin'},
  initiative:10,team:water?'enemy':'player',position:{x:1,y:1},currentHP:18,maxHP:18,abilities:[],statusEffects:[],
  stats:{strength:14,dexterity:12,constitution:14,intelligence:8,wisdom:10,charisma:10,speed:30},
  actionEconomy:{action:{},bonusAction:{},reaction:{},movement:{}},
  ...(water?{creatureTypes:['Elemental']}:{}),
} as unknown as CombatCharacter);
const draw=(webGpu:boolean,water=false)=>{
  fixture.gl.isWebGPURenderer=webGpu;
  const actor=character(water);
  render(<InPlaceCombatLayer ground={{} as GroundWorld} sceneOrigin={{x:0,z:0}} tokens={[{
    id:actor.id,name:actor.name,xM:1,zM:1,team:actor.team,isActive:false,character:actor,
  }]} reachable={null} patchDims={{width:4,height:4}} anchorXM={0} anchorZM={0} />);
  expect(fixture.built).toHaveLength(1);
  return fixture.built[0];
};
const clothDraws=(root:Object3D)=>{
  const garments:string[]=[];
  root.traverse(node=>{if(node.name.startsWith('cloth:'))garments.push(node.name)});
  return garments;
};
afterEach(()=>{fixture.built.length=0;fixture.adapted.length=0;});
describe('in-place combat body renderer',()=>{
  it('adapts the actor before drawing and keeps the cloak without installing a WebGL-only render callback on WebGPU',()=>{
    const built=draw(true);
    expect(fixture.adapted).toHaveLength(1);
    expect(fixture.adapted[0].root===built.root).toBe(true);
    expect(built.garments).not.toBe('cloth');
    expect(clothDraws(built.root)).toEqual([]);
    const names:string[]=[];
    built.root.traverse(node=>names.push(node.name));
    expect(names.some(name=>/cloak|cape/i.test(name))).toBe(true);
  });

  it('keeps cloth simulation on the same actor on a classic WebGL canvas',()=>{
    const built=draw(false);
    expect(fixture.adapted).toEqual([]);
    expect(built.garments).toBe('cloth');
    expect(clothDraws(built.root)).toContain('cloth:cape');
  });

  it('keeps the translucent aquatic body before applying its WebGPU material adapter',()=>{
    const built=draw(true,true);
    expect(fixture.adapted).toHaveLength(1);
    expect(fixture.adapted[0].root===built.root).toBe(true);
    expect(fixture.adapted[0].transparentWater).toBe(true);
  });
});