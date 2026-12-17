import React from 'react';
import { BufferGeometry, Mesh, PlaneGeometry, Scene } from 'three';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ability, BattleMapData, BattleMapTile, CombatAction, CombatCharacter } from '../../../types/combat';
import { createMockCombatCharacter } from '../../../utils/core/factories';
import {
  clearFightInPlaceHandoff,
  setFightInPlaceHandoff,
} from '../../../systems/combat/fightInPlace/fightInPlaceHandoff';
import { GROUND_METERS_PER_CELL_FIP } from '../../../systems/combat/fightInPlace/inSceneMovement';

// -----------------------------------------------------------------------------
// agora-1224 — full in-scene 3D targeting for abilities and attacks.
//
// Targeting used to be deferred to the 2D-board toggle. These tests prove the
// in-scene surface now arms an ability, aims it with the SAME ground-pick plane
// that moves, rules the click with the shared target referee, and commits the
// action the 2D board would have committed — and that an out-of-range click
// commits nothing and explains itself instead.
//
// World3DScene and the R3F combat layer are mocked: a ground click cannot be
// pixel-simulated in jsdom, so the test drives the layer's own `onGroundPick`
// prop, which is exactly the callback a real raycast hit invokes.
// -----------------------------------------------------------------------------

let lastLayerProps: {
  onGroundPick?: (worldXM: number, worldZM: number) => void;
  reachable?: { centerXM: number; centerZM: number; movementFeet: number } | null;
} = {};

let lastSceneLoader: unknown = null;
let lastTerrainTrace: { onCommit: (scene: Scene) => void; onFrame: () => void } | undefined;
let notifyChunks: ((count: number) => void) | undefined;
let sampleCanvas: ((frame: {scene: Scene; clock: {elapsedTime: number}}) => void) | undefined;
let sceneTime = 0;
const frame = (scene: Scene) => act(()=>sampleCanvas?.({scene,clock:{elapsedTime:sceneTime += 1}}));
vi.mock('@react-three/fiber', () => ({ useFrame: (cb: typeof sampleCanvas) => {sampleCanvas = cb;} }));
vi.mock('../../World3D/World3DScene', () => ({
  default: ({ combatLayer, loader, onChunkUpdate, terrainCommitTrace }: { combatLayer?: React.ReactNode; loader?: unknown; onChunkUpdate?: (count: number) => void; terrainCommitTrace?: typeof lastTerrainTrace }) => {
    notifyChunks = onChunkUpdate;
    lastSceneLoader = loader;
    lastTerrainTrace = terrainCommitTrace;
    return <div data-testid="mock-world3d-scene">{combatLayer}</div>;
  },
}));

// The fight builds its own worker chunk loader (2026-10-30); jsdom has no
// Worker, so the loader is a recorded stand-in.
const pendingChunks: Array<{ promise: Promise<unknown>; resolve: (value: unknown) => void }> = [];
const loaderLog: Array<{ ground: unknown; disposed: boolean; loader: unknown }> = [];
vi.mock('../../World3D/createGroundWorkerChunkLoader', () => ({
  createGroundWorkerChunkLoader: (ground: unknown) => {
    const entry = { ground, disposed: false, loader: null as unknown };
    const loader = Object.assign(() => {
      let resolve!: (value: unknown) => void;
      const promise = new Promise(ready => { resolve = ready; });
      pendingChunks.push({ promise, resolve });
      return promise;
    }, { dispose: () => { entry.disposed = true; } });
    entry.loader = loader;
    loaderLog.push(entry);
    return loader;
  },
}));

vi.mock('../../World3D/combat/InPlaceCombatLayer', () => ({
  default: (props: Record<string, unknown>) => {
    lastLayerProps = props as typeof lastLayerProps;
    return <div data-testid="mock-in-place-layer" />;
  },
}));

// Imported after the mocks so the component under test binds to them.
import InPlaceCombatScene, {
  getArmedAbilityRangeFeet,
  listInSceneAimableAbilities,
  resolveInSceneTargetPick,
} from '../InPlaceCombatScene';

const ANCHOR = { playerXM: 100, playerZM: 250 };
const PATCH_WIDTH = 21;
const PATCH_HEIGHT = 21;
const CENTER = { x: 10, y: 10 };

function makePatch(): BattleMapData {
  const tiles = new Map<string, BattleMapTile>();
  for (let y = 0; y < PATCH_HEIGHT; y += 1) {
    for (let x = 0; x < PATCH_WIDTH; x += 1) {
      const id = `${x}-${y}`;
      tiles.set(id, {
        id,
        coordinates: { x, y },
        terrain: 'grass',
        elevation: 0,
        movementCost: 5,
        blocksLoS: false,
        blocksMovement: false,
        decoration: null,
        effects: [],
      });
    }
  }
  return { dimensions: { width: PATCH_WIDTH, height: PATCH_HEIGHT }, tiles, theme: 'forest', seed: 7 };
}

/** The world meters at the center of a patch tile, mirroring the extraction math. */
function worldMetersOfTile(x: number, y: number): { xM: number; zM: number } {
  return {
    xM: ANCHOR.playerXM + (x - CENTER.x) * GROUND_METERS_PER_CELL_FIP,
    zM: ANCHOR.playerZM + (y - CENTER.y) * GROUND_METERS_PER_CELL_FIP,
  };
}

/** A plain one-target weapon swing: range 1 tile (5 ft), costs the Action. */
function makeSwordAbility(overrides: Partial<Ability> = {}): Ability {
  return {
    id: 'longsword',
    name: 'Longsword',
    description: 'A melee weapon attack.',
    type: 'attack',
    cost: { type: 'action' },
    targeting: 'single_enemy',
    range: 1,
    effects: [],
    attackType: 'weapon',
    ...overrides,
  } as Ability;
}

function makeHero(abilities: Ability[]): CombatCharacter {
  return createMockCombatCharacter({
    id: 'hero',
    name: 'Hero',
    team: 'player',
    position: { x: CENTER.x, y: CENTER.y },
    abilities,
  });
}

function makeGoblin(position: { x: number; y: number }): CombatCharacter {
  return createMockCombatCharacter({
    id: 'goblin',
    name: 'Goblin',
    team: 'enemy',
    position,
  });
}

function renderScene(characters: CombatCharacter[], ready = true) {
  const committed: CombatAction[] = [];
  const notices: string[] = [];
  const { unmount } = render(
    <InPlaceCombatScene
      characters={characters}
      mapData={makePatch()}
      currentCharacterId="hero"
      onCommitMove={(action) => committed.push(action)}
      // A cast goes through the 2D board's own executeAbility (2026-10-29,
      // GG-533); record it in the same list as the action it commits.
      onExecuteAbility={(ability, caster, targetPosition, targetCharacterIds) => {
        committed.push({ type: 'ability', abilityId: ability.id, characterId: caster.id, targetPosition, targetCharacterIds } as CombatAction);
      }}
      onNotify={(message) => notices.push(message)}
    />,
  );
  if (ready) proveMountedTerrain();
  return { committed, notices, unmount };
}

function proveMountedTerrain() {
  const scene=new Scene(), geometry=new PlaneGeometry(1,1);
  const terrain=new Mesh(geometry);
  terrain.name='world3d:terrain';
  scene.add(terrain);
  act(()=>notifyChunks?.(1));
  frame(scene);
  geometry.dispose();
}

/** Drive the layer's own ground-pick callback — the callback a real raycast hit invokes. */
function groundPick(xM: number, zM: number) {
  act(() => { lastLayerProps.onGroundPick!(xM, zM); });
}

describe('InPlaceCombatScene in-scene targeting', () => {
  beforeEach(() => {
    lastLayerProps = {};
    pendingChunks.length = 0;
    notifyChunks = undefined;
    sampleCanvas = undefined;
    sceneTime = 0;
    setFightInPlaceHandoff({
      ground: { heights: [7] },
      loader: {},
      sceneOrigin: { x: 0, z: 0 },
      anchor: ANCHOR,
      surfaceY: 0,
      worldSeed: 1,
    });
  });

  afterEach(() => {
    clearFightInPlaceHandoff();
    vi.restoreAllMocks();
  });

  // ==========================================================================
  // Pure referee helpers
  // ==========================================================================

  it('withholds map guidance and selection until the owned canvas mounts nonempty admitted terrain', () => {
    renderScene([makeHero([makeSwordAbility()])], false);
    const loading=()=>expect(screen.getByText('Loading local battlefield… 2D available.')).toBeVisible();
    loading();
    expect(lastLayerProps.onGroundPick).toBeUndefined();

    const scene=new Scene(), geometry=new PlaneGeometry(1,1), emptyGeometry=new BufferGeometry();
    const wrongMesh=new Mesh(geometry);
    wrongMesh.name='world3d:terrain-skirt';
    const terrain=new Mesh<BufferGeometry>(geometry);
    terrain.name='world3d:terrain';
    scene.add(wrongMesh,terrain);
    frame(scene);loading();
    terrain.geometry=emptyGeometry;
    act(()=>notifyChunks?.(1));
    frame(scene);loading();
    terrain.geometry=geometry;
    terrain.visible=false;
    frame(scene);loading();
    terrain.visible=true;
    frame(scene);
    expect(screen.getByText(/click the ground to move/i)).toBeVisible();
    expect(lastLayerProps.onGroundPick).toBeTypeOf('function');

    act(()=>notifyChunks?.(0));loading();
    expect(lastLayerProps.onGroundPick).toBeUndefined();
    geometry.dispose();emptyGeometry.dispose();
  });


  it('only emits bounded, deduplicated readiness labels when explicitly opted in', () => {
    const oldURL = window.location.href;
    const oldMark = Object.getOwnPropertyDescriptor(window.performance, 'mark');
    const mark = vi.fn();
    Object.defineProperty(window.performance, 'mark', { configurable: true, value: mark });
    try {
      window.history.replaceState(null, '', '/');
      const withoutTrace = renderScene([makeHero([])], false);
      expect(screen.getByText(/Loading local battlefield.*2D available/)).toBeVisible();
      withoutTrace.unmount();
      expect(mark).not.toHaveBeenCalled();

      window.history.replaceState(null, '', '/?combatReadyTrace=1');
      const traced = renderScene([makeHero([])], false);
      act(() => notifyChunks?.(1));
      act(() => notifyChunks?.(7)); // same effective state
      frame(new Scene()); // first production scan runs, but finds no eligible terrain
      proveMountedTerrain();
      act(() => notifyChunks?.(0));
      traced.unmount();
      renderScene([makeHero([])], false).unmount();

      const labels = mark.mock.calls.map(([label]) => label);
      const generations = labels.map(label => label.split(':')[2]);
      expect(new Set(generations.slice(0, 9)).size).toBe(1);
      expect(generations[9]).not.toBe(generations[0]);
      expect(labels.map(label => label.split(':').slice(3).join(':'))).toEqual([
        'loaded-chunks-zero:material-terrain-unmounted:pending:banner-visible',
        'admission-subscriber-mounted',
        'loaded-chunks-positive:material-terrain-unmounted:pending:banner-visible',
        'first-admission-frame-empty',
        'admission-positive-enqueued',
        'ready-dom-committed',
        'loaded-chunks-positive:material-terrain-mounted:ready:banner-hidden',
        'loaded-chunks-zero:material-terrain-unmounted:pending:banner-visible',
        'owner-ended',
        'loaded-chunks-zero:material-terrain-unmounted:pending:banner-visible',
        'owner-ended',
      ]);
    } finally {
      window.history.replaceState(null, '', oldURL);
      if (oldMark) Object.defineProperty(window.performance, 'mark', oldMark);
      else Reflect.deleteProperty(window.performance, 'mark');
    }
  });


  it('distinguishes raw chunk, visible commit and frame without accepting a retired loader', async () => {
    const oldURL = window.location.href;
    const oldMark = Object.getOwnPropertyDescriptor(window.performance, 'mark');
    const mark = vi.fn();
    Object.defineProperty(window.performance, 'mark', { configurable: true, value: mark });
    const terrain = { positions: new Float32Array(9), indices: new Uint32Array(3) };
    const scene = new Scene(), geometry = new PlaneGeometry(1, 1);
    const mesh = new Mesh(geometry);
    mesh.name = 'world3d:terrain';
    try {
      window.history.replaceState(null, '', '/');
      const off = renderScene([makeHero([])], false);
      expect(lastTerrainTrace).toBeUndefined();
      expect(lastSceneLoader).toBe(loaderLog.at(-1)?.loader);
      off.unmount();
      window.history.replaceState(null, '', '/?combatReadyTrace=1');
      const obsolete = renderScene([makeHero([])], false);
      const oldRequest = (lastSceneLoader as () => Promise<unknown>)();
      expect(oldRequest).toBe(pendingChunks.at(-1)?.promise);
      const oldResolve = pendingChunks.at(-1)!.resolve;
      obsolete.unmount();
      const current = renderScene([makeHero([])], false);
      const trace = lastTerrainTrace!;
      const labels = () => mark.mock.calls.map(([label]) => label.split(':').at(-1))
        .filter(label => label?.startsWith('first-'));
      oldResolve({ terrain });
      await oldRequest;
      const emptyRequest = (lastSceneLoader as () => Promise<unknown>)();
      pendingChunks.at(-1)!.resolve({ terrain: { ...terrain, indices: new Uint32Array() } });
      await emptyRequest;
      trace.onCommit(scene);
      trace.onFrame();
      expect(labels()).toEqual(['first-canvas-frame']);
      const valid = (lastSceneLoader as () => Promise<unknown>)();
      pendingChunks.at(-1)!.resolve({ terrain });
      await valid;
      expect(labels()).toEqual(['first-canvas-frame', 'first-worker-terrain-triangles']);
      scene.add(mesh);
      trace.onCommit(scene);
      expect(labels().at(-1)).toBe('first-terrain-commit');
      trace.onFrame(); trace.onFrame(); trace.onCommit(scene);
      expect(labels()).toEqual(['first-canvas-frame', 'first-worker-terrain-triangles', 'first-terrain-commit', 'first-frame-after-terrain-commit']);
      current.unmount();
    } finally {
      geometry.dispose();
      window.history.replaceState(null, '', oldURL);
      if (oldMark) Object.defineProperty(window.performance, 'mark', oldMark);
      else Reflect.deleteProperty(window.performance, 'mark');
    }
  });

  it('streams the world through its own chunk loader, built from the handed-over ground and disposed at the end', () => {
    // Exploration disposes its own loader when it unmounts at the phase swap,
    // and a disposed loader never answers; so the fight must not reuse it.
    loaderLog.length = 0;
    const { unmount } = render(
      <InPlaceCombatScene
        characters={[makeHero([makeSwordAbility()])]}
        mapData={makePatch()}
        currentCharacterId="hero"
        onCommitMove={() => {}}
        onExecuteAbility={() => {}}
      />,
    );
    expect(loaderLog).toHaveLength(1);
    expect(loaderLog[0].ground).toEqual({ heights: [7] });
    expect(lastSceneLoader).toBe(loaderLog[0].loader);
    unmount();
    expect(loaderLog[0].disposed).toBe(true);
  });

  it('offers only aimable, affordable abilities', () => {
    const spent = createMockCombatCharacter({
      abilities: [makeSwordAbility()],
      actionEconomy: { action: { used: true, remaining: 0 } } as CombatCharacter['actionEconomy'],
    });
    expect(listInSceneAimableAbilities(spent)).toHaveLength(0);

    const ready = makeHero([
      makeSwordAbility(),
      // A whole-battlefield ability cannot be expressed by one ground click.
      makeSwordAbility({ id: 'shout', name: 'Shout', targeting: 'all_enemies' }),
    ]);
    expect(listInSceneAimableAbilities(ready).map(ability => ability.id)).toEqual(['longsword']);
  });

  it('resolves a world click to the tile and the creature standing on it', () => {
    const patch = makePatch();
    const goblin = makeGoblin({ x: CENTER.x + 1, y: CENTER.y });
    const world = worldMetersOfTile(CENTER.x + 1, CENTER.y);

    const pick = resolveInSceneTargetPick(patch, ANCHOR, [goblin], world.xM, world.zM);
    expect(pick?.tile).toEqual({ x: CENTER.x + 1, y: CENTER.y });
    expect(pick?.target?.id).toBe('goblin');

    const bare = worldMetersOfTile(CENTER.x + 3, CENTER.y);
    expect(resolveInSceneTargetPick(patch, ANCHOR, [goblin], bare.xM, bare.zM)?.target).toBeNull();

    // Far outside the extracted patch.
    expect(resolveInSceneTargetPick(patch, ANCHOR, [goblin], 9999, 9999)).toBeNull();
  });

  it('reports an ability reach in feet, the units the referee measures in', () => {
    expect(getArmedAbilityRangeFeet(makeSwordAbility({ range: 12 }))).toBe(60);
  });

  // ==========================================================================
  // The wired surface
  // ==========================================================================

  it('arms an ability from the in-scene bar and shows its reach instead of the move disc', () => {
    const hero = makeHero([makeSwordAbility()]);
    renderScene([hero, makeGoblin({ x: CENTER.x + 1, y: CENTER.y })]);

    // Nothing armed: the disc is the movement still left this turn.
    expect(lastLayerProps.reachable?.movementFeet).toBe(30);

    fireEvent.click(screen.getByTestId('fip-ability-longsword'));

    expect(screen.getByTestId('fip-ability-longsword')).toHaveAttribute('aria-pressed', 'true');
    // Armed: the disc is the ability's 5-ft reach.
    expect(lastLayerProps.reachable?.movementFeet).toBe(5);
  });

  it('casts through the 2D board\'s own executeAbility when a legal target is clicked', () => {
    const hero = makeHero([makeSwordAbility()]);
    const goblin = makeGoblin({ x: CENTER.x + 1, y: CENTER.y });
    const { committed, notices } = renderScene([hero, goblin]);

    fireEvent.click(screen.getByTestId('fip-ability-longsword'));
    const world = worldMetersOfTile(goblin.position.x, goblin.position.y);
    groundPick(world.xM, world.zM);

    expect(notices).toEqual([]);
    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatchObject({
      type: 'ability',
      abilityId: 'longsword',
      characterId: 'hero',
      targetPosition: { x: goblin.position.x, y: goblin.position.y },
      targetCharacterIds: ['goblin'],
    });
    // The click is spent: the surface disarms rather than arming a second swing.
    expect(screen.getByTestId('fip-ability-longsword')).toHaveAttribute('aria-pressed', 'false');
  });

  it('rejects an out-of-reach target with the shared referee reason and commits nothing', () => {
    const hero = makeHero([makeSwordAbility()]);
    const goblin = makeGoblin({ x: CENTER.x + 6, y: CENTER.y });
    const { committed, notices } = renderScene([hero, goblin]);

    fireEvent.click(screen.getByTestId('fip-ability-longsword'));
    const world = worldMetersOfTile(goblin.position.x, goblin.position.y);
    groundPick(world.xM, world.zM);

    expect(committed).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain('too far away');
  });

  it('rejects an ally clicked with an enemy-only ability', () => {
    const hero = makeHero([makeSwordAbility()]);
    const friend = createMockCombatCharacter({
      id: 'friend',
      name: 'Friend',
      team: 'player',
      position: { x: CENTER.x + 1, y: CENTER.y },
    });
    const { committed, notices } = renderScene([hero, friend]);

    fireEvent.click(screen.getByTestId('fip-ability-longsword'));
    const world = worldMetersOfTile(friend.position.x, friend.position.y);
    groundPick(world.xM, world.zM);

    expect(committed).toEqual([]);
    expect(notices[0]).toContain('can only target enemies');
  });

  it('keeps click-to-move alive while nothing is armed, and cancelling restores it', () => {
    const hero = makeHero([makeSwordAbility()]);
    const { committed } = renderScene([hero, makeGoblin({ x: CENTER.x + 1, y: CENTER.y })]);

    const destination = worldMetersOfTile(CENTER.x + 2, CENTER.y + 1);
    groundPick(destination.xM, destination.zM);
    expect(committed).toHaveLength(1);
    expect(committed[0]).toMatchObject({ type: 'move', targetPosition: { x: CENTER.x + 2, y: CENTER.y + 1 } });

    fireEvent.click(screen.getByTestId('fip-ability-longsword'));
    fireEvent.click(screen.getByTestId('fip-ability-cancel'));
    groundPick(destination.xM, destination.zM);

    expect(committed).toHaveLength(2);
    expect(committed[1].type).toBe('move');
  });
});
