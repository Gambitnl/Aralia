/**
 * Design an underground home around a continuous shared access spine.
 * Each room opens directly onto that spine; reaching a child, lodger or work
 * room never requires crossing somebody else's bedroom. This is a distinct
 * chamber layout, not a surface house footprint with an underground label.
 *
 * Household programs, room geometry, walls, furniture sizes and body routes
 * reuse the existing blueprint owners. Furnished dimensions become the demand
 * passed to the excavated settlement composer. No saved plan is regenerated.
 * This proposal has no roof/windows and carries unresolved utility needs;
 * it cannot authorize excavation, habitation, private access or save adoption.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 06/11/2026, 23:48:39
 * Dependents: devtools/excavatedHome/ExcavatedHomePreview.tsx, systems/worldforge/town/inhabitedExcavatedSettlement.ts
 * Imports: 13 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { childSeedPath, rngFromPath, streamPath, type SeedPath } from '../seedPath';
import { metersFromFeet } from '../units';
import { EXTERIOR, openingWidthFt, type BlueprintDoor, type BlueprintFloor, type BlueprintPlan, type BlueprintRoom, type BuildingType, type HouseholdBrief, type RoomPurpose } from './blueprintTypes';
import { programForBrief } from './briefProgram';
import { furnishingRecipeKinds } from './furnish';
import { furnishHouseholdBuilding, furnishHouseholdSeating } from './householdFurnish';
import { roomFurnishingsReachable } from './buildingLayoutRepair';
import { householdLivingGeometryIssues } from './householdLivingPlan';
import { ruralFamilyMissingBeds, ruralFamilyMissingSeats, ruralFamilyPrivateAccessIssues } from './ruralFamilyLayout';
import { roomWithCells } from './stairLayout';
import { buildWalls } from './walls';
import { placeActivityStations } from './activityPositions';
import type { OccupantStation } from './occupancy';

export interface ExcavatedHomeInput {
  buildingId: number;
  seedPath: SeedPath;
  type: BuildingType;
  household: HouseholdBrief;
  /** Actual child ages order nearby shared bedrooms; unknown ages refuse. */
  ageByTag: Readonly<Record<string, number>>;
  maxWidthFt: number;
  maxDepthFt: number;
  clearHeightFt: number;
  /** A source design envelope; native bodies/camera still require measurement. */
  body: { walkingWidthM: number; heightM: number };
  /** Explicit culture/household exceptions, with all resident tags exactly once. */
  sleepingGroups?: readonly (readonly string[])[];
  sharingReason?: string;
}

export interface ExcavatedHomeProposal {
  recipe: 'excavated-spine-home-v1';
  status: 'proposal';
  plan: BlueprintPlan;
  clearHeightFt: number;
  body: ExcavatedHomeInput['body'];
  sleepingPolicy: string;
  /** Existing static standing allocator only; these are not live daily routines or seated poses. */
  sharedStandingCapacity: Record<'meal' | 'hearthside', Array<{ slotTag: string; xFt: number; yFt: number }>>;
  /** Intent only: physical vents, water/drainage and safe heat remain mandatory. */
  requiredUtilities: readonly ['fresh-air', 'hearth-exhaust', 'water-and-drainage'];
}
export type ExcavatedHomeResult =
  | { ok: true; proposal: ExcavatedHomeProposal }
  | { ok: false; reason: 'invalid-input' | 'unknown-child-age' | 'unsupported-body-opening' | 'insufficient-furnished-space'; issues?: string[] };

type Demand = { purpose: RoomPurpose; tags?: string[]; streetFacing?: boolean };
const cells = (x: number, y: number, w: number, h: number) => Array.from({ length: w * h }, (_, i) => ({ cx: x + i % w, cy: y + Math.floor(i / w) }));

/** Keep the original household ordering; only the room-program copy is sorted. */
function demandsFor(input: ExcavatedHomeInput): Demand[] {
  const brief = input.household;
  const ordered = { ...brief, slots: [...brief.slots].sort((a, b) => a.role.localeCompare(b.role) ||
    (a.role === 'child' ? input.ageByTag[a.tag] - input.ageByTag[b.tag] : 0) || a.tag.localeCompare(b.tag)) };
  // This strategy's shared headline is a hall, just like a cottage. Passing
  // 'smithy' here would suppress the forge demand before this new layout had
  // supplied it; the original building type is still retained on the plan.
  // 'Child' is a relationship, not necessarily a juvenile. The source's age
  // band (which already accounts for its people) controls this privacy rule;
  // do not impose one numerical adulthood threshold on every ancestry.
  const adultChildren = ordered.slots.filter(slot => slot.role === 'child' && slot.ageBand !== 'child');
  const adultChildTags = new Set(adultChildren.map(slot => slot.tag));
  const program = programForBrief('cottage', { ...ordered, slots: ordered.slots.filter(slot => !adultChildTags.has(slot.tag)) });
  const groups = input.sleepingGroups?.map(group => [...group]) ?? [
    ...program.bedrooms.map(room => room.slotTags),
    ...adultChildren.map(slot => [slot.tag]),
    ...ordered.slots.filter(slot => slot.role === 'servant').map(slot => [slot.tag]),
  ];
  const extras = program.groundExtra.map(slot => slot.purpose)
    .filter(purpose => purpose !== 'servant-room').map(purpose => purpose === 'solar' ? 'study' as const : purpose);
  // Underground wealth can fund a study; it cannot invent daylight for a solar.
  const work = [...new Set(extras)].filter(purpose => purpose !== 'kitchen');
  if (brief.worksAtHome && brief.trade === 'farmer') work.push('storage');
  const trade = work.map(purpose => ({ purpose, streetFacing: program.tradeDemands.some(d => d.purpose === purpose && d.streetFacing) }));
  return [...trade.filter(d => d.streetFacing), { purpose: 'hall' }, { purpose: 'kitchen' },
    ...trade.filter(d => !d.streetFacing), { purpose: 'pantry' },
    ...groups.map(tags => ({ purpose: tags.every(tag => brief.slots.find(s => s.tag === tag)?.role === 'servant') ? 'servant-room' as const : 'bedroom' as const, tags }))];
}

/** All required rooms and furnishings survive or the complete proposal refuses. */
export function proposeExcavatedHome(input: ExcavatedHomeInput): ExcavatedHomeResult {
  const brief = input.household;
  if (!Number.isSafeInteger(input.buildingId) || input.buildingId < 0 || !input.seedPath || !brief.homeId ||
      !['cottage', 'farmstead', 'townhouse', 'manor', 'shop', 'workshop', 'smithy'].includes(input.type) ||
      brief.residential === false || !brief.slots.length || brief.slots.length > 16 ||
      new Set(brief.slots.map(s => s.tag)).size !== brief.slots.length || brief.slots.some(s => !s.tag || s.tag.includes(',')) ||
      ![input.maxWidthFt, input.maxDepthFt, input.clearHeightFt, input.body.walkingWidthM, input.body.heightM].every(v => Number.isFinite(v) && v > 0)) {
    return { ok: false, reason: 'invalid-input' };
  }
  if (brief.slots.some(s => s.role === 'child' && (!Number.isFinite(input.ageByTag[s.tag]) || input.ageByTag[s.tag] < 0))) {
    return { ok: false, reason: 'unknown-child-age' };
  }
  if (input.sleepingGroups) {
    const tags = input.sleepingGroups.flat();
    if (!input.sharingReason?.trim() || input.sleepingGroups.some(g => g.length < 1 || g.length > 4) ||
        tags.length !== brief.slots.length || new Set(tags).size !== tags.length || tags.some(tag => !brief.slots.some(s => s.tag === tag))) {
      return { ok: false, reason: 'invalid-input' };
    }
  }
  const bodyWidth = Math.max(1.2, input.body.walkingWidthM);
  // Share opening rounding with measured surface entrances. This keeps the
  // chamber generator's existing 4.5-foot minimum and five-foot bay limit.
  const doorWidth = openingWidthFt(bodyWidth, 4.5);
  if (doorWidth === undefined) return { ok: false, reason: 'unsupported-body-opening' };
  if (metersFromFeet(input.clearHeightFt) < input.body.heightM + 0.3) return { ok: false, reason: 'insufficient-furnished-space', issues: ['headroom'] };
  const demands = demandsFor(input);
  const rng = rngFromPath(streamPath(input.seedPath, 'excavated-spine-home-v1'));
  // Side variation never changes room demand, household identity or total beds.
  const flip = rng.nextInt(0, 2) === 1;
  const base = brief.wealth === 'wealthy' ? 4 : brief.wealth === 'common' ? 3 : 2;
  const rows = Math.ceil(demands.length / 2);
  let lastIssues = ['envelope'];
  for (let growth = 0; growth <= 2; growth++) {
    const wing = base + growth;
    const bay = 3 + growth;
    const spine = 2; // Ten feet remains distinct from a doorway's single-person opening.
    const cols = wing * 2 + spine;
    const depth = rows * bay;
    if (cols * 5 > input.maxWidthFt || depth * 5 > input.maxDepthFt) continue;
    const room = (id: number, purpose: RoomPurpose, owned: ReturnType<typeof cells>, tags?: string[]) => roomWithCells({
      id, purpose, cells: [], area: 0, anchor: owned[0], bbox: { x: 0, y: 0, w: 0, d: 0 },
      isMain: purpose === 'hall', isCorridor: purpose === 'corridor', ...(tags ? { forSlot: tags.join(',') } : {}),
    }, owned);
    const rooms: BlueprintRoom[] = [room(0, 'corridor', cells(wing, 0, spine, depth))];
    const doors: BlueprintDoor[] = [{ a: EXTERIOR, b: 0, x: (wing + 0.5) * 5, y: 0,
      axis: 'x', isEntry: true, openDir: { nx: 0, ny: 1 }, swingInto: 0, clearWidthFt: doorWidth }];
    for (let index = 0; index < rows * 2; index++) {
      const demand: Demand = demands[index] ?? { purpose: 'storage' };
      const side = (index % 2 + (flip ? 1 : 0)) % 2;
      const row = Math.floor(index / 2);
      const id = index + 1;
      rooms.push(room(id, demand.purpose, cells(side === 0 ? 0 : wing + spine, row * bay, wing, bay), demand.tags));
      doors.push({ a: 0, b: id, x: (side === 0 ? wing : wing + spine) * 5,
        y: (row * bay + Math.floor(bay / 2) + 0.5) * 5, axis: 'y', isEntry: false,
        openDir: { nx: side === 0 ? -1 : 1, ny: 0 }, swingInto: id, clearWidthFt: doorWidth });
    }
    rooms.find(r => r.purpose === 'hall')!.mealForSlot = brief.slots.map(s => s.tag).join(',');
    const grid = Array.from({ length: depth }, () => Array<number>(cols).fill(-1));
    for (const r of rooms) for (const c of r.cells) grid[c.cy][c.cx] = r.id;
    const path = childSeedPath(input.seedPath, 'excavated-spine-home-v1');
    const masonry = buildWalls(path, grid, doors, rooms);
    const floor: BlueprintFloor = { level: 0, rooms, doors, walls: masonry.walls, wallRuns: masonry.wallRuns, windows: [], furnishings: [] };
    const options = { walkingWidthM: bodyWidth, walkingGridStepFt: 0.5 as const, reserveDoorSweeps: true,
      reachAllFurniture: true, compactBeds: true, seatingTrials: 4 };
    furnishHouseholdBuilding([floor], new Set(), brief.slots.filter(s => s.role === 'servant').length, options);
    // The shared legacy servant recipe adds a filler bed even in an individual
    // staff room. Here sleeping groups are explicit: retain their full-size
    // beds, but do not invent extra occupants/capacity or a spare-bed program.
    // This is a new proposal, before manifests or saved indices exist.
    for (const r of rooms.filter(r => r.forSlot)) {
      let retained = 0;
      const required = r.forSlot!.split(',').length;
      floor.furnishings = floor.furnishings.filter(piece => piece.roomId !== r.id || piece.kind !== 'bed' || retained++ < required);
    }
    furnishHouseholdSeating([floor], new Set(), brief.slots.filter(s => s.role === 'servant').length, brief.slots.length, options);
    const plan: BlueprintPlan = { buildingId: input.buildingId, type: input.type, household: structuredClone(brief),
      widthFt: cols * 5, depthFt: depth * 5, footprintCells: cells(0, 0, cols, depth), floors: [floor], stairs: [],
      doorLeafProfile: 'private-room-leaves-v1', frontage: { side: 'minY', entryX: doors[0].x, entryY: 0 },
      masses: [{ kind: 'main', x: 0, y: 0, w: cols, h: depth }] };
    const issues = [...householdLivingGeometryIssues(plan), ...ruralFamilyPrivateAccessIssues(plan)];
    if (ruralFamilyMissingBeds(plan)) issues.push('sleeping capacity');
    if (ruralFamilyMissingSeats(plan)) issues.push('shared seating');
    const hall = rooms.find(r => r.purpose === 'hall')!;
    const hallSeats = floor.furnishings.filter(p => p.roomId === hall.id).reduce((count, p) => count + (p.kind === 'bench' ? 2 : p.kind === 'chair' ? 1 : 0), 0);
    if (hallSeats < brief.slots.length) issues.push('family seats in shared hall');
    const sharedStandingCapacity: ExcavatedHomeProposal['sharedStandingCapacity'] = { meal: [], hearthside: [] };
    for (const activity of ['meal', 'hearthside'] as const) {
      const furnishingIndex = floor.furnishings.findIndex(p => p.roomId === hall.id && p.kind === (activity === 'meal' ? 'table' : 'hearth'));
      const stations: OccupantStation[] = brief.slots.map((_, memberIndex) => ({ memberIndex, hour: activity === 'meal' ? 7 : 20,
        where: 'home', activity, level: 0, roomId: hall.id, furnishingIndex }));
      placeActivityStations(plan, stations, brief.slots);
      for (const station of stations) {
        if (station.standingIssue || !station.standingPosition) issues.push('shared ' + activity + ' capacity');
        else sharedStandingCapacity[activity].push({ slotTag: brief.slots[station.memberIndex].tag, ...station.standingPosition });
      }
    }
    for (const r of rooms) {
      if (!roomFurnishingsReachable(floor, r.id, 0.5, bodyWidth)) issues.push('body route ' + r.id);
      const kinds = floor.furnishings.filter(p => p.roomId === r.id).map(p => p.kind);
      for (const required of furnishingRecipeKinds(r.purpose).core) {
        if (required === 'bed' && r.forSlot) continue; // Exact assigned bed counts were checked above.
        if (!kinds.includes(required)) issues.push('missing ' + required + ' in ' + r.purpose);
      }
    }
    if (!issues.length) return { ok: true, proposal: { recipe: 'excavated-spine-home-v1', status: 'proposal', plan,
      clearHeightFt: input.clearHeightFt, body: { ...input.body },
      sharedStandingCapacity,
      sleepingPolicy: input.sleepingGroups ? input.sharingReason!.trim() : 'existing-brief-family-program, children ordered by known age; individual staff rooms',
      requiredUtilities: ['fresh-air', 'hearth-exhaust', 'water-and-drainage'] } };
    lastIssues = [...new Set(issues)];
  }
  return { ok: false, reason: 'insufficient-furnished-space', issues: lastIssues };
}
