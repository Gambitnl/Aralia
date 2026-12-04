import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { inspectGroundWater, inspectGroundWaterFootprint, publishedGroundWaterSurfaceYAt } from '../groundWaterSurfaceQuery';
import { sampleGroundChunk, type GroundWorld } from '../groundChunkLoader';
import { buildWaterMesh } from '../../../world3d/waterGeometry';
import { metersToHeight, WORLD3D_CONFIG } from '../../../world3d/config';
import { GROUND_METERS_PER_CELL } from '../groundWorldAdapter';

function ground(overrides: Partial<GroundWorld> = {}): GroundWorld {
  return { cols: 4, rows: 4, heights: Array(16).fill(0), biomeIds: Array(16).fill('plains'), extentMetersX: 4, extentMetersZ: 4,
    features: [], props: [], hostiles: [], hiddenSites: [], dungeonEntrances: [], rivers: [], roads: [], walls: [], waterBodies: [],
    decks: [], gatehouses: [], towns: [], buildings: [], rosters: [], occupants: [], ...overrides };
}

function renderedOracle(source: GroundWorld) {
  const meshes: THREE.Mesh[] = [], size = WORLD3D_CONFIG.CHUNK_WORLD_SIZE;
  for (let cx = -1; cx <= 2; cx++) for (let cy = -1; cy <= 2; cy++) {
    const water = buildWaterMesh(sampleGroundChunk(source, cx, cy, 17));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(water.positions, 3));
    geometry.setIndex(new THREE.BufferAttribute(water.indices, 1));
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    mesh.position.set(cx * size, 0, cy * size); mesh.updateMatrixWorld(true); meshes.push(mesh);
  }
  return {
    height(x: number, z: number) { return new THREE.Raycaster(new THREE.Vector3(x, 100, z), new THREE.Vector3(0, -1, 0)).intersectObjects(meshes)[0]?.point.y; },
    dispose() { for (const mesh of meshes) { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose(); } },
  };
}

describe('published ground water surface admission', () => {
  it('finds published water inside a footprint even when its center and four corners are dry', () => {
    const source=ground({waterBodies:[{kind:'lake',surfaceY:2,pointsM:[
      {x:20.13,z:18.05},{x:20.17,z:18.05},{x:20.17,z:18.15},{x:20.13,z:18.15},
    ]}]});
    const body={minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0},before=JSON.stringify(source);
    for(const [x,z]of [[20,18],[19.7,17.8],[19.7,18.2],[20.3,17.8],[20.3,18.2]])
      expect(publishedGroundWaterSurfaceYAt(source,x,z)).toBeUndefined();
    expect(inspectGroundWaterFootprint(source,{xM:20,zM:18},body)).toEqual({status:'valid',surfaceY:2});
    expect(JSON.stringify(source)).toBe(before);
  });
  it('queries the whole footprint across a clipped chunk seam without changing source geometry', () => {
    const source=ground({waterBodies:[{kind:'lake',surfaceY:4,pointsM:[
      {x:127.99,z:20},{x:128.01,z:20},{x:128.01,z:20.1},{x:127.99,z:20.1},
    ]}]});
    const f={minXM:-.4,maxXM:.4,minZM:-.2,maxZM:.2,yawRad:0};
    expect(inspectGroundWaterFootprint(source,{xM:127.8,zM:20.05},f)).toEqual({status:'valid',surfaceY:4});
    expect(inspectGroundWaterFootprint(source,{xM:126,zM:20.05},f)).toEqual({status:'valid',surfaceY:undefined});
  });
  it('refuses an unresolved ribbon inside an asymmetric footprint whose center and corners are outside it', () => {
    const source=ground({rivers:[{points:[{x:20,z:20},{x:20,z:22}],widthM:.01}]});
    const f={minXM:-10,maxXM:0,minZM:-2,maxZM:2,yawRad:0};
    for(const [x,z]of [[26,21],[16,19],[16,23],[26,19],[26,23]])expect(inspectGroundWater(source,x,z).status).toBe('valid');
    expect(inspectGroundWaterFootprint(source,{xM:26,zM:21},f)).toMatchObject({status:'unavailable'});
  });
  it('keeps malformed and overlarge footprint queries unavailable rather than dry', () => {
    const f={minXM:-.3,maxXM:.3,minZM:-.2,maxZM:.2,yawRad:0};
    expect(inspectGroundWaterFootprint(ground(),{xM:0,zM:0},{...f,yawRad:NaN})).toMatchObject({status:'unavailable'});
    expect(inspectGroundWaterFootprint(ground(),{xM:0,zM:0},
      {...f,minXM:-1e6,maxXM:1e6,minZM:-1e6,maxZM:1e6})).toMatchObject({status:'unavailable'});
  });
  it('does not call a carved channel dry when the coarse chunk corners are all above its waterline', () => {
    // This is the played Todtnau failure class: corner-only terrain sampling
    // erases the bed and drops every query triangle while water remains visible.
    const cols = 129, rows = 129;
    const source = ground({ cols, rows,
      extentMetersX: cols * GROUND_METERS_PER_CELL, extentMetersZ: rows * GROUND_METERS_PER_CELL,
      heights: Array.from({ length: cols * rows }, (_, i) => {
        const z = Math.floor(i / cols) * GROUND_METERS_PER_CELL;
        return metersToHeight(Math.abs(z - 64) < 8 ? -2 : 6);
      }),
      biomeIds: Array(cols * rows).fill('plains'),
      rivers: [{ sourceKind: 'river', points: [{ x: 12, z: 64 }, { x: 116, z: 64 }],
        widthM: 8, surfaceWidthM: [8, 8], waterlineY: [2, 2] }],
    });
    const before = JSON.stringify(source), oracle = renderedOracle(source);
    try {
      expect(oracle.height(64, 64)).toBeCloseTo(2, 5);
      expect(publishedGroundWaterSurfaceYAt(source, 64, 64)).toBeCloseTo(2, 5);
      expect(publishedGroundWaterSurfaceYAt(source, 64, 80)).toBeUndefined();
      expect(JSON.stringify(source)).toBe(before);
    } finally { oracle.dispose(); }
  });

  it('includes visible bank overdraw but does not widen a town ribbon to its regional referee width', () => {
    const source = ground({ rivers: [{ sourceKind: 'river', sourceId: 42, points: [{ x: 10, z: 64 }, { x: 110, z: 64 }],
      widthM: 68, surfaceWidthM: [4, 4], waterlineY: [6, 4] }] });
    expect(publishedGroundWaterSurfaceYAt(source, 60, 67)).toBeCloseTo(5, 5);
    expect(publishedGroundWaterSurfaceYAt(source, 60, 68)).toBeUndefined();
    expect(publishedGroundWaterSurfaceYAt(source, 60, 64)).toBeCloseTo(5, 5);
  });

  it('matches independently raycast rendered triangles through bends, taper and chunk seams', () => {
    const source = ground({ rivers: [{ sourceKind: 'river', points: [{ x: 20, z: 40 }, { x: 70, z: 45 }, { x: 125, z: 90 }, { x: 160, z: 110 }],
      widthM: 40, surfaceWidthM: [4, 20, 8, 3], waterlineY: [8, 7, 5, 4] }] });
    const before = JSON.stringify(source), oracle = renderedOracle(source);
    let wet = 0, dry = 0;
    try {
      for (let x = 16.3; x < 167; x += 7.7) for (let z = 25.1; z < 125; z += 6.3) {
        const expected = oracle.height(x, z), actual = publishedGroundWaterSurfaceYAt(source, x, z);
        if (expected == null) { expect(actual).toBeUndefined(); dry++; }
        else { expect(actual).toBeCloseTo(expected, 5); wet++; }
      }
      expect(wet).toBeGreaterThan(20); expect(dry).toBeGreaterThan(20);
      expect(JSON.stringify(source)).toBe(before);
    } finally { oracle.dispose(); }
  });

  it('reads a neighboring chunk ribbon overhang even when the point chunk contains no centerline', () => {
    const source = ground({ rivers: [{ sourceKind: 'river', points: [{ x: 100, z: 126 }, { x: 120, z: 126 }],
      widthM: 4, surfaceWidthM: [4, 4], waterlineY: [5, 5] }] });
    expect(sampleGroundChunk(source, 0, 1, 17).rivers).toHaveLength(0);
    expect(publishedGroundWaterSurfaceYAt(source, 110, 129)).toBeCloseTo(5, 6);
    expect(publishedGroundWaterSurfaceYAt(source, 110, 130)).toBeUndefined();
  });

  it('uses drawn water bodies, keeps the highest overlapping layer and excludes a suppressed duplicate', () => {
    const square = [{ x: 20, z: 20 }, { x: 50, z: 20 }, { x: 50, z: 50 }, { x: 20, z: 50 }];
    const source = ground({ waterBodies: [
      { kind: 'lake', pointsM: square, surfaceY: 3 },
      { kind: 'lake', pointsM: square, surfaceY: 7 },
      { kind: 'river', pointsM: square, surfaceY: 100, drawnByRiverRibbon: true },
    ] });
    expect(publishedGroundWaterSurfaceYAt(source, 35, 35)).toBeCloseTo(7, 6);
    expect(inspectGroundWaterFootprint(source,{xM:35,zM:35},
      {minXM:-.4,maxXM:.4,minZM:-.2,maxZM:.2,yawRad:Math.PI/4})).toEqual({status:'valid',surfaceY:7});
    expect(publishedGroundWaterSurfaceYAt(source, 60, 35)).toBeUndefined();
  });

  it('keeps legacy unqualified ribbons unknown and rejects invalid query coordinates', () => {
    const source = ground({ rivers: [{ sourceKind: 'river', points: [{ x: 10, z: 20 }, { x: 80, z: 20 }], widthM: 8 }] });
    // Unknown native water is now an explicit admission refusal, never dry.
    expect(() => publishedGroundWaterSurfaceYAt(source, 40, 20)).toThrow(/waterline unavailable/);
    expect(inspectGroundWater(source, 40, 20)).toMatchObject({status: 'unavailable'});
    expect(publishedGroundWaterSurfaceYAt(source, NaN, 20)).toBeUndefined();
    expect(publishedGroundWaterSurfaceYAt(source, 40, Infinity)).toBeUndefined();
  });
});
