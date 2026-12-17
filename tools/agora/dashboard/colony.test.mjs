/**
 * @file Structural checks for the LIVE AGORA COLONY map data.
 *
 * WHY THESE TESTS EXIST
 * The map's whole value is that its rooms point at real code. A pretty greybox
 * with invented file paths would be worse than no map, so these tests fail when
 * a reference rots, a room escapes its building, ids collide, or a demo handoff
 * starts looking live.
 *
 * They also guard the honesty contract: milestone 1 must stay a static fixture,
 * and every handoff row must still be labelled demo. Run with:
 *   node --test tools/agora/dashboard/colony.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readFileSync } from 'node:fs';

import {
  COLONY_MODE,
  COLONY_PROVENANCE,
  COLONY_STATES,
  HANDOFFS,
  PLATES,
  REPLAY,
} from './colony-data.mjs';
import { SUPPORTED_ROUTES, WORLD } from './colony-data.mjs';
import {
  FIXTURE_CLAIMS,
  FIXTURE_FILE,
  FIXTURE_FEED,
  FIXTURE_TASK_ID,
  fixtureClaimEvent,
  fixtureSnapshot,
  fixtureCheckpointEvent,
} from './colony-fixture.mjs';
import {
  AGORA_DAEMON_ORIGIN,
  LIVE_SOURCE,
  LIVE_THRESHOLDS,
  claimTransitionFor,
  courierRunFor,
  deriveBoard,
  formatAge,
  hostModeFor,
  locateWork,
  probeDaemon,
  progressFor,
  recordedHandoffFor,
  taskFiles,
  workStateFor,
} from './colony-live.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// tools/agora/dashboard -> tools/agora -> tools -> repository root
const ROOT = path.resolve(HERE, '..', '..', '..');

const rooms = () => PLATES.flatMap((plate) => plate.buildings.flatMap((building) => building.rooms.map((room) => ({ plate, building, room }))));

const inside = (inner, outer) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h;

const overlaps = (a, b) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const plateOf = (id) => PLATES.find((plate) => plate.id === id);
const roomOf = (plate, id) =>
  plate.buildings.flatMap((building) => building.rooms).find((room) => room.id === id);
const tileKey = (x, y) => `${x},${y}`;

/** Floor every tile a straight run between two waypoints touches. */
function tilesBetween(a, b) {
  const [ax, ay] = a;
  const [bx, by] = b;
  const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) * 8));
  const out = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    out.push([Math.floor(ax + (bx - ax) * t), Math.floor(ay + (by - ay) * t)]);
  }
  return out;
}

/**
 * Every tile a pawn could legitimately stand on: plaza, painted paths, room
 * floors, thresholds and the pad itself. Building walls are absent by design.
 */
function walkableTiles(plate) {
  const set = new Set();
  if (plate.plaza) {
    const { x, y, w, h } = plate.plaza;
    for (let ty = y; ty < y + h; ty += 1) for (let tx = x; tx < x + w; tx += 1) set.add(tileKey(tx, ty));
  }
  for (const link of plate.links) {
    for (let i = 0; i < link.points.length - 1; i += 1) {
      const [ax, ay] = link.points[i];
      const [bx, by] = link.points[i + 1];
      const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
      for (let step = 0; step <= steps; step += 1) {
        set.add(tileKey(ax + Math.sign(bx - ax) * step, ay + Math.sign(by - ay) * step));
      }
    }
  }
  for (const building of plate.buildings) {
    for (const room of building.rooms) {
      const { x, y, w, h } = room.rect;
      for (let ty = y; ty < y + h; ty += 1) for (let tx = x; tx < x + w; tx += 1) set.add(tileKey(tx, ty));
    }
    for (const door of building.doors || []) set.add(tileKey(door.x, door.y));
  }
  if (plate.pad) {
    const { x, y, w, h } = plate.pad;
    for (let ty = y; ty < y + h; ty += 1) for (let tx = x; tx < x + w; tx += 1) set.add(tileKey(tx, ty));
  }
  return set;
}

test('every referenced core file exists in this checkout', () => {
  const missing = [];
  for (const { room } of rooms()) {
    for (const file of room.files) {
      // Only repo-relative references belong here; an absolute or escaping path
      // would silently read something outside the checkout.
      if (!(file.startsWith('src/') || file.startsWith('tools/'))) {
        missing.push(`${room.id}: not a repo-relative src/ or tools/ path -> ${file}`);
        continue;
      }
      const absolute = path.join(ROOT, file);
      if (!existsSync(absolute) || !statSync(absolute).isFile()) missing.push(`${room.id}: ${file}`);
    }
  }
  assert.deepEqual(missing, [], `room references must resolve to real files:\n${missing.join('\n')}`);
});

test('every room carries at least one inspectable reference', () => {
  const empty = rooms().filter(({ room }) => !room.files.length).map(({ room }) => room.id);
  assert.deepEqual(empty, [], 'a room with no core file is a label without a reference');
});

test('ids are unique across the colony', () => {
  const plateIds = PLATES.map((plate) => plate.id);
  assert.equal(new Set(plateIds).size, plateIds.length, 'plate ids collide');

  const buildingIds = PLATES.flatMap((plate) => plate.buildings.map((building) => building.id));
  assert.equal(new Set(buildingIds).size, buildingIds.length, 'building ids collide');

  const roomIds = rooms().map(({ room }) => room.id);
  assert.equal(new Set(roomIds).size, roomIds.length, 'room ids collide');
});

test('rooms sit inside their building and never overlap', () => {
  for (const { building, room } of rooms()) {
    assert.ok(
      inside(room.rect, building.rect),
      `${room.id} escapes ${building.id}: ${JSON.stringify(room.rect)} vs ${JSON.stringify(building.rect)}`,
    );
  }

  for (const plate of PLATES) {
    for (const building of plate.buildings) {
      const list = building.rooms;
      for (let i = 0; i < list.length; i += 1) {
        for (let j = i + 1; j < list.length; j += 1) {
          assert.ok(
            !overlaps(list[i].rect, list[j].rect),
            `${building.id}: ${list[i].id} overlaps ${list[j].id}`,
          );
        }
      }
    }
  }
});

test('rooms stay clear of the teleport pad and the plate edge', () => {
  for (const plate of PLATES) {
    for (const building of plate.buildings) {
      for (const room of building.rooms) {
        assert.ok(
          room.rect.x >= 0 && room.rect.y >= 0 && room.rect.x + room.rect.w <= plate.cols && room.rect.y + room.rect.h <= plate.rows,
          `${room.id} leaves plate ${plate.id}`,
        );
        // The pad hall is the room the pad stands in; every other room must
        // stay clear of it so a pad is never half-buried under furniture.
        const isPadRoom = plate.padRoom === room.id;
        if (plate.pad && !isPadRoom) {
          assert.ok(!overlaps(room.rect, plate.pad), `${room.id} overlaps the pad on ${plate.id}`);
        }
      }
    }
  }
});

test('only the courier plates have pads; every plate has a path network', () => {
  for (const plate of PLATES) {
    // A pad is a receiving pad, so only the two plates the courier walks get one.
    // An interior that is merely entered has no invented teleport.
    if (plate.region !== 'tactical-combat') {
      assert.equal(plate.pad, null, `${plate.id} must not claim a receiving pad`);
    } else {
      assert.ok(plate.pad, `${plate.id} needs the pad it is drawn with`);
    }
    assert.ok(plate.links.length > 0, `${plate.id} needs at least one path`);
    for (const link of plate.links) {
      assert.ok(link.points.length >= 2, `${plate.id}: a path needs two points`);
      for (const [x, y] of link.points) {
        assert.ok(
          x >= 0 && y >= 0 && x < plate.cols && y < plate.rows,
          `${plate.id}: path point ${x},${y} leaves the plate`,
        );
      }
    }
  }
});

test('water stays inside its plate and clear of every building', () => {
  for (const plate of PLATES) {
    for (const pond of plate.water || []) {
      assert.ok(
        pond.x >= 0 && pond.y >= 0 && pond.x + pond.w <= plate.cols && pond.y + pond.h <= plate.rows,
        `${plate.id}: pond leaves the plate`,
      );
      for (const building of plate.buildings) {
        assert.ok(
          !overlaps(pond, building.rect),
          `${plate.id}: pond drawn under ${building.id}`,
        );
      }
    }
  }
});

test('each plate contains at least one building with two rooms', () => {
  for (const plate of PLATES) {
    assert.ok(plate.buildings.length >= 1, `${plate.id} has no buildings`);
    assert.ok(
      plate.buildings.some((building) => building.rooms.length >= 2),
      `${plate.id} needs a building with at least two rooms`,
    );
  }
});

test('handoff fixtures are labelled demo and resolve to a real room', () => {
  assert.ok(HANDOFFS.length > 0, 'the Work panel needs at least one honest example');
  for (const handoff of HANDOFFS) {
    assert.equal(handoff.source, 'demo', `${handoff.id} must stay a demo fixture in milestone 1`);
    assert.ok(
      ['waiting', 'blocked', 'demo'].includes(handoff.state),
      `${handoff.id} uses a live work state (${handoff.state}) that only the real feed may assert`,
    );
    assert.ok(PLATES.some((plate) => plate.id === handoff.plateId), `${handoff.id} origin plate is unknown`);

    const target = PLATES.find((plate) => plate.id === handoff.destination.plateId);
    assert.ok(target, `${handoff.id} destination plate is unknown`);
    const room = target.buildings.flatMap((building) => building.rooms).find((candidate) => candidate.id === handoff.destination.roomId);
    assert.ok(room, `${handoff.id} destination room is unknown`);
  }
});

test('the page cannot claim a live binding without the read-only source', () => {
  assert.equal(COLONY_MODE.dataSource, 'agora-readonly');
  assert.equal(COLONY_MODE.id, 'live-m6');

  const liveStates = COLONY_STATES.filter((state) => state.id !== 'demo');
  assert.ok(liveStates.every((state) => state.planned === true), 'live states must be marked planned until milestone 3');

  const demo = COLONY_STATES.find((state) => state.id === 'demo');
  assert.equal(demo.planned, false, 'the demo state is available now and must not be marked planned');
  assert.ok(demo.dashed, 'demo must be visually distinct from live states');
});

test('declared doorways sit on a real room edge', () => {
  const sides = ['north', 'south', 'west', 'east'];
  const checked = [];
  for (const { room } of rooms()) {
    for (const gap of room.gaps || []) {
      checked.push(room.id);
      assert.ok(sides.includes(gap.side), `${room.id}: unknown gap side ${gap.side}`);
      const span = gap.side === 'north' || gap.side === 'south' ? room.rect.w : room.rect.h;
      assert.ok(
        gap.from >= 0 && gap.to <= span && gap.to > gap.from,
        `${room.id}: gap ${gap.from}-${gap.to} leaves its ${gap.side} edge (${span} tiles)`,
      );
    }
  }
  assert.ok(checked.length >= 3, 'the replay route needs its three doorways declared');
});

test('replay waypoints stay on walkable ground, so no wall is clipped', () => {
  const check = (plate, path, label) => {
    const walkable = walkableTiles(plate);
    for (let i = 0; i < path.length - 1; i += 1) {
      for (const [x, y] of tilesBetween(path[i], path[i + 1])) {
        assert.ok(walkable.has(tileKey(x, y)), `${label}: tile ${x},${y} is not walkable ground`);
      }
    }
  };
  check(plateOf('hub'), REPLAY.hubPath, 'hub replay path');
  check(plateOf('tactical'), REPLAY.tacticalPath, 'tactical replay path');
  // Every AUTHORED route is checked the same way, not just the demo's.
  for (const [roomId, route] of Object.entries(SUPPORTED_ROUTES)) {
    check(plateOf('hub'), route.hubPath, `hub route ${roomId}`);
    check(plateOf('tactical'), route.tacticalPath, `tactical route ${roomId}`);
  }
});

test('the replay only enters a room through a declared doorway', () => {
  const check = (plate, path, label) => {
    const roomAt = (x, y) =>
      plate.buildings
        .flatMap((building) => building.rooms)
        .find((room) => {
          const r = room.rect;
          return x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
        }) || null;

    for (let i = 0; i < path.length - 1; i += 1) {
      const tiles = tilesBetween(path[i], path[i + 1]);
      for (let t = 0; t < tiles.length - 1; t += 1) {
        const [ax, ay] = tiles[t];
        const [bx, by] = tiles[t + 1];
        const from = roomAt(ax, ay);
        const to = roomAt(bx, by);
        if (from === to) continue;
        const dx = bx - ax;
        const dy = by - ay;
        assert.ok(!(dx && dy), `${label}: diagonal crossing ${ax},${ay} -> ${bx},${by}`);

        // Entering a room crosses the edge facing the approach; leaving crosses
        // the edge facing away. A claim about the wrong edge is a real bug.
        const crossings = [];
        if (!from && to) {
          const side = dy ? (dy > 0 ? 'north' : 'south') : dx > 0 ? 'west' : 'east';
          crossings.push([to, side, dy ? ax - to.rect.x : ay - to.rect.y]);
        } else if (from && !to) {
          const side = dy ? (dy > 0 ? 'south' : 'north') : dx > 0 ? 'east' : 'west';
          crossings.push([from, side, dy ? ax - from.rect.x : ay - from.rect.y]);
        } else if (from && to) {
          const outSide = dy ? (dy > 0 ? 'south' : 'north') : dx > 0 ? 'east' : 'west';
          const inSide = dy ? (dy > 0 ? 'north' : 'south') : dx > 0 ? 'west' : 'east';
          crossings.push([from, outSide, dy ? ax - from.rect.x : ay - from.rect.y]);
          crossings.push([to, inSide, dy ? ax - to.rect.x : ay - to.rect.y]);
        }

        for (const [room, side, offset] of crossings) {
          const gap = (room.gaps || []).find(
            (candidate) =>
              candidate.side === side && offset >= candidate.from - 0.001 && offset <= candidate.to + 0.001,
          );
          assert.ok(
            gap,
            `${label}: ${room.id} has no ${side} doorway at tile offset ${offset} (${ax},${ay} -> ${bx},${by})`,
          );
        }
      }
    }
  };
  check(plateOf('hub'), REPLAY.hubPath, 'hub');
  check(plateOf('tactical'), REPLAY.tacticalPath, 'tactical');
  for (const [roomId, route] of Object.entries(SUPPORTED_ROUTES)) {
    check(plateOf('hub'), route.hubPath, `hub ${roomId}`);
    check(plateOf('tactical'), route.tacticalPath, `tactical ${roomId}`);
  }
});

test('replay starts parked at Intake, lands on the pad and ends in Step Planner', () => {
  const hub = plateOf('hub');
  const tactical = plateOf('tactical');
  const tileIn = (point, rect) => {
    const tx = Math.floor(point[0]);
    const ty = Math.floor(point[1]);
    return tx >= rect.x && ty >= rect.y && tx < rect.x + rect.w && ty < rect.y + rect.h;
  };
  assert.ok(tileIn(REPLAY.hubPath[0], roomOf(hub, 'intake-desk').rect), 'the packet must start at Intake Desk');
  assert.ok(tileIn(REPLAY.tacticalPath[0], tactical.pad), 'the jump must land on the receiving pad');
  const destination = roomOf(tactical, REPLAY.room.roomId);
  assert.ok(
    tileIn(REPLAY.tacticalPath[REPLAY.tacticalPath.length - 1], destination.rect),
    'the courier must finish inside its destination room',
  );
});

test('replay is a labelled demo with one note per phase', () => {
  assert.equal(REPLAY.source, 'demo');
  assert.ok(REPLAY.phases.some((phase) => phase.id === 'settled'), 'the replay needs a resting phase');
  const ids = REPLAY.phases.map((phase) => phase.id);
  assert.equal(new Set(ids).size, ids.length, 'replay phase ids collide');
  for (const phase of REPLAY.phases) {
    assert.ok(Number.isInteger(phase.ms) && phase.ms >= 0, `${phase.id} needs a duration`);
    assert.ok(phase.note.length > 8, `${phase.id} needs a plain-language note`);
  }
  const handoff = HANDOFFS.find((row) => row.id === REPLAY.handoffId);
  assert.ok(handoff, 'the replay must name a real handoff row');
  assert.equal(handoff.source, 'demo');
  assert.equal(handoff.replay, REPLAY.id);
});

test('the legend separates a claim from real progress', () => {
  const claimed = COLONY_STATES.find((state) => state.id === 'claimed');
  const progress = COLONY_STATES.find((state) => state.id === 'in-progress');
  assert.ok(claimed && progress, 'claimed and in-progress are both required legend rows');
  assert.notEqual(claimed.label, progress.label);
  assert.notEqual(claimed.color, progress.color);
  assert.ok(claimed.planned && progress.planned, 'both stay prepared-only until the live binding lands');
});

// ---------------------------------------------------------------------------
// Milestone 3: the read-only binding
// ---------------------------------------------------------------------------

const agent = (overrides = {}) => ({
  id: 'agent-live',
  handle: 'live-agent',
  status: 'online',
  lastSeen: 1_000_000,
  lastMeaningfulAt: 1_000_000,
  ...overrides,
});

const task = (overrides = {}) => ({
  id: 'agora-test.1',
  title: 'Test task',
  state: 'in_progress',
  claimedBy: 'agent-live',
  deliverable: 'src/systems/combat/actionMovementPlanning.ts',
  retraceFiles: ['src/systems/combat/actionMovementPlanning.ts'],
  deps: [],
  priority: 1,
  category: 'test',
  campaignId: 'agora-test',
  createdAt: 999_000,
  updatedAt: 1_000_000,
  history: [
    { at: 999_000, action: 'created', state: 'open', by: 'agent-live' },
    { at: 999_500, action: 'claimed', state: 'claimed', by: 'agent-live' },
    { at: 1_000_000, action: 'state', state: 'in_progress', by: 'agent-live' },
  ],
  ...overrides,
});

const snapshotOf = (tasks, agents = [agent()], locks = []) => ({ at: 1_000_000, tasks, agents, locks });
const NOW = 1_000_000 + 60_000; // one minute after the fixture stamps

test('a recorded file maps to exactly one room, and a tie refuses to guess', () => {
  const direct = locateWork(['src/systems/combat/actionMovementPlanning.ts']);
  assert.equal(direct.placed, true);
  assert.equal(direct.roomId, 'step-planner');
  assert.match(direct.why, /task file .*actionMovementPlanning\.ts/);

  const none = locateWork(['docs/architecture/domains/nowhere.md']);
  assert.equal(none.placed, false);
  assert.match(none.why, /no recorded file/);

  // Both rooms reference this one file in the fixtures: the map must say so
  // instead of picking a winner.
  const tied = locateWork(['tools/agora/dashboard/workflow-data.mjs', 'tools/agora/store.mjs'], {
    plates: [
      {
        id: 'p',
        cols: 10,
        rows: 10,
        buildings: [
          { id: 'b', rooms: [
            { id: 'r1', files: ['tools/agora/store.mjs'] },
            { id: 'r2', files: ['tools/agora/store.mjs'] },
          ] },
        ],
      },
    ],
  });
  assert.equal(tied.placed, false);
  assert.match(tied.why, /ambiguous/);
});

test('presence alone places nothing: an idle online agent draws no marker', () => {
  const board = deriveBoard(snapshotOf([], [agent()]), { now: NOW });
  assert.equal(board.work.length, 0);
  assert.equal(board.counts.held, 0);
});

test('an unclaimed task is counted, never given a location', () => {
  const board = deriveBoard(snapshotOf([task({ state: 'open', claimedBy: null })], [agent()]), { now: NOW });
  assert.equal(board.work.length, 0);
  assert.equal(board.counts.open, 1);
});

test('a claim whose holder left the roster is counted, not drawn', () => {
  const board = deriveBoard(snapshotOf([task({ claimedBy: 'agent-gone' })], [agent()]), { now: NOW });
  assert.equal(board.work.length, 0);
  assert.equal(board.counts.orphaned, 1);
  assert.equal(board.counts.held, 0);
});

test('status comes from recorded fields, and claim is not progress', () => {
  const agents = new Map([['agent-live', agent({ lastSeen: NOW - 5000 })]]);

  const progressing = task({
    history: [
      { at: NOW - 500_000, action: 'created', state: 'open', by: 'agent-live' },
      { at: NOW - 400_000, action: 'claimed', state: 'claimed', by: 'agent-live' },
      { at: NOW - 60_000, action: 'state', state: 'in_progress', by: 'agent-live' },
    ],
  });
  assert.equal(workStateFor(progressing, { agents, now: NOW }).state, 'in-progress');

  // A fresh claim with no progress entry is a claim, not work.
  const claimedOnly = task({
    history: [
      { at: NOW - 400_000, action: 'created', state: 'open', by: 'agent-live' },
      { at: NOW - 60_000, action: 'claimed', state: 'claimed', by: 'agent-live' },
    ],
  });
  const idle = workStateFor(claimedOnly, { agents, now: NOW });
  assert.equal(idle.state, 'claimed');
  assert.match(idle.why, /no attributable progress/);

  const staleProgress = task({
    history: [
      { at: NOW - 500_000, action: 'created', state: 'open', by: 'agent-live' },
      { at: NOW - LIVE_THRESHOLDS.activityMs - 60_000, action: 'state', state: 'in_progress', by: 'agent-live' },
    ],
  });
  // The record's own state wins when attributable evidence backs it; the age of
  // that evidence is stated instead of silently downgrading the row.
  const quiet = workStateFor(staleProgress, { agents, now: NOW });
  assert.equal(quiet.state, 'in-progress');
  assert.match(quiet.why, /move to in progress/);
  assert.match(quiet.why, /no progress recorded since/);

  const longAgo = NOW - LIVE_THRESHOLDS.presenceMs - 1;
  const stale = workStateFor(task(), {
    agents: new Map([['agent-live', agent({ lastSeen: longAgo, lastMeaningfulAt: longAgo })]]),
    now: NOW,
  });
  assert.equal(stale.state, 'stale');
  assert.match(stale.why, /last seen/);

  const blocked = workStateFor(task({ state: 'blocked', deps: [{ id: 'agora-x', type: 'blocks' }] }), { agents, now: NOW });
  assert.equal(blocked.state, 'blocked');
  assert.match(blocked.why, /1 dependency/);

  // A blocked task stays blocked even when nobody is left to hold it.
  assert.equal(workStateFor(task({ state: 'blocked', claimedBy: null, deps: [] }), { agents, now: NOW }).state, 'blocked');
});

test('an unmapped live task is drawn at the hub as unrouted, with the reason', () => {
  const board = deriveBoard(snapshotOf([task({ deliverable: 'docs/nowhere.md', retraceFiles: [] })], [agent({ lastSeen: NOW })]), {
    now: NOW,
  });
  assert.equal(board.work.length, 1);
  const row = board.work[0];
  assert.equal(row.placed, false);
  assert.equal(row.roomId, 'claim-gate');
  assert.equal(row.buildingId, 'handoff-depot');
  assert.match(row.locationWhy, /no recorded file/);
  assert.equal(row.sourceUrl, `/?task=${encodeURIComponent('agora-test.1')}`);
  assert.equal(board.counts.unrouted, 1);
});

test('a live claim lands in the room its file names', () => {
  const board = deriveBoard(snapshotOf([task()], [agent({ lastSeen: NOW })]), { now: NOW });
  const row = board.work[0];
  assert.equal(row.placed, true);
  assert.equal(row.plateId, 'tactical');
  assert.equal(row.roomId, 'step-planner');
  assert.equal(row.state, 'in-progress');
  assert.equal(board.counts.placed, 1);
});

test('a recorded handoff only exists where the record itself has every step', () => {
  const done = task({
    state: 'done',
    history: [
      { at: 1000, action: 'created', state: 'open' },
      { at: 2000, action: 'claimed', state: 'claimed' },
      { at: 3000, action: 'state', state: 'done' },
    ],
  });
  const recorded = recordedHandoffFor(done);
  assert.ok(recorded, 'a complete record must produce a trace');
  assert.equal(recorded.label, 'Recorded');
  assert.deepEqual(recorded.steps.map((step) => step.at), [1000, 2000, 3000]);
  assert.deepEqual(recorded.steps.map((step) => step.kind), ['filed', 'claimed', 'delivered']);
  assert.equal(recorded.steps[2].roomId, 'step-planner');
  assert.match(recorded.caveat, /not recorded movement/);

  const missing = recordedHandoffFor(task({ state: 'done', history: [{ at: 1000, action: 'created' }] }));
  assert.equal(missing, null);

  const unfinished = recordedHandoffFor(task({ state: 'in_progress' }));
  assert.equal(unfinished, null);
});

test('the binding only ever reads the four documented endpoints', () => {
  assert.deepEqual(LIVE_SOURCE.endpoints, ['/tasks', '/agents', '/locks', '/events']);
  const source = readFileSync(new URL('./colony-live.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /method:\s*['"]POST['"]/i);
  assert.doesNotMatch(source, /\b(PUT|PATCH|DELETE)\b/);
  assert.doesNotMatch(source, /\/claim\b|\/checkpoint\b|\/state\b|\/locks\/\$/);
});

test('task evidence is the record\'s own files, not a guess', () => {
  assert.deepEqual(
    taskFiles({ deliverable: 'a/b.ts', retraceFiles: ['a/b.ts', 'c/d.ts', '', null] }),
    ['a/b.ts', 'c/d.ts'],
  );
  assert.equal(formatAge(undefined), 'unknown');
  assert.equal(formatAge(30_000), 'just now');
  assert.equal(formatAge(5 * 60_000), '5m ago');
});

test('progress needs an attributable, post-claim record - never updatedAt or a heartbeat', () => {
  const agents = new Map([['agent-live', agent({ lastSeen: NOW })]]);
  const claimedAt = NOW - 600_000;
  const claimHistory = [
    { at: NOW - 900_000, action: 'created', state: 'open' },
    { at: claimedAt, action: 'claimed', state: 'claimed' },
  ];

  // A checkpoint by the holder, after the claim, is progress - with a source.
  const withCheckpoint = task({
    state: 'in_progress',
    history: claimHistory,
    checkpoint: { at: NOW - 60_000, by: 'agent-live', did: 'did the thing', files: ['src/systems/combat/actionMovementPlanning.ts'] },
    updatedAt: NOW - 60_000,
  });
  const progress = progressFor(withCheckpoint, { agents });
  assert.equal(progress.at, NOW - 60_000);
  assert.match(progress.source, /^checkpoint by \S+$/);
  assert.equal(workStateFor(withCheckpoint, { agents, now: NOW }).state, 'in-progress');

  // The record's own `updatedAt` moving is not progress.
  const touchedOnly = task({ state: 'in_progress', history: claimHistory, updatedAt: NOW - 10_000 });
  assert.equal(progressFor(touchedOnly, { agents }), null);
  assert.equal(workStateFor(touchedOnly, { agents, now: NOW }).state, 'claimed');

  // A checkpoint by somebody else does not count as the holder's work.
  const foreign = task({
    state: 'in_progress',
    history: claimHistory,
    checkpoint: { at: NOW - 60_000, by: 'agent-other', did: 'not mine' },
  });
  assert.equal(progressFor(foreign, { agents }), null);

  // Nor does one that predates the claim.
  const early = task({
    state: 'in_progress',
    history: claimHistory,
    checkpoint: { at: claimedAt - 1, by: 'agent-live', did: 'before the claim' },
  });
  assert.equal(progressFor(early, { agents }), null);
});

test('only a fresh claim seen by this session may drive the courier', () => {
  const connectedAt = 1_000_000;
  const fresh = { type: 'task.claim', seq: 10, ts: connectedAt + 500, taskId: 'agora-x.1' };
  assert.ok(claimTransitionFor(fresh, { connectedAt, now: connectedAt + 600 }));

  // Ring backfill, a pre-session event, a duplicate and a wrong type all refuse.
  assert.equal(claimTransitionFor({ ...fresh, replayed: true }, { connectedAt }), null);
  assert.equal(claimTransitionFor({ ...fresh, ts: connectedAt - 1 }, { connectedAt }), null);
  assert.equal(claimTransitionFor(fresh, { connectedAt, seen: new Set([10]) }), null);
  assert.equal(claimTransitionFor({ ...fresh, type: 'task.checkpoint' }, { connectedAt }), null);
  assert.equal(
    claimTransitionFor({ ...fresh, ts: connectedAt + 10 * 60_000 }, { connectedAt, now: connectedAt + 600 }),
    null,
  );
  assert.equal(claimTransitionFor(null, { connectedAt }), null);
});

test('only a mapped, live claim with an authored route animates; everything else stays a marker', () => {
  const mapped = { taskId: 'a', state: 'claimed', placed: true, roomId: 'step-planner' };
  const plan = courierRunFor(mapped, SUPPORTED_ROUTES);
  assert.equal(plan.animate, true);
  assert.ok(plan.route.hubPath.length > 2);

  // A room with no authored route gets a marker and a reason, not invented motion.
  const unroutedRoom = courierRunFor({ ...mapped, roomId: 'grid-runtime' }, SUPPORTED_ROUTES);
  assert.equal(unroutedRoom.animate, false);
  assert.match(unroutedRoom.why, /no authored route/);

  assert.equal(courierRunFor({ ...mapped, placed: false, roomId: 'claim-gate' }, SUPPORTED_ROUTES).animate, false);
  assert.equal(courierRunFor({ ...mapped, state: 'stale' }, SUPPORTED_ROUTES).animate, false);
  assert.equal(courierRunFor({ ...mapped, state: 'blocked' }, SUPPORTED_ROUTES).animate, false);
  assert.equal(courierRunFor(null, SUPPORTED_ROUTES).animate, false);
});

test('a live run needs a node the map actually has a route between', () => {
  for (const [roomId, route] of Object.entries(SUPPORTED_ROUTES)) {
    const plate = PLATES.find((candidate) =>
      candidate.buildings.some((building) => building.rooms.some((room) => room.id === roomId)),
    );
    assert.ok(plate, `${roomId} must exist on a plate`);
    assert.ok(route.hubPath.length > 2 && route.tacticalPath.length > 2, `${roomId} needs both legs`);
  }
});

test('the fixture feed is isolated, labelled and never the board', () => {
  assert.match(FIXTURE_FEED.label, /ISOLATED FIXTURE/);
  assert.match(FIXTURE_FEED.note, /requests nothing, writes nothing/);
  assert.match(FIXTURE_FEED.note, /not the Agora board/);

  const before = deriveBoard(fixtureSnapshot(1_000_000), { now: 1_000_000 });
  assert.equal(before.work.length, 0, 'nothing is held before the fixture claim');
  assert.equal(before.counts.orphaned, 1, 'the departed claim is counted, not drawn');

  const at = 1_000_000 + 5000;
  const after = deriveBoard(fixtureSnapshot(at, { claimed: true }), { now: at });
  assert.equal(after.work.length, 1);
  assert.equal(after.work[0].taskId, FIXTURE_TASK_ID);
  assert.equal(after.work[0].roomId, 'step-planner');
  assert.equal(after.work[0].state, 'claimed', 'a claim is not progress');

  const progressed = deriveBoard(fixtureSnapshot(at, { claimed: true, checkpointed: true }), { now: at });
  assert.equal(progressed.work[0].state, 'in-progress');
  assert.match(progressed.work[0].statusWhy, /checkpoint by fixture-courier/);

  // The fixture's own claim event passes the same gate the real feed must pass.
  const event = fixtureClaimEvent(at);
  assert.ok(claimTransitionFor(event, { connectedAt: at - 100, now: at }));
  assert.equal(event.taskId, FIXTURE_TASK_ID);
  assert.equal(locateWork([FIXTURE_FILE]).roomId, 'step-planner');
});

test('provenance names a real packet and the page path', () => {
  assert.match(COLONY_PROVENANCE.packet, /^agora-\d{4}\.\d+$/);
  assert.match(COLONY_PROVENANCE.campaign, /^agora-\d{4}$/);
  assert.equal(COLONY_PROVENANCE.surface, 'tools/agora/dashboard/colony.html');
});

test('the page knows which host serves it, so a static copy never claims a live feed', () => {
  const daemon = hostModeFor(
    { protocol: 'http:', port: '4319', origin: 'http://127.0.0.1:4319' },
    new URLSearchParams(),
  );
  assert.equal(daemon.mode, 'daemon');
  assert.equal(daemon.origin, '', 'the daemon-served page must keep a same-origin feed');

  // The checkout's static dev server is the copy that is reachable while the
  // daemon is down. It must point at the daemon and refuse to call itself live.
  const staticHost = hostModeFor(
    { protocol: 'http:', port: '3000', origin: 'http://127.0.0.1:3000' },
    new URLSearchParams(),
  );
  assert.equal(staticHost.mode, 'static');
  assert.equal(staticHost.origin, AGORA_DAEMON_ORIGIN);

  const override = hostModeFor(
    { protocol: 'http:', port: '3000', origin: 'http://127.0.0.1:3000' },
    new URLSearchParams('daemon=http://127.0.0.1:9999/'),
  );
  assert.equal(override.origin, 'http://127.0.0.1:9999', 'trailing slashes are trimmed');

  const disk = hostModeFor({ protocol: 'file:', origin: 'null' }, new URLSearchParams());
  assert.equal(disk.mode, 'static', 'a file page has no same-origin feed');
});

test('a static copy probes the daemon instead of guessing why it cannot read it', async () => {
  const up = await probeDaemon(AGORA_DAEMON_ORIGIN, async () => ({ ok: true, type: 'opaque' }));
  assert.equal(up.answers, true);

  const down = await probeDaemon(AGORA_DAEMON_ORIGIN, async () => {
    throw new Error('net::ERR_CONNECTION_REFUSED');
  });
  assert.equal(down.answers, false, 'a refused socket is the only thing called not answering');
  assert.match(down.error, /ERR_CONNECTION_REFUSED/);
});

// ---------------------------------------------------------------------------
// The macro world map: the front door
// ---------------------------------------------------------------------------

const worldRegion = (id) => WORLD.regions.find((region) => region.id === id);

/** Ray casting, matching the renderer's land test. */
function polygonContains(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const lineAt = (file, line) => readFileSync(path.join(ROOT, file), 'utf8').split(/\r?\n/)[line - 1];

test('the world map covers the required domains and every reference exists', () => {
  for (const id of [
    'tactical-combat',
    'character-creation',
    'world-exploration',
    'inventory-trade',
    'spells-rituals',
    'quests-puzzles',
    'dungeons-depths',
    'settlements-npcs',
    'time-events',
  ]) {
    assert.ok(worldRegion(id), `${id} must be a region on the world map`);
  }
  const ids = WORLD.regions.map((region) => region.id);
  assert.equal(new Set(ids).size, ids.length, 'region ids collide');

  const missing = [];
  for (const region of WORLD.regions) {
    for (const file of [...region.files, ...region.docs]) {
      const absolute = path.join(ROOT, file);
      if (!existsSync(absolute) || !statSync(absolute).isFile()) missing.push(`${region.id}: ${file}`);
    }
  }
  assert.deepEqual(missing, [], `region references must resolve to real files:\n${missing.join('\n')}`);

  const interiors = WORLD.regions.filter((region) => region.interior);
  assert.deepEqual(
    interiors.map((region) => region.id),
    ['world-exploration', 'character-creation', 'tactical-combat', 'time-events'],
    'the four regions with authored plans, in map order',
  );
  for (const region of interiors) {
    assert.ok(PLATES.some((plate) => plate.id === region.interior), `${region.id}: interior must be a real plate`);
  }
});

test('region labels sit inside their territory and never collide', () => {
  for (const region of WORLD.regions) {
    assert.ok(region.shape.length >= 3, `${region.id} needs a territory polygon`);
    assert.ok(
      polygonContains(region.shape, region.anchor.x, region.anchor.y),
      `${region.id}: the label anchor leaves its own territory`,
    );
    for (const [x, y] of region.shape) {
      assert.ok(
        x >= 0 && y >= 0 && x <= WORLD.cols && y <= WORLD.rows,
        `${region.id}: territory point ${x},${y} leaves the world`,
      );
    }
  }

  for (let i = 0; i < WORLD.regions.length; i += 1) {
    for (let j = i + 1; j < WORLD.regions.length; j += 1) {
      const a = WORLD.regions[i];
      const b = WORLD.regions[j];
      const distance = Math.hypot(a.anchor.x - b.anchor.x, a.anchor.y - b.anchor.y);
      assert.ok(distance >= 3, `${a.id} and ${b.id} labels collide (${distance.toFixed(1)} tiles apart)`);
    }
  }
});

test('every road is one exact, re-readable import', () => {
  const ids = WORLD.roads.map((road) => road.id);
  assert.equal(new Set(ids).size, ids.length, 'road ids collide');
  assert.ok(WORLD.roads.length >= 3 && WORLD.roads.length <= 7, 'the map keeps only a few roads');

  for (const road of WORLD.roads) {
    assert.ok(worldRegion(road.from) || road.from === WORLD.hub.id, `${road.id}: unknown origin ${road.from}`);
    assert.ok(worldRegion(road.to) || road.to === WORLD.hub.id, `${road.id}: unknown destination ${road.to}`);
    assert.ok(road.points.length >= 2, `${road.id} needs a path`);
    for (const [x, y] of road.points) {
      assert.ok(
        x >= 0 && y >= 0 && x <= WORLD.cols && y <= WORLD.rows,
        `${road.id}: waypoint ${x},${y} leaves the world`,
      );
    }

    const absolute = path.join(ROOT, road.evidence.file);
    assert.ok(existsSync(absolute), `${road.id}: evidence file ${road.evidence.file} is missing`);
    const actual = lineAt(road.evidence.file, road.evidence.line);
    assert.equal(
      actual.trim(),
      road.evidence.snippet.trim(),
      `${road.id}: evidence no longer matches ${road.evidence.file}:${road.evidence.line}`,
    );
    assert.ok(actual.includes(road.evidence.symbol), `${road.id}: evidence does not name ${road.evidence.symbol}`);
    assert.match(road.reads, /\w/);
    assert.match(road.caveat, /\w/);
  }
});

test('Agora is an off-shore hub with one road it can justify', () => {
  assert.equal(WORLD.hub.id, 'agora');
  assert.ok(
    polygonContains(WORLD.island.shape, WORLD.hub.anchor.x, WORLD.hub.anchor.y),
    'the hub tower must stand on its own island',
  );
  for (const [x, y] of WORLD.island.shape) {
    assert.ok(x >= 0 && y >= 0 && x <= WORLD.cols && y <= WORLD.rows, 'the island leaves the world');
  }
  for (const file of WORLD.hub.files) {
    assert.ok(existsSync(path.join(ROOT, file)), `hub reference is missing: ${file}`);
  }

  const hubRoads = WORLD.roads.filter((road) => road.from === 'agora' || road.to === 'agora');
  assert.equal(hubRoads.length, 1, 'the hub claims exactly one road into the mainland');
  assert.equal(hubRoads[0].to, 'tactical-combat', 'the hub reaches only the region with mapped rooms');
  assert.equal(hubRoads[0].evidence.symbol, 'locateWork');
});

test('the world map labels region-only domains instead of inventing coverage', () => {
  for (const region of WORLD.regions) {
    assert.ok(region.files.length >= 3, `${region.id} needs real source references`);
    assert.ok(region.docs.length >= 1, `${region.id} needs an architecture doc`);
    assert.ok(region.owns.length >= 2, `${region.id} must say what it owns`);
    assert.match(region.note, /\w/);
    assert.ok(region.files.every((file) => file.startsWith('src/')), `${region.id}: source refs belong under src/`);
    assert.ok(
      region.docs.every((file) => file.startsWith('docs/architecture/domains/')),
      `${region.id}: docs belong to the domain docs`,
    );
    if (!region.interior) assert.equal(region.interior, null, `${region.id} must not claim an interior`);
  }
});

test('every authored route ends in its own room, and Turn Order is one of them', () => {
  assert.ok(
    Object.prototype.hasOwnProperty.call(SUPPORTED_ROUTES, 'turn-order'),
    'the second route must be authored, not inferred',
  );
  for (const [roomId, route] of Object.entries(SUPPORTED_ROUTES)) {
    const room = rooms().find((candidate) => candidate.room.id === roomId);
    assert.ok(room, `${roomId} must be a real room`);
    assert.equal(room.plate.id, 'tactical', `${roomId} is reached from the receiving pad`);
    const [x, y] = route.tacticalPath[route.tacticalPath.length - 1];
    const rect = room.room.rect;
    assert.ok(
      Math.floor(x) >= rect.x &&
        Math.floor(y) >= rect.y &&
        Math.floor(x) < rect.x + rect.w &&
        Math.floor(y) < rect.y + rect.h,
      `${roomId}: the route must finish inside its own room`,
    );
    assert.match(route.label, /receiving pad/);
  }
});

test('the fixture can drive every authored route, so a second claim animates too', () => {
  const at = 3_000_000;
  const snap = fixtureSnapshot(at, { claim: 'turn-order', claimed: true, checkpointed: true });
  const board = deriveBoard(snap, { now: at });
  assert.equal(board.work.length, 1);
  assert.equal(board.work[0].roomId, 'turn-order', 'the second fixture claim lands in Turn Order');
  assert.equal(board.work[0].state, 'in-progress');

  const plan = courierRunFor(board.work[0], SUPPORTED_ROUTES);
  assert.equal(plan.animate, true, 'Turn Order has an authored route');
  assert.equal(plan.route.tacticalPath[plan.route.tacticalPath.length - 1][0], 6);

  const event = fixtureClaimEvent(at, { claim: 'turn-order', seq: 9 });
  assert.equal(event.taskId, 'fixture-claim-0002');
  assert.ok(claimTransitionFor(event, { connectedAt: at - 100, now: at }));
});

// ---------------------------------------------------------------------------
// Milestone 5: two more zones, and an honest boundary
// ---------------------------------------------------------------------------

test('every mapped interior plate belongs to exactly one province', () => {
  for (const region of WORLD.regions) {
    if (!region.interior) continue;
    const plate = plateOf(region.interior);
    assert.ok(plate, `${region.id}: interior plate ${region.interior} is missing`);
    assert.equal(plate.region, region.id, `${region.id}: its plate must declare the same region`);
    assert.ok(plate.pad || !plate.pad, 'sanity');
  }
  for (const plate of PLATES) {
    assert.ok(
      WORLD.regions.some((region) => region.id === plate.region),
      `${plate.id}: unknown region ${plate.region}`,
    );
  }
  const mapped = PLATES.filter((plate) => plate.region === 'tactical-combat').map((plate) => plate.id);
  assert.deepEqual(mapped, ['tactical', 'hub'], 'the courier trip is the two plates it walks');
  assert.ok(plateOf('time'), 'the Time & World Events interior must be a real plate');
});

test('the two new zones are built from real entry points, not placeholders', () => {
  for (const [regionId, plateId] of [
    ['world-exploration', 'world'],
    ['character-creation', 'creator'],
  ]) {
    const region = worldRegion(regionId);
    const plate = plateOf(plateId);
    assert.equal(region.interior, plateId, `${regionId} must open ${plateId}`);
    assert.ok(plate.buildings.length >= 3, `${plateId}: needs at least three buildings`);
    const entries = rooms().filter(({ plate: owner }) => owner.id === plateId);
    assert.ok(entries.length >= 6, `${plateId}: needs rooms grounded in real entry points`);
    assert.ok(
      entries.every(({ room }) => room.note && room.note.length > 24),
      `${plateId}: every room needs a plain-language note, not just a label`,
    );
    assert.ok(
      entries.some(({ room }) => room.id === (plateId === 'world' ? 'map-pane' : 'assembly')),
      `${plateId}: the player-facing entry point must be a room`,
    );
  }
});

test('interior paths are decoration and never claim a dependency', () => {
  for (const plate of PLATES) {
    for (const link of plate.links) {
      assert.equal(link.reads, undefined, `${plate.id}: an interior path must not read as a dependency`);
      assert.equal(link.evidence, undefined, `${plate.id}: an interior path must not carry evidence`);
    }
  }
  // Roads remain the only surface allowed to carry evidence, and each keeps one.
  for (const road of WORLD.roads) {
    assert.ok(road.evidence?.file && road.evidence?.snippet, `${road.id}: roads keep one recorded import`);
  }
});

test('road chips keep clear of province labels and each other', () => {
  const anchors = [...WORLD.regions.map((region) => region.anchor), WORLD.hub.anchor];
  const chips = WORLD.roads.map((road) => road.chip);
  WORLD.roads.forEach((road, index) => {
    assert.ok(road.chip, `${road.id}: needs an authored chip anchor so it cannot drift under a label`);
    const { x, y } = road.chip;
    assert.ok(
      x >= 0 && y >= 0 && x <= WORLD.cols && y <= WORLD.rows,
      `${road.id}: chip ${x},${y} leaves the world`,
    );
    for (const anchor of anchors) {
      assert.ok(
        Math.hypot(anchor.x - x, anchor.y - y) >= 3.4,
        `${road.id}: chip ${x},${y} sits under a province label at ${anchor.x},${anchor.y}`,
      );
    }
    for (let other = index + 1; other < chips.length; other += 1) {
      assert.ok(
        Math.hypot(chips[other].x - x, chips[other].y - y) >= 3,
        `${road.id} and ${WORLD.roads[other].id} chips overlap`,
      );
    }
  });
});

test('the map names the domains it leaves out, each with a real doc', () => {
  assert.ok(WORLD.unmapped.length >= 3, 'the map must admit a boundary instead of implying completeness');
  const ids = WORLD.unmapped.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length, 'unmapped ids collide');
  for (const entry of WORLD.unmapped) {
    assert.ok(
      !WORLD.regions.some((region) => region.id === entry.id),
      `${entry.id}: an unmapped entry cannot also be a province`,
    );
    assert.ok(entry.why.length > 40, `${entry.id}: needs a reason of its own, not a label`);
    assert.ok(entry.docs.length >= 1, `${entry.id}: needs an architecture doc`);
    for (const file of entry.docs) {
      assert.match(file, /^docs\/architecture\/domains\//, `${entry.id}: docs live in the domain docs`);
      assert.ok(existsSync(path.join(ROOT, file)), `${entry.id}: ${file} is missing`);
    }
  }
  assert.ok(
    WORLD.unmapped.every((entry) => !['world-exploration', 'character-creation', 'tactical-combat'].includes(entry.id)),
    'a mapped region cannot be listed as unmapped',
  );
});

// ---------------------------------------------------------------------------
// Milestone 6: the hourglass island
// ---------------------------------------------------------------------------

test('the ninth region is an island, not land carved out of a province', () => {
  const time = worldRegion('time-events');
  assert.ok(time, 'time-events must be a region');
  assert.equal(time.island, true, 'it is declared as an island');
  assert.ok(Array.isArray(time.land) && time.land.length >= 3, 'it needs its own land polygon');
  assert.deepEqual(time.land, time.shape, 'its territory is the island it draws');
  assert.ok(
    polygonContains(time.land, time.anchor.x, time.anchor.y),
    'the label anchor must stand on the island',
  );
  for (const [x, y] of time.land) {
    assert.ok(x >= 0 && y >= 0 && x <= WORLD.cols && y <= WORLD.rows, 'the island leaves the world');
    assert.ok(
      !polygonContains(WORLD.coast, x, y),
      `island point ${x},${y} sits on the mainland; it must be a separate island`,
    );
  }
  // The two islands are separate pieces of land, not one archipelago.
  const bounds = (poly) => ({
    minX: Math.min(...poly.map(([x]) => x)),
    maxX: Math.max(...poly.map(([x]) => x)),
    minY: Math.min(...poly.map(([, y]) => y)),
    maxY: Math.max(...poly.map(([, y]) => y)),
  });
  const a = bounds(time.land);
  const b = bounds(WORLD.island.shape);
  assert.ok(a.minY > b.maxY || a.maxX < b.minX || a.minX > b.maxX, 'the islands overlap');
  assert.equal(time.interior, 'time', 'the island opens its own compact interior');
});

test('every Time room names a symbol its first reference actually exports', () => {
  const timeRooms = rooms().filter(({ plate }) => plate.id === 'time');
  assert.ok(timeRooms.length >= 4, 'the compact interior still needs its real entry points');
  assert.ok(
    timeRooms.every(({ room }) => typeof room.symbol === 'string' && room.symbol.length > 2),
    'a Time room without a named symbol is a folder label, not an entry point',
  );
  for (const { room } of timeRooms) {
    const primary = room.files[0];
    const text = readFileSync(path.join(ROOT, primary), 'utf8');
    assert.ok(
      text.includes(room.symbol),
      `${room.id}: ${room.symbol} is not in ${primary}`,
    );
    if (room.calledBy) {
      assert.ok(existsSync(path.join(ROOT, room.calledBy)), `${room.id}: calledBy is missing`);
    }
  }
});

test('the day-boundary call site is the reducer, not an unused integration', () => {
  const reducer = readFileSync(path.join(ROOT, 'src/state/reducers/worldReducer.ts'), 'utf8');
  assert.match(reducer, /import \{ processWorldEvents \} from/, 'the reducer imports the dispatcher');
  assert.match(reducer, /processWorldEvents\(nextState, daysPassed\)/, 'and calls it on a new day');
  const events = readFileSync(path.join(ROOT, 'src/systems/world/WorldEventManager.ts'), 'utf8');
  assert.match(events, /export const processWorldEvents/, 'the dispatcher is exported, not inferred');
});

test('each road declares how its evidence was recorded', () => {
  for (const road of WORLD.roads) {
    assert.ok(['import', 'routing'].includes(road.kind), `${road.id}: unknown evidence kind`);
  }
  const r5 = WORLD.roads.find((road) => road.id === 'R5');
  assert.equal(r5.kind, 'routing', 'R5 cites locateWork routing, not an import');
  const r6 = WORLD.roads.find((road) => road.id === 'R6');
  assert.ok(r6, 'R6 must connect the island to the map pane that reads it');
  assert.equal(r6.kind, 'import');
  assert.equal(r6.evidence.file, 'src/components/MapPane.tsx');
  assert.equal(r6.evidence.line, 92);
  assert.equal(r6.evidence.symbol, 'getSeasonalTravelCostMultiplier');
  // Direction is consumer -> provider, like R1-R4: World Exploration's map pane
  // imports the season contract, so the road points from the mainland to the
  // island it reads.
  assert.equal(r6.from, 'world-exploration');
  assert.equal(r6.to, 'time-events');
  const crossesNode = r6.points.some(([x, y]) => r5.points.some(([rx, ry]) => rx === x && ry === y));
  assert.equal(crossesNode, false, 'R6 must not share a vertex with R5; a shared node reads as a junction');
});

test('an isolated fixture claim can place and focus the Time zone', () => {
  const at = 3_000_000;
  assert.ok(FIXTURE_CLAIMS['game-clock'], 'the placed fixture claim must exist');
  assert.ok(
    Object.values(FIXTURE_CLAIMS).every((spec) => spec.taskId.startsWith('fixture-')),
    'every fixture claim uses a fixture task id',
  );
  const snap = fixtureSnapshot(at, { claim: 'game-clock', claimed: true, checkpointed: true });
  const board = deriveBoard(snap, { now: at });
  assert.equal(board.work.length, 1);
  const row = board.work[0];
  assert.equal(row.taskId, 'fixture-claim-0003');
  assert.equal(row.placed, true);
  assert.equal(row.plateId, 'time');
  assert.equal(row.roomId, 'game-clock');
  assert.equal(row.state, 'in-progress');

  // No authored courier route exists for the island, so this claim is a marker.
  assert.equal(courierRunFor(row, SUPPORTED_ROUTES).animate, false);
  assert.equal(fixtureClaimEvent(at, { claim: 'game-clock' }).taskId, 'fixture-claim-0003');
  assert.equal(fixtureCheckpointEvent(at, { claim: 'game-clock' }).taskId, 'fixture-claim-0003');
  assert.equal(fixtureClaimEvent(at, { claim: 'step-planner' }).taskId, FIXTURE_TASK_ID);
});
