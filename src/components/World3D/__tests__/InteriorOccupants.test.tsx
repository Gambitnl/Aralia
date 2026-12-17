/**
 * @file InteriorOccupants.test.tsx
 * Living-interiors occupant layer. Covers the load-bearing PURE resolver
 * (occupantScenePosition) — an occupant's scene position at a given hour, or
 * null when the member is OUT that hour. The station is authored in plan feet
 * (blueprint frame, 0 = min corner); the resolver maps it through the shared
 * planFeetToSiteLocal → siteLocalToScene transform, then lifts by storey. The
 * fractional-clock resolver is pinned as well: consecutive home stations
 * walk during the first half-hour instead of snapping at the boundary. The
 * nearby-body selector is also pinned because it protects the live scene
 * from mounting an unbounded number of marching-cubes residents in dense towns.
 */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { useFrame } from "@react-three/fiber";
import type {
  BuildingOccupantRender,
  LoadedChunk,
} from "@/systems/world3d/types";
import type { GroundAgentSceneNode } from "@/systems/worldforge/bridge/groundAgentMotion";
import type { TownRoster } from "@/systems/worldforge/roster/types";
import {
  applyInteriorOccupantMotion,
  applyInteriorResidentFrame,
  collectResidentHandoffIndex,
  collectInteriorOccupants,
  createResidentStreetSampler,
  residentAncestryIndex,
  residentLocationAtClock,
  INTERIOR_WALK_METERS_PER_SECOND,
  InteriorOccupantNameplate,
  InteriorOccupantActor,
  MAX_LIVE_INTERIOR_BODIES,
  occupantDoorScenePosition,
  occupantMotionAtClock,
  occupantScenePosition,
  readInteriorActorClock,
  residentRenderOwnerAtClock,
  selectInteriorBodyKeys,
} from "../InteriorOccupants";
import { GroundFurnishingContext } from "../GroundFurnishingContext";
import {ActorPersonalSpaceContext,ResidentPoseContext} from '../ActorPersonalSpaceContext';
import {ResidentPoseLedger} from '../residentPoseLedger';
import * as residentMotion from '../residentInteriorMotion';
import * as marketDetours from '../residentMarketDetour';
import * as routineDebugLog from '../../../utils/debugLog';
import * as physicalStreet from '../residentStreetProgress';
import {groundWalkHeight} from '../groundBuildingMotion';
import * as groundBuildingMotion from '../groundBuildingMotion';
import { streetOwnedAgentNodes } from "../streetOwnedAgents";
import * as groundMotion from '@/systems/worldforge/bridge/groundAgentMotion';
import {buildStreetGraph,frontDoorForPlot} from '@/systems/worldforge/roster/agentPath';
import type {TownPlan} from '@/systems/worldforge/artifacts';
import {
  InteriorHourProvider,
  useInteriorClockRef,
} from "../InteriorHourContext";

const frameSubscriptions = vi.hoisted(
  () =>
    [] as Array<{
      callback: () => void;
      priority: number;
    }>,
);

vi.mock("@react-three/fiber", () => ({
  useFrame: (callback: () => void, priority = 0) => {
    frameSubscriptions.push({ callback, priority });
  },
}));

vi.mock("@react-three/drei", () => ({
  Html: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));


const marketTestBody=vi.hoisted(()=>({current:null as {radiusM:number;heightM:number}|null}));
vi.mock("../OccupantFigure", () => ({ default: (props:{onBodySpace?:(body:{radiusM:number;heightM:number})=>void}) => {
  if(marketTestBody.current)props.onBodySpace?.(marketTestBody.current);return null;
} }));

// Supply native pointer fields in jsdom as well as browser coordinates. This
// exercises the same held-pointer guard used by canvas walking.
function bodyPointer(target: Element | Window, type: string, changes: Partial<PointerEvent> = {}) {
  const event = new MouseEvent(type, {bubbles: true, button: 0, clientX: 100, clientY: 100, ...changes});
  Object.defineProperties(event, {pointerId: {value: changes.pointerId ?? 1}, isPrimary: {value: changes.isPrimary ?? true}});
  fireEvent(target, event);
}

describe("resident body pointer selection", () => {
  it('lends one stable live reader to counters and removes it when the body unmounts', () => {
    const release = vi.fn(), registerResident = vi.fn((_reader: () => unknown, _ground: unknown) => release), select = vi.fn();
    const context = {origin: {x: 0, z: 0}, onResident: select, registerResident};
    const figure = {
      key: '675:b34:head', siteId: 'wf-plot-675-35',
      occ: {id: 81, householdMemberId: 'b34:head', ageBand: 'adult', body: {}, stationsByHour: Array(24).fill(null)},
      frame: {widthFt: 30, depthFt: 30}, placement: {gx: 0, gz: 0, rotationY: 0, doorZSign: -1},
      surfaceY: 0, doorPosition: {x: 0, y: 0, z: 0},
    } as React.ComponentProps<typeof InteriorOccupantActor>['figure'];
    const view = (clock: number, ground?: React.ComponentProps<typeof InteriorOccupantActor>['ground']) => <GroundFurnishingContext.Provider value={context}>
      <InteriorOccupantActor figure={figure} clockRef={{current: clock}} ground={ground}/>
    </GroundFurnishingContext.Provider>;
    const rendered = render(view(12));
    expect(registerResident).toHaveBeenCalledOnce();
    const reader = registerResident.mock.calls[0][0] as () => unknown;
    expect(reader()).toBeNull(); // Mounted hidden actors cannot staff counters.
    rendered.rerender(view(13));
    expect(registerResident).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
    const nextGround = {} as NonNullable<React.ComponentProps<typeof InteriorOccupantActor>['ground']>;
    rendered.rerender(view(13, nextGround));
    expect(release).toHaveBeenCalledOnce();
    expect(registerResident).toHaveBeenCalledTimes(2);
    expect(registerResident.mock.calls[1][1]).toBe(nextGround);
    rendered.unmount();
    expect(release).toHaveBeenCalledTimes(2);
  });
  function hoverFixture(selectable = true, street = false) {
    const select = vi.fn(), behindHover = vi.fn();
    const figure = {
      key: '675:b34:head', siteId: 'wf-plot-675-35',
      occ: {id: 81, name: 'Fenna Hartham', householdMemberId: 'b34:head', ageBand: 'adult', body: {}, stationsByHour: Array(24).fill(null)},
      frame: {widthFt: 30, depthFt: 30},
      placement: {gx: 0, gz: 0, rotationY: 0, doorZSign: -1}, surfaceY: 0,
      doorPosition: {x: 0, y: 0, z: 0},
    } as React.ComponentProps<typeof InteriorOccupantActor>['figure'];
    document.body.style.cursor = 'auto';
    const rendered = render(<div onPointerOver={behindHover}>
      <GroundFurnishingContext.Provider value={{origin: {x: 0, z: 0}, onResident: selectable ? select : undefined}}>
        <InteriorOccupantActor figure={figure} clockRef={{current: 15}} streetMotion={street ? () => null : undefined} />
      </GroundFurnishingContext.Provider>
    </div>);
    return {...rendered, body: rendered.container.querySelector('group')!, select, behindHover};
  }

  it('blocks a furnishing hover behind the same resident that consumes the primary click', () => {
    const f = hoverFixture();
    fireEvent.pointerOver(f.body);
    expect(f.behindHover).not.toHaveBeenCalled();
    expect(f.select).not.toHaveBeenCalled();
    expect(document.body.style.cursor).toBe('pointer');
    fireEvent.pointerOut(f.body);
    expect(document.body.style.cursor).toBe('auto');
  });

  it('cleans up its active body cursor when that resident unmounts', () => {
    const f = hoverFixture();
    fireEvent.pointerOver(f.body);expect(document.body.style.cursor).toBe('pointer');f.unmount();
    expect(document.body.style.cursor).toBe('auto');
  });

  it('leaves hover available when the resident has no interaction callback', () => {
    const f = hoverFixture(false);
    fireEvent.pointerOver(f.body);
    expect(f.behindHover).toHaveBeenCalledOnce();
    expect(document.body.style.cursor).toBe('auto');
    expect(f.select).not.toHaveBeenCalled();
  });

  it('does not consume hover for an unadmitted street resident', () => {
    const f = hoverFixture(true, true);
    fireEvent.pointerOver(f.body);
    expect(f.behindHover).toHaveBeenCalledOnce();
    expect(document.body.style.cursor).toBe('auto');
    expect(f.select).not.toHaveBeenCalled();
  });

  it('does not meet a resident during a camera drag, including a return to the starting point', () => {
    const f = hoverFixture();
    bodyPointer(f.body, 'pointerdown');
    expect(f.select).not.toHaveBeenCalled();
    bodyPointer(window, 'pointermove', {clientX: 180});
    bodyPointer(window, 'pointermove');
    bodyPointer(f.body, 'pointerup');
    expect(f.select).not.toHaveBeenCalled();
    // A later deliberate tap still works; the canceled drag grants no meeting.
    bodyPointer(f.body, 'pointerdown'); bodyPointer(f.body, 'pointerup');
    expect(f.select).toHaveBeenCalledOnce();
  });

  it('drops interrupted, mismatched and off-body releases and cleans active listeners', () => {
    const f = hoverFixture(), remove = vi.spyOn(window, 'removeEventListener');
    for (const interrupt of ['pointercancel', 'blur']) {
      bodyPointer(f.body, 'pointerdown'); fireEvent(window, new Event(interrupt)); bodyPointer(f.body, 'pointerup');
    }
    bodyPointer(f.body, 'pointerdown'); bodyPointer(f.body, 'pointerup', {pointerId: 2});
    bodyPointer(f.body, 'pointerdown'); bodyPointer(window, 'pointerup'); bodyPointer(f.body, 'pointerup');
    bodyPointer(f.body, 'pointerdown'); bodyPointer(window, 'pointerdown', {button: 2}); bodyPointer(f.body, 'pointerup');
    expect(f.select).not.toHaveBeenCalled();
    bodyPointer(f.body, 'pointerdown'); f.unmount();
    expect(remove.mock.calls.some(([name]) => String(name) === 'pointermove')).toBe(true);
    remove.mockRestore();
  });

  it('leaves camera buttons free while primary selection still consumes its pointer', () => {
    const select = vi.fn(), camera = vi.fn();
    const figure = {
      key: '675:b151:head', siteId: 'wf-plot-675-156',
      occ: {id: 999, name: 'Roban Westsmith', householdMemberId: 'b151:head', ageBand: 'adult', body: {}, stationsByHour: Array(24).fill(null)},
      frame: {widthFt: 30, depthFt: 30},
      placement: {gx: 0, gz: 0, rotationY: 0, doorZSign: -1}, surfaceY: 0,
      doorPosition: {x: 0, y: 0, z: 0},
    } as React.ComponentProps<typeof InteriorOccupantActor>['figure'];
    const {container} = render(<div onPointerDown={camera}>
      <GroundFurnishingContext.Provider value={{origin: {x: 0, z: 0}, onResident: select}}>
        <InteriorOccupantActor figure={figure} clockRef={{current: 15}} />
      </GroundFurnishingContext.Provider>
    </div>);
    const body = container.querySelector('group')!;
    for (const button of [2, 1]) fireEvent(body, new MouseEvent('pointerdown', {bubbles: true, button}));
    expect(select).not.toHaveBeenCalled();
    expect(camera).toHaveBeenCalledTimes(2);
    bodyPointer(body, 'pointerdown');
    expect(select).not.toHaveBeenCalled();
    bodyPointer(body, 'pointerup');
    expect(select).toHaveBeenCalledOnce();
    expect(camera).toHaveBeenCalledTimes(2);
  });
});

describe("InteriorOccupantNameplate", () => {
  it('offers a real selection and removes absent residents from pointer and keyboard use', () => {
    const occupant = {id: 999, name: 'Bryn Hartdown', body: {}, stationsByHour: []} as unknown as BuildingOccupantRender;
    const select = vi.fn(), groundPick = vi.fn(); let visible = true;
    render(<div onPointerDown={groundPick}><InteriorOccupantNameplate occupant={occupant} onSelect={select} readVisible={() => visible} /></div>);
    const label = screen.getByTestId('interior-occupant-name-999');
    act(() => frameSubscriptions.at(-1)!.callback());
    expect(label).not.toHaveAttribute('hidden');
    fireEvent.pointerDown(label);
    expect(groundPick).not.toHaveBeenCalled();
    fireEvent.click(label); expect(select).toHaveBeenCalledOnce();
    visible = false;
    act(() => frameSubscriptions.at(-1)!.callback());
    expect(label).toHaveAttribute('hidden');
  });
  it('keeps a street name visible without offering an unadmitted building conversation', () => {
    const occupant={id:4,name:'Mara Ashford',ageBand:'adult',body:{} as never,stationsByHour:[]} satisfies BuildingOccupantRender;
    const select=vi.fn();let selectable=false;
    render(<InteriorOccupantNameplate occupant={occupant} onSelect={select} readVisible={()=>true} readSelectable={()=>selectable}/>);
    const label=screen.getByTestId('interior-occupant-name-4');
    act(()=>frameSubscriptions.at(-1)!.callback());
    expect(label).not.toHaveAttribute('hidden');
    expect(label).toBeDisabled();
    expect(label).toHaveAccessibleName('Mara Ashford');
    fireEvent.click(label);expect(select).not.toHaveBeenCalled();
    selectable=true;act(()=>frameSubscriptions.at(-1)!.callback());
    expect(label).toBeEnabled();expect(label).toHaveAccessibleName('Meet Mara Ashford');
  });

  it("visibly binds the baked full name and household identity to one body id", () => {
    const occupant = {
      id: 27,
      name: "Mara Ashford",
      householdMemberId: "owner-home:servant:0",
      ageBand: "adult",
      body: {} as never,
      stationsByHour: Array(24).fill(null),
    } satisfies BuildingOccupantRender;

    render(<InteriorOccupantNameplate occupant={occupant} />);

    const label = screen.getByTestId("interior-occupant-name-27");
    expect(label).toHaveTextContent("Mara Ashford");
    expect(label).toHaveAttribute(
      "data-household-member-id",
      "owner-home:servant:0",
    );
  });
});

describe("occupantScenePosition", () => {
  it("returns null when the occupant is OUT that hour", () => {
    const occ = {
      id: 1,
      ageBand: "adult",
      body: {} as never,
      stationsByHour: Array(24).fill(null),
    } as unknown as BuildingOccupantRender;
    expect(
      occupantScenePosition(
        occ,
        12,
        { widthFt: 20, depthFt: 30 },
        { gx: 0, gz: 0, rotationY: 0, doorZSign: -1 },
        0,
      ),
    ).toBeNull();
  });

  it("maps a home station through plan-feet then placement", () => {
    const stations = Array(24).fill(null);
    stations[2] = { xFt: 10, yFt: 15, level: 0, activity: "sleeping" };
    const occ = {
      id: 1,
      ageBand: "adult",
      body: {} as never,
      stationsByHour: stations,
    } as unknown as BuildingOccupantRender;
    // Center of a 20ft x 30ft frame → site-local (0,0) → scene (gx,gz).
    // y = surfaceY + level * STOREY_M = 1.0 + 0 * 3.
    const pos = occupantScenePosition(
      occ,
      2,
      { widthFt: 20, depthFt: 30 },
      { gx: 5, gz: 7, rotationY: 0, doorZSign: -1 },
      1.0,
    );
    expect(pos).toEqual({ x: 5, y: 1.0, z: 7 });
  });

  it("lifts an upper-floor station by one storey per level", () => {
    const stations = Array(24).fill(null);
    stations[8] = { xFt: 10, yFt: 15, level: 1, activity: "working" };
    const occ = {
      id: 2,
      ageBand: "adult",
      body: {} as never,
      stationsByHour: stations,
    } as unknown as BuildingOccupantRender;
    const pos = occupantScenePosition(
      occ,
      8,
      { widthFt: 20, depthFt: 30 },
      { gx: 5, gz: 7, rotationY: 0, doorZSign: -1 },
      1.0,
    );
    // level 1 → surfaceY (1.0) + 1 * STOREY_M (3) = 4.0.
    expect(pos).toEqual({ x: 5, y: 4.0, z: 7 });
  });

  it("wraps the hour into 0-23 before indexing the station table", () => {
    const stations = Array(24).fill(null);
    stations[2] = { xFt: 10, yFt: 15, level: 0, activity: "sleeping" };
    const occ = {
      id: 3,
      ageBand: "adult",
      body: {} as never,
      stationsByHour: stations,
    } as unknown as BuildingOccupantRender;
    // 26 wraps to 2; -22 wraps to 2. Both resolve the 02:00 station.
    const placement = { gx: 5, gz: 7, rotationY: 0, doorZSign: -1 } as const;
    const frame = { widthFt: 20, depthFt: 30 };
    expect(occupantScenePosition(occ, 26, frame, placement, 1.0)).toEqual({
      x: 5,
      y: 1.0,
      z: 7,
    });
    expect(occupantScenePosition(occ, -22, frame, placement, 1.0)).toEqual({
      x: 5,
      y: 1.0,
      z: 7,
    });
  });

  it("applies the site placement (offset frame maps a corner station off-origin)", () => {
    const stations = Array(24).fill(null);
    // Min corner of the frame (0,0 ft) → site-local (-w/2,-d/2) meters.
    stations[3] = { xFt: 0, yFt: 0, level: 0, activity: "idle" };
    const occ = {
      id: 4,
      ageBand: "adult",
      body: {} as never,
      stationsByHour: stations,
    } as unknown as BuildingOccupantRender;
    const FT = 0.3048;
    const pos = occupantScenePosition(
      occ,
      3,
      { widthFt: 20, depthFt: 30 },
      { gx: 0, gz: 0, rotationY: 0, doorZSign: -1 },
      0,
    )!;
    // local x = (0 - 10) * FT = -10 FT; local z = (0 - 15) * FT = -15 FT.
    // doorZSign -1 → lz = localZ * 1 = -15 FT; no rotation → scene = local.
    expect(pos.x).toBeCloseTo(-10 * FT, 6);
    expect(pos.z).toBeCloseTo(-15 * FT, 6);
    expect(pos.y).toBe(0);
  });
});

describe("occupantMotionAtClock", () => {
  /** Build a resident with two different consecutive in-house stations. */
  const movingOccupant = (): BuildingOccupantRender => {
    const stations = Array(24).fill(null);
    stations[7] = { xFt: 5, yFt: 15, level: 0, activity: "sleeping" };
    stations[8] = { xFt: 15, yFt: 15, level: 0, activity: "working" };
    return {
      id: 8,
      ageBand: "adult",
      body: {} as never,
      stationsByHour: stations,
    } as unknown as BuildingOccupantRender;
  };

  const frame = { widthFt: 20, depthFt: 30 };
  const placement = { gx: 0, gz: 0, rotationY: 0, doorZSign: -1 } as const;

  it("starts the new hour at the previous station and walks toward the destination", () => {
    const start = occupantMotionAtClock(
      movingOccupant(),
      8,
      frame,
      placement,
      0,
    )!;
    const halfway = occupantMotionAtClock(
      movingOccupant(),
      8 + (10 * .3048 / INTERIOR_WALK_METERS_PER_SECOND / 3600) / 2,
      frame,
      placement,
      0,
    )!;

    // The 07:00 and 08:00 stations sit five feet left/right of the frame
    // center. Halfway through the walk, the resident crosses that center.
    expect(start.position.x).toBeCloseTo(-5 * 0.3048, 6);
    expect(start.moving).toBe(true);
    expect(halfway.position.x).toBeCloseTo(0, 6);
    expect(halfway.moving).toBe(true);
    expect(halfway.rotationY).toBeCloseTo(Math.PI / 2, 6);
  });

  it("settles at the current station within seconds rather than spending half an hour crossing the room", () => {
    const settled = occupantMotionAtClock(
      movingOccupant(),
      8 + 10 / 3600,
      frame,
      placement,
      0,
    )!;

    expect(settled.position.x).toBeCloseTo(5 * 0.3048, 6);
    expect(settled.moving).toBe(false);
    expect(settled.rotationY).toBe(placement.rotationY);
  });

  it("does not invent an interior route when the previous slot was OUT", () => {
    const occ = movingOccupant();
    occ.stationsByHour[7] = null;
    const arrived = occupantMotionAtClock(occ, 8.1, frame, placement, 0)!;

    // Exterior travel belongs to the street-agent route. Once the household
    // schedule says HOME, the interior figure appears at its real station.
    expect(arrived.position.x).toBeCloseTo(5 * 0.3048, 6);
    expect(arrived.moving).toBe(false);
  });

  it("remains absent when the current schedule slot is OUT", () => {
    const occ = movingOccupant();
    occ.stationsByHour[8] = null;
    expect(occupantMotionAtClock(occ, 8.1, frame, placement, 0)).toBeNull();
  });

  it("hands the resident through the canonical door on leaving and entering", () => {
    const occ = movingOccupant();
    occ.stationsByHour[8] = null;
    occ.stationsByHour[9] = {
      xFt: 15,
      yFt: 15,
      level: 0,
      activity: "hearthside",
    };
    const door = occupantDoorScenePosition(frame, placement, 0);
    const start = occupantScenePosition(occ, 7, frame, placement, 0)!;
    const seconds = Math.hypot(door.x - start.x, door.y - start.y, door.z - start.z) / INTERIOR_WALK_METERS_PER_SECOND;
    const leaving = occupantMotionAtClock(occ, 8 - seconds / 7200, frame, placement, 0, door)!;
    const entering = occupantMotionAtClock(occ, 9, frame, placement, 0, door)!;

    expect(leaving.position.z).toBeCloseTo(door.z / 2, 6);
    expect(occupantMotionAtClock(occ, 7.75, frame, placement, 0, door)!.position).toEqual(start);
    expect(leaving.moving).toBe(true);
    expect(entering.position).toEqual(door);
    expect(entering.moving).toBe(true);
    expect(residentRenderOwnerAtClock(occ, 7.999)).toBe("interior");
    expect(residentRenderOwnerAtClock(occ, 8)).toBe("street");
    expect(residentRenderOwnerAtClock(occ, 9)).toBe("interior");
  });
});

describe("resident handoff ownership", () => {
  const joinedOccupant = (): BuildingOccupantRender => {
    const stations = Array(24).fill(null);
    stations[7] = { xFt: 10, yFt: 15, level: 0, activity: "meal" };
    return {
      burgId: 314,
      id: 4,
      name: "Mara Ashford",
      householdMemberId: "home-10:head",
      ageBand: "adult",
      body: {} as never,
      stationsByHour: stations,
    };
  };

  const loadedWith = (occupants: BuildingOccupantRender[]): LoadedChunk[] =>
    ([
      {
        cx: 0,
        cy: 0,
        lod: "full",
        bundle: {
          cx: 0,
          cy: 0,
          terrain: {} as never,
          sites: [
            {
              id: "wf-plot-314-10",
              kind: "ruin",
              localX: 0,
              localZ: 0,
              surfaceY: 0,
              radius: 1,
              walled: false,
              occupants,
            },
          ],
        },
      },
    ] as LoadedChunk[]);

  it.each([
    {level:0, base:4.4448900108667075, floorBase:0},
    {level:0, base:3.157248, floorBase:0},
    {level:1, base:4.4448900108667075, floorBase:3.048},
    {level:-1, base:4.4448900108667075, floorBase:-3.048},
  ])('supports level $level on its source slab rather than the building datum ($base)', ({level,base,floorBase})=>{
    const occ=joinedOccupant();occ.stationsByHour[7]!.level=level;
    const before=structuredClone(occ),loaded=loadedWith([occ]),site=loaded[0].bundle.sites[0];
    Object.assign(site,{surfaceY:base,interiorWidthFt:20,interiorDepthFt:30,rotationY:.7,doorZSign:1});
    site.parts=[-3.048,0,3.048].map(baseY=>({x:0,z:0,w:8,d:10,h:.12192,baseY,colorHex:'#9a8a72',walkSurface:'floor' as const}));
    // A tall cupboard and an overhead floor must not become this person's floor.
    site.parts.push({x:0,z:0,w:8,d:10,h:2,baseY:0,colorHex:'#654321'});
    const f=collectInteriorOccupants(loaded,{x:0,z:0})[0];
    const legacy=occupantScenePosition(occ,7,{widthFt:20,depthFt:30},f.placement,base)!;
    const position=occupantScenePosition(f.occ,7,f.frame,f.placement,f.surfaceY)!;
    expect(position.y).toBeCloseTo(base+floorBase+.12192,10);
    expect({x:position.x,z:position.z}).toEqual({x:legacy.x,z:legacy.z});
    expect(f.key).toBe('314:home-10:head');expect(f.occ).toBe(occ);expect(occ).toEqual(before);
    expect(occupantMotionAtClock(f.occ,7.5,f.frame,f.placement,f.surfaceY)?.position).toEqual(position);
  });

  it('samples the joined source person on the street without substituting a model or mutating inputs', () => {
    const occupant={...joinedOccupant(),race:'Human'},loaded=loadedWith([occupant]);
    const roster:TownRoster={burgId:314,occupants:[{id:4,name:occupant.name,householdMemberId:occupant.householdMemberId,
      ageBand:'adult',occupation:'resident',homePlotId:10}]};
    const ground={rosters:[roster],cols:2,rows:2,heights:new Float32Array(4).fill(.5),buildings:[]} as unknown as Parameters<typeof createResidentStreetSampler>[0];
    const before=JSON.stringify({loaded,roster});
    const spy=vi.spyOn(groundMotion,'groundAgentScenePositions').mockImplementation((_ground,clock)=>[{
      burgId:314,occupantId:4,name:occupant.name,xM:10+(clock-8)*3600*1.2,zM:20,moving:true,outdoors:true,
      activity:'home',gridX:0,gridY:0,surfaceY:3.5,
    }]);
    try {
      const sample=createResidentStreetSampler(ground,loaded,{x:5,z:7});
      const moving=sample('314:home-10:head',8)!;
      expect(moving.position).toEqual({x:5,y:9,z:13});
      expect(moving.rotationY).toBeCloseTo(Math.PI/2,10);
      expect(moving.moving).toBe(true);
      expect(sample('314:home-10:head',8)).toBe(moving);
      expect(spy).toHaveBeenCalledTimes(2); // current route and heading look-ahead, shared by all actors
      expect(sample('315:home-10:head',8)).toBeNull();
      const ancestry=residentAncestryIndex([roster],collectResidentHandoffIndex(loaded));
      expect([...ancestry]).toEqual([['314:4','Human']]);
      expect(JSON.stringify({loaded,roster})).toBe(before);
      const wrong={...roster,occupants:[{...roster.occupants[0],householdMemberId:'another-person'}]};
      expect(createResidentStreetSampler({rosters:[wrong]} as typeof ground,loaded,{x:0,z:0})('314:home-10:head',8)).toBeNull();
      expect(residentAncestryIndex([{...roster,occupants:[{...roster.occupants[0],name:'Successor'}]}],collectResidentHandoffIndex(loaded)).size).toBe(0);
    } finally {spy.mockRestore();}
  });

  it('keeps workers missing an interior packet at distinct frontage waits, with normal travel and real stations unchanged',()=>{
    const plan={burgId:314,streets:[{id:1,widthFt:8,centerline:[[-20,0],[130,0]]}],plots:[
      {id:10,role:'house',footprint:[[0,0],[10,0],[10,10],[0,10]]},
      {id:20,role:'market',footprint:[[100,0],[110,0],[110,10],[100,10]]},
    ]} as unknown as TownPlan;
    const streetGraph=buildStreetGraph(plan),door=frontDoorForPlot(streetGraph,20)!;
    const first=joinedOccupant(),second={...joinedOccupant(),id:5,name:'Pell Greendown',householdMemberId:'home-11:head',stationsByHour:Array(24).fill(null)};
    const roster:TownRoster={burgId:314,occupants:[first,second].map(o=>({id:o.id,name:o.name,householdMemberId:o.householdMemberId,ageBand:'adult',occupation:'resident',homePlotId:10,employment:{plotId:20,role:'staff'}}))};
    const loaded=loadedWith([first,second]),ground={rosters:[roster],townPlans:[{burgId:314,plan,streetGraph}],boundsFeet:{x:0,y:0},cols:2,rows:2,heights:new Float32Array(4).fill(.5),buildings:[]} as unknown as Parameters<typeof createResidentStreetSampler>[0];
    const before=JSON.stringify({loaded,roster}),node={burgId:314,xM:door[0]*.3048,zM:door[1]*.3048,moving:false,outdoors:false,activity:'working',gridX:0,gridY:0,surfaceY:2} as const;
    // This actual source slab is 0.12192m above terrain: the former street
    // sampler left a doorway body below it, preventing courtesy steps.
    ground!.buildings.push({id:'frontage-slab',xM:node.xM,zM:node.zM,cornersM:[{x:node.xM-.3,z:node.zM-.3},{x:node.xM+.3,z:node.zM-.3},{x:node.xM+.3,z:node.zM+.3},{x:node.xM-.3,z:node.zM+.3}],parts:[{x:0,z:0,w:.6,d:.6,h:.12192,baseY:0,colorHex:'#aaa',walkSurface:'floor'}]} as never);
    const spy=vi.spyOn(groundMotion,'groundAgentScenePositions').mockImplementation(()=>[first,second].map(o=>({...node,occupantId:o.id,name:o.name})));
    try{
      const sample=createResidentStreetSampler(ground,loaded,{x:0,z:0});
      const a=sample('314:home-10:head',12)!,b=sample('314:home-11:head',12)!;
      expect(a.position).not.toEqual(b.position);expect(a.position.y).toBe(9);expect(a.moving).toBe(false);
      expect(Math.hypot(a.position.x-node.xM,a.position.z-node.zM)).toBeGreaterThan(.76);
      // A real current room station still owns this person; it is never
      // converted into a public wait merely because they have a staff job.
      const supported=sample('314:home-10:head',7)!.position;
      expect(supported.x).toBe(node.xM);expect(supported.z).toBe(node.zM);expect(supported.y).toBeCloseTo(9.12192,8);
      expect(JSON.stringify({loaded,roster})).toBe(before);
    }finally{spy.mockRestore();}
  });

  it("conserves population while ownership crosses the hour boundary", () => {
    const occupant = joinedOccupant();
    const handoffs = collectResidentHandoffIndex(loadedWith([occupant]));
    const roster: TownRoster = {
      burgId: 314,
      occupants: [
        {
          id: 4,
          name: occupant.name,
          householdMemberId: occupant.householdMemberId,
          ageBand: "adult",
          homePlotId: 10,
          occupation: "resident",
        },
        {
          id: 5,
          name: "Unjoined Neighbor",
          ageBand: "adult",
          homePlotId: 10,
          occupation: "resident",
        },
      ],
    };
    const nodes = roster.occupants.map(
      (member) =>
        ({
          burgId: 314,
          occupantId: member.id,
          name: member.name,
          xM: 0,
          zM: 0,
          moving: false,
          // Street-ownership input: GroundAgents passes only outdoor people.
          outdoors: true,
          activity: "home",
          gridX: 0,
          gridY: 0,
          surfaceY: 0,
        }) satisfies GroundAgentSceneNode,
    );

    const atHomeStreet = streetOwnedAgentNodes(nodes, [roster], handoffs, 7);
    const outStreet = streetOwnedAgentNodes(nodes, [roster], handoffs, 8);
    expect(atHomeStreet.map((node) => node.occupantId)).toEqual([5]);
    expect(outStreet.map((node) => node.occupantId)).toEqual([4, 5]);
    const personalStreet = streetOwnedAgentNodes(nodes, [roster], handoffs, 8,
      new Set([`${314}:${occupant.householdMemberId}`]));
    expect(personalStreet.map(node => node.occupantId)).toEqual([5]);
    const physicallyDelayed=streetOwnedAgentNodes(nodes,[roster],handoffs,7,new Set(),()=>true);
    expect(physicallyDelayed.map(node=>node.occupantId)).toEqual([4,5]);
    const onePersonalOwner=streetOwnedAgentNodes(nodes,[roster],handoffs,7,
      new Set([`${314}:${occupant.householdMemberId}`]),()=>true);
    expect(onePersonalOwner.map(node=>node.occupantId)).toEqual([5]);
    expect(atHomeStreet.length + 1).toBe(roster.occupants.length);
    expect(outStreet.length + 0).toBe(roster.occupants.length);
  });

  it("publishes the h8 override before resident actors read their owner", () => {
    const occupant = joinedOccupant();
    let observedOwner = "unread";
    frameSubscriptions.length = 0;

    const OwnerProbe = () => {
      const clockRef = useInteriorClockRef();
      useFrame(() => {
        observedOwner = residentRenderOwnerAtClock(
          occupant,
          readInteriorActorClock(clockRef),
        );
      });
      return null;
    };

    render(
      <InteriorHourProvider clock={7}>
        <OwnerProbe />
      </InteriorHourProvider>,
    );
    (window as typeof window & { __wfAgentClock?: number }).__wfAgentClock = 8;

    // Even if a renderer invokes the actor before context propagation, it must
    // read the same direct override as GroundAgents and release ownership on
    // this very first h8 frame.
    act(() => {
      frameSubscriptions.find(({ priority }) => priority === 0)?.callback();
    });
    expect(observedOwner).toBe("street");

    // The provider also runs early so its ordinary fractional ref is current
    // before the remaining default-priority consumers execute.
    act(() => {
      [...frameSubscriptions]
        .sort((left, right) => left.priority - right.priority)
        .forEach(({ callback }) => callback());
    });

    expect(frameSubscriptions.some(({ priority }) => priority === -100)).toBe(
      true,
    );
    expect(observedOwner).toBe("street");
    delete (window as typeof window & { __wfAgentClock?: number })
      .__wfAgentClock;
  });

  it('retains home and work on one person, with the street owning the measured commute', () => {
    const home = joinedOccupant();
    const workStations: BuildingOccupantRender['stationsByHour'] = Array(24).fill(null);
    workStations[8] = {xFt: 10, yFt: 15, level: 0, activity: 'work'};
    const work = {...home, stationsByHour: workStations, interiorOwnedByHour: workStations.map(Boolean),
      interiorArrivalDelayByHour: Array.from({length:24}, (_, hour) => hour === 8 ? .1 : 0)};
    const loaded = loadedWith([home]);
    const homeSite = loaded[0].bundle.sites[0];
    homeSite.id = 'wf-plot-314-91';
    loaded[0].bundle.sites.unshift({...homeSite, id:'wf-plot-314-1', localX:30, occupants:[work]});
    const figures = collectInteriorOccupants(loaded, {x:0,z:0});
    expect(figures).toHaveLength(1);
    expect(figures[0].locations).toHaveLength(2);
    expect(residentLocationAtClock(figures[0], 7)?.siteId).toBe('wf-plot-314-91');
    expect(residentLocationAtClock(figures[0], 8.05)).toBeNull();
    expect(residentLocationAtClock(figures[0], 8.11)?.siteId).toBe('wf-plot-314-1');
    const index = collectResidentHandoffIndex(loaded);
    const roster: TownRoster = {burgId:314, occupants:[{id:4,name:home.name,householdMemberId:home.householdMemberId,
      ageBand:'adult',homePlotId:91,workPlotId:1,occupation:'shopkeeper'}]};
    const node: GroundAgentSceneNode = {burgId:314,occupantId:4,name:home.name,xM:0,zM:0,
      gridX:0,gridY:0,surfaceY:0,moving:true,outdoors:true,activity:'working'};
    expect(streetOwnedAgentNodes([node],[roster],index,7)).toHaveLength(0);
    expect(streetOwnedAgentNodes([node],[roster],index,8.05)).toHaveLength(1);
    expect(streetOwnedAgentNodes([node],[roster],index,8.11)).toHaveLength(0);
    expect(occupantMotionAtClock(work,8.05,{widthFt:40,depthFt:40},{gx:0,gz:0,rotationY:0,doorZSign:-1},0)).toBeNull();
    expect(figures[0].key).toBe('314:home-10:head');
  });

  it("suppresses duplicate packets for the same stable household member", () => {
    const occupant = joinedOccupant();
    const duplicate = { ...occupant };
    const index = collectResidentHandoffIndex(loadedWith([occupant, duplicate]));
    expect(index.size).toBe(1);
    expect([...index.values()][0]?.stableKey).toBe("314:home-10:head");
  });

  it("chooses the same duplicate owner when replay loads chunks in reverse order", () => {
    const occupant = joinedOccupant();
    const first = loadedWith([occupant])[0]!;
    const second = {
      ...loadedWith([{ ...occupant, name: "Wrong Duplicate" }])[0]!,
      cx: 1,
      bundle: {
        ...loadedWith([{ ...occupant, name: "Wrong Duplicate" }])[0]!.bundle,
        cx: 1,
      },
    };
    const forward = collectResidentHandoffIndex([first, second]);
    const replayed = collectResidentHandoffIndex([second, first]);

    expect([...forward.values()][0]?.occupant.name).toBe("Mara Ashford");
    expect([...replayed.values()][0]?.occupant.name).toBe("Mara Ashford");
    expect([...replayed.keys()]).toEqual([...forward.keys()]);
  });

  it("keeps one R3F group mounted while visibility, transform, and gait change", () => {
    const group = {
      visible: false,
      position: { set: vi.fn() },
      rotation: { set: vi.fn() },
    };
    const motionRef = { current: { moving: false } };
    applyInteriorOccupantMotion(
      group as never,
      motionRef,
      {
        position: { x: 2, y: 3, z: 4 },
        rotationY: 1.25,
        moving: true,
      },
    );
    expect(group.visible).toBe(true);
    expect(group.position.set).toHaveBeenCalledWith(2, 3, 4);
    expect(group.rotation.set).toHaveBeenCalledWith(0, 1.25, 0);
    expect(motionRef.current.moving).toBe(true);

    applyInteriorOccupantMotion(group as never, motionRef, null);
    expect(group.visible).toBe(false);
    expect(motionRef.current.moving).toBe(false);
    expect(group.position.set).toHaveBeenCalledTimes(1);
  });

  it("advances one mounted actor set from 10 to 6 to 2 visible owners", () => {
    const motion = {
      position: { x: 1, y: 2, z: 3 },
      rotationY: 0,
      moving: false,
    };
    const actors = Array.from({ length: 10 }, (_, index) => {
      const stations = Array(24).fill({
        xFt: 5,
        yFt: 5,
        level: 0,
        activity: "work",
      });
      const interiorOwnedByHour = Array(24).fill(false);
      interiorOwnedByHour[7] = true;
      interiorOwnedByHour[8] = index < 6;
      interiorOwnedByHour[9] = index < 2;
      return {
        occupant: {
          burgId: 14,
          id: index,
          name: `Resident ${index}`,
          householdMemberId: `b1:member:${index}`,
          ageBand: "adult",
          body: {} as never,
          stationsByHour: stations,
          interiorOwnedByHour,
        } satisfies BuildingOccupantRender,
        group: {
          visible: false,
          position: { set: vi.fn() },
          rotation: { set: vi.fn() },
        },
        motionRef: { current: { moving: false } },
      };
    });

    const visibleCounts = [7, 8, 9].map((clock) => {
      for (const actor of actors) {
        applyInteriorResidentFrame(
          actor.group as never,
          actor.motionRef,
          actor.occupant,
          clock,
          motion,
        );
      }
      return actors.filter(({ group }) => group.visible).length;
    });

    // The same ten mounted groups persist; only canonical ownership changes.
    // Non-null authored work poses cannot keep a street-owned body visible.
    expect(visibleCounts).toEqual([10, 6, 2]);
    expect(actors).toHaveLength(10);
  });
});

describe("selectInteriorBodyKeys", () => {
  it('keeps a real traveller identifiable without increasing the shared body budget', () => {
    const selected=selectInteriorBodyKeys([
      {key:'idle-prior',x:8,y:0,z:0,interiorOwned:true},
      {key:'walking-person',x:2,y:0,z:0,interiorOwned:true,moving:true},
    ],{x:0,y:0,z:0},new Set(['idle-prior']),1);
    expect([...selected]).toEqual(['walking-person']);
  });

  it("keeps only the nearest bounded set in a dense town block", () => {
    // Twenty residents all fit inside the close-detail radius. Only the ten
    // nearest may receive live generated bodies; the rest remain simulated.
    const candidates = Array.from({ length: 20 }, (_, index) => ({
      key: `resident-${index}`,
      x: index + 1,
      y: 0,
      z: 0,
    }));
    const selected = selectInteriorBodyKeys(
      candidates,
      { x: 0, y: 0, z: 0 },
      new Set(),
    );

    expect(selected.size).toBe(MAX_LIVE_INTERIOR_BODIES);
    expect([...selected]).toEqual(
      Array.from({ length: 10 }, (_, index) => `resident-${index}`),
    );
  });

  it("uses a wider exit radius for an already-visible resident", () => {
    // A new body 20 m away stays hidden (outside the 18 m enter radius), while
    // an existing one at the same distance survives until it crosses 24 m.
    const candidate = [{ key: "resident", x: 20, y: 0, z: 0 }];
    expect(
      selectInteriorBodyKeys(candidate, { x: 0, y: 0, z: 0 }, new Set()).size,
    ).toBe(0);
    expect(
      selectInteriorBodyKeys(
        candidate,
        { x: 0, y: 0, z: 0 },
        new Set(["resident"]),
      ).has("resident"),
    ).toBe(true);
  });

  it("treats an overhead camera as far from ground-floor residents", () => {
    const candidate = [{ key: "resident", x: 0, y: 0, z: 0 }];
    expect(
      selectInteriorBodyKeys(candidate, { x: 0, y: 35, z: 0 }, new Set()).size,
    ).toBe(0);
  });

  it("keeps every HOME owner ahead of nearer OUT continuity actors", () => {
    const selected = selectInteriorBodyKeys(
      [
        { key: "out-near-1", x: 1, y: 0, z: 0, interiorOwned: false },
        { key: "out-near-2", x: 2, y: 0, z: 0, interiorOwned: false },
        { key: "home-far-1", x: 8, y: 0, z: 0, interiorOwned: true },
        { key: "home-far-2", x: 9, y: 0, z: 0, interiorOwned: true },
      ],
      { x: 0, y: 0, z: 0 },
      new Set(),
      2,
    );

    // A fresh selection spends its scarce slots on visible HOME residents,
    // even when OUT doorway placeholders are geometrically closer.
    expect([...selected]).toEqual(["home-far-1", "home-far-2"]);
  });

  it("admits a reached HOME actor before distant retained neighbors", () => {
    const previous = new Set(["prior-home", "prior-out"]);
    const selected = selectInteriorBodyKeys(
      [
        { key: "prior-home", x: 12, y: 0, z: 0, interiorOwned: true },
        { key: "prior-out", x: 13, y: 0, z: 0, interiorOwned: false },
        { key: "new-home", x: 1, y: 0, z: 0, interiorOwned: true },
      ],
      { x: 0, y: 0, z: 0 },
      previous,
      2,
    );

    // Retention keeps a small distance margin, not permanent ownership of a
    // slot. The reached host and visible neighbor beat an absent placeholder.
    expect([...selected]).toEqual(["new-home", "prior-home"]);
  });
});


describe('contact with the current street-owned resident body',()=>{
 it.each([true,false])('starts the detailed street model only from a measured source stance (body ready: %s)',ready=>{
  const figure=source();figure.occ.burgId=675;
  const observation={sourceIdentity:'qualified-placement-source',observedAt:'0351-01-01T14:30:00Z'};
  const ledger=new ResidentPoseLedger(()=>observation),space=new Map();
  marketTestBody.current=ready?{radiusM:.4,heightM:1.7,footprint:{minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:0}} as typeof marketTestBody.current:null;
  const ground={cols:32,rows:32,heights:Array(1024).fill(0),biomeIds:Array(1024).fill('plains'),extentMetersX:48,extentMetersZ:48,
    features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],waterBodies:[],decks:[],gatehouses:[],towns:[],buildings:[],rosters:[],occupants:[],
    rivers:[{sourceKind:'river',points:[{x:5,z:10},{x:40,z:10}],widthM:8,waterlineY:[2,2]}]} as never;
  const request=vi.spyOn(groundMotion,'groundResidentStreetRequest').mockReturnValue({kind:'ready',sourceKey:'shared-placement-origin',
    leg:{occupantId:141,memberId:figure.occ.householdMemberId!,fromPlotId:54,toPlotId:55,
      legHour:14,elapsedHours:.5,departureDelayHours:0,departed:true,route:[{xM:20,zM:1},{xM:20,zM:19}]}});
  const rendered=render(<ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
    <GroundFurnishingContext.Provider value={{origin:{x:0,z:0},residentLife:{readObservation:()=>observation}}}>
      <InteriorOccupantActor figure={figure} clockRef={{current:14.5}} ground={ground}
        streetMotion={()=>({position:{x:20,y:0,z:10},rotationY:0,moving:true})}/>
    </GroundFurnishingContext.Provider></ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>);
  try{
    const group=rendered.container.querySelector('group')!;
    Object.assign(group,{visible:false,position:{x:99,y:-2,z:99,set(x:number,y:number,z:number){this.x=x;this.y=y;this.z=z;}},rotation:{y:0,set(_x:number,y:number,_z:number){this.y=y;}}});
    const frame=frameSubscriptions.filter(s=>s.callback.length===2).at(-1)!.callback as unknown as (frame:{clock:{elapsedTime:number}},delta:number)=>void;
    act(()=>frame({clock:{elapsedTime:0}},.1));
    if(!ready){
      expect(ledger.read(figure.key)).toBeUndefined();
      expect(space.has('resident:'+figure.key)).toBe(false);
      expect((group as unknown as {visible:boolean}).visible).toBe(false);
      return;
    }
    expect(ledger.read(figure.key)).toMatchObject({xM:20,yM:0});
    expect(ledger.read(figure.key)!.zM).toBeGreaterThanOrEqual(1);
    expect(ledger.read(figure.key)!.zM).toBeLessThan(2);
    expect(ledger.readReceipt(figure.key)!.streetRoute).toEqual({sourceKey:'shared-placement-origin',nextWaypointIndex:1});
    expect(space.get('resident:'+figure.key)?.zM).toBeCloseTo(ledger.read(figure.key)!.zM);
    expect((group as unknown as {visible:boolean}).visible).toBe(true);
  }finally{rendered.unmount();request.mockRestore();marketTestBody.current=null;}
 });
 it.each([true,false])('walks the unvisited street corner only with qualified source time (source ready=%s)',ready=>{
  const figure=source(),ledger=new ResidentPoseLedger();
  figure.occ.burgId=675;figure.occ.privateDoorAccess=undefined;
  figure.occ.stationsByHour=Array(24).fill({xFt:10,yFt:10,level:0,activity:'home'});
  figure.frame.floorLevels=new Map([[0,[{x:0,z:0,w:8,d:8,h:.1}]]]);
  const ground={cols:32,rows:32,heights:Array(1024).fill(0),biomeIds:Array(1024).fill('plains'),extentMetersX:48,extentMetersZ:48,
    features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],waterBodies:[],decks:[],gatehouses:[],towns:[],buildings:[],rosters:[],occupants:[],rivers:[]} as never;
  const accepted={xM:2,zM:2,yM:groundWalkHeight(ground,{xM:2,zM:2}),yawRad:0};
  ledger.accept(figure.key,accepted);
  const body={radiusM:.4,heightM:1.7};marketTestBody.current=body;
  const space=new Map([['resident:'+figure.key,{...accepted,...body}]]);
  // The canonical route/key/clock is independently exercised by the real
  // adapter tests. Here the real actor frame and walking solver must honor
  // that first corner rather than the clock's distant destination slab.
  const target=vi.spyOn(physicalStreet,'residentStreetTarget').mockReturnValue({kind:'target',
    target:{xM:2,zM:3},cursor:{sourceKey:'qualified-test-leg',nextWaypointIndex:1},arrived:false,departed:true,
    leg:{occupantId:81,memberId:figure.occ.householdMemberId!,fromPlotId:35,toPlotId:34,
      legHour:18,elapsedHours:.5,departureDelayHours:.1,departed:true,route:[{xM:2,zM:2},{xM:2,zM:3},{xM:20,zM:3}]}});
  const rendered=render(<ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
    <GroundFurnishingContext.Provider value={{origin:{x:0,z:0},residentLife:{readObservation:()=>ready?({sourceIdentity:'qualified-test-source',observedAt:'0351-01-01T18:30:00Z'}):null}}}>
      <InteriorOccupantActor figure={figure} clockRef={{current:18.5}} ground={ground}/>
    </GroundFurnishingContext.Provider></ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>);
  try{
    const group=rendered.container.querySelector('group')!;
    Object.assign(group,{visible:true,position:{x:2,y:accepted.yM,z:2,set(x:number,y:number,z:number){this.x=x;this.y=y;this.z=z;}},rotation:{y:0,set(_x:number,y:number,_z:number){this.y=y;}}});
    const frame=frameSubscriptions.filter(s=>s.callback.length===2).at(-1)!.callback as unknown as (frame:{clock:{elapsedTime:number}},delta:number)=>void;
    for(let i=0;i<5;i++)act(()=>frame({clock:{elapsedTime:i*.1}},.1));
    expect(ledger.read(figure.key)!.xM).toBeCloseTo(2);
    if(ready)expect(ledger.read(figure.key)!.zM).toBeGreaterThan(2);
    else expect(ledger.read(figure.key)).toEqual(accepted);
    expect(ledger.read(figure.key)!.zM).toBeLessThanOrEqual(3);
    if(ready)expect(ledger.readReceipt(figure.key)!.streetRoute).toEqual({sourceKey:'qualified-test-leg',nextWaypointIndex:1});
    else{expect(ledger.readReceipt(figure.key)!.streetRoute).toBeUndefined();expect(target).not.toHaveBeenCalled();}
    expect((group as unknown as {visible:boolean}).visible).toBe(true);
  }finally{rendered.unmount();target.mockRestore();marketTestBody.current=null;}
 });
 it('records a sustained ordinary home-approach refusal once without moving the accepted body',()=>{
  const figure=source(),accepted={xM:2,yM:0,zM:2,yawRad:0},ledger=new ResidentPoseLedger();
  // Match the source facing so the existing unobstructed idle turn does not
  // obscure this fixture's separate claim about refused translation.
  figure.placement.rotationY=0;
  figure.occ.stationsByHour=Array(24).fill({xFt:10,yFt:10,level:0,activity:'home'});
  figure.frame.floorLevels=new Map([[0,[{x:0,z:0,w:8,d:8,h:.1}]]]);
  ledger.accept(figure.key,accepted);
  const body={radiusM:.4,heightM:1.7,footprint:{minXM:-.2,maxXM:.2,minZM:-.3,maxZM:.3,yawRad:0}};marketTestBody.current=body;
  const turn=vi.spyOn(groundBuildingMotion,'canGroundBodyTurn').mockReturnValue(false);
  const space=new Map([['resident:'+figure.key,{...accepted,...body}]]);
  const log=vi.spyOn(routineDebugLog,'appendDebugLog').mockImplementation(()=>{});
  // The proposed ordinary step is outside the real destination slab, so its
  // existing guard refuses before any terrain query. Diagnostics must not
  // turn that refusal into movement or flood the developer's bounded log.
  const rendered=render(<ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
    <GroundFurnishingContext.Provider value={{origin:{x:0,z:0}}}><InteriorOccupantActor figure={figure}
      clockRef={{current:18.1}} ground={{rosters:[]} as never}/></GroundFurnishingContext.Provider>
    </ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>);
  try{
    const group=rendered.container.querySelector('group')!;
    Object.assign(group,{visible:true,position:{x:2,y:0,z:2,set(x:number,y:number,z:number){this.x=x;this.y=y;this.z=z;}},rotation:{y:0,set(_x:number,y:number,_z:number){this.y=y;}}});
    const frame=frameSubscriptions.filter(s=>s.callback.length===2).at(-1)!.callback as unknown as (frame:{clock:{elapsedTime:number}},delta:number)=>void;
    for(let i=0;i<80;i++)act(()=>frame({clock:{elapsedTime:i*.1}},.1));
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('resident-route',expect.any(String),expect.objectContaining({
      residentKey:figure.key,controller:'ordinary',acceptedFeet:{xM:2,yM:0,zM:2},ordinarySlabRefused:true,destinationFloorCount:1,
    }));
    expect(ledger.read(figure.key)).toEqual(accepted);
    expect(space.get('resident:'+figure.key)).toMatchObject({xM:2,yM:0,zM:2});
    expect(turn).not.toHaveBeenCalled();
    (group as unknown as { rotation: {y:number} }).rotation.y = .5;
    act(()=>frame({clock:{elapsedTime:8}},.1));
    expect(turn).toHaveBeenCalledOnce();
    expect(ledger.read(figure.key)).toEqual({...accepted,yawRad:.5});
  }finally{rendered.unmount();turn.mockRestore();log.mockRestore();marketTestBody.current=null;}
 });
 it('holds both bodies while an occupied intermediate route is replanned and waits for acknowledgement',()=>{
  const point=(xM:number)=>({xM,yM:0,zM:0});
  const visit={id:'detour-trip',revision:0,routeIndex:1,phase:'outbound',position:point(0),shopPosition:point(0),stallPosition:point(3),
    route:[point(0),point(1),point(3)],walkMetersPerSecond:1.2,body:{radiusM:.4,heightM:1.7},sourceSignature:'actual-source'} as import('../../../types/business').BusinessMarketVisit;
  const replan=vi.fn((_visit:unknown,_proposal:unknown)=>true),publish=vi.fn(),marketLife={read:()=>visit,paused:()=>false,permitted:()=>true,prepare:vi.fn(),stepPreparation:vi.fn(),publish,replan};
  const propose=vi.spyOn(marketDetours,'residentMarketDetourSteps').mockImplementation(function*(_ground,_visit,from,_key,_body,_bodies,_query,choice){
    choice.rejoinIndex=2;yield;return {kind:'route',points:[from,{...point(.5),zM:.7},point(3)],distanceM:3.5,expanded:2};
  });
  const move=vi.spyOn(residentMotion,'advanceResidentInteriorRoute');marketTestBody.current={radiusM:.4,heightM:1.7};
  const figure=source(),neighbor={...point(1),radiusM:.3,heightM:1.1},space=new Map([['actual-child',neighbor]]);
  const rendered=render(<ActorPersonalSpaceContext.Provider value={space}><GroundFurnishingContext.Provider value={{origin:{x:0,z:0},marketLife}}>
    <InteriorOccupantActor figure={figure} clockRef={{current:14}} ground={{rosters:[]} as never}/>
  </GroundFurnishingContext.Provider></ActorPersonalSpaceContext.Provider>);
  try{
    const group=rendered.container.querySelector('group')!;
    Object.assign(group,{visible:true,position:{x:0,y:0,z:0,set(x:number,y:number,z:number){this.x=x;this.y=y;this.z=z;}},rotation:{y:0,set(_x:number,y:number,_z:number){this.y=y;}}});
    const frame=frameSubscriptions.filter(s=>s.callback.length===2).at(-1)!.callback as unknown as (frame:{clock:{elapsedTime:number}},delta:number)=>void;
    for(let i=0;i<4;i++)act(()=>frame({clock:{elapsedTime:i*.1}},.1));
    expect(replan).toHaveBeenCalledTimes(1);expect(replan.mock.calls[0][0]).toBe(visit);
    expect(move).not.toHaveBeenCalled();expect(space.get('actual-child')).toBe(neighbor);
    expect(space.get('resident:'+figure.key)).toMatchObject(point(0));expect(visit.routeIndex).toBe(1);
  }finally{rendered.unmount();move.mockRestore();propose.mockRestore();marketTestBody.current=null;}
 });
 it.each([false,true])('holds accepted market feet until revision acknowledgement (dispatch accepted=%s)',dispatched=>{
  const point=(xM:number)=>({xM,yM:0,zM:0});
  const visit={id:'actual-trip',revision:0,routeIndex:1,phase:'outbound',position:point(0),shopPosition:point(0),stallPosition:point(5),
    route:[point(0),point(5)],walkMetersPerSecond:1.2} as import('../../../types/business').BusinessMarketVisit;
  const publish=vi.fn((_visit:unknown,_position:unknown,_index:number,_travel:number,_facing?:number)=>dispatched),marketLife={read:()=>visit,paused:()=>false,permitted:()=>true,prepare:vi.fn(),stepPreparation:vi.fn(),publish,replan:vi.fn()};
  const move=vi.spyOn(residentMotion,'advanceResidentInteriorRoute').mockImplementation(from=>({position:point(from.xM+.1),moving:true,rotationY:0,status:'walking'}));
  marketTestBody.current={radiusM:.4,heightM:1.7};
  const figure=source(),space=new Map(),ledger=new ResidentPoseLedger();
  ledger.accept(figure.key,{...point(99),yawRad:0},{streetRoute:{sourceKey:'previous-ordinary-duty',nextWaypointIndex:1}});
  const rendered=render(<ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}><GroundFurnishingContext.Provider value={{origin:{x:0,z:0},marketLife}}>
    <InteriorOccupantActor figure={figure} clockRef={{current:14}} ground={{rosters:[]} as never}/>
  </GroundFurnishingContext.Provider></ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>);
  try{
    const group=rendered.container.querySelector('group')!;
    Object.assign(group,{visible:true,position:{x:0,y:0,z:0,set(x:number,y:number,z:number){this.x=x;this.y=y;this.z=z;}},rotation:{y:0,set(_x:number,y:number,_z:number){this.y=y;}}});
    const frame=frameSubscriptions.filter(s=>s.callback.length===2).at(-1)!.callback as unknown as (frame:{clock:{elapsedTime:number}},delta:number)=>void;
    for(let i=0;i<5;i++)act(()=>frame({clock:{elapsedTime:i*.1}},.1));
    expect(publish).toHaveBeenCalled();expect(publish.mock.calls[0][4]).toBe(0);const held={...space.get('resident:'+figure.key)},calls=move.mock.calls.length;
    for(let i=5;i<20;i++)act(()=>frame({clock:{elapsedTime:i*.1}},.1));
    expect(space.get('resident:'+figure.key)?.xM).toBe(held.xM);
    expect(ledger.read(figure.key)?.xM).toBe(visit.position.xM);
    expect(ledger.readReceipt(figure.key)?.streetRoute).toBeUndefined();
    expect(move.mock.calls.length).toBe(calls);
    visit.revision++;visit.position=point(held.xM);
    act(()=>frame({clock:{elapsedTime:2}},.1));
    expect(move.mock.calls.length).toBe(calls+1);
    expect(space.get('resident:'+figure.key)?.xM).toBeCloseTo(held.xM+.1);
    expect(ledger.read(figure.key)?.xM).toBe(held.xM);
  }finally{rendered.unmount();move.mockRestore();marketTestBody.current=null;}
 });
 it.each([undefined,1.2])('restores a recorded market facing and preserves an unknown legacy facing (%s)',facingY=>{
  const point={xM:0,yM:0,zM:0},visit={id:'loaded-trip',revision:0,routeIndex:0,phase:'outbound',position:point,shopPosition:point,stallPosition:{...point,xM:5},route:[point,{...point,xM:5}],walkMetersPerSecond:1.2,...(facingY===undefined?{}:{facingY})} as import('../../../types/business').BusinessMarketVisit;
  const publish=vi.fn(),marketLife={read:()=>visit,paused:()=>true,permitted:()=>true,prepare:vi.fn(),stepPreparation:vi.fn(),publish,replan:vi.fn()};
  marketTestBody.current={radiusM:.4,heightM:1.7};
  const figure=source(),space=new Map(),rendered=render(<ActorPersonalSpaceContext.Provider value={space}><GroundFurnishingContext.Provider value={{origin:{x:0,z:0},marketLife}}><InteriorOccupantActor figure={figure} clockRef={{current:14}} ground={{rosters:[]} as never}/></GroundFurnishingContext.Provider></ActorPersonalSpaceContext.Provider>);
  try{
   const group=rendered.container.querySelector('group')!;
   Object.assign(group,{visible:true,position:{x:0,y:0,z:0,set(x:number,y:number,z:number){this.x=x;this.y=y;this.z=z;}},rotation:{y:.6,set(_x:number,y:number,_z:number){this.y=y;}}});
   const frame=frameSubscriptions.filter(s=>s.callback.length===2).at(-1)!.callback as unknown as (frame:{clock:{elapsedTime:number}},delta:number)=>void;
   act(()=>frame({clock:{elapsedTime:0}},.1));
   expect((group as unknown as {rotation:{y:number}}).rotation.y).toBe(facingY??.6);
   expect(publish).not.toHaveBeenCalled();expect(space.get('resident:'+figure.key)).toMatchObject(point);
  }finally{rendered.unmount();marketTestBody.current=null;}
 });
 const source=()=>({key:'675:b54:spouse',siteId:'wf-plot-675-54',occ:{id:141,name:'Faelan Ironsmith',householdMemberId:'b54:spouse',ageBand:'elder',body:{},stationsByHour:Array(24).fill(null)},frame:{widthFt:30,depthFt:20},placement:{gx:20,gz:30,rotationY:.2,doorZSign:-1},surfaceY:2,doorPosition:{x:21,y:2,z:29}} as React.ComponentProps<typeof InteriorOccupantActor>['figure']);
 it.each([false,true])('resumes crowd feet above a river instead of the scheduled terrain height (measured body ready: %s)',ready=>{
  const figure=source(),ledger=new ResidentPoseLedger(),accepted={xM:20,yM:3,zM:1,yawRad:1.2};
  ledger.accept(figure.key,accepted);
  const body={radiusM:.4,heightM:1.7,footprint:{minXM:-.2,maxXM:.2,minZM:-.2,maxZM:.2,yawRad:1.2}};
  marketTestBody.current=ready?body:null;
  const space=new Map([['resident:'+figure.key,{...accepted,...body}]]);
  const ground={cols:32,rows:32,heights:Array(1024).fill(0),biomeIds:Array(1024).fill('plains'),extentMetersX:48,extentMetersZ:48,
    features:[],props:[],hostiles:[],hiddenSites:[],dungeonEntrances:[],roads:[],walls:[],waterBodies:[],decks:[],gatehouses:[],towns:[],buildings:[],rosters:[],occupants:[],
    rivers:[{sourceKind:'river',points:[{x:5,z:10},{x:40,z:10}],widthM:8,waterlineY:[2,2]}]} as never;
  const rendered=render(<ActorPersonalSpaceContext.Provider value={space}><ResidentPoseContext.Provider value={ledger}>
    <GroundFurnishingContext.Provider value={{origin:{x:0,z:0}}}><InteriorOccupantActor figure={figure} clockRef={{current:14}}
      ground={ground} walkingSurfaces={{surfaceHeightsAt:()=>[3],intersectsBody:()=>false}}
      streetMotion={()=>({position:{x:20,y:0,z:19},rotationY:0,moving:true})}/>
    </GroundFurnishingContext.Provider></ResidentPoseContext.Provider></ActorPersonalSpaceContext.Provider>);
  try{
    const group=rendered.container.querySelector('group')!;
    Object.assign(group,{visible:true,position:{x:99,y:-2,z:99,set(x:number,y:number,z:number){this.x=x;this.y=y;this.z=z;}},rotation:{y:0,set(_x:number,y:number,_z:number){this.y=y;}}});
    const frame=frameSubscriptions.filter(s=>s.callback.length===2).at(-1)!.callback as unknown as (frame:{clock:{elapsedTime:number}},delta:number)=>void;
    act(()=>frame({clock:{elapsedTime:0}},.1));
    const retained=ledger.read(figure.key)!;expect(retained.yM).toBe(3);expect(retained.xM).toBeCloseTo(20);
    expect((group as unknown as {position:{y:number;z:number}}).position.y).toBe(3);
    expect((group as unknown as {position:{y:number;z:number}}).position.z).toBeCloseTo(retained.zM);
    expect(retained.zM).toBeLessThan(1.2);expect(retained.zM).toBeGreaterThanOrEqual(1);
    if(ready)expect(retained.zM).toBeGreaterThan(1);else expect(retained).toEqual(accepted);
    rendered.unmount();expect(ledger.read(figure.key)).toEqual(retained);
  }finally{rendered.unmount();marketTestBody.current=null;}
 });
 it('enables the native name chip and reads the actual nearby body rather than a route destination',()=>{
  const figure=source(),select=vi.fn(),clock={current:13},street=vi.fn(()=>({position:{x:7,y:2,z:8},rotationY:0,moving:true}));
  const {container}=render(<GroundFurnishingContext.Provider value={{origin:{x:100,z:200},onResident:select}}><InteriorOccupantActor figure={figure} clockRef={clock} streetMotion={street}/></GroundFurnishingContext.Provider>);
  const group=container.querySelector('group')!;Object.assign(group,{visible:true,position:{x:7,y:2,z:8}});
  act(()=>frameSubscriptions.at(-1)!.callback());const label=screen.getByRole('button',{name:'Meet Faelan Ironsmith'});expect(label).toBeEnabled();fireEvent.click(label);
  const read=select.mock.calls[0][0];expect(read()).toMatchObject({siteId:'wf-plot-675-54',memberId:'b54:spouse',streetOwned:true,pose:{xM:107,yM:2,zM:208},transform:{groupX:120,groupZ:230,surfaceY:2}});
  Object.assign(group,{position:{x:9,y:2,z:10}});expect(read().pose).toEqual({xM:109,yM:2,zM:210});
  street.mockReturnValue(null as never);expect(read()).toBeNull();act(()=>frameSubscriptions.at(-1)!.callback());expect(label).toBeDisabled();
 });
 it('consumes primary body selection only for a currently admitted street body',()=>{
  const figure=source(),select=vi.fn(),camera=vi.fn(),street=vi.fn(()=>({position:{x:7,y:2,z:8},rotationY:0,moving:true}));
  const {container}=render(<div onPointerDown={camera}><GroundFurnishingContext.Provider value={{origin:{x:0,z:0},onResident:select}}><InteriorOccupantActor figure={figure} clockRef={{current:13}} streetMotion={street}/></GroundFurnishingContext.Provider></div>);
  const group=container.querySelector('group')!;Object.assign(group,{visible:true,position:{x:7,y:2,z:8}});
  fireEvent(group,new MouseEvent('pointerdown',{bubbles:true,button:2}));expect(select).not.toHaveBeenCalled();
  bodyPointer(group,'pointerdown');expect(select).not.toHaveBeenCalled();
  bodyPointer(group,'pointerup');expect(select).toHaveBeenCalledOnce();
  bodyPointer(group,'pointerdown');street.mockReturnValue(null as never);bodyPointer(group,'pointerup');expect(select).toHaveBeenCalledOnce();
  bodyPointer(group,'pointerdown');expect(camera).toHaveBeenCalledTimes(2);
 });
});

// A label follows a real body, but distance and floor still matter. Merely
// framing a neighbor from outside must not advertise an immediately usable Meet.
it('keeps an out-of-reach resident named without offering Meet until actual player feet approach',()=>{
 const select=vi.fn(),read=vi.fn(()=>null),space=new Map<string,any>([['player',{xM:108,yM:0,zM:200,radiusM:.3,heightM:1.8}]]);
 const figure={key:'675:b4:child:0',siteId:'wf-plot-675-4',occ:{id:17,burgId:675,name:'Dob Ironstead',householdMemberId:'b4:child:0',ageBand:'child',body:{},
  stationsByHour:Array(24).fill({xFt:10,yFt:10,level:0,activity:'home'})},frame:{widthFt:20,depthFt:20},placement:{gx:0,gz:0,rotationY:0,doorZSign:-1},surfaceY:0,doorPosition:{x:0,y:0,z:0}} as React.ComponentProps<typeof InteriorOccupantActor>['figure'];
 const ground={buildings:[],rosters:[]} as never;
 const rendered=render(<ActorPersonalSpaceContext.Provider value={space}><GroundFurnishingContext.Provider value={{origin:{x:100,z:200},onResident:select,marketLife:{read,paused:()=>false,permitted:()=>true,prepare:vi.fn(),stepPreparation:vi.fn(),publish:()=>false,replan:()=>false}}}>
  <InteriorOccupantActor figure={figure} clockRef={{current:10}} ground={ground}/>
 </GroundFurnishingContext.Provider></ActorPersonalSpaceContext.Provider>);
 const group=rendered.container.querySelector('group')!;Object.assign(group,{visible:true,position:{x:0,y:0,z:0}});
 const label=screen.getByTestId('interior-occupant-name-17'),sample=()=>act(()=>frameSubscriptions.at(-1)!.callback());
 sample();expect(read).not.toHaveBeenCalled();expect(label).not.toHaveAttribute('hidden');expect(label).toBeDisabled();expect(label).toHaveAccessibleName('Dob Ironstead');
 fireEvent.click(label);expect(select).not.toHaveBeenCalled();
 space.set('player',{xM:102.5,yM:.75,zM:200,radiusM:.3,heightM:1.8});sample();expect(read).toHaveBeenCalledOnce();expect(label).toBeEnabled();expect(label).toHaveAccessibleName('Meet Dob Ironstead');
 fireEvent.click(label);expect(select).toHaveBeenCalledOnce();
 fireEvent.pointerOver(group);expect(document.body.style.cursor).toBe('pointer');
 read.mockClear();space.set('player',{xM:102,yM:3.048,zM:200,radiusM:.3,heightM:1.8});sample();expect(label).toBeDisabled();expect(read).not.toHaveBeenCalled();
 expect(document.body.style.cursor).toBe('auto');
 space.delete('player');sample();expect(label).toBeDisabled();expect(read).not.toHaveBeenCalled();
 space.set('player',{xM:102,yM:0,zM:200,radiusM:.3,heightM:1.8});
 Object.assign(group,{position:{x:Number.NaN,y:0,z:0}});sample();expect(label).toBeDisabled();expect(read).not.toHaveBeenCalled();
 Object.assign(group,{visible:false,position:{x:0,y:0,z:0}});sample();expect(label).toHaveAttribute('hidden');expect(read).not.toHaveBeenCalled();
 rendered.unmount();
});
