/**
 * @file Static map data for the LIVE AGORA COLONY projection.
 *
 * WHAT THIS FILE IS
 * The colony is drawn from this one module. It is deliberately pure ES module
 * data with no DOM, no fetch and no clock, so `node --test` can prove the map is
 * real (every referenced file exists in the checkout) without a browser.
 *
 * MILESTONE 1 IS A GREYBOX
 * Right now the map is STRUCTURE, not live status. Rooms describe stable
 * subsystems that genuinely exist in the repo; each names the core files a
 * reader can open. `COLONY_MODE.dataSource` says `static-fixture` so no caller
 * can mistake this for a live feed. Milestone 3 binds the same shapes to the
 * daemon's existing GET /tasks, /agents, /locks and /events - this module stays
 * the static geometry, and status is layered on top of it there.
 *
 * HONESTY RULES BAKED INTO THE DATA
 * - Every handoff carries `source: 'demo'`; the page shows a DEMO badge that
 *   cannot be hidden. Nothing here is ever posted to the real board.
 * - Room status is `stable` (structural), never `working` or `claimed`. Those
 *   live state words arrive only with the real feed in milestone 3.
 * - A room may outgrow a file list; `files` is a reference set for inspection,
 *   not a claim of complete coverage of the subsystem.
 */

export const COLONY_VERSION = '0.5.0';

/**
 * The page's mode contract. `dataSource` is read by the page header AND by the
 * tests: `static-fixture` means every status-looking thing on screen is either
 * structural or explicitly demo.
 */
export const COLONY_MODE = Object.freeze({
  id: 'live-m6',
  label: 'MILESTONE 6 · READ-ONLY',
  dataSource: 'agora-readonly',
  honestLine:
    'Read-only binding to the Agora daemon: GET /tasks, /agents, /locks and the /events stream. Markers need a recorded claim and a recorded file; nothing on this page writes to the board, and the replay stays an opt-in demonstration. Four regions open building plans; the rest are labelled territories.',
});

/** Logical pixel size of one map tile. The renderer scales the whole plate. */
export const TILE = 20;

/**
 * The state language the colony will speak once it reads the real feed. In
 * milestone 1 the binding is OFF, so every entry is marked `planned` and the
 * legend says so instead of pretending a colour is live.
 */
export const COLONY_STATES = Object.freeze([
  {
    id: 'waiting',
    label: 'Unclaimed handoff',
    color: '#6aa9ff',
    planned: true,
    detail: 'A canonical handoff is parked at the hub. Nobody has claimed it.',
  },
  {
    id: 'claimed',
    label: 'Claimed',
    color: '#c9a4f0',
    planned: true,
    detail: 'A real claim is recorded. Nobody has shown work activity yet.',
  },
  {
    id: 'in-progress',
    label: 'In progress',
    color: '#58c78a',
    planned: true,
    detail: 'A real claim AND recent real task activity - not presence alone.',
  },
  {
    id: 'stale',
    label: 'Stale / offline',
    color: '#e5a33d',
    planned: true,
    detail: 'The owner stopped responding. The claim may still exist.',
  },
  {
    id: 'blocked',
    label: 'Blocked dependency',
    color: '#e2564a',
    planned: true,
    detail: 'A real dependency edge stops the work reaching this room.',
  },
  {
    id: 'demo',
    label: 'Demo / replay',
    color: '#9aa7b4',
    dashed: true,
    planned: false,
    detail: 'A local replay or fixture. Never presented as live work.',
  },
]);

/** Map shortcuts for the renderer. Rooms use `stable`; handoff rows use `demo`. */
export const COLONY_STATE_BY_ID = Object.freeze(
  Object.fromEntries([
    ...COLONY_STATES.map((state) => [state.id, state]),
    [
      'stable',
      {
        id: 'stable',
        label: 'Stable subsystem',
        color: '#9aa7b4',
        planned: false,
        detail: 'A subsystem that already exists in the repo. Structural, not live.',
      },
    ],
  ]),
);

/**
 * Two plates, one shared scale. Both are 20px tiles at the same rows/columns
 * ratio, so a pawn or a pad reads the same size on either map even though the
 * hub plate is narrower.
 *
 * Coordinates are whole tiles in plate space. Buildings own a wall ring; rooms
 * are absolute rects inside it; `links` are explicit stone paths (a straight
 * segment per pair of points) so a corridor can be reviewed by eye rather than
 * trusted to a router. `water` rects are drawn under buildings as a pond.
 */
export const PLATES = Object.freeze([
  {
    id: 'tactical',
    region: 'tactical-combat',
    feature: 'Tactical Combat',
    tag: 'FEATURE MAP',
    caption: 'Movement, Initiative and Reactions as three buildings around one receiving pad.',
    cols: 34,
    rows: 35,
    ground: { base: '#1d241f', patch: '#232b25', fleck: '#2a332c' },
    plaza: { x: 3, y: 12, w: 29, h: 5 },
    pad: { x: 13, y: 13, w: 3, h: 3, label: 'RECEIVING PAD', tagAlign: 'left' },
    water: [{ x: 5, y: 30, w: 5, h: 3 }],
    exit: null,
    buildings: [
      {
        id: 'initiative',
        name: 'Initiative',
        subfeature: 'Initiative',
        accent: '#e0c060',
        rect: { x: 2, y: 2, w: 14, h: 10 },
        doors: [{ x: 6, y: 11 }],
        torches: [
          [3, 2],
          [14, 2],
          [2, 6],
        ],
        rooms: [
          {
            id: 'turn-order',
            name: 'Turn Order',
            rect: { x: 3, y: 3, w: 6, h: 8 },
            floor: 'wood',
            prop: 'map-table',
            // The second authored route enters here, through the Initiative
            // building's own south door: a doorway the reader can see, not a
            // hole invented through a painted wall.
            gaps: [{ side: 'south', from: 2.4, to: 3.6 }],
            files: ['src/utils/combat/initiativeUtils.ts'],
            note: 'Sorts combatants into a stable turn sequence, including tie handling.',
          },
          {
            id: 'turn-clock',
            name: 'Turn Clock',
            rect: { x: 10, y: 3, w: 5, h: 8 },
            floor: 'wood',
            prop: 'bell',
            files: [
              'src/hooks/combat/useTurnManager.ts',
              'src/components/BattleMap/InitiativeTracker.tsx',
            ],
            note: 'Advances the active turn and exposes the tracker the player reads.',
          },
        ],
      },
      {
        id: 'reactions',
        name: 'Reactions',
        subfeature: 'Reactions',
        accent: '#e08a6a',
        rect: { x: 19, y: 2, w: 13, h: 10 },
        doors: [{ x: 19, y: 6 }],
        torches: [
          [20, 2],
          [30, 2],
          [30, 10],
        ],
        rooms: [
          {
            id: 'opportunity-fire',
            name: 'Opportunity Fire',
            rect: { x: 20, y: 3, w: 5, h: 8 },
            floor: 'stone',
            prop: 'anvil',
            files: ['src/systems/combat/reactions/OpportunityAttackSystem.ts'],
            note: 'Decides when leaving a threatened square provokes a reaction attack.',
          },
          {
            id: 'reaction-queue',
            name: 'Reaction Queue',
            rect: { x: 26, y: 3, w: 5, h: 8 },
            floor: 'stone',
            prop: 'shelf',
            files: [
              'src/systems/combat/reactions/postDamageReactionQueue.ts',
              'src/components/Combat/ReactionPrompt.tsx',
            ],
            note: 'Queues post-damage reactions and surfaces the prompt that asks the player.',
          },
        ],
      },
      {
        id: 'movement',
        name: 'Movement',
        subfeature: 'Movement',
        accent: '#8fbf6f',
        rect: { x: 2, y: 16, w: 14, h: 10 },
        doors: [{ x: 6, y: 16 }],
        torches: [
          [3, 16],
          [14, 16],
          [14, 25],
        ],
        rooms: [
          {
            id: 'step-planner',
            name: 'Step Planner',
            rect: { x: 3, y: 17, w: 6, h: 8 },
            floor: 'sand',
            prop: 'dummy',
            // The doorway the replay courier actually walks through. Partitions
            // are painted with a hole here, so the pawn never crosses a wall.
            gaps: [{ side: 'north', from: 2.6, to: 4 }],
            files: ['src/systems/combat/actionMovementPlanning.ts'],
            note: 'Works out legal steps and the movement budget a step costs.',
          },
          {
            id: 'grid-runtime',
            name: 'Grid Runtime',
            rect: { x: 10, y: 17, w: 5, h: 8 },
            floor: 'sand',
            prop: 'crates',
            files: ['src/hooks/combat/useGridMovement.ts', 'src/hooks/movementUtils.ts'],
            note: 'Runs grid movement in the battle surface and converts pointer intent to steps.',
          },
        ],
      },
    ],
    links: [
      // initiative apron -> pad
      { points: [[6, 12], [6, 14], [12, 14]] },
      // reactions lane, outside the initiative building, -> pad
      { points: [[19, 6], [17, 6], [17, 14], [16, 14]] },
      // movement apron onto the plaza
      { points: [[5, 15], [9, 15]] },
      // supply yard east of the plaza
      { points: [[16, 14], [24, 14], [24, 19]] },
      // south courtyard behind the movement building
      { points: [[17, 16], [17, 27], [21, 27]] },
    ],
    props: [
      { kind: 'crate', x: 4, y: 13 },
      { kind: 'barrel', x: 5, y: 14 },
      { kind: 'well', x: 22, y: 15 },
      { kind: 'banner', x: 30, y: 12, accent: '#e08a6a' },
      { kind: 'banner', x: 3, y: 12, accent: '#e0c060' },
      { kind: 'crate', x: 24, y: 20 },
      { kind: 'crate', x: 26, y: 21 },
      { kind: 'barrel', x: 28, y: 23 },
      { kind: 'fence', x: 22, y: 17 },
      { kind: 'fence', x: 26, y: 17 },
      { kind: 'fence', x: 30, y: 17 },
      { kind: 'dummy', x: 12, y: 28, accent: '#8fbf6f' },
      { kind: 'dummy', x: 16, y: 28, accent: '#8fbf6f' },
      { kind: 'crate', x: 7, y: 27 },
      { kind: 'crate', x: 8, y: 28 },
      { kind: 'ruin', x: 2, y: 32 },
      { kind: 'ruin', x: 4, y: 32 },
      { kind: 'ruin', x: 6, y: 32 },
      { kind: 'ruin', x: 2, y: 33 },
      { kind: 'rock', x: 31, y: 17 },
      { kind: 'rock', x: 32, y: 20 },
      { kind: 'rock', x: 33, y: 24 },
      { kind: 'grass', x: 18, y: 18 },
      { kind: 'grass', x: 20, y: 24 },
      { kind: 'grass', x: 20, y: 28 },
      { kind: 'grass', x: 12, y: 32 },
      { kind: 'grass', x: 26, y: 30 },
    ],
    tokens: [],
    note: 'Receiving pad is paired with the hub sending pad.',
  },
  {
    id: 'hub',
    region: 'tactical-combat',
    feature: 'Agora Transit Hub',
    tag: 'HANDOFF STATION',
    caption: 'Where a canonical handoff waits, is claimed, and departs for a building.',
    cols: 20,
    rows: 35,
    ground: { base: '#1b2222', patch: '#212a29', fleck: '#28312f' },
    plaza: null,
    pad: { x: 12, y: 21, w: 3, h: 3, label: 'SENDING PAD', tagAlign: 'center' },
    // The pad stands INSIDE this room by design; every other room must stay
    // clear of it, which colony.test.mjs enforces.
    padRoom: 'pad-hall',
    water: null,
    exit: { x: 19, y: 30, label: 'outbound → Tactical Combat' },
    buildings: [
      {
        id: 'lock-registry',
        name: 'Lock Registry',
        subfeature: 'File access',
        accent: '#9a8fd6',
        rect: { x: 1, y: 2, w: 11, h: 8 },
        doors: [{ x: 5, y: 9 }],
        torches: [
          [2, 2],
          [10, 2],
        ],
        rooms: [
          {
            id: 'file-locks',
            name: 'File Locks',
            rect: { x: 2, y: 3, w: 5, h: 6 },
            floor: 'metal',
            prop: 'shelf',
            files: ['tools/agora/lockGuard.mjs'],
            note: 'One advisory lock per path, with a 30 minute TTL.',
          },
          {
            id: 'reservations',
            name: 'Reservations',
            rect: { x: 8, y: 3, w: 3, h: 6 },
            floor: 'metal',
            prop: 'crates',
            files: ['tools/agora/store.mjs'],
            note: 'FIFO queue for a path whose lock is held. A reservation is not edit permission.',
          },
        ],
      },
      {
        id: 'presence-watch',
        name: 'Presence Watch',
        subfeature: 'Agent presence',
        accent: '#7fa6d9',
        rect: { x: 13, y: 2, w: 6, h: 8 },
        doors: [{ x: 15, y: 9 }],
        torches: [
          [14, 2],
          [18, 2],
        ],
        rooms: [
          {
            id: 'roster',
            name: 'Roster',
            rect: { x: 14, y: 3, w: 4, h: 3 },
            floor: 'wood',
            prop: 'desk',
            files: ['tools/agora/client.mjs'],
            note: 'Who is registered, which pet identity they hold, and when they were last seen.',
          },
          {
            id: 'heartbeat',
            name: 'Heartbeat',
            rect: { x: 14, y: 7, w: 4, h: 3 },
            floor: 'wood',
            prop: 'bell',
            files: ['tools/agora/server.mjs'],
            note: 'Renews presence. A heartbeat proves a process is alive, not that work is happening.',
          },
        ],
      },
      {
        id: 'handoff-depot',
        name: 'Handoff Depot',
        subfeature: 'Task handoff',
        accent: '#4fd1c5',
        rect: { x: 2, y: 13, w: 17, h: 14 },
        doors: [
          { x: 6, y: 13 },
          { x: 14, y: 13 },
          { x: 13, y: 26 },
        ],
        torches: [
          [3, 13],
          [17, 13],
          [18, 22],
        ],
        rooms: [
          {
            id: 'intake-desk',
            name: 'Intake Desk',
            rect: { x: 3, y: 14, w: 6, h: 4 },
            floor: 'wood',
            prop: 'desk',
            gaps: [{ side: 'south', from: 1, to: 2.6 }],
            files: ['tools/agora/client.mjs'],
            note: 'Where a task is filed with an explicit campaign decision.',
          },
          {
            id: 'claim-gate',
            name: 'Claim Gate',
            rect: { x: 10, y: 14, w: 8, h: 4 },
            floor: 'stone',
            prop: 'gate',
            files: ['tools/agora/server.mjs'],
            note: 'The only gate a handoff passes to become claimed work.',
          },
          {
            id: 'evidence-vault',
            name: 'Evidence Vault',
            rect: { x: 3, y: 19, w: 6, h: 6 },
            floor: 'metal',
            prop: 'vault',
            files: ['tools/agora/store.mjs'],
            note: 'Results, checkpoints and history: evidence of a change, not a roadmap verdict.',
          },
          {
            id: 'pad-hall',
            name: 'Pad Hall',
            rect: { x: 10, y: 19, w: 8, h: 7 },
            floor: 'stone',
            prop: 'bench',
            gaps: [{ side: 'north', from: 1.7, to: 4.1 }],
            files: ['tools/agora/dashboard/workflow-data.mjs'],
            note: 'Waiting shelf beside the pad. Nothing departs until a real claim is recorded.',
          },
        ],
      },
    ],
    links: [
      // registry and watch doors down to the depot's north gates
      { points: [[5, 10], [5, 12], [6, 12], [6, 13]] },
      { points: [[15, 10], [15, 12], [14, 12], [14, 13]] },
      // pad hall into the claim gate
      { points: [[13, 18], [13, 20]] },
      // depot corridor: intake desk down and across into the pad hall
      { points: [[4, 17], [4, 18], [12, 18], [12, 20]] },
      // depot south door out to the forecourt road
      { points: [[13, 27], [13, 30], [18, 30]] },
    ],
    props: [
      { kind: 'lamp', x: 11, y: 11 },
      { kind: 'crate', x: 11, y: 25 },
      { kind: 'barrel', x: 4, y: 26 },
      { kind: 'rope', x: 16, y: 20 },
      { kind: 'rope', x: 16, y: 23 },
      { kind: 'crate', x: 16, y: 29 },
      { kind: 'lamp', x: 18, y: 28 },
      { kind: 'grass', x: 1, y: 25 },
      { kind: 'grass', x: 19, y: 8 },
      { kind: 'grass', x: 2, y: 31 },
      { kind: 'rock', x: 4, y: 32 },
      { kind: 'rock', x: 19, y: 26 },
    ],
    tokens: [
      { id: 'token-a', x: 10, y: 20, state: 'waiting' },
      { id: 'token-b', x: 10, y: 23, state: 'waiting' },
    ],
    note: 'Sending pad is paired with the Tactical Combat receiving pad.',
  },
  {
    id: 'world',
    region: 'world-exploration',
    feature: 'World Exploration',
    tag: 'OVERLAND MAP',
    caption:
      'Generation, routes and the field station that frames them. Decorative paths only; the one verified dependency out of this region is R1.',
    cols: 30,
    rows: 30,
    ground: { base: '#1b241d', patch: '#212b23', fleck: '#27332a' },
    plaza: { x: 4, y: 12, w: 22, h: 4 },
    // No teleport pad: nothing is couriered into this region. The inset pond is
    // terrain, not a pad stand-in.
    pad: null,
    water: null,
    exit: null,
    buildings: [
      {
        id: 'atlas-forge',
        name: 'Atlas Forge',
        subfeature: 'World generation',
        accent: '#8fbf6f',
        rect: { x: 2, y: 2, w: 12, h: 9 },
        doors: [
          { x: 5, y: 10 },
          { x: 11, y: 10 },
        ],
        torches: [
          [3, 2],
          [12, 2],
          [2, 5],
        ],
        rooms: [
          {
            id: 'world-generator',
            name: 'World Generator',
            rect: { x: 3, y: 3, w: 5, h: 6 },
            floor: 'stone',
            prop: 'map-table',
            gaps: [{ side: 'south', from: 1, to: 2.6 }],
            files: ['src/systems/worldforge/generate.ts', 'src/systems/worldforge/artifacts.ts'],
            note: 'The layer registry: generators register here and the world is built from the artifacts they return.',
          },
          {
            id: 'region-forge',
            name: 'Region Forge',
            rect: { x: 9, y: 3, w: 4, h: 6 },
            floor: 'sand',
            prop: 'anvil',
            files: [
              'src/systems/worldforge/region/generateRegion.ts',
              'src/systems/worldforge/region/regionTerrainField.ts',
            ],
            note: 'Turns a seed and a place into terrain, rivers and roads for one region.',
          },
        ],
      },
      {
        id: 'travel-graph',
        name: 'Travel Graph',
        subfeature: 'Routes & ports',
        accent: '#7fae6a',
        rect: { x: 17, y: 2, w: 11, h: 9 },
        doors: [
          { x: 20, y: 10 },
          { x: 25, y: 10 },
        ],
        torches: [
          [18, 2],
          [26, 2],
          [27, 6],
        ],
        rooms: [
          {
            id: 'route-terrain',
            name: 'Route Terrain',
            rect: { x: 18, y: 3, w: 4, h: 6 },
            floor: 'sand',
            prop: 'crates',
            files: ['src/systems/worldforge/travel/routeTerrain.ts'],
            note: 'Prices a route by terrain: tier, speed, danger, climb and the survival check it asks for.',
          },
          {
            id: 'atlas-graph',
            name: 'Atlas Graph',
            rect: { x: 23, y: 3, w: 4, h: 6 },
            floor: 'wood',
            prop: 'desk',
            files: [
              'src/systems/worldforge/travel/atlasTravelGraph.ts',
              'src/systems/worldforge/travel/knownPorts.ts',
            ],
            note: 'The graph journeys are planned on, including the ports a party already knows.',
          },
        ],
      },
      {
        id: 'field-station',
        name: 'Field Station',
        subfeature: 'Map & discovery',
        accent: '#6f9fbf',
        rect: { x: 2, y: 19, w: 12, h: 9 },
        doors: [{ x: 5, y: 19 }],
        torches: [
          [3, 19],
          [12, 19],
          [2, 26],
        ],
        rooms: [
          {
            id: 'map-pane',
            name: 'Map Pane',
            rect: { x: 3, y: 20, w: 5, h: 7 },
            floor: 'wood',
            prop: 'desk',
            gaps: [{ side: 'north', from: 1, to: 2.6 }],
            files: ['src/components/MapPane.tsx'],
            note: 'What the player actually reads: selection, survey, travel review and the destination label.',
          },
          {
            id: 'hidden-places',
            name: 'Hidden Places',
            rect: { x: 9, y: 20, w: 4, h: 7 },
            floor: 'stone',
            prop: 'shelf',
            files: [
              'src/systems/worldforge/discovery/hiddenPlaces.ts',
              'src/systems/worldforge/naming/dedupeNames.ts',
            ],
            note: 'Sites the atlas does not show until they are found, and the name dedupe that keeps two of them distinct.',
          },
        ],
      },
      {
        id: 'world-stage',
        name: 'World Stage',
        subfeature: 'Streamed 3D',
        accent: '#7fa6d9',
        rect: { x: 17, y: 19, w: 11, h: 9 },
        doors: [{ x: 20, y: 19 }],
        torches: [
          [18, 19],
          [26, 19],
          [27, 26],
        ],
        rooms: [
          {
            id: 'streamed-world',
            name: 'Streamed World',
            rect: { x: 18, y: 20, w: 4, h: 7 },
            floor: 'metal',
            prop: 'crates',
            files: ['src/systems/world3d/chunkStreamer.ts', 'src/systems/world3d/config.ts'],
            note: 'Loads and rebases chunks around the player so the 3D world can exceed one cell.',
          },
          {
            id: 'terrain-sampling',
            name: 'Terrain Sampling',
            rect: { x: 23, y: 20, w: 4, h: 7 },
            floor: 'metal',
            prop: 'well',
            files: ['src/systems/world3d/chunkSampler.ts'],
            note: 'Samples the generated terrain field into chunk geometry. The same field the atlas draws.',
          },
        ],
      },
    ],
    // Decoration only. These are courtyards, not import edges. No road is implied.
    links: [
      { points: [[5, 11], [5, 13]] },
      { points: [[11, 11], [11, 13]] },
      { points: [[20, 11], [20, 13]] },
      { points: [[25, 11], [25, 13]] },
      { points: [[5, 18], [5, 15]] },
      { points: [[20, 18], [20, 16]] },
      { points: [[9, 14], [9, 19]] },
      { points: [[23, 16], [23, 19]] },
    ],
    props: [
      { kind: 'lamp', x: 15, y: 12 },
      { kind: 'lamp', x: 16, y: 16 },
      { kind: 'crate', x: 15, y: 5 },
      { kind: 'barrel', x: 16, y: 8 },
      { kind: 'well', x: 8, y: 14 },
      { kind: 'fence', x: 12, y: 17 },
      { kind: 'fence', x: 14, y: 17 },
      { kind: 'grass', x: 15, y: 20 },
      { kind: 'grass', x: 16, y: 24 },
      { kind: 'rock', x: 14, y: 27 },
      { kind: 'ruin', x: 25, y: 17 },
      { kind: 'ruin', x: 26, y: 18 },
      { kind: 'grass', x: 12, y: 28 },
    ],
    tokens: [],
    note: 'No receiving pad: the survey station is entered from the world map, not couriered to.',
  },
  {
    id: 'creator',
    region: 'character-creation',
    feature: 'Character Creation',
    tag: 'CREATION WORKS',
    caption:
      'Three buildings on one road: the step flow, the assembly line that produces a character, and the record every later system reads.',
    cols: 28,
    rows: 28,
    ground: { base: '#231d26', patch: '#2a222e', fleck: '#312836' },
    plaza: { x: 5, y: 12, w: 18, h: 4 },
    pad: null,
    water: null,
    exit: null,
    buildings: [
      {
        id: 'creation-hall',
        name: 'Creation Hall',
        subfeature: 'Step-by-step flow',
        accent: '#c9a4f0',
        rect: { x: 2, y: 2, w: 24, h: 9 },
        doors: [
          { x: 6, y: 10 },
          { x: 20, y: 10 },
        ],
        torches: [
          [3, 2],
          [25, 2],
          [2, 6],
        ],
        rooms: [
          {
            id: 'step-flow',
            name: 'Step Flow',
            rect: { x: 3, y: 3, w: 6, h: 6 },
            floor: 'wood',
            prop: 'desk',
            gaps: [{ side: 'south', from: 1, to: 2.6 }],
            files: ['src/components/CharacterCreator/CharacterCreator.tsx'],
            note: 'The gated step surface: race, background, visuals, class, scores, skills, feats, review.',
          },
          {
            id: 'step-gates',
            name: 'Step Gates',
            rect: { x: 10, y: 3, w: 6, h: 6 },
            floor: 'stone',
            prop: 'gate',
            files: ['src/components/CharacterCreator/config/sidebarSteps.ts'],
            note: 'Which steps are visible, which are complete and what a locked step tells you.',
          },
          {
            id: 'creator-state',
            name: 'Creator State',
            rect: { x: 17, y: 3, w: 7, h: 6 },
            floor: 'metal',
            prop: 'shelf',
            files: ['src/components/CharacterCreator/state/characterCreatorState.ts'],
            note: 'The creator reducer and its transitions. Presentation state, not the finished character.',
          },
        ],
      },
      {
        id: 'assembly-works',
        name: 'Assembly Works',
        subfeature: 'Build the character',
        accent: '#e0a94f',
        rect: { x: 2, y: 18, w: 15, h: 9 },
        doors: [
          { x: 5, y: 18 },
          { x: 12, y: 18 },
        ],
        torches: [
          [3, 18],
          [15, 18],
          [2, 26],
        ],
        rooms: [
          {
            id: 'assembly',
            name: 'Assembly',
            rect: { x: 3, y: 19, w: 4, h: 7 },
            floor: 'sand',
            prop: 'anvil',
            files: [
              'src/components/CharacterCreator/hooks/useCharacterAssembly.ts',
              'src/systems/character/characterAssembly.ts',
            ],
            note: 'Assembles a PlayerCharacter from the chosen steps, or returns null when the choices do not close.',
          },
          {
            id: 'starting-kit',
            name: 'Starting Kit',
            rect: { x: 8, y: 19, w: 4, h: 7 },
            floor: 'wood',
            prop: 'crates',
            files: ['src/systems/character/buildStartingLoadout.ts'],
            note: 'The class loadout a new character carries out of this building.',
          },
          {
            id: 'spell-slots',
            name: 'Spell Slots',
            rect: { x: 13, y: 19, w: 3, h: 7 },
            floor: 'stone',
            prop: 'shelf',
            files: ['src/systems/character/spellSlotProgression.ts'],
            note: 'Cantrips known and spell slots by class and level, including how slots grow.',
          },
        ],
      },
      {
        id: 'record-office',
        name: 'Record Office',
        subfeature: 'The character record',
        accent: '#9a8fd6',
        rect: { x: 19, y: 18, w: 9, h: 9 },
        doors: [{ x: 22, y: 18 }],
        torches: [
          [20, 18],
          [27, 18],
          [27, 26],
        ],
        rooms: [
          {
            id: 'character-record',
            name: 'Character Record',
            rect: { x: 20, y: 19, w: 3, h: 7 },
            floor: 'metal',
            prop: 'vault',
            files: ['src/types/character.ts'],
            note: 'The shape every other domain reads: combat pools, spell slots, abilities and equipment.',
          },
          {
            id: 'sheet',
            name: 'Sheet',
            rect: { x: 24, y: 19, w: 3, h: 7 },
            floor: 'wood',
            prop: 'desk',
            files: ['src/components/CharacterSheet/CharacterSheetModal.tsx'],
            note: 'The player-facing sheet. A read of the record, not a second copy of it.',
          },
        ],
      },
    ],
    // Courtyard paving only. No import edge is drawn between these buildings.
    links: [
      { points: [[6, 11], [6, 13]] },
      { points: [[20, 11], [20, 13]] },
      { points: [[5, 17], [5, 15]] },
      { points: [[12, 17], [12, 15]] },
      { points: [[22, 17], [22, 15]] },
      { points: [[9, 14], [9, 19]] },
      { points: [[18, 14], [18, 19]] },
    ],
    props: [
      { kind: 'lamp', x: 13, y: 12 },
      { kind: 'lamp', x: 14, y: 16 },
      { kind: 'banner', x: 8, y: 12, accent: '#c9a4f0' },
      { kind: 'banner', x: 19, y: 12, accent: '#e0a94f' },
      { kind: 'crate', x: 9, y: 6 },
      { kind: 'crate', x: 15, y: 6 },
      { kind: 'barrel', x: 24, y: 6 },
      { kind: 'grass', x: 7, y: 15 },
      { kind: 'grass', x: 8, y: 16 },
      { kind: 'rock', x: 24, y: 15 },
      { kind: 'fence', x: 13, y: 15 },
      { kind: 'fence', x: 14, y: 15 },
    ],
    tokens: [],
    note: 'No receiving pad: a character is built here, it does not arrive by courier.',
  },
  {
    id: 'time',
    region: 'time-events',
    feature: 'Time & World Events',
    tag: 'HOURGLASS ISLAND',
    caption:
      'Clock and calendar, seasons, and the day-boundary dispatch. Every room names the symbol it owns; the call sites are listed where they exist.',
    cols: 28,
    rows: 26,
    ground: { base: '#241f2a', patch: '#2b2532', fleck: '#332c3c' },
    plaza: { x: 4, y: 12, w: 20, h: 3 },
    pad: null,
    water: null,
    exit: null,
    buildings: [
      {
        id: 'clockworks',
        name: 'Clockworks',
        subfeature: 'Clock & calendar',
        accent: '#d98fb0',
        rect: { x: 2, y: 2, w: 24, h: 9 },
        doors: [
          { x: 6, y: 10 },
          { x: 21, y: 10 },
        ],
        torches: [
          [3, 2],
          [25, 2],
          [2, 6],
        ],
        rooms: [
          {
            id: 'game-clock',
            name: 'Game Clock',
            rect: { x: 3, y: 3, w: 6, h: 6 },
            floor: 'stone',
            prop: 'bell',
            symbol: 'formatGameTime',
            gaps: [{ side: 'south', from: 1, to: 2.6 }],
            files: ['src/utils/core/timeUtils.ts'],
            note: 'The UTC clock primitives: epoch, formatting, day number and the game-time duration helpers.',
          },
          {
            id: 'calendar',
            name: 'Calendar',
            rect: { x: 10, y: 3, w: 6, h: 6 },
            floor: 'wood',
            prop: 'map-table',
            symbol: 'getGameDateStruct',
            files: ['src/systems/time/CalendarSystem.ts'],
            note: 'Months, holidays and moon phases read from a game date. Data plus pure lookups.',
          },
          {
            id: 'time-widget',
            name: 'Time Readout',
            rect: { x: 17, y: 3, w: 7, h: 6 },
            floor: 'metal',
            prop: 'desk',
            symbol: 'TimeWidget',
            files: ['src/components/ui/TimeWidget.tsx'],
            note: 'The player-facing clock and pass-time control. It reads modifiers, it does not own the clock.',
          },
        ],
      },
      {
        id: 'event-dispatch',
        name: 'Event Dispatch',
        subfeature: 'Seasons & world events',
        accent: '#8fb0d9',
        rect: { x: 2, y: 18, w: 24, h: 7 },
        doors: [
          { x: 6, y: 18 },
          { x: 21, y: 18 },
        ],
        torches: [
          [3, 18],
          [25, 18],
          [2, 23],
        ],
        rooms: [
          {
            id: 'seasons',
            name: 'Seasons',
            rect: { x: 3, y: 19, w: 6, h: 5 },
            floor: 'sand',
            prop: 'shelf',
            symbol: 'getSeasonalTravelCostMultiplier',
            files: ['src/systems/time/seasonContract.ts'],
            note: 'One contract for what a season means mechanically, including the travel cost multiplier MapPane imports.',
          },
          {
            id: 'world-events',
            name: 'World Events',
            rect: { x: 10, y: 19, w: 8, h: 5 },
            floor: 'stone',
            prop: 'gate',
            symbol: 'processWorldEvents',
            calledBy: 'src/state/reducers/worldReducer.ts',
            files: ['src/systems/world/WorldEventManager.ts'],
            note: 'Rolls faction skirmishes, market shifts, rumours and noble intrigue when whole days pass.',
          },
          {
            id: 'day-boundary',
            name: 'Day Boundary',
            rect: { x: 19, y: 19, w: 6, h: 5 },
            floor: 'metal',
            prop: 'vault',
            symbol: 'ADVANCE_TIME',
            files: ['src/state/reducers/worldReducer.ts'],
            note: 'The reducer case that advances the clock and, on a new day, dispatches world events.',
          },
        ],
      },
    ],
    // Courtyard paving only, as in the other zones: no dependency is implied.
    links: [
      { points: [[6, 11], [6, 13]] },
      { points: [[21, 11], [21, 13]] },
      { points: [[6, 17], [6, 15]] },
      { points: [[21, 17], [21, 15]] },
      { points: [[12, 14], [12, 19]] },
      { points: [[18, 14], [18, 19]] },
    ],
    props: [
      { kind: 'lamp', x: 14, y: 12 },
      { kind: 'lamp', x: 15, y: 15 },
      { kind: 'lamp', x: 9, y: 7 },
      { kind: 'crate', x: 9, y: 15 },
      { kind: 'barrel', x: 8, y: 8 },
      { kind: 'rock', x: 16, y: 6 },
      { kind: 'grass', x: 13, y: 16 },
      { kind: 'grass', x: 16, y: 16 },
    ],
    tokens: [],
    note: 'Compact on purpose: two buildings, six rooms, and no pad - an island is entered from the map.',
  },
]);

/**
 * Handoff rows for the slim Work panel.
 *
 * Every row is a DEMO fixture. `source` is what the page and the tests read to
 * keep that promise, and `destination` must resolve to a real room on a real
 * plate - a demo is still allowed to be structurally correct.
 */
export const HANDOFFS = Object.freeze([
  {
    id: 'demo-001',
    title: 'Handoff: Movement step planner review',
    source: 'demo',
    state: 'waiting',
    replay: 'replay-001',
    plateId: 'hub',
    destination: { plateId: 'tactical', roomId: 'step-planner' },
    detail: 'A canonical handoff waits at the hub until a real claim moves it to Movement.',
  },
  {
    id: 'demo-002',
    title: 'Handoff: Reactions queue audit',
    source: 'demo',
    state: 'waiting',
    plateId: 'hub',
    destination: { plateId: 'tactical', roomId: 'reaction-queue' },
    detail: 'Second parked handoff, so the transit direction reads as a habit and not a one-off.',
  },
  {
    id: 'demo-003',
    title: 'Blocked: initiative tie-break ruling',
    source: 'demo',
    state: 'blocked',
    plateId: 'hub',
    destination: { plateId: 'tactical', roomId: 'turn-order' },
    detail: 'Blocked at the hub by a dependency. Demo only - no real task is blocked by this page.',
  },
]);

/**
 * MILESTONE 2'S ONE DEMONSTRATION.
 *
 * This is a hand-authored TIMELINE, not a simulation. Every waypoint sits on
 * tiles that colony.test.mjs proves walkable, and every room the route enters
 * must declare a matching doorway gap, so the courier cannot pass through a
 * painted wall. Phases carry the plain-language note the Work panel shows, and
 * the whole thing is a demo: it reads no feed and writes nothing.
 */
export const REPLAY = Object.freeze({
  id: 'replay-001',
  handoffId: 'demo-001',
  label: 'Replay',
  title: 'Handoff → Movement · Step Planner',
  source: 'demo',
  room: { plateId: 'tactical', roomId: 'step-planner' },
  phases: [
    { id: 'parked', ms: 1500, note: 'Packet parked at Intake. No claim yet.' },
    { id: 'claim', ms: 800, note: 'Claim recorded. Still no work activity - a claim is not progress.' },
    { id: 'to-pad', ms: 2400, note: 'Courier walks the depot corridor into Pad Hall.' },
    { id: 'charge', ms: 700, note: 'Sending pad charges.' },
    { id: 'jump', ms: 640, note: 'Transit to the paired receiving pad.' },
    { id: 'materialize', ms: 640, note: 'Materialises on the receiving pad.' },
    { id: 'to-room', ms: 2600, note: 'Crosses the plaza and enters Movement by its door.' },
    { id: 'settled', ms: 0, note: 'Arrived at Step Planner. Replay ends; the board is unchanged.' },
  ],
  // Tile waypoints, axis-aligned on purpose: a straight-line sampler can then be
  // checked tile by tile. The end point is the centre of each pad.
  hubPath: [
    [4.4, 16.4],
    [4.5, 18],
    [12, 18],
    [12, 20],
    [13.5, 22.5],
  ],
  tacticalPath: [
    [14.5, 14.5],
    [14.5, 14],
    [12, 14],
    [6, 14],
    [6, 17],
    [6, 19],
    [7, 19],
  ],
});

/**
 * Rooms the courier has an AUTHORED route to. A live claim may only animate for
 * one of these: inventing a path to any other room would be fabricating motion.
 * Every other mapped claim keeps its marker and gets a text note instead.
 */
export const SUPPORTED_ROUTES = Object.freeze({
  'step-planner': Object.freeze({
    hubPath: REPLAY.hubPath,
    tacticalPath: REPLAY.tacticalPath,
    label: 'Intake → Pad Hall → sending pad → receiving pad → Movement · Step Planner',
  }),
  // The second authored route. It leaves the receiving pad, runs west along the
  // plaza to the Initiative building, and enters through that building's own
  // south door - the same door tile the wall is painted open at - then through a
  // declared doorway into Turn Order. Every waypoint is checked walkable and
  // every crossing checked against a declared gap by colony.test.mjs.
  'turn-order': Object.freeze({
    hubPath: REPLAY.hubPath,
    tacticalPath: [
      [14.5, 14.5],
      [14.5, 14],
      [12, 14],
      [6, 14],
      [6, 12],
      [6, 11],
      [6, 10],
      [6, 7],
    ],
    label: 'Intake → Pad Hall → sending pad → receiving pad → Initiative · Turn Order',
  }),
});

/**
 * Short provenance line for the page footer. Packet ids are real Agora records
 * for this pilot; they are not part of the game data.
 */
/**
 * THE MACRO MAP: the front door.
 *
 * WHAT THIS IS
 * Aralia's real architecture domains drawn as one top-down strategy world,
 * verified against docs/architecture/domains/ and src/. A region is a domain,
 * not a sprint: it owns a set of subsystems and names source paths a reader can
 * open. Eight regions, one of which (Tactical Combat) has an interior plan; the
 * rest are territories the map labels as region-only rather than pretending to
 * have buildings.
 *
 * ROADS ARE EVIDENCE, NOT INTENT
 * Every road stores the exact file, line and import statement that proves the
 * dependency. `colony.test.mjs` re-reads that line in the checkout, so a road
 * cannot survive a refactor that removed the import. Nothing here is a plan, a
 * build order or a guess about coupling.
 *
 * AGORA IS OFF TO ONE SIDE ON PURPOSE
 * The hub is not a game domain. It is the orchestration outpost: task records,
 * claims, locks and the read-only projection. Its single road enters Tactical
 * Combat because that is the only region with rooms a recorded task file can
 * name - the hub claims no reach it does not have.
 */
export const WORLD = Object.freeze({
  id: 'aralia',
  title: 'Aralia',
  tag: 'REPOSITORY ATLAS',
  caption:
    'Nine domains from docs/architecture/domains and src. World Exploration, Character Creation, Tactical Combat and Time & World Events open their building plans; the other five stay labelled territories with real source paths and no invented interiors.',
  cols: 46,
  rows: 30,
  // The coastline is one closed polygon in tile space. Everything landward is
  // clipped to it, so a territory can never spill into the sea.
  coast: [
    [3, 9],
    [3.5, 6],
    [6, 3.5],
    [10, 2],
    [14, 1.5],
    [20, 1],
    [26, 2],
    [31, 4],
    [34, 7],
    [36, 10],
    [36.5, 14],
    [34, 17],
    [34.5, 21],
    [32, 25],
    [28, 28],
    [22, 29],
    [16, 28.5],
    [10, 26],
    [6, 22],
    [3.5, 17],
    [2.5, 13],
  ],
  // The hub island sits in open water east of the mainland: reachable by one
  // drawn causeway, never mistaken for a province.
  island: {
    id: 'agora',
    shape: [
      [37.2, 12.2],
      [39.6, 11.4],
      [42.2, 12.6],
      [42.8, 15.4],
      [41.2, 18.2],
      [38.4, 18.4],
      [36.9, 15.6],
    ],
  },
  // Terrain motifs are decoration with a job: they make two regions read as
  // different country at a glance. They carry no status.
  features: [
    { kind: 'forest', x: 4.4, y: 4.6, w: 5.4, h: 3.6 },
    { kind: 'forest', x: 4.6, y: 14.6, w: 4.6, h: 3.2 },
    { kind: 'forest', x: 23.5, y: 2.8, w: 4.4, h: 2.6 },
    { kind: 'ridge', x: 18.5, y: 1.4, w: 6.2, h: 1.6 },
    { kind: 'ridge', x: 24.5, y: 24.2, w: 6.4, h: 2.6 },
    { kind: 'ridge', x: 33.2, y: 21.6, w: 2.4, h: 2.4 },
    { kind: 'marsh', x: 4.8, y: 18.2, w: 4.2, h: 2.8 },
    { kind: 'ruin', x: 15.2, y: 22.2, w: 4.2, h: 2.8 },
    { kind: 'town', x: 30.2, y: 7.2, w: 3.2, h: 1.8 },
    { kind: 'town', x: 29.4, y: 17.4, w: 3.4, h: 1.9 },
    { kind: 'circle', x: 6.6, y: 17.6, w: 3, h: 3 },
  ],
  regions: [
    {
      id: 'world-exploration',
      name: 'World Exploration',
      tag: 'overland · atlas · 3D world',
      accent: '#7fae6a',
      anchor: { x: 9.8, y: 9.2 },
      shape: [
        [4.6, 5.8],
        [10, 4.4],
        [14.8, 6],
        [15.6, 10],
        [13.8, 13.8],
        [9.4, 14.8],
        [5.2, 12.8],
        [3.6, 9],
      ],
      interior: 'world',
      owns: [
        'Overland atlas generation, naming and province artifacts',
        'Route terrain, atlas travel graphs and learned destinations',
        'The streamed 3D world and the map pane that frames it',
      ],
      files: [
        'src/systems/worldforge/generate.ts',
        'src/systems/worldforge/region/generateRegion.ts',
        'src/systems/worldforge/travel/routeTerrain.ts',
        'src/components/Worldforge/atlasSvg/political.ts',
        'src/components/MapPane.tsx',
        'src/systems/world3d/config.ts',
      ],
      docs: [
        'docs/architecture/domains/overland-travel.md',
        'docs/architecture/domains/region-terrain.md',
        'docs/architecture/domains/streamed-3d-world.md',
      ],
      note:
        'The world generator, the atlas that draws it and the travel graph that crosses it. Wide domain, one coherent owner: the land itself.',
    },
    {
      id: 'character-creation',
      name: 'Character Creation',
      tag: 'creator · sheet · assembly',
      accent: '#c9a4f0',
      anchor: { x: 21.8, y: 5.2 },
      shape: [
        [15.4, 3],
        [21, 2],
        [26.8, 2.4],
        [29.8, 5.4],
        [27.8, 8.8],
        [22.8, 9.8],
        [17.8, 8.4],
        [14.8, 6],
      ],
      interior: 'creator',
      owns: [
        'Ability scores, species, class and appearance selection',
        'Character assembly, starting loadout and spell-slot progression',
        'The character sheet the rest of the game reads',
      ],
      files: [
        'src/components/CharacterCreator/CharacterCreator.tsx',
        'src/systems/character/characterAssembly.ts',
        'src/systems/character/buildStartingLoadout.ts',
        'src/systems/character/characterCreatorState.ts',
        'src/types/character.ts',
        'src/components/CharacterSheet/CharacterSheetModal.tsx',
      ],
      docs: [
        'docs/architecture/domains/character-creator.md',
        'docs/architecture/domains/character-sheet.md',
      ],
      note:
        'Five headwater files that every other fight, spell and shop reads from. One region, because a character is one record everywhere else. Its interior plan is the creation flow, not a second character sheet.',
    },
    {
      id: 'tactical-combat',
      name: 'Tactical Combat',
      tag: 'movement · initiative · reactions',
      accent: '#e0c060',
      anchor: { x: 21.6, y: 15.2 },
      shape: [
        [15.4, 11.8],
        [22, 10.8],
        [27, 11.8],
        [28.4, 15.4],
        [26, 18.8],
        [21, 19.4],
        [16, 17.8],
        [14, 15],
      ],
      // The one region with a plan you can walk into. Clicking it opens the
      // existing Tactical plate: Movement, Initiative and Reactions.
      interior: 'tactical',
      owns: [
        'Turn order, tie handling and the initiative tracker',
        'Movement budget, step planning and the grid runtime',
        'Reaction attacks and the post-damage reaction queue',
      ],
      files: [
        'src/systems/combat/actionMovementPlanning.ts',
        'src/utils/combat/initiativeUtils.ts',
        'src/systems/combat/reactions/OpportunityAttackSystem.ts',
        'src/systems/combat/opportunityAttackPlanning.ts',
        'src/hooks/combat/useGridMovement.ts',
        'src/components/BattleMap/BattleMap.tsx',
      ],
      docs: ['docs/architecture/domains/combat.md', 'docs/architecture/domains/battle-map.md'],
      note:
        'The muster ground. It is the only region with interior plans because it is the only one whose rooms the projection already draws and the courier already walks.',
    },
    {
      id: 'settlements-npcs',
      name: 'Settlements & NPCs',
      tag: 'town sim · dialogue · companions',
      accent: '#e08a6a',
      anchor: { x: 31.9, y: 9.6 },
      shape: [
        [28.8, 6.4],
        [33, 5.8],
        [35.4, 8.4],
        [35.4, 11.8],
        [32.8, 13.8],
        [29.8, 12.4],
        [28.2, 9.4],
      ],
      interior: null,
      owns: [
        'Town simulation, chronicles and household rosters',
        'Dialogue graphs and their runtime',
        'Companion goals and destinations',
      ],
      files: [
        'src/systems/worldforge/townsim/townSim.ts',
        'src/systems/worldforge/town/townMapPosition.ts',
        'src/systems/worldforge/roster/generateTownRoster.ts',
        'src/systems/npc/backgroundBrief.ts',
        'src/systems/dialogue/dialogueGraphRuntime.ts',
        'src/systems/companions/companionGoalDestinations.ts',
      ],
      docs: ['docs/architecture/domains/npcs-companions.md', 'docs/architecture/domains/town-map.md'],
      note:
        'Where people live, talk and remember. The town map position is what the world map uses to place a settlement at all.',
    },
    {
      id: 'inventory-trade',
      name: 'Inventory & Trade',
      tag: 'items · economy · crafting',
      accent: '#e0a94f',
      anchor: { x: 31.6, y: 19.2 },
      shape: [
        [27.8, 16],
        [32.8, 15.8],
        [34.4, 18.8],
        [32.8, 22.2],
        [29.4, 23.4],
        [27.2, 20.4],
      ],
      interior: null,
      owns: [
        'Item types, rarities and equipment slots',
        'Merchants, markets and business simulation',
        'Crafting, enchanting and loot tables',
      ],
      files: [
        'src/types/items.ts',
        'src/data/items/index.ts',
        'src/systems/economy/BusinessSimulation.ts',
        'src/systems/crafting/EnchantingSystem.ts',
        'src/components/Trade/MerchantModal.tsx',
        'src/services/lootService.ts',
      ],
      docs: [
        'docs/architecture/domains/items-trade-inventory.md',
        'docs/architecture/domains/crafting-economy.md',
      ],
      note:
        'Everything a character carries and everything a merchant will pay for it. Item types are the shared vocabulary; the market is the visible half.',
    },
    {
      id: 'spells-rituals',
      name: 'Spells & Rituals',
      tag: 'effects · mechanics · rituals',
      accent: '#9a8fd6',
      anchor: { x: 8.2, y: 19.6 },
      shape: [
        [3.4, 15.8],
        [7, 14.8],
        [10.8, 16.4],
        [12.4, 20],
        [10.2, 23.8],
        [6, 24.2],
        [3.4, 20.6],
      ],
      interior: null,
      owns: [
        'Spell schema, effects and targeting',
        'Concentration and save-modifier mechanics',
        'Ritual management outside the turn order',
      ],
      files: [
        'src/types/spells.ts',
        'src/systems/spells/mechanics/sourceSaveModifierResolution.ts',
        'src/systems/spells/mechanics/ConcentrationTracker.ts',
        'src/systems/rituals/RitualManager.ts',
        'src/services/SpellService.ts',
      ],
      docs: ['docs/architecture/domains/spells.md', 'docs/architecture/domains/puzzles-quests-rituals.md'],
      note:
        'The arcane quarter. Effects are data, mechanics resolve them, and rituals run on their own clock rather than the combat turn order.',
    },
    {
      id: 'quests-puzzles',
      name: 'Quests & Puzzles',
      tag: 'quest log · locks · glyphs',
      accent: '#e5a33d',
      anchor: { x: 18.8, y: 23 },
      shape: [
        [13.2, 19.4],
        [17.8, 18.8],
        [22.2, 19.8],
        [23.2, 23.6],
        [20.4, 26.6],
        [15.4, 26.2],
        [12.8, 22.8],
      ],
      interior: null,
      owns: [
        'Quest records, adapters and the quest log surface',
        'Lockpicking and arcane glyph puzzles',
        'Puzzle-to-character and puzzle-to-item bridges',
      ],
      files: [
        'src/systems/quests/QuestManager.ts',
        'src/systems/quests/questAdapter.ts',
        'src/components/QuestLog/QuestCard.tsx',
        'src/systems/puzzles/arcaneGlyphSystem.ts',
        'src/components/puzzles/LockpickingModal.tsx',
      ],
      docs: ['docs/architecture/domains/puzzles-quests-rituals.md'],
      note:
        'The ruined quarter. A lock is the honest shape of this domain: a difficulty class from one place, a tool from another, and a quest that explains why you are here.',
    },
    {
      id: 'dungeons-depths',
      name: 'Dungeons & Depths',
      tag: 'dungeon · underdark · planes',
      accent: '#7fa6d9',
      anchor: { x: 28.4, y: 25.6 },
      shape: [
        [23.8, 22.4],
        [28.8, 21.8],
        [32.4, 23.6],
        [31, 27.2],
        [26.4, 28.4],
        [23.2, 26.2],
      ],
      interior: null,
      owns: [
        'Dungeon lifecycle, identity and world state',
        'Danger fields the atlas overlays',
        'Underdark and planar mechanics beneath the surface',
      ],
      files: [
        'src/systems/worldforge/dungeon/world/dungeonStates.ts',
        'src/systems/worldforge/overlays/dangerField.ts',
        'src/systems/worldforge/submap/submapEngine.ts',
        'src/systems/underdark/UnderdarkMechanics.ts',
        'src/systems/planar/FeywildMechanics.ts',
      ],
      docs: [
        'docs/architecture/domains/dungeon-expeditions.md',
        'docs/architecture/domains/naval-underdark.md',
      ],
      note:
        'Downward country: dungeon state, the danger field the surface atlas reads, and the planes and underdark below it.',
    },
    {
      id: 'time-events',
      name: 'Time & World Events',
      tag: 'clock · seasons · factions',
      accent: '#d98fb0',
      anchor: { x: 38.3, y: 24.8 },
      // An island, drawn OUTSIDE the mainland coast. The interior is entered
      // from this province; no ninth territory was carved out of existing land.
      island: true,
      shape: [
        [35.9, 23.4],
        [37.9, 22.4],
        [40.5, 23.2],
        [41.4, 25.3],
        [39.5, 27.2],
        [36.9, 27.0],
        [35.5, 25.2],
      ],
      land: [
        [35.9, 23.4],
        [37.9, 22.4],
        [40.5, 23.2],
        [41.4, 25.3],
        [39.5, 27.2],
        [36.9, 27.0],
        [35.5, 25.2],
      ],
      motif: { kind: 'circle', x: 38.1, y: 24.0, w: 2.8, h: 2.8 },
      interior: 'time',
      owns: [
        'The UTC game clock, calendar, holidays and moon phases',
        'The season contract: one mechanical meaning per season',
        'Day-boundary dispatch of world events and faction state',
      ],
      files: [
        'src/utils/core/timeUtils.ts',
        'src/systems/time/CalendarSystem.ts',
        'src/systems/time/seasonContract.ts',
        'src/systems/world/WorldEventManager.ts',
        'src/systems/world/FactionManager.ts',
        'src/state/reducers/worldReducer.ts',
      ],
      docs: ['docs/architecture/domains/time-world-events.md'],
      note:
        'Cross-cutting and foundational, so it stands off the mainland: travel, rest, schedules and world events all read it, but it owns an island rather than a province carved out of another domain.',
    },
  ],
  /**
   * Domains the provinces have no room for. They are listed so
   * the map admits its boundary: this is not a complete inventory of the repo.
   * Each entry names a real domain doc, which the test suite re-checks.
   */
  unmapped: [
    {
      id: 'intrigue-crime',
      name: 'Crime & Intrigue',
      docs: ['docs/architecture/domains/intrigue-crime.md'],
      why: 'Noble houses, secrets, the thieves guild and smuggling exist in code, but its domain doc still predates the verification rule. It needs a verified pass before it earns a province.',
    },
    {
      id: 'rest-recovery',
      name: 'Rest & Recovery',
      docs: ['docs/architecture/domains/rest-and-recovery.md'],
      why: 'Short and long rests, fatigue and recovery are a lane inside travel and combat, not a place with buildings.',
    },
    {
      id: 'save-load',
      name: 'Save & Load',
      docs: ['docs/architecture/domains/save-load.md'],
      why: 'Persistence is foundational plumbing. It has no player-facing territory to draw without inventing one.',
    },
  ],

  roads: [
    {
      id: 'R1',
      kind: 'import',
      chip: { x: 11.8, y: 16.8 },
      from: 'world-exploration',
      to: 'dungeons-depths',
      points: [
        [11, 11.2],
        [11, 15],
        [13, 19],
        [15, 22],
        [19, 24],
        [23, 25.4],
        [26.4, 25.4],
      ],
      reads: 'The atlas overlays the dungeon danger field',
      evidence: {
        file: 'src/components/Worldforge/atlasSvg/political.ts',
        line: 27,
        symbol: 'computeDangerField',
        snippet:
          "import { computeDangerField, dangerCellsAbove, type DungeonDangerSite } from '../../../systems/worldforge/overlays/dangerField';",
      },
      caveat:
        'One import: the world atlas computes where dungeons are dangerous. It is not a build order and says nothing about how often either side changes.',
    },
    {
      id: 'R2',
      kind: 'import',
      chip: { x: 21.8, y: 9.4 },
      from: 'tactical-combat',
      to: 'character-creation',
      points: [
        [22, 12.6],
        [21.8, 10.4],
        [21.8, 8.4],
      ],
      reads: 'Combat pools are character resources',
      evidence: {
        file: 'src/utils/combat/archfeyUtils.ts',
        line: 29,
        symbol: 'LimitedUses',
        snippet: "import type { LimitedUses } from '../../types/character';",
      },
      caveat:
        'One import: a combat subclass helper reads the character record it spends. The arrow means reads, not owns.',
    },
    {
      id: 'R3',
      kind: 'import',
      chip: { x: 25, y: 20.8 },
      from: 'quests-puzzles',
      to: 'inventory-trade',
      points: [
        [21.2, 21.8],
        [24, 21],
        [27.2, 20.2],
        [29.6, 19.6],
      ],
      reads: 'A lock is opened with an item you carry',
      evidence: {
        file: 'src/components/puzzles/LockpickingModal.tsx',
        line: 18,
        symbol: 'Item',
        snippet: "import { Item } from '../../types/items';",
      },
      caveat:
        'One import: the lockpicking surface takes the item type. It proves the dependency, not that every puzzle needs a tool.',
    },
    {
      id: 'R4',
      kind: 'import',
      chip: { x: 17.2, y: 11.6 },
      from: 'quests-puzzles',
      to: 'character-creation',
      points: [
        [16.8, 21.4],
        [15.2, 17.6],
        [16.4, 13],
        [18.4, 9.6],
        [20.4, 7.6],
      ],
      reads: 'Puzzle checks read the character record',
      evidence: {
        file: 'src/components/puzzles/LockpickingModal.tsx',
        line: 17,
        symbol: 'PlayerCharacter',
        snippet: "import { PlayerCharacter } from '../../types/character';",
      },
      caveat:
        'The same surface, one line above: the lock check reads a player character. Two roads from one file is honest - two different dependencies.',
    },
    {
      id: 'R5',
      kind: 'routing',
      chip: { x: 33.6, y: 14.6 },
      from: 'agora',
      to: 'tactical-combat',
      points: [
        [37.2, 15],
        [34.8, 14.6],
        [32, 14.2],
        [29, 14.4],
        [26.2, 15],
      ],
      reads: 'A claim lands only in a room its recorded file names',
      evidence: {
        file: 'tools/agora/dashboard/colony-live.mjs',
        line: 167,
        symbol: 'locateWork',
        snippet: 'export function locateWork(files, { plates = PLATES, lockPaths = [] } = {}) {',
      },
      caveat:
        'A routing rule, not an import: locateWork decides which room a claim reaches. The road marks the courier plates it can reach; other mapped rooms get a marker and no road.',
    },
    {
      id: 'R6',
      kind: 'import',
      chip: { x: 25.4, y: 9.0 },
      from: 'world-exploration',
      to: 'time-events',
      // Direction is consumer -> provider, like R1-R4: the map pane imports the
      // season contract, so the mainland road points at the island it reads. A
      // coastal approach then a sea lane; it crosses R5 between nodes, so the
      // crossing reads as an overpass rather than a junction.
      points: [
        [15.0, 7.4],
        [17.4, 6.6],
        [20.2, 7.0],
        [23.4, 8.2],
        [27.2, 9.9],
        [30.8, 11.6],
        [32.2, 13.2],
        [33.6, 15.6],
        [34.8, 17.2],
        [35.4, 20.4],
        [36.6, 23.2],
      ],
      reads: 'The world map prices travel with the season contract',
      evidence: {
        file: 'src/components/MapPane.tsx',
        line: 92,
        symbol: 'getSeasonalTravelCostMultiplier',
        snippet:
          "import { getSeasonalTravelCostMultiplier } from '@/systems/time/seasonContract';",
      },
      caveat:
        'One import: the map pane reads the season multiplier. It proves direction, not how often the contract changes or that every route uses it.',
    },
  ],
  hub: {
    id: 'agora',
    name: 'Agora',
    tag: 'orchestration hub · not a game domain',
    accent: '#4fd1c5',
    anchor: { x: 39.9, y: 15 },
    owns: [
      'Task records, claims, checkpoints and handoffs',
      'Presence, file locks and reservations',
      'This read-only projection: /tasks, /agents, /locks and /events',
    ],
    files: [
      'tools/agora/server.mjs',
      'tools/agora/store.mjs',
      'tools/agora/lockGuard.mjs',
      'tools/agora/dashboard/colony-live.mjs',
    ],
    docs: ['docs/architecture/domains/agent-coordination.md'],
    note:
      'Off the mainland on purpose. The hub coordinates development work; it is not a feature of the game world, and it claims no road into regions the map has no rooms for.',
  },
});

export const COLONY_PROVENANCE = Object.freeze({
  packet: 'agora-3122.4',
  campaign: 'agora-3122',
  owner: 'Remy',
  surface: 'tools/agora/dashboard/colony.html',
});
