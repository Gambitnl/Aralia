import {describe, expect, it} from 'vitest';
import type {GroundWorld} from '@/systems/worldforge/bridge/groundChunkLoader';
import {playerCameraFrame, cameraBodyHeightAt, cameraBodyFocusHeight, sameRoomCameraCompanions, type PlayerCameraRoom} from '../playerCameraFrame';
import * as THREE from 'three';
import {createPlayerCameraSightline, playerCameraSightlineStats} from '../playerCameraVisibility';

function fixture(parts: Array<Record<string, unknown>> = []): GroundWorld {
  return {cols: 1, rows: 1, heights: [0], buildings: [{id: 'home', xM: 100, zM: 100,
    cornersM: [{x: 95, z: 95}, {x: 105, z: 95}, {x: 105, z: 105}, {x: 95, z: 105}], parts}]} as unknown as GroundWorld;
}
const origin = {x: 80, z: 90};
const foot = Object.freeze({xM: 100, zM: 100, yM: 0});

describe('camera return to accepted footing', () => {
  it('does not accept a nonfinite raised eye when valid low eyes are blocked', () => {
    const ground = fixture(); ground.heights = [NaN];
    expect(playerCameraFrame(ground, foot, origin, 20, (_target, eye) =>
      eye.every(Number.isFinite) ? .1 : null)).toBeNull();
  });

  it('frames a real excavated room below the old surface without raising the eye through its ceiling', () => {
    const scene = new THREE.Scene(), terrain = new THREE.Group();
    terrain.name = 'world3d:volumeBubble';
    // The voxel room removed the old terrain sheet. Its drawn ceiling still
    // blocks an outdoor-height eye, while the lower indoor eye is legal.
    const ceiling = new THREE.Mesh(new THREE.BoxGeometry(30, .2, 30),
      new THREE.MeshBasicMaterial({side: THREE.DoubleSide}));
    ceiling.position.set(20, 2.4, 10); terrain.add(ceiling); scene.add(terrain);
    const ground = fixture(); ground.heights = [1];
    const before = JSON.stringify(ground), query = createPlayerCameraSightline(() => scene);
    const frame = playerCameraFrame(ground, foot, origin, 21, query);
    expect(frame).not.toBeNull();
    expect(frame!.position![1]).toBe(1.85);
    expect(query(frame!.target, frame!.position!)).toBeNull();
    expect(JSON.stringify(ground)).toBe(before);
    expect(foot.yM).toBe(0);
    // Without mounted geometry evidence, the conservative legacy query still
    // cannot certify a view through the unreplaced terrain surface.
    expect(playerCameraFrame(ground, foot, origin, 22)).toBeNull();
  });

  it('keeps an actual enclosing terrain wall opaque when the old heightfield is bypassed', () => {
    const scene = new THREE.Scene(), terrain = new THREE.Group();
    terrain.name = 'world3d:volumeBubble';
    const material = new THREE.MeshBasicMaterial({side: THREE.DoubleSide});
    for (const [x, z, width, depth] of [[19.8, 10, .1, 4], [20.2, 10, .1, 4],
      [20, 9.8, 4, .1], [20, 10.2, 4, .1]]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(width, 30, depth), material);
      wall.position.set(x, 10, z); terrain.add(wall);
    }
    scene.add(terrain);
    const ground = fixture(); ground.heights = [1];
    const collected = playerCameraSightlineStats.collectSceneCalls, bounds = playerCameraSightlineStats.rootBoundsCalls;
    expect(playerCameraFrame(ground, foot, origin, 23, createPlayerCameraSightline(() => scene))).toBeNull();
    expect(playerCameraSightlineStats.collectSceneCalls - collected).toBe(1);
    expect(playerCameraSightlineStats.rootBoundsCalls - bounds).toBe(1);
  });

  it('retains a high outdoor arm when the drawn open courtyard walls block lower wide eyes', () => {
    const scene = new THREE.Scene(), terrain = new THREE.Group();
    terrain.name = 'world3d:terrain';
    const material = new THREE.MeshBasicMaterial({side: THREE.DoubleSide});
    for (const [x, z, width, depth] of [[18, 10, .1, 8], [22, 10, .1, 8],
      [20, 8, 8, .1], [20, 12, 8, .1]]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(width, 3, depth), material);
      wall.position.set(x, 1.5, z); terrain.add(wall);
    }
    scene.add(terrain);
    const ground = fixture(); ground.heights = [1];
    const query = createPlayerCameraSightline(() => scene);
    const frame = playerCameraFrame(ground, foot, origin, 24, query)!;
    expect(frame.position![1]).toBeGreaterThan(2.6);
    expect(Math.hypot(frame.position![0] - 20, frame.position![2] - 10)).toBeCloseTo(6);
    expect(query(frame.target, frame.position!)).toBeNull();
  });

  it('uses a clear three-meter inn passage before collapsing the view to two meters', () => {
    // The played inn admits a three-meter arm while its walls reject four.
    // Model the same narrow, off-center passage with actual opaque geometry.
    const scene = new THREE.Scene(), building = new THREE.Group();
    building.name = 'world3d:site-building';
    for (const [x, z, w, d] of [[-.8, 0, .1, 8], [.8, 0, .1, 8], [0, 1.2, 2, .1], [0, -3.4, 2, .1]]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(w, 3, d), new THREE.MeshBasicMaterial());
      wall.position.set(x + 20, 1.5, z + 10); building.add(wall);
    }
    scene.add(building);
    const query = createPlayerCameraSightline(() => scene);
    const ground = fixture(), before = JSON.stringify(ground);
    const collected = playerCameraSightlineStats.collectSceneCalls, bounds = playerCameraSightlineStats.rootBoundsCalls;
    const frame = playerCameraFrame(ground, foot, origin, 9, query)!;
    expect(playerCameraSightlineStats.collectSceneCalls - collected).toBe(1);
    expect(playerCameraSightlineStats.rootBoundsCalls - bounds).toBe(1);
    expect(frame).toMatchObject({kind: 'player', nonce: 9, target: [20, 1.15, 10], position: [20, 2.6, 7], footing: [20, 0, 10]});
    expect(Math.hypot(frame.position![0] - 20, frame.position![2] - 10)).toBeCloseTo(3);
    expect(frame.position![2]).toBeCloseTo(7);
    expect(query(frame.target, frame.position!)).toBeNull();
    expect(JSON.stringify(ground)).toBe(before);
    expect(foot).toEqual({xM: 100, zM: 100, yM: 0});
  });


  it('re-reads a world mutation during the explicit camera search and after it', () => {
    const scene = new THREE.Scene(), building = new THREE.Group(), streamed = new THREE.Group();
    building.name = streamed.name = 'world3d:site-building';
    const material = new THREE.MeshBasicMaterial({side: THREE.DoubleSide});
    const meshes: THREE.Mesh[] = [];
    const wall = (root: THREE.Group, x: number, z: number, w: number, d: number, h = 3) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
      mesh.position.set(x + 20, h / 2, z + 10);
      root.add(mesh); meshes.push(mesh);
      return mesh;
    };
    for (const [x, z, w, d] of [[-.8, 0, .1, 8], [.8, 0, .1, 8], [0, 1.2, 2, .1], [0, -3.4, 2, .1]]) {
      wall(building, x, z, w, d);
    }
    wall(streamed, 0, -1.2, 2, .1, 12);
    const custom = wall(building, 0, 0, .08, .08, 4);
    let insertions = 0;
    custom.raycast = () => {
      if (streamed.parent === null) { insertions++; scene.add(streamed); }
    };
    scene.add(building);
    const query = createPlayerCameraSightline(() => scene, () => 0);
    try {
      const frame = playerCameraFrame(fixture(), foot, origin, 40, query);
      expect(insertions).toBe(1);
      expect(streamed.parent).toBe(scene);
      expect(frame?.position?.[0]).toBeCloseTo(20.7071067812);
      expect(frame?.position?.[2]).toBeCloseTo(10.7071067812);
      // The exact corridor arm selected without the mounted door is blocked.
      expect(query([20, 1.15, 10], [20, 2.6, 7])).not.toBeNull();

      // A new explicit solve must not retain this roster or raycast callback.
      scene.remove(streamed);
      building.remove(custom);
      expect(playerCameraFrame(fixture(), foot, origin, 41, query)?.position).toEqual([20, 2.6, 7]);
    } finally {
      for (const mesh of meshes) mesh.geometry.dispose();
      material.dispose();
    }
  });

  it('checks the eye-line at an indoor height instead of rejecting it at walking width', () => {
    const queried: number[] = [];
    const wall = {h: 10, colorHex: '#cfc7b8'};
    const ground = fixture([{...wall, x: 0, z: 0, w: 20, d: 20}]);
    const frame = playerCameraFrame(ground, foot, origin, 2, (_target, eye) => {
      queried.push(eye[1]); return eye[1] > 2 ? 0.5 : null;
    });
    expect(queried).toContain(2.6);
    expect(frame?.position?.[1]).toBe(1.85);
    expect(frame?.target).toEqual([20, 1.15, 10]);
  });
  it('does not claim a usable return when every rendered eye-line is blocked', () => {
    expect(playerCameraFrame(fixture(), foot, origin, 3, () => 0.1)).toBeNull();
  });
  it('uses actual footing and floating origin without changing either source', () => {
    const ground = fixture(), before = JSON.stringify(ground);
    const frame = playerCameraFrame(ground, foot, origin, 7)!;
    expect(frame).toMatchObject({kind: 'player', nonce: 7, target: [20, 1.15, 10]});
    expect(JSON.stringify(ground)).toBe(before);
    expect(foot).toEqual({xM: 100, zM: 100, yM: 0});
    expect(playerCameraFrame(ground, {...foot, xM: 104}, origin, 8)?.target).toEqual([24, 1.15, 10]);
  });
  it('frames only companions with the exact same source site, room, and floor', () => {
    const player: PlayerCameraRoom = {siteId: 'wf-plot-10-1', level: 0, roomId: 3};
    const same = {id:'elara',position: {xM: 106, zM: 100, yM: 0}, room: {...player}};
    const otherRoom = {id:'other-room',position: {xM: 108, zM: 100, yM: 0}, room: {...player, roomId: 4}};
    const otherFloor = {id:'other-floor',position: {xM: 109, zM: 100, yM: 3.048}, room: {...player, level: 1}};
    const otherSite = {id:'other-site',position: {xM: 110, zM: 100, yM: 0}, room: {...player, siteId: 'wf-plot-10-2'}};
    expect(sameRoomCameraCompanions(player, [same, otherRoom, otherFloor, otherSite, {...same, room: null}])).toEqual([same]);
    const frame = playerCameraFrame(fixture(), foot, origin, 11, () => null,
      {player, companions: [same, otherRoom, otherFloor, otherSite]})!;
    expect(frame).toMatchObject({kind:'party',target:[23, 1.15, 10]});
    expect(frame.position![0]).toBeGreaterThan(20);
    expect(frame.position![0]).toBeLessThan(34);
  });
  it('keeps player-only framing when room facts are absent or the same-room party is too far apart', () => {
    const player: PlayerCameraRoom = {siteId: 'wf-plot-10-1', level: 0, roomId: 3};
    const far = {id:'far',position: {xM: 120, zM: 100, yM: 0}, room: {...player}};
    expect(playerCameraFrame(fixture(), foot, origin, 12, undefined,
      {player: null, companions: [far]})?.target).toEqual([20, 1.15, 10]);
    expect(playerCameraFrame(fixture(), foot, origin, 13, undefined,
      {player, companions: [far]})?.target).toEqual([20, 1.15, 10]);
  });
  it('falls back to the player frame when the centered player ray is clear but the same-room companion is occluded', () => {
    const scene = new THREE.Scene(), player = new THREE.Group(), companion = new THREE.Group(), building = new THREE.Group();
    player.name='world3d:player'; companion.name='world3d:companion:elara'; building.name='world3d:site-building';
    player.position.set(20,0,10); companion.position.set(26,0,10);
    player.add(new THREE.Mesh(new THREE.BoxGeometry(.5,1.7,.5),new THREE.MeshBasicMaterial()));
    companion.add(new THREE.Mesh(new THREE.BoxGeometry(.5,1.7,.5),new THREE.MeshBasicMaterial()));
    const opaqueRoomEdge=new THREE.Mesh(new THREE.BoxGeometry(.1,3,20),new THREE.MeshBasicMaterial());
    opaqueRoomEdge.position.set(24.5,1.5,10);building.add(opaqueRoomEdge);scene.add(player,companion,building);
    const query=createPlayerCameraSightline(()=>scene,()=>0),playerRoom:PlayerCameraRoom={siteId:'wf-plot-10-1',level:0,roomId:3};
    expect(query([23,1.15,10],[20,2.6,5])).toBeNull();
    expect(query([26,1.15,10],[20,2.6,5],'elara')).not.toBeNull();
    const frame=playerCameraFrame(fixture(),foot,origin,14,query,{player:playerRoom,
      companions:[{id:'elara',position:{xM:106,zM:100,yM:0},room:playerRoom}]})!;
    expect(frame.target).toEqual([20,1.15,10]);
  });
  it('keeps both people in a small room by trying a shorter clear party arm', () => {
    const scene = new THREE.Scene(), building = new THREE.Group();
    building.name = 'world3d:site-building';
    for (const [name, x] of [['world3d:player', 20], ['world3d:companion:elara', 21]] as const) {
      const body = new THREE.Mesh(new THREE.BoxGeometry(.4, 1.8, .4), new THREE.MeshBasicMaterial());
      body.name = name; body.position.set(x, .9, 10); scene.add(body);
    }
    // The played guest room rejects every wide arm. Keep its opaque walls
    // intact and look for a shorter view that still clears both real bodies.
    for (const [x, z, width, depth] of [[18.6, 10, .1, 4], [22.4, 10, .1, 4],
      [20.5, 8.1, 4, .1], [20.5, 11.9, 4, .1]]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(width, 6, depth),
        new THREE.MeshBasicMaterial({side: THREE.DoubleSide}));
      wall.position.set(x, 3, z); building.add(wall);
    }
    scene.add(building);
    const room: PlayerCameraRoom = {siteId:'wf-plot-10-1', level:0, roomId:3};
    const query = createPlayerCameraSightline(() => scene, () => 0);
    const frame = playerCameraFrame(fixture(), foot, origin, 15, query,
      {player:room, companions:[{id:'elara',position:{xM:101,zM:100,yM:0},room}]})!;
    expect(frame).toMatchObject({kind:'party',target:[20.5,1.15,10]});
    expect(Math.hypot(frame.position![0]-20.5,frame.position![2]-10)).toBeCloseTo(2);
    expect(query(frame.target,frame.position!)).toBeNull();
    expect(query([21,1.15,10],frame.position!,'elara')).toBeNull();
  });
  it('rejects the arm through a real wall and chooses the open street side', () => {
    const wall = {x: 1, z: 0, w: 0.12, d: 12, h: 10, colorHex: '#cfc7b8'};
    const frame = playerCameraFrame(fixture([wall]), foot, origin, 1)!;
    expect(frame.position![0]).toBeLessThan(20.7);
    expect(frame.position![2]).toBeGreaterThan(15);
    expect(frame.target).toEqual([20, 1.15, 10]);
  });
  it('fails closed when enclosed or missing footing instead of placing the camera across walls', () => {
    const wall = {h: 10, colorHex: '#cfc7b8'};
    const ground = fixture([
      {...wall, x: -0.7, z: 0, w: 0.12, d: 2}, {...wall, x: 0.7, z: 0, w: 0.12, d: 2},
      {...wall, x: 0, z: -0.7, w: 2, d: 0.12}, {...wall, x: 0, z: 0.7, w: 2, d: 0.12},
    ]);
    expect(playerCameraFrame(ground, foot, origin, 1)).toBeNull();
    expect(playerCameraFrame(ground, null, origin, 1)).toBeNull();
    expect(playerCameraFrame(null, foot, origin, 1)).toBeNull();
  });
});

describe('measured body framing', () => {
  it('keeps the existing default frame exact for a nominal measured human', () => {
    expect(playerCameraFrame(fixture(),foot,origin,30,undefined,undefined,1.8))
      .toEqual(playerCameraFrame(fixture(),foot,origin,30));
  });
  it('refuses explicitly malformed measured heights', () => {
    for(const h of [0,-1,NaN,Infinity]) expect(playerCameraFrame(fixture(),foot,origin,31,undefined,undefined,h)).toBeNull();
  });
  it('keeps measured short and tall bodies below their real voxel ceilings', () => {
    for(const [height,ceilingBottom] of [[.95,1.15],[3,3.55]]) {
      const scene=new THREE.Scene();
      const roof=new THREE.Mesh(new THREE.BoxGeometry(30,.1,30),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
      roof.name='world3d:volumeBubble';roof.position.set(20,ceilingBottom+.05,10);scene.add(roof);
      const body=new THREE.Mesh(new THREE.BoxGeometry(.35,height,.3),new THREE.MeshBasicMaterial());
      body.name='world3d:player';body.position.set(20,height/2,10);scene.add(body);
      const g=fixture();g.heights=[1];const before=JSON.stringify(g);
      const query=createPlayerCameraSightline(()=>scene,()=>0);
      const frame=playerCameraFrame(g,foot,origin,32,query,undefined,height)!;
      expect(frame).not.toBeNull();
      expect(frame.target[1]).toBeCloseTo(height*1.15/1.8);
      expect(frame.position![1]).toBeLessThan(ceilingBottom);
      expect(query(frame.target,frame.position!)).toBeNull();
      expect(JSON.stringify(g)).toBe(before);
    }
  });
});

it('keeps two measured short companions in one low-ceiling party view',()=>{
 const scene=new THREE.Scene();
 const roof=new THREE.Mesh(new THREE.BoxGeometry(30,.1,30),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));
 roof.name='world3d:volumeBubble';roof.position.set(20,1.12,10);scene.add(roof);
 for(const [name,x] of [['world3d:player',20],['world3d:companion:short',21]] as const){
  const body=new THREE.Mesh(new THREE.BoxGeometry(.35,.95,.3),new THREE.MeshBasicMaterial());
  body.name=name;body.position.set(x,.475,10);scene.add(body);
 }
 const g=fixture();g.heights=[1];
 const room={siteId:'home',level:0,roomId:1},query=createPlayerCameraSightline(()=>scene,()=>0);
 const frame=playerCameraFrame(g,foot,origin,33,query,{player:room,
  companions:[{id:'short',position:{xM:101,zM:100,yM:0},heightM:.95,room}]},.95)!;
 expect(frame).not.toBeNull();expect(frame.kind).toBe('party');
 expect(frame.target[1]).toBeCloseTo(.95*1.15/1.8);
 expect(frame.position![1]).toBeLessThan(1.07);
 expect(query([21,.95*1.15/1.8,10],frame.position!,'short')).toBeNull();
});

describe('current measured camera body binding', () => {
  it('uses only a measured height at matching accepted feet', () => {
    const body={...foot,heightM:.95,radiusM:.3};
    expect(cameraBodyHeightAt(foot,body)).toBe(.95);
    expect(cameraBodyHeightAt(foot,{...body,xM:body.xM+.002})).toBeUndefined();
    expect(cameraBodyHeightAt(foot,{...body,yM:3})).toBeUndefined();
    expect(cameraBodyHeightAt(foot,null)).toBeUndefined();
    expect(cameraBodyFocusHeight()).toBe(1.15);
    expect(cameraBodyFocusHeight(.95)).toBeCloseTo(.95*1.15/1.8);
  });
  it('does not turn malformed feet or body heights into a measurement', () => {
    for(const heightM of [0,-1,NaN,Infinity]) {
      expect(cameraBodyHeightAt(foot,{...foot,heightM,radiusM:.3})).toBeUndefined();
      expect(cameraBodyFocusHeight(heightM)).toBeNull();
    }
    expect(cameraBodyHeightAt({...foot,yM:NaN},{...foot,heightM:1,radiusM:.3})).toBeUndefined();
  });
});
