/**
 * @file Browser renderer for the LIVE AGORA COLONY greybox.
 *
 * WHAT IT DOES
 * Draws two top-down cutaway plates from ./colony-data.mjs on canvas: the
 * Tactical Combat map and the Agora transit hub. Rooms are real DOM buttons laid
 * over their tiles, so click-to-inspect works with a mouse AND a keyboard, and a
 * label never depends on canvas text rendering to stay readable.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * - No fetch. Milestone 1 is a static fixture; the page says so in the header,
 *   the Work panel and the legend rather than implying a live feed.
 * - No writes. Nothing here can post, claim, lock or touch the real board.
 * - No pawns standing in for agents. A demo handoff is drawn as a labelled
 *   parcel token, because a pawn-shaped thing on a map reads as presence.
 *
 * WHY A STATIC LAYER PLUS A SMALL ANIMATED LAYER
 * The tiles, walls and rooms never change, so they are drawn once per plate into
 * an offscreen canvas and blitted each frame. Only the pad pulse, torch flicker
 * and token bob are redrawn, which keeps the scene calm and cheap.
 */
import {
  COLONY_MODE,
  COLONY_PROVENANCE,
  COLONY_STATE_BY_ID,
  COLONY_STATES,
  PLATES,
  REPLAY,
  TILE,
} from './colony-data.mjs';
import { SUPPORTED_ROUTES, WORLD } from './colony-data.mjs';
import { FIXTURE_CLAIMS, FIXTURE_FEED, fixtureClaimEvent, fixtureSnapshot } from './colony-fixture.mjs';
import {
  AGORA_DAEMON_ORIGIN,
  claimTransitionFor,
  courierRunFor,
  deriveBoard,
  fetchSnapshot,
  formatAge,
  hostModeFor,
  probeDaemon,
} from './colony-live.mjs';

const T = TILE;

// The isolated fixture feed is opt-in and labelled. It is a test double, never
// the board: without the query parameter this page only reads Agora.
const pageParams = new URLSearchParams(window.location.search);
const fixtureMode = pageParams.get('feed') === 'fixture';
// Which fixture claim to deliver: one per authored route, plus one placed claim
// in a non-courier zone, so "Show on map" can be exercised without ever writing
// to the real board. An unknown claim falls back to the original route.
const requestedClaim = pageParams.get('claim') || '';
const fixtureClaim = Object.prototype.hasOwnProperty.call(FIXTURE_CLAIMS, requestedClaim)
  ? requestedClaim
  : 'step-planner';
// Which host is drawing this page, and therefore where its feed lives. A page
// opened from a static host can never read the daemon's feed (it sends no CORS
// header), but it CAN load while the daemon is down - which is its whole point.
const host = hostModeFor(window.location, pageParams);

/** Deterministic value noise: the same tile looks the same on every reload. */
function hash(x, y, seed = 0) {
  let h = (x | 0) * 374761393 + (y | 0) * 668265263 + (seed | 0) * 144665;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

const stateOf = (id) => COLONY_STATE_BY_ID[id] || COLONY_STATE_BY_ID.stable;

// ---------------------------------------------------------------------------
// Pixel helpers
// ---------------------------------------------------------------------------

function fill(ctx, x, y, w, h, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
}

/** A flat tile with a 1px darker seam: enough to read as ground without noise. */
function groundTile(ctx, x, y, plate) {
  const n = hash(x, y, 3);
  const base = n > 0.82 ? plate.ground.patch : plate.ground.base;
  fill(ctx, x * T, y * T, T, T, base);
  if (n > 0.93) fill(ctx, x * T + 5, y * T + 12, 3, 2, plate.ground.fleck);
  if (n < 0.06) fill(ctx, x * T + 12, y * T + 4, 4, 2, '#2c352d');
}

function cobble(ctx, x, y, seed) {
  const n = hash(x, y, seed);
  // Walkable ground sits several steps above the surrounding soil. At normal
  // zoom the eye should be able to follow one pawn down the path without
  // hunting for it, so the stones are lighter and carry a lit top edge.
  fill(ctx, x * T, y * T, T, T, n > 0.6 ? '#4d5952' : '#465149');
  fill(ctx, x * T, y * T, T, 1, '#39443d');
  fill(ctx, x * T, y * T, 1, T, '#39443d');
  if (n > 0.55) fill(ctx, x * T + 3, y * T + 5, 4, 3, '#5a675f');
  if (n > 0.86) fill(ctx, x * T + 11, y * T + 12, 5, 3, '#3f4a43');
  if (n < 0.18) fill(ctx, x * T + 13, y * T + 3, 2, 2, '#636f67');
}

// ---------------------------------------------------------------------------
// Floors
// ---------------------------------------------------------------------------

function roomFloor(ctx, room) {
  const { x, y, w, h } = room.rect;
  const px = x * T;
  const py = y * T;
  const pw = w * T;
  const ph = h * T;

  if (room.floor === 'wood') {
    fill(ctx, px, py, pw, ph, '#3a3024');
    for (let row = 0; row < h * T; row += 6) {
      fill(ctx, px, py + row, pw, 1, '#463a2b');
    }
    for (let i = 0; i < w * h; i += 2) {
      const sx = px + ((i * 37) % (pw - 8));
      const sy = py + ((i * 53) % (ph - 3));
      fill(ctx, sx, sy, 6, 1, '#332a20');
    }
  } else if (room.floor === 'stone') {
    fill(ctx, px, py, pw, ph, '#303a40');
    for (let gx = 0; gx < w * T; gx += 10) fill(ctx, px + gx, py, 1, ph, '#293237');
    for (let gy = 0; gy < h * T; gy += 10) fill(ctx, px, py + gy, pw, 1, '#293237');
    for (let i = 0; i < w * h; i += 3) {
      const sx = px + ((i * 29) % (pw - 3));
      const sy = py + ((i * 41) % (ph - 3));
      fill(ctx, sx, sy, 3, 2, '#384349');
    }
  } else if (room.floor === 'metal') {
    fill(ctx, px, py, pw, ph, '#333d45');
    for (let gy = 0; gy < h * T; gy += 8) fill(ctx, px, py + gy, pw, 1, '#2b343b');
    for (let gx = 0; gx < w * T; gx += 12) fill(ctx, px + gx, py, 1, ph, '#2b343b');
  } else {
    fill(ctx, px, py, pw, ph, '#3a3a30');
    for (let i = 0; i < (w * h) / 2; i += 1) {
      const sx = px + ((i * 31) % (pw - 4));
      const sy = py + ((i * 47) % (ph - 3));
      fill(ctx, sx, sy, 3, 2, '#424234');
    }
  }

  // Inner shadow: a room should look sunk into the building, not painted on.
  fill(ctx, px, py, pw, 2, 'rgba(0,0,0,0.28)');
  fill(ctx, px, py, 2, ph, 'rgba(0,0,0,0.2)');
  fill(ctx, px, py + ph - 2, pw, 2, 'rgba(255,255,255,0.03)');
}

// ---------------------------------------------------------------------------
// Furniture. Every prop is a handful of rects: original placeholder art.
// ---------------------------------------------------------------------------

function drawDesk(ctx, x, y, accent) {
  fill(ctx, x, y, 30, 18, '#4a3b2a');
  fill(ctx, x, y, 30, 3, '#5b4935');
  fill(ctx, x + 4, y + 6, 12, 8, '#d9cdb0');
  fill(ctx, x + 6, y + 8, 8, 1, '#7d7360');
  fill(ctx, x + 6, y + 11, 6, 1, '#7d7360');
  fill(ctx, x + 21, y + 5, 5, 9, accent);
}

function drawMapTable(ctx, x, y, accent) {
  fill(ctx, x, y + 4, 40, 24, '#43362a');
  fill(ctx, x, y + 4, 40, 2, '#5a4836');
  fill(ctx, x + 5, y + 9, 30, 14, '#5d6b5a');
  fill(ctx, x + 8, y + 12, 12, 1, '#8ea089');
  fill(ctx, x + 20, y + 16, 10, 1, '#8ea089');
  fill(ctx, x + 28, y + 9, 4, 4, accent);
}

function drawBell(ctx, x, y, accent) {
  fill(ctx, x + 8, y, 4, 20, '#4d4235');
  fill(ctx, x + 2, y + 20, 16, 4, '#4d4235');
  fill(ctx, x + 4, y + 6, 12, 12, '#b99a4e');
  fill(ctx, x + 6, y + 8, 8, 6, '#d8bb66');
  fill(ctx, x + 9, y + 18, 3, 3, accent);
}

function drawAnvil(ctx, x, y) {
  fill(ctx, x + 4, y + 14, 26, 8, '#3d454a');
  fill(ctx, x + 8, y + 6, 18, 8, '#525c62');
  fill(ctx, x + 2, y + 6, 6, 6, '#525c62');
  fill(ctx, x + 12, y + 22, 10, 4, '#2f3538');
}

function drawShelf(ctx, x, y, accent) {
  fill(ctx, x, y, 30, 30, '#403326');
  for (let row = 0; row < 3; row += 1) {
    fill(ctx, x + 2, y + 6 + row * 9, 26, 2, '#57452f');
    fill(ctx, x + 4, y + 2 + row * 9, 4, 5, row === 1 ? accent : '#6d5a44');
    fill(ctx, x + 10, y + 2 + row * 9, 5, 5, '#6d5a44');
    fill(ctx, x + 17, y + 2 + row * 9, 3, 5, '#6d5a44');
  }
}

function drawDummy(ctx, x, y, accent) {
  fill(ctx, x + 14, y + 22, 4, 12, '#4e4335');
  fill(ctx, x + 6, y + 8, 20, 12, '#6d5a44');
  fill(ctx, x + 10, y + 2, 12, 8, '#8a7357');
  fill(ctx, x + 6, y + 11, 20, 2, accent);
  fill(ctx, x + 2, y + 14, 30, 3, '#4e4335');
}

function drawGate(ctx, x, y, accent) {
  fill(ctx, x + 2, y + 4, 6, 24, '#3c464b');
  fill(ctx, x + 28, y + 4, 6, 24, '#3c464b');
  fill(ctx, x + 8, y + 4, 20, 4, '#4b565c');
  fill(ctx, x + 12, y + 16, 12, 2, accent);
  fill(ctx, x + 16, y + 20, 4, 8, accent);
}

function drawVault(ctx, x, y, accent) {
  fill(ctx, x, y, 38, 30, '#37424a');
  fill(ctx, x + 3, y + 3, 32, 24, '#2b343b');
  fill(ctx, x + 14, y + 12, 10, 6, '#5d7079');
  fill(ctx, x + 17, y + 13, 4, 4, accent);
}

function drawBench(ctx, x, y) {
  fill(ctx, x, y, 34, 10, '#4a3b2a');
  fill(ctx, x, y, 34, 2, '#5d4a34');
  fill(ctx, x + 3, y + 10, 3, 8, '#3a2f22');
  fill(ctx, x + 28, y + 10, 3, 8, '#3a2f22');
}

/** Room furniture is anchored inside the room so it never spills into a lane. */
function drawRoomProp(ctx, room, accent) {
  const { x, y, w, h } = room.rect;
  const cx = (x + w / 2) * T;
  const cy = (y + h / 2) * T;
  switch (room.prop) {
    case 'desk':
      return drawDesk(ctx, cx - 15, cy - 9, accent);
    case 'map-table':
      return drawMapTable(ctx, cx - 20, cy - 14, accent);
    case 'bell':
      return drawBell(ctx, cx - 10, cy - 18, accent);
    case 'anvil':
      return drawAnvil(ctx, cx - 17, cy - 12);
    case 'shelf':
      return drawShelf(ctx, cx - 15, cy - 15, accent);
    case 'dummy':
      return drawDummy(ctx, cx - 17, cy - 18, accent);
    case 'crates':
      return drawCrates(ctx, cx - 18, cy - 12);
    case 'gate':
      return drawGate(ctx, cx - 18, cy - 14, accent);
    case 'vault':
      return drawVault(ctx, cx - 19, cy - 15, accent);
    case 'bench':
      return drawBench(ctx, cx - 17, cy - 8);
    default:
      return undefined;
  }
}

function drawCrates(ctx, x, y) {
  fill(ctx, x, y, 16, 16, '#4d3d2a');
  fill(ctx, x, y, 16, 2, '#61503a');
  fill(ctx, x + 4, y + 4, 8, 8, '#3d3021');
  fill(ctx, x + 18, y + 6, 14, 14, '#4d3d2a');
  fill(ctx, x + 18, y + 6, 14, 2, '#61503a');
  fill(ctx, x + 21, y + 10, 8, 7, '#3d3021');
}

// ---------------------------------------------------------------------------
// Walls
// ---------------------------------------------------------------------------

function wallTile(ctx, x, y, rect, accent) {
  const px = x * T;
  const py = y * T;
  fill(ctx, px, py, T, T, '#2b3338');
  const north = y === rect.y;
  const south = y === rect.y + rect.h - 1;
  if (north) {
    // The cutaway read: a lit top face on the far wall, a dark near wall below.
    fill(ctx, px, py, T, Math.round(T * 0.55), '#4c5860');
    fill(ctx, px, py, T, 2, '#606e77');
    fill(ctx, px, py + Math.round(T * 0.55), T, 2, '#232a2e');
  }
  if (south) fill(ctx, px, py + T - 3, T, 3, '#21282c');
  if (x === rect.x || x === rect.x + rect.w - 1) fill(ctx, px, py, 2, T, 'rgba(0,0,0,0.18)');
  if (hash(x, y, 11) > 0.84) fill(ctx, px + 3, py + 9, 8, 2, '#354047');
  if (north && hash(x, y, 12) > 0.6) fill(ctx, px + 6, py + 2, 4, 3, accent);
}

function doorThreshold(ctx, x, y) {
  fill(ctx, x * T, y * T, T, T, '#8a7550');
  fill(ctx, x * T + 2, y * T + 3, T - 4, T - 6, '#6f5d3f');
}

/**
 * Room partitions read as painted walls with doorways. A room may declare
 * `gaps` (a side plus a tile span along it); the line is drawn in segments so a
 * declared walkable crossing never steps through a painted wall. colony.test.mjs
 * checks that every room the replay enters has a matching gap.
 */
function drawPartitions(ctx, room) {
  const { x, y, w, h } = room.rect;
  const left = x * T;
  const top = y * T;
  const right = (x + w) * T;
  const bottom = (y + h) * T;
  const gaps = room.gaps || [];

  const segments = (side, from, to) => {
    const length = to - from;
    const out = [];
    let cursor = 0;
    for (const gap of gaps.filter((candidate) => candidate.side === side).sort((a, b) => a.from - b.from)) {
      const start = Math.max(0, Math.min(length, gap.from * T));
      const end = Math.max(0, Math.min(length, gap.to * T));
      if (start > cursor) out.push([cursor, start]);
      cursor = Math.max(cursor, end);
    }
    if (cursor < length) out.push([cursor, length]);
    return out;
  };

  const stroke = (color, width, inset) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const [a, b] of segments('north', left, right)) {
      ctx.moveTo(left + a, top + inset);
      ctx.lineTo(left + b, top + inset);
    }
    for (const [a, b] of segments('south', left, right)) {
      ctx.moveTo(left + a, bottom - inset);
      ctx.lineTo(left + b, bottom - inset);
    }
    for (const [a, b] of segments('west', top, bottom)) {
      ctx.moveTo(left + inset, top + a);
      ctx.lineTo(left + inset, top + b);
    }
    for (const [a, b] of segments('east', top, bottom)) {
      ctx.moveTo(right - inset, top + a);
      ctx.lineTo(right - inset, top + b);
    }
    ctx.stroke();
  };

  stroke('#1a2122', 3, 1.5);
  stroke('rgba(255,255,255,0.06)', 1, 2.5);
}

// ---------------------------------------------------------------------------
// Pad, tokens, exit
// ---------------------------------------------------------------------------

/**
 * The pad has to be unmistakable at a glance: a dark inset slab, three rings, a
 * four-point sigil and corner studs. Both plates use the same glyph, so the pair
 * reads as a teleport link rather than decoration.
 */
function drawPad(ctx, plate, time) {
  const pad = plate.pad;
  if (!pad) return;
  const px = pad.x * T;
  const py = pad.y * T;
  const pw = pad.w * T;
  const ph = pad.h * T;
  const cx = px + pw / 2;
  const cy = py + ph / 2;
  const pulse = 0.5 + 0.5 * Math.sin(time / 620);

  fill(ctx, px - 3, py - 3, pw + 6, ph + 6, '#20292b');
  fill(ctx, px, py, pw, ph, '#0e1a1c');

  const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, pw * 0.95);
  glow.addColorStop(0, `rgba(79, 209, 197, ${0.2 + 0.12 * pulse})`);
  glow.addColorStop(1, 'rgba(79, 209, 197, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(px - 14, py - 14, pw + 28, ph + 28);

  ctx.strokeStyle = `rgba(79, 209, 197, ${0.5 + 0.18 * pulse})`;
  ctx.lineWidth = 1;
  for (let ring = 0; ring < 3; ring += 1) {
    const inset = 4 + ring * 5;
    ctx.strokeRect(Math.round(px + inset) + 0.5, Math.round(py + inset) + 0.5, pw - inset * 2, ph - inset * 2);
  }

  for (const [sx, sy] of [
    [px + 3, py + 3],
    [px + pw - 6, py + 3],
    [px + 3, py + ph - 6],
    [px + pw - 6, py + ph - 6],
  ]) {
    fill(ctx, sx, sy, 3, 3, '#7ff5e8');
  }

  // Four-point sigil, drawn as two diamonds so it never looks like a letter.
  fill(ctx, cx - 2, cy - 10, 4, 20, `rgba(127, 245, 232, ${0.5 + 0.35 * pulse})`);
  fill(ctx, cx - 10, cy - 2, 20, 4, `rgba(127, 245, 232, ${0.5 + 0.35 * pulse})`);
  fill(ctx, cx - 4, cy - 4, 8, 8, '#0e1a1c');
  fill(ctx, cx - 2, cy - 2, 4, 4, '#a7fff5');
}

/**
 * A live work marker: a small pennant planted at a FIXED anchor in a room.
 *
 * It is deliberately not a pawn: a marker answers "which room holds this
 * claim", not "where is this agent walking". The anchor comes from the room
 * rect alone, so a snapshot-only board renders the same position as a streamed
 * one and nothing ever drifts. An unrouted claim (no recorded file names a
 * room) gets a dashed pennant because it is held at the hub, not placed.
 */
function drawWorkMarker(ctx, marker, time, alpha = 1, flash = false) {
  const color = stateOf(marker.state).color;
  const px = Math.round(marker.x * T);
  const py = Math.round(marker.y * T);
  const pulse = 0.5 + 0.5 * Math.sin(time / 700 + px);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(px + 1, py + 1, 5, 2, 0, 0, Math.PI * 2);
  ctx.fill();

  fill(ctx, px, py - 22, 2, 23, '#1b2426');
  fill(ctx, px, py - 22, 2, 2, '#5b6a6e');

  if (marker.unrouted) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([2, 2]);
    ctx.strokeRect(px + 1.5, py - 21.5, 15, 10);
    ctx.setLineDash([]);
    fill(ctx, px + 6, py - 18, 6, 3, color);
  } else {
    ctx.beginPath();
    ctx.moveTo(px + 3, py - 22);
    ctx.lineTo(px + 19, py - 16.5);
    ctx.lineTo(px + 3, py - 11);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = 'rgba(8,12,12,0.9)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  ctx.strokeStyle = `rgba(255,255,255,${0.08 + 0.16 * pulse})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(px + 1, py + 1, 5 + pulse * 1.5, 0, Math.PI * 2);
  ctx.stroke();

  // A just-observed claim gets a bright ring: the static fallback for reduced
  // motion, and a second read of the courier's arrival for everyone else.
  if (flash) {
    ctx.strokeStyle = `rgba(255, 236, 176, ${0.3 + 0.4 * pulse})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(px + 1, py + 1, 11 + pulse * 3, 0, Math.PI * 2);
    ctx.stroke();
  }

  ctx.restore();
}

/** A waiting handoff is a parcel, not a pawn: presence must not be implied. */
function drawParcel(ctx, tx, ty, bob = 0) {
  const px = Math.round(tx * T) - 6;
  const py = Math.round(ty * T) - 6 + bob;
  const s = 12;

  ctx.strokeStyle = 'rgba(154, 167, 180, 0.7)';
  ctx.setLineDash([2, 2]);
  ctx.strokeRect(px - 3.5, py - 3.5, s + 7, s + 7);
  ctx.setLineDash([]);

  fill(ctx, px, py, s, s, '#6a5a42');
  fill(ctx, px, py, s, 2, '#887556');
  fill(ctx, px, py + 5, s, 2, '#4fd1c5');
  fill(ctx, px + 9, py - 2, 4, 4, '#cfd9dc');
}

function drawToken(ctx, token, time, large) {
  const bob = large ? Math.sin(time / 520 + token.x) * 1.2 : 0;
  drawParcel(ctx, token.x + 0.5, token.y + 0.5, bob);
}

/**
 * The replay courier: a neutral-cloak figure, deliberately NOT an agent.
 *
 * Legibility is the whole job here. A dark outline holds the silhouette against
 * lit stone, a cream hood/face gives the eye a focal point, and the dashed ring
 * repeats the legend's demo/replay language so the figure is never read as live
 * presence. Drawn last, above floors, props and the pad glow.
 */
function drawCourier(ctx, tx, ty, alpha, time) {
  if (alpha <= 0.01) return;
  const bob = Math.round(Math.sin(time / 110) * 1);
  const px = Math.round(tx * T) - 7;
  const py = Math.round(ty * T) - 9 + bob;

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.beginPath();
  ctx.ellipse(px + 7, py + 20, 6, 2.5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(154, 167, 180, 0.85)';
  ctx.setLineDash([2, 2]);
  ctx.strokeRect(px + 0.5, py + 0.5, 13, 20);
  ctx.setLineDash([]);

  // A 1px pale rim around the silhouette: the courier has to be findable on a
  // dark floor at 1:1, but a glow would wash across the landing pad, so the
  // contrast sits on the figure itself and nowhere else.
  fill(ctx, px + 1, py + 5, 14, 15, 'rgba(234, 243, 239, 0.72)');
  fill(ctx, px + 3, py, 10, 9, 'rgba(234, 243, 239, 0.72)');

  fill(ctx, px + 2, py + 6, 12, 13, '#0e1415'); // outline
  fill(ctx, px + 3, py + 7, 10, 11, '#7f8c85'); // cloak
  fill(ctx, px + 3, py + 7, 4, 11, '#65726c'); // shaded side
  fill(ctx, px + 5, py + 6, 6, 2, '#bcc8c0'); // lit shoulder
  fill(ctx, px + 4, py + 1, 8, 7, '#0e1415'); // hood outline
  fill(ctx, px + 5, py + 2, 6, 5, '#98a59d');
  fill(ctx, px + 6, py + 3, 4, 3, '#ecdcbc'); // face
  fill(ctx, px + 3, py + 12, 10, 2, '#414a45'); // belt
  fill(ctx, px + 4, py + 18, 8, 1, '#5b665f'); // hem
  fill(ctx, px + 10, py + 8, 2, 7, '#4c4032'); // satchel strap
  fill(ctx, px + 11, py + 14, 4, 3, '#4c4032');

  ctx.restore();
}

function drawExit(ctx, plate) {
  const exit = plate.exit;
  if (!exit) return;
  const px = exit.x * T;
  const py = exit.y * T;
  fill(ctx, px, py - 10, 6, 40, '#3a464b');
  fill(ctx, px - 2, py - 14, 10, 6, '#4b575d');
  fill(ctx, px + 1, py + 2, 3, 16, '#4fd1c5');
}

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

function drawProp(ctx, prop) {
  const px = prop.x * T;
  const py = prop.y * T;
  switch (prop.kind) {
    case 'crate':
      return drawCrates(ctx, px + 2, py + 2);
    case 'barrel':
      fill(ctx, px + 4, py + 3, 12, 15, '#4a3a28');
      fill(ctx, px + 4, py + 6, 12, 2, '#31261a');
      fill(ctx, px + 4, py + 12, 12, 2, '#31261a');
      return undefined;
    case 'well':
      fill(ctx, px + 1, py + 1, 18, 18, '#3a4247');
      fill(ctx, px + 4, py + 4, 12, 12, '#101a1d');
      fill(ctx, px + 6, py + 10, 8, 3, '#2f6f74');
      return undefined;
    case 'banner':
      fill(ctx, px + 8, py, 2, 30, '#3c3430');
      fill(ctx, px + 2, py + 3, 14, 16, prop.accent || '#9a8fd6');
      fill(ctx, px + 2, py + 19, 14, 3, '#2b2622');
      return undefined;
    case 'lamp':
      fill(ctx, px + 8, py + 6, 4, 16, '#3f3a30');
      fill(ctx, px + 4, py + 2, 12, 8, '#5b5240');
      fill(ctx, px + 6, py + 4, 8, 4, '#f2c479');
      return undefined;
    case 'rock':
      fill(ctx, px + 3, py + 8, 14, 8, '#333c36');
      fill(ctx, px + 6, py + 5, 8, 5, '#3d4740');
      return undefined;
    case 'grass':
      fill(ctx, px + 6, py + 6, 2, 8, '#3c4a33');
      fill(ctx, px + 10, py + 4, 2, 10, '#43513a');
      fill(ctx, px + 14, py + 7, 2, 7, '#38452f');
      return undefined;
    case 'ruin':
      fill(ctx, px + 1, py + 6, 18, 12, '#3a423d');
      fill(ctx, px + 1, py + 6, 18, 3, '#4b554f');
      fill(ctx, px + 5, py + 1, 6, 6, '#333b36');
      return undefined;
    case 'fence':
      fill(ctx, px + 1, py + 8, 38, 2, '#4a4234');
      fill(ctx, px + 2, py + 10, 3, 8, '#3d362a');
      fill(ctx, px + 17, py + 10, 3, 8, '#3d362a');
      fill(ctx, px + 34, py + 10, 3, 8, '#3d362a');
      return undefined;
    case 'rope':
      fill(ctx, px + 2, py + 4, 3, 14, '#4a4234');
      fill(ctx, px + 15, py + 4, 3, 14, '#4a4234');
      fill(ctx, px + 5, py + 6, 10, 1, 'rgba(207,217,220,0.55)');
      fill(ctx, px + 5, py + 14, 10, 1, 'rgba(207,217,220,0.4)');
      return undefined;
    case 'dummy':
      return drawDummy(ctx, px - 1, py - 2, prop.accent || '#8fbf6f');
    default:
      return undefined;
  }
}

/**
 * A shallow pond breaks up the south courtyard and reads as terrain rather than
 * a painted rectangle: dark water, a lit rim, depth band, and still ripples.
 */
function drawWater(ctx, pond) {
  const px = pond.x * T;
  const py = pond.y * T;
  const pw = pond.w * T;
  const ph = pond.h * T;
  fill(ctx, px - 1, py - 1, pw + 2, ph + 2, '#2a332c');
  fill(ctx, px, py, pw, ph, '#173a3f');
  fill(ctx, px, py, pw, 4, '#1d4a50');
  for (let i = 0; i < pond.w * pond.h; i += 1) {
    const sx = px + ((i * 37) % (pw - 10)) + 3;
    const sy = py + ((i * 23) % (ph - 6)) + 3;
    fill(ctx, sx, sy, 7, 1, 'rgba(121,205,196,0.35)');
  }
  fill(ctx, px + 4, py + 5, 10, 1, 'rgba(180,235,225,0.5)');
}

// ---------------------------------------------------------------------------
// Plates
// ---------------------------------------------------------------------------

function drawStatic(plate) {
  const canvas = document.createElement('canvas');
  canvas.width = plate.cols * T;
  canvas.height = plate.rows * T;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  const W = canvas.width;
  const H = canvas.height;

  // Ground, tile by tile, with a faint seam so the grid is legible but quiet.
  for (let y = 0; y < plate.rows; y += 1) {
    for (let x = 0; x < plate.cols; x += 1) groundTile(ctx, x, y, plate);
  }
  ctx.strokeStyle = 'rgba(0,0,0,0.07)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= plate.cols; x += 1) {
    ctx.beginPath();
    ctx.moveTo(x * T + 0.5, 0);
    ctx.lineTo(x * T + 0.5, H);
    ctx.stroke();
  }
  for (let y = 0; y <= plate.rows; y += 1) {
    ctx.beginPath();
    ctx.moveTo(0, y * T + 0.5);
    ctx.lineTo(W, y * T + 0.5);
    ctx.stroke();
  }

  if (plate.plaza) {
    const { x, y, w, h } = plate.plaza;
    for (let ty = y; ty < y + h; ty += 1) {
      for (let tx = x; tx < x + w; tx += 1) cobble(ctx, tx, ty, 21);
    }
  }

  for (const link of plate.links) {
    for (let i = 0; i < link.points.length - 1; i += 1) {
      const [ax, ay] = link.points[i];
      const [bx, by] = link.points[i + 1];
      const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
      for (let step = 0; step <= steps; step += 1) {
        const tx = ax + Math.sign(bx - ax) * step;
        const ty = ay + Math.sign(by - ay) * step;
        cobble(ctx, tx, ty, 31);
      }
    }
  }

  for (const pond of plate.water || []) drawWater(ctx, pond);

  for (const building of plate.buildings) {
    const { x, y, w, h } = building.rect;
    const doors = building.doors || (building.door ? [building.door] : []);

    // Drop shadow: the building sits on the ground instead of floating.
    fill(ctx, (x + 1) * T, (y + 2) * T, w * T, h * T, 'rgba(0,0,0,0.35)');

    for (const room of building.rooms) {
      roomFloor(ctx, room);
      drawRoomProp(ctx, room, building.accent);
    }

    // Partitions between rooms: thin, dark, and interrupted by declared
    // doorways, so the plan reads as rooms without becoming a grid of boxes.
    for (const room of building.rooms) drawPartitions(ctx, room);

    for (let ty = y; ty < y + h; ty += 1) {
      for (let tx = x; tx < x + w; tx += 1) {
        const onBorder = tx === x || tx === x + w - 1 || ty === y || ty === y + h - 1;
        if (!onBorder) continue;
        if (doors.some((door) => door.x === tx && door.y === ty)) continue;
        wallTile(ctx, tx, ty, building.rect, building.accent);
      }
    }
    for (const door of doors) doorThreshold(ctx, door.x, door.y);
  }

  for (const prop of plate.props) drawProp(ctx, prop);
  drawExit(ctx, plate);
  drawPad(ctx, plate, 0);

  return canvas;
}

/** Animated over the static plate: pad pulse, torch flicker, tokens, replay. */
function drawAnimated(ctx, plate, staticCanvas, time, frame) {
  ctx.clearRect(0, 0, staticCanvas.width, staticCanvas.height);
  ctx.drawImage(staticCanvas, 0, 0);

  const pad = plate.pad;
  if (pad) {
    const cx = pad.x * T + (pad.w * T) / 2;
    const cy = pad.y * T + (pad.h * T) / 2;
    const pulse = 0.5 + 0.5 * Math.sin(time / 620);
    const isHub = plate.id === 'hub';
    const charge = isHub ? frame.hubCharge : frame.tacticalCharge;
    const flare = isHub ? frame.hubFlare : frame.tacticalFlare;
    const ring = 8 + pulse * 3;
    ctx.strokeStyle = `rgba(127, 245, 232, ${0.14 + 0.16 * pulse + 0.45 * charge})`;
    ctx.lineWidth = 2 + charge * 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, ring + 6 + charge * 8, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = 0; i < 3; i += 1) {
      const rise = ((time / 26) + i * 22) % 44;
      const alpha = Math.max(0, 1 - rise / 44) * 0.7;
      fill(ctx, cx - 1 + ((i % 2) * 6 - 3), cy - rise * 0.6, 2, 2, `rgba(167,255,245,${alpha})`);
    }

    // A column of light is the legible part of the jump: it reads at 1:1 zoom
    // and it is drawn on BOTH plates, so the transit looks like one link.
    if (charge > 0.02) {
      const height = 78 * charge;
      const grad = ctx.createLinearGradient(cx, cy - height, cx, cy);
      grad.addColorStop(0, 'rgba(167,255,245,0)');
      grad.addColorStop(1, `rgba(167,255,245,${0.4 * charge})`);
      ctx.fillStyle = grad;
      ctx.fillRect(cx - 7, cy - height, 14, height);
      fill(ctx, cx - 2, cy - height, 4, height, `rgba(223, 255, 251, ${0.55 * charge})`);
    }
    if (flare > 0.02) {
      ctx.strokeStyle = `rgba(210, 255, 251, ${0.55 * flare})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 10 + flare * 30, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  for (const building of plate.buildings) {
    for (const [tx, ty] of building.torches || []) {
      const flicker = 0.55 + 0.25 * Math.sin(time / 180 + tx * 1.7 + ty);
      const px = tx * T + T / 2;
      const py = ty * T + T / 2;
      const glow = ctx.createRadialGradient(px, py, 1, px, py, 34);
      glow.addColorStop(0, `rgba(242, 166, 90, ${0.22 * flicker})`);
      glow.addColorStop(1, 'rgba(242, 166, 90, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(px - 34, py - 34, 68, 68);
      fill(ctx, px - 2, py - 6, 4, 5, `rgba(255, 206, 133, ${0.6 + 0.35 * flicker})`);
      fill(ctx, px - 1, py - 4, 2, 2, '#fff2d0');
    }
  }

  for (const token of plate.tokens || []) drawToken(ctx, token, time, true);

  if (plate.id === 'hub' && frame.hubParcel) {
    drawParcel(ctx, frame.hubParcel[0], frame.hubParcel[1], Math.sin(time / 520) * 1.2);
  }
  if (plate.id === 'hub' && frame.hubPawn) {
    drawCourier(ctx, frame.hubPawn[0], frame.hubPawn[1], frame.hubAlpha, time);
  }
  if (plate.id === 'tactical' && frame.tacticalPawn) {
    drawCourier(ctx, frame.tacticalPawn[0], frame.tacticalPawn[1], frame.tacticalAlpha, time);
  }

  // Live markers sit above the finished plate and never move between frames.
  // During a replay or a recorded trace they dim rather than disappear, so the
  // living board is still visibly there underneath the demonstration.
  const markerAlpha = replay.running || recorded.taskId || liveRun.active ? 0.3 : 1;
  const flashId = liveFlash && Date.now() < liveFlash.until ? liveFlash.taskId : null;
  for (const marker of liveMarkers) {
    if (marker.plateId !== plate.id) continue;
    // The courier already carries this claim; do not draw it twice.
    if (liveRun.active && marker.taskId === liveRun.taskId) continue;
    drawWorkMarker(ctx, marker, time, markerAlpha, marker.taskId === flashId);
  }
}

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The macro world map: the front door
// ---------------------------------------------------------------------------

const WORLD_COLORS = Object.freeze({
  sea: '#0c1a20',
  seaDeep: '#0a141a',
  land: '#26301f',
  landHigh: '#2f3a26',
  sand: '#7c7a56',
  ridge: '#4a5048',
  forest: '#3a5a32',
  road: '#a98f63',
});

let worldCanvas = null;
let worldBase = null;

/** Ray casting on tile-space polygons: used to keep land texture inside the coast. */
function inPolygon(points, x, y) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function tracePolygon(ctx, points) {
  ctx.beginPath();
  points.forEach(([x, y], index) => {
    if (index === 0) ctx.moveTo(x * T, y * T);
    else ctx.lineTo(x * T, y * T);
  });
  ctx.closePath();
}

function drawWorldSea(ctx, world) {
  const grad = ctx.createLinearGradient(0, 0, 0, world.rows * T);
  grad.addColorStop(0, WORLD_COLORS.sea);
  grad.addColorStop(0.55, '#102228');
  grad.addColorStop(1, WORLD_COLORS.seaDeep);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, world.cols * T, world.rows * T);

  for (let y = 0; y < world.rows; y += 1) {
    for (let x = 0; x < world.cols; x += 1) {
      const n = hash(x, y, 71);
      if (n > 0.87) fill(ctx, x * T + 4, y * T + 9, 9, 1, 'rgba(120,170,180,0.10)');
      if (n < 0.05) fill(ctx, x * T + 12, y * T + 15, 5, 1, 'rgba(120,170,180,0.06)');
    }
  }
}

function drawWorldLandTexture(ctx, world) {
  for (let y = 0; y < world.rows; y += 1) {
    for (let x = 0; x < world.cols; x += 1) {
      if (!inPolygon(world.coast, x + 0.5, y + 0.5)) continue;
      const n = hash(x, y, 17);
      fill(ctx, x * T, y * T, T, T, n > 0.78 ? WORLD_COLORS.landHigh : WORLD_COLORS.land);
      if (n > 0.92) fill(ctx, x * T + 6, y * T + 12, 3, 2, '#36412a');
      if (n < 0.07) fill(ctx, x * T + 12, y * T + 5, 4, 2, '#1e2719');
    }
  }
  ctx.strokeStyle = 'rgba(0,0,0,0.06)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= world.cols; x += 1) {
    ctx.beginPath();
    ctx.moveTo(x * T + 0.5, 0);
    ctx.lineTo(x * T + 0.5, world.rows * T);
    ctx.stroke();
  }
  for (let y = 0; y <= world.rows; y += 1) {
    ctx.beginPath();
    ctx.moveTo(0, y * T + 0.5);
    ctx.lineTo(world.cols * T, y * T + 0.5);
    ctx.stroke();
  }
}

/** Terrain motifs. Decoration that makes two regions read as different country. */
function drawWorldFeature(ctx, feature) {
  const { kind, x, y, w, h } = feature;
  if (kind === 'forest') {
    const count = Math.round(w * h * 2.4);
    for (let i = 0; i < count; i += 1) {
      const px = (x + hash(i, 3, 11) * w) * T;
      const py = (y + hash(i, 7, 23) * h) * T;
      fill(ctx, px + 1, py + 5, 2, 3, '#2a3f25');
      fill(ctx, px - 2, py + 1, 7, 4, WORLD_COLORS.forest);
      fill(ctx, px - 1, py + 2, 5, 2, '#4a6d3d');
    }
    return;
  }
  if (kind === 'ridge') {
    for (let i = 0; i < Math.round(w * 2.2); i += 1) {
      const px = (x + ((i * 1.9) % w)) * T;
      const py = (y + (i % 2) * 0.4) * T;
      ctx.beginPath();
      ctx.moveTo(px, py + 16);
      ctx.lineTo(px + 9, py - 5);
      ctx.lineTo(px + 19, py + 16);
      ctx.closePath();
      ctx.fillStyle = WORLD_COLORS.ridge;
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(px + 9, py - 5);
      ctx.lineTo(px + 12, py + 5);
      ctx.lineTo(px + 6, py + 5);
      ctx.closePath();
      ctx.fillStyle = '#6e756a';
      ctx.fill();
    }
    return;
  }
  if (kind === 'marsh') {
    for (let i = 0; i < Math.round(w * h * 3); i += 1) {
      const px = (x + hash(i, 5, 31) * w) * T;
      const py = (y + hash(i, 9, 37) * h) * T;
      fill(ctx, px, py, 6, 1, 'rgba(96,140,130,0.5)');
      fill(ctx, px + 4, py - 4, 1, 4, '#4a5c46');
    }
    return;
  }
  if (kind === 'ruin') {
    fill(ctx, x * T, (y + h / 2) * T, w * T, 2, '#5a5545');
    for (let i = 0; i < 5; i += 1) {
      const px = (x + 0.2 + i * (w / 5.4)) * T;
      const py = (y + h / 2) * T - (i % 2 ? 6 : 11);
      fill(ctx, px, py, 4, (i % 2 ? 8 : 13), '#6c6552');
      fill(ctx, px, py, 4, 2, '#847c64');
    }
    return;
  }
  if (kind === 'town') {
    for (let i = 0; i < 4; i += 1) {
      const px = (x + (i % 2) * 1.1 + 0.2) * T;
      const py = (y + Math.floor(i / 2) * 0.8 + 0.2) * T;
      fill(ctx, px, py + 5, 7, 5, '#5c4a38');
      fill(ctx, px - 1, py + 2, 9, 4, '#8a6a4a');
      fill(ctx, px + 2, py + 7, 3, 3, '#3b2f24');
    }
    return;
  }
  if (kind === 'circle') {
    const cx = (x + w / 2) * T;
    const cy = (y + h / 2) * T;
    for (let ring = 0; ring < 3; ring += 1) {
      ctx.strokeStyle = `rgba(154,143,214,${0.5 - ring * 0.12})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, 6 + ring * 6, 0, Math.PI * 2);
      ctx.stroke();
    }
    fill(ctx, cx - 2, cy - 2, 4, 4, '#c9b6ff');
  }
}

function drawWorldIsland(ctx, world) {
  const hub = world.hub;
  tracePolygon(ctx, world.island.shape);
  ctx.fillStyle = '#2a3a33';
  ctx.fill();
  ctx.strokeStyle = 'rgba(124,122,86,0.8)';
  ctx.lineWidth = 2;
  ctx.stroke();

  for (let i = 0; i < 40; i += 1) {
    const [x, y] = world.island.shape[i % world.island.shape.length];
    const px = (x + hash(i, 2, 41) * 3) * T;
    const py = (y + hash(i, 6, 43) * 3) * T;
    if (!inPolygon(world.island.shape, px / T, py / T)) continue;
    fill(ctx, px, py, 3, 2, '#35463d');
  }

  const px = hub.anchor.x * T;
  const py = hub.anchor.y * T;
  fill(ctx, px - 23, py + 8, 46, 9, '#39494a');
  fill(ctx, px - 20, py + 5, 40, 3, '#4a5c5c');
  fill(ctx, px - 11, py - 26, 22, 32, '#2f4246');
  fill(ctx, px - 8, py - 23, 16, 29, '#3d5458');
  fill(ctx, px - 12, py - 29, 24, 4, '#4f6a6e');
  fill(ctx, px - 5, py - 17, 10, 6, '#8ff7ec');
  fill(ctx, px, py - 42, 2, 14, '#b9c7c2');
  fill(ctx, px + 2, py - 42, 11, 6, '#4fd1c5');
}

function drawWorldRoads(ctx, world) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const road of world.roads) {
    const pts = road.points.map(([x, y]) => [x * T, y * T]);
    const line = () => {
      ctx.beginPath();
      pts.forEach(([px, py], index) => {
        if (index === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
    };
    line();
    ctx.strokeStyle = 'rgba(8,12,10,0.75)';
    ctx.lineWidth = 6;
    ctx.stroke();
    line();
    ctx.strokeStyle = WORLD_COLORS.road;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    line();
    ctx.strokeStyle = 'rgba(240,224,180,0.32)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

function drawWorldCompass(ctx, world) {
  const cx = (world.cols - 2) * T;
  const cy = 2.4 * T;
  ctx.strokeStyle = 'rgba(214,227,221,0.28)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, 13, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = 'rgba(214,227,221,0.6)';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 13);
  ctx.lineTo(cx + 4, cy);
  ctx.lineTo(cx, cy + 13);
  ctx.lineTo(cx - 4, cy);
  ctx.closePath();
  ctx.fill();
  fill(ctx, cx - 1, cy - 18, 2, 5, 'rgba(214,227,221,0.55)');
  ctx.fillStyle = 'rgba(214,227,221,0.55)';
  ctx.font = '700 8px ui-monospace, monospace';
  ctx.fillText('N', cx - 3, cy - 22);
}

/**
 * A region drawn as its own island. The mainland pass is clipped to the coast,
 * so an island region needs its own land, texture, wash and rim. It is drawn
 * before roads so a road can start on land rather than in open water.
 */
function drawRegionIsland(ctx, region) {
  tracePolygon(ctx, region.land);
  ctx.fillStyle = WORLD_COLORS.land;
  ctx.fill();

  ctx.save();
  tracePolygon(ctx, region.land);
  ctx.clip();
  const xs = region.land.map(([x]) => x);
  const ys = region.land.map(([, y]) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  for (let i = 0; i < 90; i += 1) {
    const tx = minX + hash(i, 3, 53) * (maxX - minX);
    const ty = minY + hash(i, 7, 59) * (maxY - minY);
    if (!inPolygon(region.land, tx, ty)) continue;
    const n = hash(i, 1, 61);
    fill(ctx, tx * T, ty * T, 3, 2, n > 0.72 ? WORLD_COLORS.landHigh : '#26332c');
  }
  ctx.fillStyle = region.accent;
  ctx.globalAlpha = 0.12;
  ctx.fillRect(minX * T, minY * T, (maxX - minX) * T, (maxY - minY) * T);
  ctx.globalAlpha = 1;
  ctx.restore();

  tracePolygon(ctx, region.land);
  ctx.strokeStyle = 'rgba(124,122,86,0.75)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = region.accent;
  ctx.globalAlpha = 0.5;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  if (region.motif) drawWorldFeature(ctx, region.motif);
}

function drawWorldStatic() {
  const canvas = document.createElement('canvas');
  canvas.width = WORLD.cols * T;
  canvas.height = WORLD.rows * T;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  drawWorldSea(ctx, WORLD);

  tracePolygon(ctx, WORLD.coast);
  ctx.fillStyle = WORLD_COLORS.land;
  ctx.fill();

  ctx.save();
  tracePolygon(ctx, WORLD.coast);
  ctx.clip();
  drawWorldLandTexture(ctx, WORLD);

  // Territory wash: the province overlay a strategy map uses to group country.
  for (const region of WORLD.regions) {
    tracePolygon(ctx, region.shape);
    ctx.fillStyle = region.accent;
    ctx.globalAlpha = 0.1;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  for (const feature of WORLD.features) drawWorldFeature(ctx, feature);
  ctx.restore();

  // Coast rim: a sand shelf under a dark outline, so land reads as raised.
  tracePolygon(ctx, WORLD.coast);
  ctx.strokeStyle = 'rgba(124,122,86,0.35)';
  ctx.lineWidth = 8;
  ctx.stroke();
  ctx.strokeStyle = WORLD_COLORS.sand;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Province borders sit above the wash so they stay readable over texture.
  ctx.setLineDash([4, 4]);
  for (const region of WORLD.regions) {
    tracePolygon(ctx, region.shape);
    ctx.strokeStyle = region.accent;
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.setLineDash([]);

  // Island regions sit outside the clipped mainland pass.
  for (const region of WORLD.regions) if (region.land) drawRegionIsland(ctx, region);

  drawWorldRoads(ctx, WORLD);
  drawWorldIsland(ctx, WORLD);
  drawWorldCompass(ctx, WORLD);

  // Plate edge ticks, so the map reads as an object rather than a crop.
  ctx.strokeStyle = 'rgba(255,255,255,0.05)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, canvas.width - 1, canvas.height - 1);

  return canvas;
}

/** The hub beacon is the only thing that pulses: it is alive, the map is not. */
function drawWorldAnimated(ctx, base, time) {
  ctx.clearRect(0, 0, base.width, base.height);
  ctx.drawImage(base, 0, 0);

  const px = WORLD.hub.anchor.x * T;
  const py = WORLD.hub.anchor.y * T;
  const pulse = 0.5 + 0.5 * Math.sin(time / 720);
  const glow = ctx.createRadialGradient(px, py - 14, 2, px, py - 14, 56);
  glow.addColorStop(0, `rgba(79,209,197,${0.12 + 0.08 * pulse})`);
  glow.addColorStop(1, 'rgba(79,209,197,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(px - 56, py - 70, 112, 112);

  ctx.strokeStyle = `rgba(143,247,236,${0.18 + 0.16 * pulse})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(px, py - 14, 16 + pulse * 3, 0, Math.PI * 2);
  ctx.stroke();
}

/** Midpoint along a road polyline, where its inspectable chip sits. */
function roadMidpoint(points) {
  let total = 0;
  const segments = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const length = Math.hypot(bx - ax, by - ay);
    segments.push({ ax, ay, bx, by, start: total, length });
    total += length;
  }
  const distance = total / 2;
  for (const segment of segments) {
    if (distance <= segment.start + segment.length) {
      const t = segment.length ? (distance - segment.start) / segment.length : 0;
      return [segment.ax + (segment.bx - segment.ax) * t, segment.ay + (segment.by - segment.ay) * t];
    }
  }
  return points[points.length - 1];
}

function worldEntity(id) {
  if (id === 'agora') return WORLD.hub;
  return WORLD.regions.find((region) => region.id === id) || null;
}

function roadName(road) {
  return `${worldEntity(road.from)?.name ?? road.from} → ${worldEntity(road.to)?.name ?? road.to}`;
}

/**
 * The world stage: canvas terrain plus DOM overlay. Regions and roads are real
 * buttons, so the whole map is inspectable with a keyboard and no canvas text.
 */
function buildWorld(stage) {
  const canvas = document.createElement('canvas');
  canvas.className = 'world-canvas';
  canvas.width = WORLD.cols * T;
  canvas.height = WORLD.rows * T;
  canvas.setAttribute('aria-hidden', 'true');
  stage.append(canvas);

  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  stage.append(overlay);

  for (const region of WORLD.regions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'region';
    button.dataset.region = region.id;
    button.style.left = pct(region.anchor.x, WORLD.cols);
    button.style.top = pct(region.anchor.y, WORLD.rows);
    button.style.setProperty('--accent', region.accent);
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute(
      'aria-label',
      `${region.name}: ${region.interior ? 'opens its interior plans' : 'region only, no interior map'}`,
    );
    button.innerHTML = `<strong>${esc(region.name)}</strong><span>${esc(
      region.interior ? 'interior map · click to enter' : 'region · no interior',
    )}</span>`;
    button.addEventListener('click', () => selectRegion(region));
    overlay.append(button);
  }

  const hubButton = document.createElement('button');
  hubButton.type = 'button';
  hubButton.className = 'region is-hub';
  hubButton.dataset.region = WORLD.hub.id;
  hubButton.style.left = pct(WORLD.hub.anchor.x, WORLD.cols);
  hubButton.style.top = pct(WORLD.hub.anchor.y - 2.9, WORLD.rows);
  hubButton.style.setProperty('--accent', WORLD.hub.accent);
  hubButton.setAttribute('aria-pressed', 'false');
  hubButton.setAttribute('aria-label', 'Agora orchestration hub: inspect what it coordinates');
  hubButton.innerHTML = `<strong>${esc(WORLD.hub.name)}</strong><span>orchestration hub</span>`;
  hubButton.addEventListener('click', () => selectHub());
  overlay.append(hubButton);

  for (const road of WORLD.roads) {
    // A road chip carries an authored anchor so it can stay clear of the
    // province labels at every pane width. The polyline midpoint is only a
    // fallback for a road that arrives without one.
    const [mx, my] = road.chip ? [road.chip.x, road.chip.y] : roadMidpoint(road.points);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'road-chip';
    chip.dataset.road = road.id;
    chip.style.left = pct(mx, WORLD.cols);
    chip.style.top = pct(my, WORLD.rows);
    chip.textContent = road.id;
    chip.title = `${road.id}: ${roadName(road)} - ${road.reads}`;
    chip.setAttribute('aria-label', `${road.id} road, ${roadName(road)}: ${road.evidence.snippet}`);
    chip.addEventListener('click', () => selectRoad(road));
    overlay.append(chip);
  }

  worldCanvas = canvas;
  worldBase = drawWorldStatic();
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(worldBase, 0, 0);
}

function paintWorldSelection() {
  const selection = state.selection;
  for (const button of document.querySelectorAll('.region')) {
    const active =
      Boolean(selection) &&
      (selection.kind === 'region' || selection.kind === 'hub') &&
      selection.region.id === button.dataset.region;
    button.setAttribute('aria-pressed', String(active));
  }
  for (const chip of document.querySelectorAll('.road-chip')) {
    chip.setAttribute(
      'aria-pressed',
      String(Boolean(selection && selection.kind === 'road' && selection.road.id === chip.dataset.road)),
    );
  }
}

function renderWorldLegend(container) {
  const interiors = WORLD.regions.filter((region) => region.interior).length;
  container.innerHTML = `
    <div><span class="swatch" style="--c:#e0c060"></span>Interior plan · ${interiors} regions</div>
    <div><span class="swatch is-hollow"></span>Region only · no interior plan</div>
    <div><span class="swatch is-road"></span>R# · one recorded source line</div>
    <div><span class="swatch" style="--c:#4fd1c5"></span>Agora · orchestration hub</div>`;
}

/**
 * The map's own boundary. `WORLD.unmapped` is a plain list of domains the eight
 * provinces have no room for; it is disclosure, not a to-do list.
 */
function renderUnmapped(container) {
  if (!container) return;
  container.innerHTML = `
    <details>
      <summary>Not on this map · ${WORLD.unmapped.length} domains</summary>
      <ul>${WORLD.unmapped
        .map(
          (entry) => `<li><b>${esc(entry.name)}</b> · ${esc(entry.why)} <code>${esc(entry.docs[0])}</code></li>`,
        )
        .join('')}</ul>
    </details>`;
}

function plateCounts(plate) {
  const rooms = plate.buildings.reduce((total, building) => total + building.rooms.length, 0);
  return `${plate.buildings.length} buildings · ${rooms} rooms`;
}

function pct(value, total) {
  return `${(value / total) * 100}%`;
}

function buildPlate(plate, onSelect) {
  const section = document.createElement('section');
  section.className = 'plate';
  section.dataset.plate = plate.id;
  section.setAttribute('aria-label', `${plate.feature} map`);

  const head = document.createElement('header');
  head.className = 'plate-head';
  head.innerHTML = `
    <h2>${esc(plate.feature)}</h2>
    <span class="plate-tag">${esc(plate.tag)}</span>
    <span class="plate-count">${esc(plateCounts(plate))}</span>`;
  section.append(head);

  const stage = document.createElement('div');
  stage.className = 'plate-stage';
  stage.style.aspectRatio = `${plate.cols} / ${plate.rows}`;

  const canvas = document.createElement('canvas');
  canvas.className = 'plate-canvas';
  canvas.width = plate.cols * T;
  canvas.height = plate.rows * T;
  canvas.setAttribute('aria-hidden', 'true');
  stage.append(canvas);

  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  stage.append(overlay);

  for (const building of plate.buildings) {
    const tag = document.createElement('div');
    tag.className = 'building-tag';
    // Both anchors are set up front so fitTags() can flip a tag to the
    // building's right corner without measuring a second time.
    tag.style.setProperty('--tag-left', pct(building.rect.x, plate.cols));
    tag.style.setProperty('--tag-right', pct(plate.cols - (building.rect.x + building.rect.w), plate.cols));
    tag.style.top = pct(building.rect.y, plate.rows);
    tag.style.setProperty('--accent', building.accent);
    tag.innerHTML = `<strong>${esc(building.name)}</strong><span>${esc(building.subfeature)}</span>`;
    overlay.append(tag);

    for (const room of building.rooms) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'room';
      button.dataset.plate = plate.id;
      button.dataset.room = room.id;
      button.dataset.building = building.id;
      button.style.left = pct(room.rect.x, plate.cols);
      button.style.top = pct(room.rect.y, plate.rows);
      button.style.width = pct(room.rect.w, plate.cols);
      button.style.height = pct(room.rect.h, plate.rows);
      button.style.setProperty('--accent', building.accent);
      button.setAttribute('aria-pressed', 'false');
      button.innerHTML = `<span class="room-name">${esc(room.name)}</span><span class="room-files">${room.files.length} ref${room.files.length === 1 ? '' : 's'}</span>`;
      button.addEventListener('click', () => onSelect({ kind: 'room', plate, building, room }));
      overlay.append(button);
    }
  }

  if (plate.pad) {
    const padTag = document.createElement('div');
    padTag.className = 'pad-tag';
    // The tactical plate puts its pad label to the right of the pad so it cannot
    // collide with the Movement building tag above it.
    const align = plate.pad.tagAlign || 'center';
    padTag.dataset.align = align;
    padTag.style.left =
      align === 'left' ? pct(plate.pad.x, plate.cols) : pct(plate.pad.x + plate.pad.w / 2, plate.cols);
    padTag.style.top = pct(plate.pad.y + plate.pad.h, plate.rows);
    padTag.textContent = plate.pad.label;
    overlay.append(padTag);
  }

  if (plate.exit) {
    const exitTag = document.createElement('div');
    exitTag.className = 'exit-tag';
    exitTag.style.left = pct(plate.exit.x, plate.cols);
    // Sit just below the gate and read inward, so the label never covers the pad.
    exitTag.style.top = pct(plate.exit.y + 1, plate.rows);
    exitTag.textContent = plate.exit.label;
    overlay.append(exitTag);
  }

  const caption = document.createElement('p');
  caption.className = 'plate-caption';
  caption.textContent = plate.caption;
  section.append(stage, caption);

  const staticCanvas = drawStatic(plate);
  section.__colony = { plate, canvas, staticCanvas };
  return section;
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

const MAX_LIVE_ROWS = 8;

const clock = (at) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Where a live row is drawn, in the map's own vocabulary. */
function liveWhere(row) {
  if (!row.placed) return 'hub · unrouted';
  const plate = PLATES.find((candidate) => candidate.id === row.plateId);
  const building = plate?.buildings.find((candidate) => candidate.id === row.buildingId);
  const room = building?.rooms.find((candidate) => candidate.id === row.roomId);
  return `${building?.name ?? row.buildingId} · ${room?.name ?? row.roomId}`;
}

/** Rows are claims held by agents on the live roster; backlog is counted only. */
function renderLive(container, countsEl) {
  if (!live.board) {
    container.innerHTML = `<p class="muted">Connecting to the Agora feed. Nothing is drawn until a snapshot arrives.</p>`;
    countsEl.textContent = '';
    return;
  }

  const rows = live.board.work.slice(0, MAX_LIVE_ROWS);
  if (!rows.length) {
    container.innerHTML = `<p class="muted">No claim on the board is held by an agent on the live roster. The unclaimed backlog is counted below, not drawn: a task nobody holds has no location.</p>`;
  } else {
    container.innerHTML = rows
      .map(
        (row) => `<div class="live-row" data-task="${esc(row.taskId)}" data-state="${esc(row.state)}" data-observed="${liveFlash && liveFlash.taskId === row.taskId ? 'true' : 'false'}">
        <div class="live-top">
          <span class="state-chip" data-state="${esc(row.state)}">${esc(stateOf(row.state).label)}</span>
          <a class="live-id" href="${esc(row.sourceUrl)}" target="_blank" rel="noreferrer">${esc(row.taskId)} ↗</a>
          <span class="live-age">${esc(formatAge(Date.now() - row.updatedAt))}</span>
        </div>
        <p class="live-title">${esc(row.title)}</p>
        <p class="live-where">${esc(liveWhere(row))}</p>
        <p class="live-why">${esc(row.locationWhy)} · ${esc(row.statusWhy)}</p>
        <button class="live-pick" type="button" data-task="${esc(row.taskId)}">${row.placed ? 'Show on map' : 'Show at hub'}</button>
      </div>`,
      )
      .join('');
  }

  const counts = live.board.counts;
  countsEl.textContent = `${counts.total} tasks · ${counts.open} open · ${counts.blocked} blocked · ${counts.held} held by live agents · ${counts.orphaned} older claims by departed agents not drawn`;

  for (const button of container.querySelectorAll('.live-pick')) {
    button.addEventListener('click', () => {
      const row = live.board.work.find((candidate) => candidate.taskId === button.dataset.task);
      if (!row) return;
      selectRoom(row.plateId, row.roomId);
      // An explicit navigation: put the reader on the exact room, not only in
      // the right plate. The live row stays where it is; this is a read.
      const target = document.querySelector(
        `.room[data-plate="${row.plateId}"][data-room="${row.roomId}"]`,
      );
      if (target) {
        target.focus({ preventScroll: true });
        target.closest('.plate')?.scrollIntoView({ block: 'nearest' });
      }
    });
  }
}

/** Real recorded handoffs: each row is a task whose own history has the steps. */
function renderRecorded(container) {
  if (!live.board) {
    container.innerHTML = '';
    return;
  }
  const entries = live.board.recorded.slice(0, 3);
  if (!entries.length) {
    container.innerHTML = `<div class="rec-head"><h3>Recorded</h3></div>
      <p class="rec-note">No finished task has a complete recorded handoff (filed, claimed, delivered) whose files name a room.</p>`;
    return;
  }
  container.innerHTML = `
    <div class="rec-head"><h3>Recorded handoffs</h3></div>
    <p class="rec-note">Steps and times are the task record itself. Travel between stops is not recorded.</p>
    ${entries
      .map(
        (entry) => `<div class="rec-row">
        <code>${esc(entry.taskId)}</code>
        <div class="rec-steps">${entry.steps.map((step, index) => `${index + 1} ${esc(step.kind)} ${esc(clock(step.at))}`).join(' · ')}</div>
        <button type="button" class="rec-trace" data-task="${esc(entry.taskId)}">${recorded.taskId === entry.taskId ? 'Stop trace' : 'Trace stops'}</button>
      </div>`,
      )
      .join('')}`;

  for (const button of container.querySelectorAll('.rec-trace')) {
    button.addEventListener('click', () => {
      if (recorded.taskId === button.dataset.task) stopRecorded();
      else startRecorded(button.dataset.task);
    });
  }
}

function renderRoomInspector(container, selection) {
  if (!selection) {
    container.innerHTML = `
      <h2>Inspect</h2>
      <p class="muted">Select a room on either map. A room is a stable subsystem; the files it names are real references you can open.</p>`;
    return;
  }

  const { plate, building, room } = selection;
  const claims = (live.board?.work || []).filter((row) => row.roomId === room.id);
  container.innerHTML = `
    <h2>${esc(room.name)}</h2>
    <p class="crumb">${esc(plate.feature)} · ${esc(building.name)}</p>
    <div class="facts">
      <div><span>Kind</span><strong>Room</strong></div>
      <div><span>Live claims</span><strong>${claims.length}</strong></div>
    </div>
    <p class="room-note">${esc(room.note)}</p>
    <h3>Live claims here</h3>
    ${
      claims.length
        ? `<ul class="live-claims">${claims
            .map(
              (row) => `<li>
          <span class="state-chip" data-state="${esc(row.state)}">${esc(stateOf(row.state).label)}</span>
          <a class="live-id" href="${esc(row.sourceUrl)}" target="_blank" rel="noreferrer">${esc(row.taskId)} ↗</a>
          <div>${esc(row.placed ? row.locationWhy : `Held at the hub: ${row.locationWhy}`)}</div>
          <div>${esc(row.statusWhy)} · ${esc(formatAge(Date.now() - row.updatedAt))}</div>
        </li>`,
            )
            .join('')}</ul>`
        : `<p class="muted">No live claim resolves to this room.</p>`
    }
    <h3>Core references</h3>
    <ul class="files">${room.files.map((file) => `<li><code>${esc(file)}</code></li>`).join('')}</ul>
    <p class="caveat">A room is a stable subsystem. The files above are its reference set; a live claim here means a task record names one of them.</p>`;
}

function renderRegionInspector(container, selection) {
  const region = selection.region;
  const isHub = selection.kind === 'hub';
  const interior = region.interior ? PLATES.find((plate) => plate.id === region.interior) : null;
  const roomCount = interior
    ? interior.buildings.reduce((total, building) => total + building.rooms.length, 0)
    : 0;
  container.innerHTML = `
    <h2>${esc(region.name)}</h2>
    <p class="crumb">${isHub ? 'World map · east of the mainland' : 'World map · region'}</p>
    <div class="facts">
      <div><span>Kind</span><strong>${isHub ? 'Hub' : 'Region'}</strong></div>
      <div><span>Interior</span><strong>${interior ? `${roomCount} rooms` : 'None'}</strong></div>
    </div>
    <p class="room-note">${esc(region.note)}</p>
    <h3>Owns</h3>
    <ul class="owns">${region.owns.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
    <h3>Source references</h3>
    <ul class="files">${region.files.map((file) => `<li><code>${esc(file)}</code></li>`).join('')}</ul>
    <h3>Architecture docs</h3>
    <ul class="files">${region.docs.map((file) => `<li><code>${esc(file)}</code></li>`).join('')}</ul>
    ${
      interior
        ? `<button type="button" class="open-interiors" data-open-region="${esc(region.id)}">Open interior plans →</button>`
        : `<p class="caveat">${
            isHub
              ? 'Orchestration only. The hub road enters Tactical Combat because that is the one region with rooms a recorded task file can name; no other region is claimed.'
              : 'Region only: this map deliberately draws no interior for this domain. The files above are where its behaviour lives; nothing is drawn beyond them.'
          }</p>`
    }`;
  const open = container.querySelector('.open-interiors');
  if (open) open.addEventListener('click', () => selectRegion(region));
}

function renderRoadInspector(container, selection) {
  const road = selection.road;
  const from = worldEntity(road.from);
  const to = worldEntity(road.to);
  container.innerHTML = `
    <h2>${esc(road.id)} · ${esc(roadName(road))}</h2>
    <p class="crumb">World map · ${road.kind === 'routing' ? 'one routing rule' : 'one verified import'}</p>
    <p class="road-read">${esc(road.reads)}.</p>
    <div class="facts">
      <div><span>From</span><strong>${esc(from?.name ?? road.from)}</strong></div>
      <div><span>To</span><strong>${esc(to?.name ?? road.to)}</strong></div>
    </div>
    <h3>Recorded evidence</h3>
    <div class="evidence">
      <code>${esc(road.evidence.file)}:${road.evidence.line}</code>
      <pre>${esc(road.evidence.snippet)}</pre>
      <span>symbol <b>${esc(road.evidence.symbol)}</b></span>
    </div>
    <p class="caveat">${esc(road.caveat)}</p>`;
}

/** One inspector, four kinds of reading: world region, hub, road, room. */
function renderInspector(container, selection) {
  if (!selection) {
    const mapped = WORLD.regions.filter((region) => region.interior).map((region) => region.name);
    container.innerHTML = `
      <h2>Inspect</h2>
      <p class="muted">The world map is the front door. Click a region for what it owns and its real source paths. ${mapped.join(', ')} open their building plans; the other regions say so instead. Click an R# chip to read the source line that road stands for.</p>`;
    return;
  }
  if (selection.kind === 'region' || selection.kind === 'hub') {
    renderRegionInspector(container, selection);
    return;
  }
  if (selection.kind === 'road') {
    renderRoadInspector(container, selection);
    return;
  }
  renderRoomInspector(container, selection);
}

function renderLegend(container) {
  const tally = new Map();
  for (const row of live.board?.work || []) tally.set(row.state, (tally.get(row.state) || 0) + 1);
  const liveText = live.status === 'live' ? 'snapshot' : 'feed offline';

  container.innerHTML = `
    <h2>Legend</h2>
    <p class="muted">${
      live.status === 'live'
        ? 'Counts are from the current snapshot. A claim is separate from real progress; the replay is separate again.'
        : 'The feed is not readable right now, so no count below is asserted as current.'
    }</p>
    ${COLONY_STATES.map((state) => {
      const right = state.dashed ? 'replay only' : `${tally.get(state.id) || 0} · ${liveText}`;
      return `<div class="legend-row">
        <span class="dot${state.dashed ? ' dashed' : ''}" style="--c:${state.color}"></span>
        <span>${esc(state.label)}</span>
        <em>${esc(right)}</em>
      </div>`;
    }).join('')}`;
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Replay timeline. Reads nothing; writes nothing.
// ---------------------------------------------------------------------------

const REPLAY_TOTAL = REPLAY.phases.reduce((sum, phase) => sum + phase.ms, 0);

const replay = { running: false, startedAt: 0, settled: false, arrived: false, phaseId: null };

const PATH_CACHE = new WeakMap();

/** Position along a tile waypoint path, where t runs 0..1 over its length. */
function pathAt(points, t) {
  let geometry = PATH_CACHE.get(points);
  if (!geometry) {
    const segments = [];
    let total = 0;
    for (let i = 0; i < points.length - 1; i += 1) {
      const [ax, ay] = points[i];
      const [bx, by] = points[i + 1];
      const length = Math.hypot(bx - ax, by - ay);
      segments.push({ ax, ay, bx, by, start: total, length });
      total += length;
    }
    geometry = { segments, total };
    PATH_CACHE.set(points, geometry);
  }
  const distance = Math.min(1, Math.max(0, t)) * geometry.total;
  for (const segment of geometry.segments) {
    if (distance <= segment.start + segment.length) {
      const local = segment.length === 0 ? 0 : (distance - segment.start) / segment.length;
      return [
        segment.ax + (segment.bx - segment.ax) * local,
        segment.ay + (segment.by - segment.ay) * local,
      ];
    }
  }
  return points[points.length - 1];
}

const ease = (t) => t * t * (3 - 2 * t);

/**
 * One frame of the demonstration. The five phases that carry the story are
 * parked, walk, transit and arrival; the returned frame is plain numbers so the
 * renderer stays a renderer.
 */
function replayFrame(now) {
  const frame = {
    hubPawn: null,
    hubAlpha: 1,
    hubParcel: null,
    tacticalPawn: null,
    tacticalAlpha: 1,
    hubCharge: 0,
    tacticalCharge: 0,
    hubFlare: 0,
    tacticalFlare: 0,
    phase: REPLAY.phases[0],
    note: '',
  };

  if (replay.running && now - replay.startedAt >= REPLAY_TOTAL) {
    replay.running = false;
    replay.settled = true;
  }

  // A recorded trace owns the map for its duration: no demo pawn, no parcel.
  if (recorded.taskId) return frame;

  if (!replay.running) {
    if (replay.settled) {
      frame.tacticalPawn = REPLAY.tacticalPath[REPLAY.tacticalPath.length - 1];
      frame.phase = REPLAY.phases[REPLAY.phases.length - 1];
      frame.note = frame.phase.note;
      return frame;
    }
    frame.hubParcel = REPLAY.hubPath[0];
    frame.note = 'Not running. An opt-in demo of one handoff; the live board is untouched.';
    return frame;
  }

  let elapsed = now - replay.startedAt;
  let phase = REPLAY.phases[0];
  let local = 0;
  for (const candidate of REPLAY.phases) {
    if (elapsed < candidate.ms) {
      phase = candidate;
      local = candidate.ms ? elapsed / candidate.ms : 1;
      break;
    }
    elapsed -= candidate.ms;
  }
  const t = Math.min(1, local);
  frame.phase = phase;
  frame.note = phase.note;

  const lastHub = REPLAY.hubPath[REPLAY.hubPath.length - 1];
  const lastTactical = REPLAY.tacticalPath[REPLAY.tacticalPath.length - 1];

  switch (phase.id) {
    case 'parked':
      frame.hubParcel = REPLAY.hubPath[0];
      break;
    case 'claim':
      // The parcel becomes the courier, but the pawn is still standing still at
      // Intake: a claim is recorded here, not work.
      frame.hubPawn = REPLAY.hubPath[0];
      frame.hubAlpha = Math.min(1, t * 1.8);
      break;
    case 'to-pad':
      frame.hubPawn = pathAt(REPLAY.hubPath, ease(t));
      break;
    case 'charge':
      frame.hubPawn = lastHub;
      frame.hubCharge = 0.35 + 0.65 * t;
      frame.hubFlare = 0.4 * t;
      break;
    case 'jump':
      frame.hubPawn = lastHub;
      frame.hubAlpha = 1 - t;
      frame.hubCharge = 1;
      frame.hubFlare = 1;
      // The receiving pad lights early in the jump, so both pads glow in the
      // same frame and the pair is unmistakable at a glance.
      frame.tacticalFlare = Math.min(1, Math.max(0, (t - 0.1) / 0.5));
      frame.tacticalCharge = frame.tacticalFlare;
      break;
    case 'materialize':
      frame.tacticalPawn = REPLAY.tacticalPath[0];
      frame.tacticalAlpha = Math.min(1, t * 1.8);
      frame.tacticalCharge = (1 - t) * 0.7;
      frame.tacticalFlare = 1 - t;
      // The sending pad keeps a fading afterglow, so one frame can show both
      // ends of the link lit at once.
      frame.hubFlare = Math.max(0, 1 - t * 1.5);
      frame.hubCharge = Math.max(0, 1 - t * 1.3);
      break;
    case 'to-room':
      frame.tacticalPawn = pathAt(REPLAY.tacticalPath, ease(t));
      break;
    case 'settled':
    default:
      frame.tacticalPawn = lastTactical;
      break;
  }

  return frame;
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

const state = { selection: null };
const view = { mode: 'world', region: 'tactical-combat' };

const platesRoot = document.getElementById('plates');
const inspectorRoot = document.getElementById('inspector');
const legendRoot = document.getElementById('legend');
const replayGo = document.getElementById('replay-go');
const replayStatus = document.getElementById('replay-status');
const replayBarText = document.getElementById('replay-bar-text');
const liveRowsRoot = document.getElementById('live-rows');
const liveCountsRoot = document.getElementById('live-counts');
const liveAgeRoot = document.getElementById('live-age');
const liveBadge = document.getElementById('live-badge');
const recordedRoot = document.getElementById('recorded');
const worldRoot = document.getElementById('world-view');
const worldStage = document.getElementById('world-stage');
const interiorsRoot = document.getElementById('interiors-view');
const interiorsTitle = document.getElementById('interiors-title');
const interiorsSubtitle = document.getElementById('interiors-subtitle');

document.getElementById('mode-badge').textContent = COLONY_MODE.label;
document.getElementById('mode-line').textContent = COLONY_MODE.honestLine;
document.getElementById('packet-id').textContent = COLONY_PROVENANCE.packet;

/**
 * Only the selected region's plates are shown. All plates stay built so their
 * static canvas and tag measurements exist; `hidden` is the view switch.
 */
function showPlateRegion(regionId) {
  view.region = regionId;
  for (const section of sections) {
    section.hidden = section.__colony.plate.region !== regionId;
  }
}

/** The courier's interiors: the two plates that share the receiving pad. */
function openTacticalInteriors() {
  showPlateRegion('tactical-combat');
  setView('interiors');
  const tactical = WORLD.regions.find((region) => region.id === 'tactical-combat');
  if (interiorsTitle) interiorsTitle.textContent = `${tactical?.name ?? 'Tactical Combat'} · interiors`;
  if (interiorsSubtitle) interiorsSubtitle.textContent = tactical?.tag ?? '';
}

/** A read-only selection. Used by clicks, handoff rows and the replay arrival. */
function selectRoom(plateId, roomId) {
  const plate = PLATES.find((candidate) => candidate.id === plateId);
  const building = plate?.buildings.find((candidate) =>
    candidate.rooms.some((room) => room.id === roomId),
  );
  const room = building?.rooms.find((candidate) => candidate.id === roomId);
  if (!room) return;

  state.selection = { kind: 'room', plate, building, room };
  showPlateRegion(plate.region);
  setView('interiors');
  const region = WORLD.regions.find((candidate) => candidate.id === plate.region);
  if (interiorsTitle) interiorsTitle.textContent = `${region?.name ?? plate.feature} · interiors`;
  if (interiorsSubtitle) interiorsSubtitle.textContent = region?.tag ?? plate.tag;
  for (const button of platesRoot.querySelectorAll('.room')) {
    button.setAttribute(
      'aria-pressed',
      String(button.dataset.plate === plateId && button.dataset.room === roomId),
    );
  }
  renderInspector(inspectorRoot, state.selection);
}

function setView(mode) {
  view.mode = mode;
  worldRoot.hidden = mode !== 'world';
  interiorsRoot.hidden = mode !== 'interiors';
  paintWorldSelection();
  // Tags measure their stage, so a hidden plate cannot be fitted until it shows.
  if (mode === 'interiors') requestAnimationFrame(fitAllTags);
}

/**
 * A region click is a read. Tactical Combat is the one region whose plans exist,
 * so selecting it also opens its interiors; every other region stays a territory
 * with a labelled inspector. Nothing is invented to fill the gap.
 */
function selectRegion(region) {
  const isHub = region.id === WORLD.hub.id;
  state.selection = { kind: isHub ? 'hub' : 'region', region };
  paintWorldSelection();
  renderInspector(inspectorRoot, state.selection);
  if (region.interior) {
    const plate = PLATES.find((candidate) => candidate.id === region.interior);
    if (plate) showPlateRegion(plate.region);
    setView('interiors');
    if (interiorsTitle) interiorsTitle.textContent = `${region.name} · interiors`;
    if (interiorsSubtitle) interiorsSubtitle.textContent = region.tag;
    // Keyboard drill-down: the back action is the next thing in tab order, so a
    // reader who pressed Enter on a province is not dropped on a hidden button.
    document.getElementById('back-world')?.focus();
  }
}

function selectHub() {
  selectRegion(WORLD.hub);
}

function selectRoad(road) {
  state.selection = { kind: 'road', road };
  paintWorldSelection();
  renderInspector(inspectorRoot, state.selection);
}

function showWorld() {
  // Return to the province the reader actually left. With three interiors a
  // hard-coded Tactical selection would throw them across the map.
  const region =
    WORLD.regions.find((candidate) => candidate.id === view.region) ||
    WORLD.regions.find((candidate) => candidate.id === 'tactical-combat');
  setView('world');
  state.selection = region ? { kind: 'region', region } : null;
  paintWorldSelection();
  renderInspector(inspectorRoot, state.selection);
  // Return focus to the province the reader left, so keyboard back is a loop.
  const target = state.selection ? document.querySelector(`.region[data-region="${state.selection.region.id}"]`) : null;
  target?.focus({ preventScroll: true });
}

const sections = PLATES.map((plate) =>
  buildPlate(plate, (selection) => selectRoom(plate.id, selection.room.id)),
);
platesRoot.append(...sections);

buildWorld(worldStage);
document.getElementById('world-count').textContent = `${WORLD.regions.length} regions · ${WORLD.regions.filter((region) => region.interior).length} with interiors`;
document.getElementById('world-caption').textContent = WORLD.caption;
renderWorldLegend(document.getElementById('world-legend'));
renderUnmapped(document.getElementById('world-unmapped'));
document.getElementById('back-world').addEventListener('click', showWorld);

// ---------------------------------------------------------------------------
// Live feed. Three GETs and the daemon's own event stream - nothing else.
// ---------------------------------------------------------------------------

let liveMarkers = [];

const live = { status: 'connecting', at: 0, board: null, error: '', lastEventAt: 0 };

const recorded = { taskId: null, step: -1, timer: 0, chips: [] };

// One live run at a time, started only by a verified fresh claim event.
const liveRun = { active: false, taskId: '', startedAt: 0, route: null, row: null, note: '' };
const session = { connected: false, connectedAt: 0, seen: new Set(), pending: null };
let liveFlash = null;
let flashTimer = 0;

const barChip = document.querySelector('.replay-bar .replay-chip');
const bar = { mode: 'Live', text: '' };

/** The chip names the mode the map is actually in, including "not connected". */
function paintBar() {
  const mode =
    fixtureMode && bar.mode === 'Live'
      ? 'Fixture'
      : live.status === 'offline'
      ? 'Offline'
      : live.status === 'static'
        ? 'Static'
        : live.status === 'connecting'
          ? 'Connecting'
          : bar.mode;
  if (barChip) {
    barChip.textContent = mode;
    barChip.dataset.mode = mode.toLowerCase();
  }
  replayBarText.textContent = bar.text;
}

function setBar(mode, text) {
  bar.mode = mode;
  bar.text = text;
  paintBar();
}

function liveSummary() {
  if (!live.board) return 'Waiting for a snapshot from the Agora feed';
  const label = fixtureMode ? 'Fixture' : 'Live';
  return `${label} · ${live.board.counts.held} held · snapshot ${clock(live.at)}`;
}

function renderBadge() {
  if (live.at) liveAgeRoot.textContent = `updated ${formatAge(Date.now() - live.at)}`;
  const chip = document.getElementById('live-chip');
  if (fixtureMode) {
    liveBadge.dataset.status = 'fixture';
    liveBadge.textContent = FIXTURE_FEED.label;
    if (chip) {
      chip.dataset.status = 'fixture';
      chip.textContent = 'FIXTURE';
    }
    document.getElementById('mode-line').textContent =
      fixtureClaim === 'step-planner'
        ? FIXTURE_FEED.note
        : `${FIXTURE_FEED.note} Claim fixture: ${fixtureClaim}.`;
    return;
  }
  if (chip) {
    chip.dataset.status = live.status;
    chip.textContent =
      live.status === 'live'
        ? 'LIVE'
        : live.status === 'offline'
          ? 'OFFLINE'
          : live.status === 'static'
            ? 'STATIC'
            : '…';
  }
  if (live.status === 'live') {
    liveBadge.dataset.status = 'live';
    liveBadge.textContent = 'LIVE · READ-ONLY';
  } else if (live.status === 'offline') {
    liveBadge.dataset.status = 'offline';
    liveBadge.textContent = 'FEED OFFLINE';
  } else if (live.status === 'static') {
    liveBadge.dataset.status = 'static';
    liveBadge.textContent = 'STATIC COPY';
  } else {
    liveBadge.dataset.status = 'connecting';
    liveBadge.textContent = 'CONNECTING';
  }

  document.getElementById('mode-line').textContent =
    live.status === 'live'
      ? COLONY_MODE.honestLine
      : live.status === 'offline'
        ? `Feed offline${live.error ? ` (${live.error})` : ''}. Showing the last snapshot from ${live.at ? clock(live.at) : 'never'} - positions and states are frozen, not guessed.`
        : live.status === 'static'
          ? `Static copy: ${host.why}. The feed is readable only from the daemon's own host, so nothing on this map is live and no marker is drawn without a snapshot. Live board: ${AGORA_DAEMON_ORIGIN}/dashboard/colony.html`
          : 'Connecting to the Agora feed. No marker is drawn until a snapshot arrives.';
}

function setFeedStatus(status, error = '') {
  live.status = status;
  live.error = error;
  renderBadge();
  paintBar();
  renderLegend(legendRoot);
}

function applyBoard(board, at) {
  live.board = board;
  live.at = at;
  liveMarkers = [];

  const slots = new Map();
  for (const row of board.work) {
    const plate = PLATES.find((candidate) => candidate.id === row.plateId);
    const building = plate?.buildings.find((candidate) => candidate.id === row.buildingId);
    const room = building?.rooms.find((candidate) => candidate.id === row.roomId);
    if (!room) continue;
    const key = `${row.plateId}:${row.roomId}`;
    const slot = slots.get(key) || 0;
    slots.set(key, slot + 1);
    liveMarkers.push({
      taskId: row.taskId,
      plateId: row.plateId,
      state: row.state,
      unrouted: !row.placed,
      x: room.rect.x + room.rect.w / 2 + slot * 0.9,
      y: room.rect.y + room.rect.h - 0.4,
    });
  }

  renderLive(liveRowsRoot, liveCountsRoot);
  renderRecorded(recordedRoot);
  renderLegend(legendRoot);
  if (state.selection) renderInspector(inspectorRoot, state.selection);
  if (!replay.running && !recorded.taskId && !liveRun.active) setBar('Live', liveSummary());
  renderBadge();
  maybeStartRun();
}

async function refreshBoard() {
  try {
    const snapshot = await fetchSnapshot(host.origin);
    setFeedStatus('live');
    applyBoard(deriveBoard(snapshot), snapshot.at);
  } catch (error) {
    setFeedStatus('offline', error && error.message ? error.message : String(error));
  }
}

let refreshTimer = 0;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshBoard, 350);
}

// ---------------------------------------------------------------------------
// The live run: one verified fresh claim, one courier
//
// This is NOT the demo. It starts only from `session.pending`, which is only set
// by a task.claim frame received while connected (see claimTransitionFor), and
// only after the resulting snapshot confirms the task is held, mapped and live.
// ---------------------------------------------------------------------------

const LIVE_RUN = Object.freeze({
  parked: 350,
  walkHub: 1700,
  charge: 500,
  jump: 450,
  materialize: 450,
  walkTactical: 2000,
  hold: 2200,
});
const LIVE_RUN_TOTAL = Object.values(LIVE_RUN).reduce((sum, ms) => sum + ms, 0);

/** Called at the end of every applyBoard: decide, once, what the claim may do. */
function maybeStartRun() {
  if (!session.pending || !live.board) return;
  const transition = session.pending;
  session.pending = null;

  const row = (live.board.work || []).find((candidate) => candidate.taskId === transition.taskId);
  if (!row) {
    // The event was real, but no marker may be placed for it. Say so plainly.
    setBar('Live', `Observed a claim on ${transition.taskId}, but it is not held by an agent on the roster; no marker, no courier.`);
    return;
  }

  const plan = courierRunFor(row, SUPPORTED_ROUTES);
  if (!plan.animate) {
    flashClaim(row, plan.why);
    return;
  }
  if (reduceMotion) {
    flashClaim(row, 'reduced motion: marker and text instead of travel');
    return;
  }
  startLiveRun(row, plan);
}

/** A ring on the room marker plus one line of text, for anything that must not animate. */
function flashClaim(row, why) {
  liveFlash = { taskId: row.taskId, until: Date.now() + 8000, why };
  setBar('Live claim', `LIVE CLAIM · ${row.taskId} · ${liveWhere(row)} · ${why}`);
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    liveFlash = null;
    if (!liveRun.active && !replay.running && !recorded.taskId) setBar('Live', liveSummary());
    if (live.board) renderLive(liveRowsRoot, liveCountsRoot);
  }, 8000);
  renderLive(liveRowsRoot, liveCountsRoot);
}

function startLiveRun(row, plan) {
  // The courier walks the interiors; showing the world map would hide it.
  if (view.mode !== 'interiors') openTacticalInteriors();
  if (recorded.taskId) stopRecorded();
  replay.running = false;
  replay.settled = false;
  liveRun.active = true;
  liveRun.taskId = row.taskId;
  liveRun.row = row;
  liveRun.route = plan.route;
  liveRun.startedAt = performance.now();
  liveRun.note = '';
  setBar('Live claim', `LIVE CLAIM · ${row.taskId} · verified task.claim → ${plan.route.label}`);
}

function endLiveRun() {
  if (!liveRun.active) return;
  const row = liveRun.row;
  liveRun.active = false;
  liveRun.row = null;
  liveRun.route = null;
  liveRun.taskId = '';
  if (row) flashClaim(row, 'arrived; claim verified from a fresh task.claim');
  else if (!replay.running && !recorded.taskId) setBar('Live', liveSummary());
}

/** One frame of the live run, in the same shape the renderer already takes. */
function liveRunFrame(now) {
  const frame = {
    hubPawn: null,
    hubAlpha: 1,
    hubParcel: null,
    tacticalPawn: null,
    tacticalAlpha: 1,
    hubCharge: 0,
    tacticalCharge: 0,
    hubFlare: 0,
    tacticalFlare: 0,
    phase: { id: 'live-claim' },
    note: '',
  };
  const route = liveRun.route;
  if (!liveRun.active || !route) return frame;

  const elapsed = now - liveRun.startedAt;
  if (elapsed >= LIVE_RUN_TOTAL) {
    endLiveRun();
    return frame;
  }

  const lastHub = route.hubPath[route.hubPath.length - 1];
  const lastTactical = route.tacticalPath[route.tacticalPath.length - 1];
  let at = elapsed;
  const step = (ms) => {
    const inside = at < ms;
    const t = ms ? Math.min(1, at / ms) : 1;
    at -= ms;
    return inside ? t : -1;
  };

  let t;
  if ((t = step(LIVE_RUN.parked)) >= 0) {
    frame.hubPawn = route.hubPath[0];
    frame.note = 'verified claim picked up at Intake';
    return frame;
  }
  if ((t = step(LIVE_RUN.walkHub)) >= 0) {
    frame.hubPawn = pathAt(route.hubPath, ease(t));
    frame.note = `carrying ${liveRun.taskId} to the hub pad`;
    return frame;
  }
  if ((t = step(LIVE_RUN.charge)) >= 0) {
    frame.hubPawn = lastHub;
    frame.hubCharge = 0.4 + t * 1.6;
    frame.hubFlare = 0.4 + t * 0.6;
    frame.note = 'hub pad charging';
    return frame;
  }
  if ((t = step(LIVE_RUN.jump)) >= 0) {
    frame.hubCharge = 1.6 * (1 - t);
    frame.hubFlare = 1 - t;
    frame.tacticalCharge = 0.3;
    frame.tacticalFlare = t;
    frame.note = 'in transit between the plates';
    return frame;
  }
  if ((t = step(LIVE_RUN.materialize)) >= 0) {
    frame.tacticalPawn = route.tacticalPath[0];
    frame.tacticalAlpha = t;
    frame.tacticalFlare = 1 - t;
    frame.tacticalCharge = 1.4 * (1 - t);
    frame.note = 'materialising on the receiving pad';
    return frame;
  }
  if ((t = step(LIVE_RUN.walkTactical)) >= 0) {
    frame.tacticalPawn = pathAt(route.tacticalPath, ease(t));
    frame.note = `walking to ${liveRun.row ? liveRun.row.roomId : 'the room'}`;
    return frame;
  }
  frame.tacticalPawn = lastTactical;
  frame.note = `arrived at ${liveRun.row ? liveRun.row.roomId : 'the room'}`;
  return frame;
}

/** The isolated fixture feed: opt-in, labelled, and reaching nothing. */
function startFixtureFeed(claim = 'step-planner') {
  session.connected = true;
  session.connectedAt = Date.now();
  const boot = Date.now();
  setFeedStatus('live');
  applyBoard(deriveBoard(fixtureSnapshot(boot, { claim }), { now: boot }), boot);

  setTimeout(() => {
    const at = Date.now();
    const transition = claimTransitionFor(fixtureClaimEvent(at, { claim }), {
      connectedAt: session.connectedAt,
      seen: session.seen,
      now: at,
    });
    if (transition) {
      session.seen.add(transition.seq);
      session.pending = transition;
    }
    applyBoard(deriveBoard(fixtureSnapshot(at, { claim, claimed: true }), { now: at }), at);
  }, FIXTURE_FEED.claimDelayMs);

  // A post-claim checkpoint, so the fixture row shows attributable progress too.
  setTimeout(() => {
    const at = Date.now();
    applyBoard(deriveBoard(fixtureSnapshot(at, { claim, claimed: true, checkpointed: true }), { now: at }), at);
  }, FIXTURE_FEED.checkpointDelayMs);
}

/**
 * The STATIC COPY.
 *
 * This page is not being served by the daemon, so it can never read the feed: the
 * daemon sends no CORS header, and a foreign origin cannot relax that. But this
 * copy loads precisely when the daemon is down, which is exactly when the
 * daemon-served page shows nothing at all - not even its Offline state. So it
 * does the one honest thing available: it says it is a static copy, and probes
 * whether the daemon answers, re-checking so the line never goes stale.
 */
function startStaticWatch() {
  setFeedStatus('static', host.why);
  const board = `${AGORA_DAEMON_ORIGIN}/dashboard/colony.html`;
  const check = async () => {
    const probe = await probeDaemon(host.origin);
    live.error = probe.answers
      ? `${host.why}; the daemon answers but sends no CORS header`
      : `the daemon is not answering at ${AGORA_DAEMON_ORIGIN}`;
    setBar(
      'Static',
      probe.answers
        ? `STATIC COPY · the daemon ANSWERS at ${AGORA_DAEMON_ORIGIN}, but sends no CORS header, so this copy cannot read /tasks. Live board: ${board}`
        : `STATIC COPY · the daemon is NOT answering at ${AGORA_DAEMON_ORIGIN}. That is why this copy exists: structure only, no markers, nothing live. This line re-checks every 10s. Live board: ${board}`,
    );
    renderBadge();
  };
  check();
  setInterval(check, 10000);
}

function connectFeed() {
  refreshBoard();

  // Browser-reported connectivity is real, local evidence: use it instead of
  // waiting for a poll to fail.
  window.addEventListener('offline', () => setFeedStatus('offline', 'browser reported offline'));
  window.addEventListener('online', () => refreshBoard());
  // A slow poll is the freshness floor AND the reconnect path: if the stream
  // drops, the next successful read puts the page back to live.
  setInterval(refreshBoard, 15000);
  if (typeof EventSource === 'undefined') return;

  const source = new EventSource(`${host.origin}/events`);
  const types = [
    'hello',
    'task.create',
    'task.claim',
    'task.state',
    'task.checkpoint',
    'task.release',
    'task.edit',
    'task.handoff',
    'task.archived',
    'task.categories',
    'agent.register',
    'agent.touch',
    'agent.drop',
    'agent.seat',
    'lock.acquire',
    'lock.release',
    'lock.renew',
    'reservation.request',
    'reservation.release',
  ];

  for (const type of types) {
    source.addEventListener(type, (event) => {
      live.lastEventAt = Date.now();
      if (type === 'task.claim' && session.connected && event.data) {
        // Only a fresh claim seen by THIS session may be a candidate. Whether it
        // actually animates is decided after the next snapshot, from the record.
        try {
          const payload = JSON.parse(event.data);
          const transition = claimTransitionFor(
            { type, ...payload },
            { connectedAt: session.connectedAt, seen: session.seen },
          );
          if (transition) {
            session.seen.add(transition.seq);
            session.pending = transition;
          }
        } catch {
          session.pending = null;
        }
      }
      if (type === 'hello' && event.data) {
        try {
          const payload = JSON.parse(event.data);
          if (payload && payload.snapshot) {
            // The session starts here: events older than this are history, not
            // observations, and must never animate the courier.
            session.connected = true;
            if (!session.connectedAt) session.connectedAt = Date.now();
            setFeedStatus('live');
            applyBoard(deriveBoard({ at: Date.now(), ...payload.snapshot }), Date.now());
            return;
          }
        } catch {
          // fall through to a snapshot fetch
        }
      }
      scheduleRefresh();
    });
  }

  source.onopen = () => {
    session.connected = true;
    if (!session.connectedAt) session.connectedAt = Date.now();
    if (live.status !== 'live') refreshBoard();
  };
  source.onerror = () => {
    // Do not declare the board stale until a read actually fails: the stream can
    // drop while the snapshots still answer, and then the page is still live.
    if (live.status !== 'offline') {
      setFeedStatus('offline', 'event stream dropped');
      refreshBoard();
    }
  };
}

// ---------------------------------------------------------------------------
// Recorded handoffs: highlight real stops, never simulate travel
// ---------------------------------------------------------------------------

function clearRecordedChips() {
  for (const chip of recorded.chips) chip.remove();
  recorded.chips = [];
}

function stopRecorded() {
  clearTimeout(recorded.timer);
  recorded.timer = 0;
  recorded.taskId = null;
  recorded.step = -1;
  clearRecordedChips();
  setBar(replay.running ? 'Demo' : 'Live', replay.running ? replayStatus.textContent : liveSummary());
  renderRecorded(recordedRoot);
}

function startRecorded(taskId) {
  const entry = (live.board?.recorded || []).find((candidate) => candidate.taskId === taskId);
  if (!entry) return;
  if (view.mode !== 'interiors') openTacticalInteriors();

  // A recorded trace and the demo replay are mutually exclusive views.
  replay.running = false;
  replay.settled = false;
  clearTimeout(recorded.timer);
  clearRecordedChips();
  recorded.taskId = taskId;
  recorded.step = -1;

  for (const [index, step] of entry.steps.entries()) {
    const plate = PLATES.find((candidate) => candidate.id === step.plateId);
    const building = plate?.buildings.find((candidate) =>
      candidate.rooms.some((room) => room.id === step.roomId),
    );
    const room = building?.rooms.find((candidate) => candidate.id === step.roomId);
    const section = sections.find((candidate) => candidate.__colony.plate.id === step.plateId);
    const overlay = section?.querySelector('.overlay');
    if (!room || !overlay) continue;
    const chip = document.createElement('div');
    chip.className = 'recorded-stop';
    chip.dataset.off = 'true';
    chip.textContent = String(index + 1);
    chip.title = `${step.kind} · ${new Date(step.at).toLocaleString()} · ${step.note}`;
    // Right edge, vertically centred: clear of the room's name label at the top
    // and of the live pennant at the bottom.
    chip.style.left = pct(room.rect.x + room.rect.w - 0.6, plate.cols);
    chip.style.top = pct(room.rect.y + room.rect.h / 2, plate.rows);
    overlay.append(chip);
    recorded.chips.push(chip);
  }

  renderRecorded(recordedRoot);
  advanceRecorded(entry);
}

function advanceRecorded(entry) {
  recorded.step += 1;
  if (recorded.step >= entry.steps.length) {
    recorded.step = entry.steps.length - 1;
    recorded.timer = 0;
    const last = entry.steps[recorded.step];
    setBar('Recorded', `RECORDED · ${entry.taskId} · delivered ${clock(last.at)} · ${entry.caveat}`);
    return;
  }

  for (const [index, chip] of recorded.chips.entries()) {
    chip.dataset.off = String(index > recorded.step);
    chip.dataset.active = String(index === recorded.step);
  }

  const step = entry.steps[recorded.step];
  setBar(
    'Recorded',
    `RECORDED · ${entry.taskId} · step ${recorded.step + 1}/${entry.steps.length} ${step.kind} ${clock(step.at)} · ${step.note}`,
  );
  recorded.timer = setTimeout(() => advanceRecorded(entry), 1500);
}

renderInspector(inspectorRoot, null);
renderLegend(legendRoot);
setBar('Live', 'Waiting for a snapshot from the Agora feed');

const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

function paintAll(time, frame) {
  for (const section of sections) {
    const { plate, canvas, staticCanvas } = section.__colony;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    drawAnimated(ctx, plate, staticCanvas, time, frame);
  }
}

function paintWorldFrame(time) {
  if (view.mode !== 'world' || !worldCanvas || !worldBase) return;
  const ctx = worldCanvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  drawWorldAnimated(ctx, worldBase, time);
}

function applyReplayUI(frame) {
  // A live run owns the bar while it plays: it is not a demo.
  if (liveRun.active) return;

  // While a recorded trace runs, the demo replay keeps its hands off the bar.
  if (recorded.taskId) {
    replayGo.dataset.running = 'false';
    replayGo.textContent = 'Play demo handoff';
    return;
  }

  if (frame.phase.id !== replay.phaseId) {
    replay.phaseId = frame.phase.id;
    replayStatus.textContent = frame.note;
    setBar(replay.running || replay.settled ? 'Demo' : 'Live', replay.running || replay.settled ? frame.note : liveSummary());
  }
  replayGo.dataset.running = String(replay.running);
  replayGo.textContent = replay.settled || replay.running ? 'Demo again' : 'Play demo handoff';

  if (frame.phase.id === 'settled' && !replay.arrived) {
    replay.arrived = true;
    // Arriving selects the destination room in the inspector. That is a read:
    // the map, the handoff rows and the board are all left exactly as they were.
    selectRoom(REPLAY.room.plateId, REPLAY.room.roomId);
  }
}

function startReplay() {
  if (view.mode !== 'interiors') openTacticalInteriors();
  if (recorded.taskId) stopRecorded();
  if (liveRun.active) endLiveRun();
  replay.running = true;
  replay.settled = false;
  replay.arrived = false;
  replay.phaseId = null;
  replay.startedAt = performance.now();
  if (reduceMotion) replay.startedAt -= REPLAY_TOTAL + 1;
  const frame = replayFrame(performance.now());
  applyReplayUI(frame);
  paintAll(performance.now(), frame);
}

replayGo.addEventListener('click', startReplay);

if (!reduceMotion) {
  let last = 0;
  const tick = (time) => {
    // ~30fps is enough for a calm pulse and keeps two plates cheap.
    if (time - last > 33) {
      last = time;
      const frame = liveRun.active ? liveRunFrame(performance.now()) : replayFrame(performance.now());
      if (liveRun.active && frame.note && frame.note !== liveRun.note) {
        liveRun.note = frame.note;
        setBar('Live claim', `LIVE CLAIM · ${liveRun.taskId} · ${frame.note}`);
      }
      applyReplayUI(frame);
      paintAll(time, frame);
      paintWorldFrame(time);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
} else {
  const frame = replayFrame(performance.now());
  applyReplayUI(frame);
  paintAll(0, frame);
  paintWorldFrame(0);
}

// ---------------------------------------------------------------------------
// Label fitting
// ---------------------------------------------------------------------------

// A tag's width is measured, never guessed: if its right edge would leave the
// stage, it hangs from the building's right corner instead of being clipped.
let fitTimer = 0;

function fitTags(section) {
  const stage = section.querySelector('.plate-stage');
  if (!stage) return;
  const limit = stage.getBoundingClientRect().right - 2;
  for (const tag of section.querySelectorAll('.building-tag')) {
    tag.classList.remove('is-right');
    if (tag.getBoundingClientRect().right > limit) tag.classList.add('is-right');
  }
}

function fitAllTags() {
  for (const section of sections) fitTags(section);
}

window.addEventListener('resize', () => {
  clearTimeout(fitTimer);
  fitTimer = setTimeout(fitAllTags, 120);
});
requestAnimationFrame(fitAllTags);

const fontsReady = document.fonts?.ready;
if (fontsReady) fontsReady.then(fitAllTags).catch(() => {});

setInterval(() => {
  if (live.at) liveAgeRoot.textContent = `updated ${formatAge(Date.now() - live.at)}`;
}, 1000);
setInterval(() => {
  if (live.board) renderLive(liveRowsRoot, liveCountsRoot);
}, 30000);

/**
 * A static copy keeps the daemon's own links working. The header links are written
 * as daemon paths (/ and /dashboard/workflow.html); on a foreign host they would
 * 404, so they are pointed at the daemon instead of the host serving this file.
 */
function retargetDaemonLinks() {
  if (host.mode !== 'static') return;
  for (const link of document.querySelectorAll('a[href^="/"]')) {
    link.href = `${AGORA_DAEMON_ORIGIN}${link.getAttribute('href')}`;
  }
}
retargetDaemonLinks();

// Keep the courier plates as the default interior set, even before a region
// click, so an interior entry can never reveal all four plates at once.
showPlateRegion('tactical-combat');

if (fixtureMode) {
  openTacticalInteriors();
  startFixtureFeed(fixtureClaim);
} else if (host.mode === 'static') {
  setView('world');
  startStaticWatch();
} else {
  setView('world');
  connectFeed();
}
