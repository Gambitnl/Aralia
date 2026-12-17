import {it,expect} from 'vitest';
import {riverEndLevels,riverJoinVertices} from '../riverWorldJoin';

const cut={origin:{x:10,z:30},yaw:Math.PI/2,x0:.25,x1:99.75,corridor:{course:[[0,0],[100,0]] as const,halfM:3}};
it('matches rotated flowing ribbons to both ends without changing ponds or parallel streams',()=>{
  const verts=new Float32Array([0,4,.5, 0,4,30, 0,4,100, 0,4,1, 25,4,0]);
  const affected=riverJoinVertices(verts,new Float32Array([1,0,1,0,1,0,0,0,1,0]),10,30,cut);
  expect(affected.map(v=>[v.at,v.end])).toEqual([[1,0],[4,0],[7,1]]);
  expect(affected[0].weight).toBe(1);
  expect(affected[2].weight).toBe(1);
  expect(affected[1].weight).toBeGreaterThan(0);
  expect(affected[1].weight).toBeLessThan(1);
});
it('uses actual end rows with a world datum and leaves a dry end dry',()=>{
  const grid={nx:200,nz:3,dx:.5,x0:0,z0:0};
  const surface=new Float32Array(600).fill(NaN);
  surface[0]=2;surface[200]=2.5;surface[400]=9;
  expect(riverEndLevels(grid,surface,-1,cut)).toEqual([1.5,null]);
  surface[599]=1;
  expect(riverEndLevels(grid,surface,-1,cut)).toEqual([1.5,0]);
});
