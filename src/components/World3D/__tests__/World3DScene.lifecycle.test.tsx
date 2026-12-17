/**
 * @file World3DScene.lifecycle.test.tsx
 * @description Focused lifecycle proof for the streamed 3D scene shell. It keeps the
 * container visibly sized, verifies the camera/origin wiring on mount, and confirms the
 * first streaming update renders loaded chunk content into the scene. The streamer itself
 * still has a separate StrictMode regression test in useChunkStreaming.test.tsx.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import World3DScene, { FurnishingHoverLabel } from '../World3DScene';
import { buildRoofGeometry } from '@/systems/world3d/buildingModels';
import type { ChunkLoader } from '@/systems/world3d/types';
import { ActorPersonalSpaceContext, ResidentPoseContext } from '../ActorPersonalSpaceContext';
import type {ActorBody} from '../actorPersonalSpace';
import { ResidentPoseLedger } from '../residentPoseLedger';
import {GroundFurnishingContext} from '../GroundFurnishingContext';

// Passthrough spy: the roof BufferGeometry is built from plain arrays and
// memoized in a module cache, so its dimensions are not visible through the
// JSDOM attribute serialization. Spying on the builder lets the proof assert
// the envelope-derived dims it was asked for. NOT cleared in beforeEach —
// the cache means the builder runs on whichever test renders the dims first.
vi.mock('@/systems/world3d/buildingModels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/systems/world3d/buildingModels')>();
  return { ...actual, buildRoofGeometry: vi.fn(actual.buildRoofGeometry) };
});

const mockUpdate = vi.fn();
const mockOnChunkUpdate = vi.fn();
let observedResidentPoses: ResidentPoseLedger | null = null;
let observedResidentLife:NonNullable<React.ContextType<typeof GroundFurnishingContext>>['residentLife'];
vi.mock('../NearbyBuildingDoor', () => ({
  NearbyBuildingDoor: () => {
    observedResidentPoses = React.useContext(ResidentPoseContext);
    observedResidentLife=React.useContext(GroundFurnishingContext)?.residentLife;
    return null;
  },
}));
let mountCanvasChildren = true;
let mockCameraBody: ActorBody | null = null;
let observedActorSpace: React.ContextType<typeof ActorPersonalSpaceContext> = null;
let mockAvatarReport: ((foot:{xM:number;yM:number;zM:number})=>void) | undefined;
let lastCanvasDomElement: { addEventListener: ReturnType<typeof vi.fn> } | null = null;

// Mock the R3F canvas so the scene can be tested in JSDOM without a WebGL context.
vi.mock('@react-three/fiber', () => ({
  // SiteBuilding subscribes to the frame loop for roof auto-hide; the
  // structural proof does not run a render loop, so a no-op is sufficient.
  useFrame: vi.fn(),
  // The shared performance probe reads the renderer through useThree.
  useThree: (select?: (s: unknown) => unknown) => {
    // Mounted vegetation reads the camera projection even in a scene with no trees.
    const state = { camera: new THREE.PerspectiveCamera(), gl: { info: { render: {}, memory: {} } } };
    return select ? select(state) : state;
  },
  Canvas: ({ children, camera, onCreated }: any) => {
    React.useEffect(() => {
      const domElement = { addEventListener: vi.fn() };
      lastCanvasDomElement = domElement;
      onCreated?.({ gl: { domElement }, scene: new THREE.Scene() });
    }, [onCreated]);

    return (
      <div data-testid="world3d-canvas" data-camera-position={JSON.stringify(camera.position)}>
        {mountCanvasChildren ? children : null}
      </div>
    );
  },
}));

vi.mock('@react-three/drei', () => ({
  Html: ({ children }: any) => <div>{children}</div>,
  Sky: () => null,
}));

vi.mock('../PlayerAvatar', () => ({ default: ({onPositionChange}: {onPositionChange?: (foot: {xM:number;yM:number;zM:number}) => void}) => {
  const actors = React.useContext(ActorPersonalSpaceContext), report = React.useRef(onPositionChange);
  observedActorSpace=actors;mockAvatarReport=onPositionChange;
  report.current = onPositionChange;
  React.useLayoutEffect(() => {
    if (!mockCameraBody) return;
    actors?.set('player',mockCameraBody);
    report.current?.({xM:mockCameraBody.xM,yM:mockCameraBody.yM,zM:mockCameraBody.zM});
    return () => { actors?.delete('player'); };
  },[actors]);
  return <div data-testid="moving-player-body" />;
} }));
vi.mock('../NightSky', () => ({ default: () => null }));
// This suite checks the scene's camera wiring, not voxel worker construction.
vi.mock('../VolumeGroundBubble', () => ({ default: () => null }));
vi.mock('../VolumetricClouds', () => ({ default: () => null }));
vi.mock('@react-three/postprocessing', () => ({
  EffectComposer: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  N8AO: () => null, ToneMapping: () => null, SMAA: () => null,
}));
vi.mock('../SceneCast', () => ({ default: ({ cast }: { cast: { id: string }[] }) =>
  <div data-testid="staged-cast" data-members={cast.map(member => member.id).join(',')} /> }));

// The scene owns mount/camera wiring; the streamer is replaced with a deterministic hook
// result so this proof stays fast and non-flaky while the separate hook test covers lifecycle.
vi.mock('../useChunkStreaming', () => ({
  useChunkStreaming: () => ({
    loaded: [
      {
        cx: 4,
        cy: 2,
        lod: 'full',
        bundle: {
          cx: 4,
          cy: 2,
          decks: {
            positions: new Float32Array([0, 1, 0, 0, 1, 1, 1, 1, 0]),
            indices: new Uint32Array([0, 1, 2]),
            normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
            colors: new Float32Array(9).fill(1),
          },
          terrain: {
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
            indices: new Uint32Array([0, 1, 2]),
            normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
            colors: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1]),
          },
          water: undefined,
          roads: undefined,
          sites: [
            {
              id: 'town-4-2',
              kind: 'town',
              localX: 8,
              localZ: 12,
              surfaceY: 16,
              radius: 6,
              population: 120,
              walled: false,
            },
            {
              id: 'enterable-building',
              kind: 'town',
              localX: 16,
              localZ: 20,
              surfaceY: 16,
              radius: 6,
              population: 8,
              walled: false,
              boxWidth: 12,
              boxDepth: 10,
              boxHeight: 4,
              wallWidthM: 6,
              wallDepthM: 5,
              parts: [
                { x: 0, z: 0, w: 6, d: 0.4, h: 3, colorHex: '#b09a72' },
                {
                  x: 3,
                  z: 0,
                  w: 0.4,
                  d: 5,
                  h: 3,
                  colorHex: '#b09a72',
                  renderRole: 'tactical-only',
                },
              ],
            },
          ],
          vegetation: undefined,
        },
      },
    ],
    update: mockUpdate,
    pendingCount: 0,
  }),
}));

// The real controller is R3F-aware, so the test substitutes a minimal shell that exposes the
// props we care about without pulling in frame-loop machinery.
vi.mock('../FreeRoamCameraController', () => ({
  default: ({ initialTarget, sceneOrigin, onPositionChange, frameRequest, getPlayerTarget }: any) => (
    <div
      data-testid="camera-controller"
      data-has-on-position-change={String(typeof onPositionChange === 'function')}
      data-initial-target={JSON.stringify(initialTarget)}
      data-scene-origin={JSON.stringify(sceneOrigin)}
      data-frame-kind={frameRequest?.kind ?? 'none'}
      data-frame-target={JSON.stringify(frameRequest?.target)}
      data-player-focus={JSON.stringify(getPlayerTarget?.())}
    />
  ),
}));

const makeLoader = (): ChunkLoader =>
  async () => ({
    cx: 4,
    cy: 2,
    terrain: {
      positions: new Float32Array(0),
      indices: new Uint32Array(0),
      normals: new Float32Array(0),
      colors: new Float32Array(0),
    },
    sites: [],
  });

describe('World3DScene lifecycle proof', () => {
  it('exposes fresh detached DEV movement bodies and invalidates its reader on unmount',()=>{
    mockCameraBody={xM:100,yM:0,zM:100,heightM:1.97,radiusM:1.07,
      footprint:{minXM:-.53,maxXM:.53,minZM:-.92,maxZM:.52,yawRad:.4}};
    const view=render(<World3DScene loader={makeLoader()} start={[100,0,100]} viewProfile="ground" />);
    const w=window as unknown as {__wf3dActors?:()=>{scope:string;sceneOrigin:{x:number;z:number};bodies:readonly {key:string;body:ActorBody}[]}|null};
    expect(w.__wf3dActors).toBeTypeOf('function');
    const read=w.__wf3dActors!,first=read()!;
    expect(first.scope).toBe('mounted-actor-movement-ledger');expect(first.sceneOrigin).toEqual({x:100,z:100});
    expect(first.bodies.find(row=>row.key==='player')!.body).toEqual(mockCameraBody);
    expect(Object.isFrozen(first)).toBe(true);expect(Object.isFrozen(first.sceneOrigin)).toBe(true);
    observedActorSpace!.set('player',{...mockCameraBody,xM:101});
    expect(read()!.bodies.find(row=>row.key==='player')!.body.xM).toBe(101);
    expect(first.bodies.find(row=>row.key==='player')!.body.xM).toBe(100);
    view.unmount();expect(w.__wf3dActors).toBeUndefined();expect(read()).toBeNull();
  });
  it('withdraws the DEV observer while suspended and replaces its origin on resume',()=>{
    const loader=makeLoader(),view=render(<World3DScene loader={loader} start={[100,0,100]} />);
    const w=window as unknown as {__wf3dActors?:()=>{sceneOrigin:{x:number;z:number};bodies:readonly unknown[]}|null};
    expect(w.__wf3dActors).toBeTypeOf('function');const old=w.__wf3dActors!;
    view.rerender(<World3DScene loader={loader} start={[100,0,100]} suspended />);
    expect(w.__wf3dActors).toBeUndefined();expect(old()).toBeNull();
    view.rerender(<World3DScene loader={loader} start={[110,0,100]} />);
    expect(w.__wf3dActors!()!.sceneOrigin).toEqual({x:110,z:100});
    expect(w.__wf3dActors!()!.bodies).toEqual([]);expect(old()).toBeNull();
    view.unmount();
  });
  it('does not publish the movement inspection hook outside DEV',()=>{
    vi.stubEnv('DEV',false);
    try{
      const view=render(<World3DScene loader={makeLoader()} start={[100,0,100]} />);
      expect((window as unknown as {__wf3dActors?:unknown}).__wf3dActors).toBeUndefined();
      view.unmount();
    }finally{vi.unstubAllEnvs();}
  });
  it('does not remove a newer observer installed by another mounted scene',()=>{
    const view=render(<World3DScene loader={makeLoader()} start={[100,0,100]} />);
    const w=window as unknown as {__wf3dActors?:()=>unknown},old=w.__wf3dActors;
    expect(old).toBeTypeOf('function');
    const replacement=()=>null;w.__wf3dActors=replacement;
    view.unmount();expect(w.__wf3dActors).toBe(replacement);expect(old!()).toBeNull();
    delete w.__wf3dActors;
  });

  it('binds explicit and live camera focus to the measured body at accepted feet', () => {
    const foot={xM:100,zM:100,yM:0};
    const ground={cols:1,rows:1,heights:[0],buildings:[],decks:[],rosters:[]} as unknown as
      NonNullable<React.ComponentProps<typeof World3DScene>['groundWorld']>;
    const props={loader:makeLoader(),start:[100,0,100] as [number,number,number],groundWorld:ground,playerGroundPos:foot,viewProfile:'ground' as const};
    const roomData={nonce:1,ground,player:foot,companions:[],siteIds:[],visits:new Map(),planSignature:'v0',plansReady:true};
    const view=render(<World3DScene {...props} framePlayerNonce={1} cameraFrameRoomData={roomData} />);
    // Exhaust ordinary streamed-plan retries before the model arrives. Body
    // readiness is a new measurement, not another blind geometry retry.
    for(let i=1;i<=3;i++) view.rerender(<World3DScene {...props} framePlayerNonce={1}
      cameraFrameRoomData={{...roomData,planSignature:'v'+i}} />);
    const controller=screen.getByTestId('camera-controller');
    expect(JSON.parse(controller.getAttribute('data-frame-target')!)[1]).toBe(1.15);
    // A real model can finish after the command. Publish through the avatar's
    // normal ledger/report contract without issuing a second frame nonce.
    act(()=>{
      mockCameraBody={...foot,heightM:.95,radiusM:.3};
      observedActorSpace!.set('player',mockCameraBody);mockAvatarReport?.({...foot});
    });
    expect(JSON.parse(controller.getAttribute('data-frame-target')!)[1]).toBeCloseTo(.95*1.15/1.8);
    expect(JSON.parse(controller.getAttribute('data-player-focus')!)[1]).toBeCloseTo(.95*1.15/1.8);
    act(()=>{
      observedActorSpace!.set('player',{...foot,xM:102,heightM:.95,radiusM:.3});
      mockAvatarReport?.({...foot});
    });
    expect(JSON.parse(controller.getAttribute('data-frame-target')!)[1]).toBe(1.15);
    expect(JSON.parse(controller.getAttribute('data-player-focus')!)[1]).toBe(1.15);
  });
  it('keeps source-owned accepted feet through a prop-stage ground copy and origin change', () => {
    const source = new ResidentPoseLedger(), loader = makeLoader();
    const ground = {cols:1,rows:1,heights:[0],buildings:[],decks:[],rosters:[]} as unknown as
      NonNullable<React.ComponentProps<typeof World3DScene>['groundWorld']>;
    let at='0351-01-01T18:30:00Z';
    const residentLife={readObservation:()=>({sourceIdentity:'qualified-fixture-source',observedAt:at})};
    const props = {loader, groundWorld:ground, residentPoseLedger:source,residentLife};
    const view = render(<World3DScene {...props} start={[100,0,100]} />);
    expect(observedResidentLife).toBe(residentLife);
    const refused = {xM:12,yM:3,zM:14,yawRad:.7};
    observedResidentPoses!.accept('379:b201:head',refused);
    // The worker's Stage B copies ground to publish props. It has not started
    // another world or granted a fresh schedule-based placement.
    view.rerender(<World3DScene {...props} groundWorld={{...ground,props:[]}} start={[110,0,100]} />);
    expect(observedResidentPoses!.read('379:b201:head')).toEqual(refused);
    expect(observedResidentPoses).toBe(source);
    at='0351-01-01T18:31:00Z';
    expect(observedResidentLife).toBe(residentLife);
    expect(observedResidentLife!.readObservation()!.observedAt).toBe(at);
    // An actual source owner deliberately supplies a different ledger. Never
    // carry physical receipts into another generation by matching a name/id.
    const nextSource = new ResidentPoseLedger();
    view.rerender(<World3DScene {...props} residentPoseLedger={nextSource} start={[110,0,100]} />);
    expect(observedResidentPoses).toBe(nextSource);
    expect(observedResidentPoses!.read('379:b201:head')).toBeUndefined();
  });
  it('waits for a room-plan result before applying a player fallback or reporting failure', () => {
    const unavailable = vi.fn(), loader = makeLoader();
    const ground = {cols:1,rows:1,heights:[0],buildings:[]} as unknown as NonNullable<React.ComponentProps<typeof World3DScene>['cameraFrameRoomData']>['ground'];
    const data = {nonce:1,ground,player:{xM:100,zM:100,yM:0},
      companions:[{id:'elara',position:{xM:101,zM:100,yM:0}}],
      siteIds:['home'],visits:new Map(),planSignature:'same-plan',plansReady:false};
    const {rerender} = render(<World3DScene loader={loader} start={[100,0,100]}
      groundWorld={ground} framePlayerNonce={1} cameraFrameRoomData={data}
      onPlayerFrameUnavailable={unavailable} />);
    // Waiting is not a failed frame and must not briefly apply a lead-only eye.
    expect(screen.getByTestId('camera-controller')).toHaveAttribute('data-frame-kind','none');
    expect(unavailable).not.toHaveBeenCalled();
    // A terminal lookup with no usable room can still use the ordinary player
    // fallback. It must not leave the command waiting indefinitely.
    rerender(<World3DScene loader={loader} start={[100,0,100]} groundWorld={ground}
      framePlayerNonce={1} cameraFrameRoomData={{...data,plansReady:true}}
      onPlayerFrameUnavailable={unavailable} />);
    expect(screen.getByTestId('camera-controller')).toHaveAttribute('data-frame-kind','player');
    expect(unavailable).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    mockUpdate.mockClear();
    mockOnChunkUpdate.mockClear();
    lastCanvasDomElement = null;
    mountCanvasChildren = true;
    mockCameraBody = null;
    observedActorSpace=null;mockAvatarReport=undefined;
  });

  it('acknowledges terrain replacement only after the Canvas content commits and clears it on suspension/unmount', () => {
    mountCanvasChildren = false;
    const onMounted = vi.fn(), loader = makeLoader();
    const replacement = { key: 'volume:fixture', bounds: { minX: 512.1, maxX: 512.2, minZ: 256.1, maxZ: 256.2 } };
    const props = { loader, start: [512, 40, 256] as [number, number, number], viewProfile: 'ground' as const, terrainVolumeReplacement: replacement, onTerrainReplacementMounted: onMounted };
    const view = render(<World3DScene {...props} />);
    // R3F owns a separate commit root. Knowing a chunk is loaded is not proof
    // its clipped triangles have mounted inside that root.
    expect(onMounted).not.toHaveBeenCalledWith(replacement.key);
    mountCanvasChildren = true; view.rerender(<World3DScene {...props} />);
    expect(onMounted).toHaveBeenLastCalledWith(replacement.key);
    view.rerender(<World3DScene {...props} suspended />);
    expect(onMounted).toHaveBeenLastCalledWith(undefined);
    view.rerender(<World3DScene {...props} />);
    expect(onMounted).toHaveBeenLastCalledWith(replacement.key);
    view.unmount(); expect(onMounted).toHaveBeenLastCalledWith(undefined);
  });

  it('keeps one moving player body while an opening cast retains its NPCs', () => {
    render(<World3DScene loader={makeLoader()} start={[512, 40, 256]} viewProfile="ground"
      playerCharacter={{ id: 'player', name: 'Sana' } as import('@/types/character').PlayerCharacter}
      sceneCast={[{ id: 'player', name: 'Sana', isPlayer: true }, { id: 'resident', name: 'Bryn' }]} />);
    expect(screen.getAllByTestId('moving-player-body')).toHaveLength(1);
    expect(screen.getByTestId('staged-cast')).toHaveAttribute('data-members', 'resident');
  });

  it('keeps the shell visible, wires the mount update, and renders loaded chunk content', async () => {
    const { container } = render(
      <World3DScene
        loader={makeLoader()}
        start={[512, 40, 256]}
        startSurfaceY={40}
        onChunkUpdate={mockOnChunkUpdate}
      />,
    );

    // The wrapper fills its pane (height:100%) with a 520px floor as a blank-render
    // defense: the TransitionController root anchors the subtree to the viewport
    // (100dvh) so this 100% resolves to the full window instead of collapsing; the
    // The scene fills its pane while allowing short flex layouts to shrink.
    const shell = container.firstElementChild as HTMLElement;
    expect(shell.style.height).toBe('100%');
    // The pane now allows its flex parent to size short viewports without overflow.
    expect(shell.style.minHeight).toBe('0');

    // The camera shell and scene origin are the mount-time values the renderer needs to keep the
    // world anchored around the player instead of drifting or pointing at empty space.
    expect(screen.getByTestId('world3d-canvas')).toHaveAttribute(
      'data-camera-position',
      JSON.stringify([380, 300, 380]),
    );
    expect(screen.getByTestId('camera-controller')).toHaveAttribute(
      'data-initial-target',
      JSON.stringify([0, 40, 0]),
    );
    expect(screen.getByTestId('camera-controller')).toHaveAttribute(
      'data-scene-origin',
      JSON.stringify({ x: 512, z: 256 }),
    );
    expect(screen.getByTestId('camera-controller')).toHaveAttribute(
      'data-has-on-position-change',
      'true',
    );

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith(512, 256));
    await waitFor(() => expect(mockOnChunkUpdate).toHaveBeenCalledWith(1));
    await waitFor(() => expect(lastCanvasDomElement).not.toBeNull());

    // A loaded chunk should become actual scene content, not just an empty canvas shell.
    expect(container.querySelector('mesh')).not.toBeNull();
    // GG-704: both visible faces, separate shadow pass. Actual WebGPU output
    // is checked by reloading the saved town in the game.
    const deck = container.querySelector('mesh[name="world3d:decks"] meshstandardmaterial');
    expect(deck?.getAttribute('side')).toBe(String(THREE.DoubleSide));
    expect(deck?.getAttribute('shadowside')).toBe(String(THREE.BackSide));
    // The second wall remains in the streamed payload for tactical extraction,
    // but the owning neighbor alone is allowed to draw shared masonry.
    expect(container.querySelector('mesh[position="3,1.5,0"]')).toBeNull();
    expect(lastCanvasDomElement?.addEventListener).toHaveBeenCalledWith(
      'webglcontextlost',
      expect.any(Function),
      false,
    );
    expect(lastCanvasDomElement?.addEventListener).toHaveBeenCalledWith(
      'webglcontextrestored',
      expect.any(Function),
      false,
    );
  });

  it('sizes enterable-building roofs from wall envelopes and lights their underside', async () => {
    const { container } = render(
      <World3DScene
        loader={makeLoader()}
        start={[512, 40, 256]}
        startSurfaceY={40}
      />,
    );

    await waitFor(() => expect(mockUpdate).toHaveBeenCalledWith(512, 256));

    // The cone-as-pyramid roof is retired (Task 7): roofs are real-size
    // buildRoofGeometry meshes with their base at wall-top Y — no scale/yaw.
    expect(container.querySelector('conegeometry')).toBeNull();

    // Enterable buildings use a smaller interior wall envelope than the
    // reserved plot. The roof must cover that wall envelope plus a tight eave
    // (6+0.9 x 5+0.9 m) instead of spreading across the whole plot and leaving
    // a visible gap; the rise is half the narrow span. No roofForm on the
    // site means the legacy hip default.
    expect(buildRoofGeometry).toHaveBeenCalledWith('hip', 6.9, 5.9, 2.95);

    // The roof mesh sits at wall-top Y (boxHeight 4) with its base at y=0,
    // and its underside stays lit for the look-up-from-inside moment.
    const roofMesh = container.querySelector('mesh[position="0,4,0"]');
    expect(roofMesh).not.toBeNull();
    const roofMaterial = roofMesh?.querySelector('meshstandardmaterial');
    expect(roofMaterial).toHaveAttribute('side', String(THREE.DoubleSide));
  });
});

it('identifies direct mesh hover without promising the object is reachable', () => {
  render(<FurnishingHoverLabel kind="supply_crate" />);
  expect(screen.getByText('supply crate', {exact:true})).toBeInTheDocument();
  expect(screen.queryByText(/^Examine /)).not.toBeInTheDocument();
});
