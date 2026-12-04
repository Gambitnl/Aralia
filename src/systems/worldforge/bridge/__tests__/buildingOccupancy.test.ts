import { describe, it, expect, test } from 'vitest';
import { rootSeedPath, childSeedPath, streamPath, type SeedPath } from '../../seedPath';
import {captureObservedBuildingSource,buildingPlanSignature} from '../../interior/buildingSource';
import { blueprintForPlot, type InteriorPlotInput } from '../../interior/generateInterior';
import { computeOccupancy } from '../../interior/occupancy';
import { householdForPlot, householdMemberIdentity, householdMemberSlot } from '../../town/householdBrief';
import type { Household } from '../../town/household';
import type { TownLifeState } from '../../roster/agentLife';
import type { TownPlotPopulation } from '../../town/townEngine';
import {
  occupancyForPlot,
  occupancyScheduleForPlot,
  householdFromTownLife,
  windowsLitAt,
  DUSK_START_HOUR,
  DUSK_END_HOUR,
} from '../buildingOccupancy';

/**
 * This file proves the 3D building-occupancy bridge keeps every household
 * member inside real blueprint rooms and produces one deterministic 24-hour
 * lighting and station schedule.
 *
 * The production ground loader and the one-hour preview resolver both depend
 * on these contracts. The reuse regression also checks that a blueprint already
 * owned by the load packet produces the same schedule as standalone resolution.
 *
 * Called by: the focused Worldforge bridge test suite.
 * Depends on: buildingOccupancy, blueprintForPlot, and household generation.
 */

/** A generous rectangular lot (feet), corners 0-1 = street frontage. */
const footprint: InteriorPlotInput['footprint'] = [
  [0, 0], [40, 0], [40, 55], [0, 55],
];

describe('saved household population in the live schedule',()=>{
  const base:Household={homeId:'b3',surname:'Ashham',dwelling:'townhouse',ancestry:'Human',occupation:'blacksmith',summary:'Original generated description',
    members:[
      {name:'Faelan Ashham',role:'head',age:40,ageBand:'adult',race:'Human',occupation:'blacksmith'},
      {name:'Extra Ashham',role:'child',age:7,ageBand:'child',race:'Human',occupation:''},
      {name:'Pip Ashham',role:'child',age:9,ageBand:'child',race:'Human',occupation:''},
    ]};
  const life:TownLifeState={canonicalPopulation:true,layoutRevision:2,villagers:{
    6:{occupantId:6,householdMemberId:'b3:head',name:'Faelan Ashham',race:'Goliath',homePlotId:3,bornDay:-40*365},
    8:{occupantId:8,householdMemberId:'b3:child:2',name:'Pip Ashham',race:'Goliath',homePlotId:3,bornDay:-9*365},
    9:{occupantId:9,householdMemberId:'b3:child:1',name:'Deceased Ashham',race:'Goliath',homePlotId:3,bornDay:-10*365,diedDay:0},
    10:{occupantId:10,householdMemberId:'b3:child:3',name:'Moved Ashham',race:'Goliath',homePlotId:4,bornDay:-20*365},
  }};
  it('uses actual saved people, race and age without adding fresh children or changing either source',()=>{
    const before=JSON.stringify({base,life}),out=householdFromTownLife(base,life,0);
    expect(out.members.map(person=>person.name)).toEqual(['Faelan Ashham','Pip Ashham']);
    expect(out.members[0]).toMatchObject({race:'Goliath',age:40,occupation:'blacksmith'});
    expect(out.members[1]).toMatchObject({race:'Goliath',age:9,role:'child',memberId:'b3:child:2'});
    expect(householdMemberIdentity(out,1)).toBe('b3:child:2');
    expect(householdMemberSlot(out,1)).toBe('child:2');
    expect(JSON.stringify({base,life})).toBe(before);
  });
  it('leaves sparse legacy overlays unchanged and keeps a moved identity out of another home slot',()=>{
    expect(householdFromTownLife(base,{...life,canonicalPopulation:undefined},0)).toBe(base);
    expect(householdFromTownLife(base,undefined,0)).toBe(base);
    const moved={...base,homeId:'b4',members:[{...base.members[0],memberId:'b3:child:3',role:'kin' as const}]};
    expect(householdMemberSlot(moved,0)).toBe('b3:child:3');
  });
  it('cannot attach an unkeyed relative with the same name to the named parent slot',()=>{
    const duplicate={...life,villagers:{...life.villagers,99:{occupantId:99,name:'Faelan Ashham',race:'Goliath',homePlotId:3,bornDay:-3*365}}};
    const out=householdFromTownLife(base,duplicate,0);
    expect(out.members.filter(member=>member.name==='Faelan Ashham')).toHaveLength(1);
    expect(out.members[0].memberId).toBe('b3:head');
    expect(duplicate.villagers[99]).not.toHaveProperty('householdMemberId');
  });
  it('keeps the saved child slot attached to its actual room claim instead of renumbering it',()=>{
    const f=makePopulatedHousePlotFixture(),plan=structuredClone(blueprintForPlot(f.plotInput,f.seedPath));
    const bedroom=plan.floors.flatMap(floor=>floor.rooms.map(room=>({floor,room})))
      .find(({room})=>room.purpose.includes('bedroom'))!;
    expect(bedroom).toBeDefined();
    for(const floor of plan.floors)for(const room of floor.rooms)delete room.forSlot;
    bedroom.room.forSlot='child:2';
    const out=computeOccupancy(plan,householdFromTownLife(base,life,0),{worksAtHome:false});
    expect(out.claims.find(claim=>claim.memberName==='Pip Ashham')).toMatchObject({slotTag:'child:2',
      roomId:bedroom.room.id,level:bedroom.floor.level});
  });
  it('passes the canonical family into the real full-day schedule without changing the blueprint',()=>{
    const f=makePopulatedHousePlotFixture(),plan=blueprintForPlot(f.plotInput,f.seedPath),source=JSON.stringify(plan);
    const original=householdForPlot(f.plotPop,f.allPlots,f.townSeed)!.household;
    const person=original.members[0],memberId=householdMemberIdentity(original,0);
    const canonical:TownLifeState={canonicalPopulation:true,layoutRevision:2,villagers:{6:{occupantId:6,
      householdMemberId:memberId,name:person.name,race:'Goliath',homePlotId:3,bornDay:-40*365}}};
    const schedule=occupancyScheduleForPlot(f.plotPop,f.allPlots,f.plotInput,f.seedPath,f.townSeed,plan,{life:canonical,day:0})!;
    expect(schedule.household.members).toHaveLength(1);
    expect(schedule.household.members[0]).toMatchObject({name:person.name,race:'Goliath',memberId});
    expect(schedule.occupants.filter(occupant=>!occupant.visitor)).toHaveLength(1);
    expect(JSON.stringify(plan)).toBe(source);
  });
  it('does not replace an observed household or its possessions through the live population flag',()=>{
    const f=makePopulatedHousePlotFixture(),townSeed=streamPath(childSeedPath(rootSeedPath(7),'burg:7'),'town');
    const plan=blueprintForPlot(f.plotInput,townSeed);
    const source=captureObservedBuildingSource({worldSeed:7,burgId:7,plotId:f.plotInput.id,cellId:3,
      observedAt:'0351-01-01T08:00:00.000Z',position:{tileX:3,tileY:0,xM:10,yM:0,zM:10},
      site:{xM:10,zM:10,surfaceY:0,rotationY:0,doorZSign:-1},historySignature:'[]',plan,
      household:base,workplaceOnly:false,manifests:plan.floors.flatMap(floor=>floor.furnishings.flatMap((piece,index)=>piece.kind==='chest'
        ?[{level:floor.level,furnishingIndex:index,kind:piece.kind,ownerHomeId:base.homeId,entries:[{itemId:'silver_piece',qty:3}]}]:[]))},buildingPlanSignature(plan));
    const before=JSON.stringify(source),input={...f.plotInput,eventLog:[],retainedSource:{worldSeed:7,burgId:7,source}};
    const schedule=occupancyScheduleForPlot(f.plotPop,f.allPlots,input,townSeed,townSeed,source.plan,
      {life:{canonicalPopulation:true,layoutRevision:2,villagers:{}},day:0})!;
    expect(schedule.household).toEqual(base);
    expect(JSON.stringify(source)).toBe(before);
  });
});

/** A populated residential plot: a townhouse family working a workplace elsewhere. */
function populatedPlot(seed: number): {
  plotPop: TownPlotPopulation;
  allPlots: TownPlotPopulation[];
  plotInput: InteriorPlotInput;
} {
  const plotPop: TownPlotPopulation = {
    buildingType: 'townhouse',
    residential: true,
    occupants: 3 + (seed % 4), // 3..6
    homeId: `b${seed}`,
    district: 'common',
  };
  const plotInput: InteriorPlotInput = {
    id: seed + 1,
    footprint,
    role: 'house',
    storeys: 2,
    buildingType: 'townhouse',
  };
  return { plotPop, allPlots: [plotPop], plotInput };
}

/**
 * The exact populated-house fixture the one-hour `occupancyForPlot` tests use,
 * bundled with its seeds so the full-day resolver can be checked hour by hour
 * against the single-hour resolver. Reuses {@link populatedPlot} — no new data.
 */
function makePopulatedHousePlotFixture(seed = 3): {
  plotPop: TownPlotPopulation;
  allPlots: TownPlotPopulation[];
  plotInput: InteriorPlotInput;
  seedPath: SeedPath;
  townSeed: SeedPath;
} {
  const { plotPop, allPlots, plotInput } = populatedPlot(seed);
  return { plotPop, allPlots, plotInput, seedPath: rootSeedPath(7), townSeed: rootSeedPath(7) };
}

/** Cell membership set for a plan floor: every room cell as "cx,cy". */
function roomCellSet(plan: ReturnType<typeof blueprintForPlot>, level: number): Set<string> {
  const floor = plan.floors.find((f) => f.level === level)!;
  const set = new Set<string>();
  for (const r of floor.rooms) for (const c of r.cells) set.add(`${c.cx},${c.cy}`);
  return set;
}

describe('occupancyForPlot', () => {
  const town = rootSeedPath(7);
  const seedPath = rootSeedPath(7);

  it('every station falls inside a real room cell, across 10 seeds and every hour', () => {
    for (let seed = 0; seed < 10; seed++) {
      const { plotPop, allPlots, plotInput } = populatedPlot(seed);
      const plan = blueprintForPlot(plotInput, seedPath);

      for (let hour = 0; hour < 24; hour++) {
        const occ = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, hour);
        expect(occ).toBeDefined();
        for (const st of occ!.stations) {
          const cells = roomCellSet(plan, st.level);
          // feet → cell index; the station must land in one of the level's rooms.
          const cx = Math.floor(st.x / 5);
          const cy = Math.floor(st.y / 5);
          expect(cells.has(`${cx},${cy}`)).toBe(true);
          expect(st.name.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('hearthLit exactly mirrors computeOccupancy.hearthLitHours[hour]', () => {
    const { plotPop, allPlots, plotInput } = populatedPlot(3);
    const resolved = householdForPlot(plotPop, allPlots, town)!;
    const plan = blueprintForPlot(plotInput, seedPath);
    const raw = computeOccupancy(plan, resolved.household, { worksAtHome: resolved.worksAtHome });
    for (let hour = 0; hour < 24; hour++) {
      const occ = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, hour)!;
      expect(occ.hearthLit).toBe(raw.flags.hearthLitHours[hour]);
    }
  });

  it('stations name the resolved household members (given name)', () => {
    const { plotPop, allPlots, plotInput } = populatedPlot(2);
    const resolved = householdForPlot(plotPop, allPlots, town)!;
    const given = new Set(resolved.household.members.map((m) => m.name.split(' ')[0]));
    const occ = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, 2)!; // 02:00 all home asleep
    expect(occ.stations.length).toBe(resolved.household.members.length);
    for (const st of occ.stations) expect(given.has(st.name)).toBe(true);
  });

  it('an unpopulated plot (no household) yields undefined', () => {
    const civic: TownPlotPopulation = { residential: false, buildingType: 'civic' };
    const plotInput: InteriorPlotInput = { id: 99, footprint, role: 'civic', storeys: 1 };
    expect(occupancyForPlot(civic, [civic], plotInput, seedPath, town, 12)).toBeUndefined();
  });

  it('is deterministic for identical inputs', () => {
    const { plotPop, allPlots, plotInput } = populatedPlot(5);
    const a = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, 18);
    const b = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, 18);
    expect(a).toEqual(b);
  });

  it('litWindows: lit at dusk/night when someone is home, dark by day', () => {
    const { plotPop, allPlots, plotInput } = populatedPlot(3);
    // 19:00 — evening, family home → windows glow.
    const dusk = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, 19)!;
    expect(dusk.stations.length).toBeGreaterThan(0);
    expect(dusk.litWindows).toBe(true);
    // 12:00 — midday, breadwinners out; even if someone is home it is not dusk.
    const noon = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, 12)!;
    expect(noon.litWindows).toBe(false);
    // 02:00 — deep night, everyone abed at home, but past the dusk band.
    const night = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, 2)!;
    expect(night.litWindows).toBe(false);
  });

  it('litWindows implies occupancy AND the dusk band, across every hour', () => {
    // WF-INTERIORS #7 was resolved (Remy, 2026-07-21) to KEEP window and hearth
    // schedules separate: windows glow only in the dusk/night band when occupied,
    // independent of the hearth's morning burn.
    const { plotPop, allPlots, plotInput } = populatedPlot(6);
    for (let hour = 0; hour < 24; hour++) {
      const occ = occupancyForPlot(plotPop, allPlots, plotInput, seedPath, town, hour)!;
      const occupied = occ.hearthLit || occ.stations.length > 0;
      const inBand = hour >= DUSK_START_HOUR && hour <= DUSK_END_HOUR;
      expect(occ.litWindows).toBe(occupied && inBand);
    }
  });
});

describe('occupancyScheduleForPlot', () => {
  test('returns a full 24-hour schedule that agrees with the one-hour resolver', () => {
    const f = makePopulatedHousePlotFixture();
    const sched = occupancyScheduleForPlot(f.plotPop, f.allPlots, f.plotInput, f.seedPath, f.townSeed);
    expect(sched).toBeDefined();
    expect(sched!.litHours).toHaveLength(24);
    expect(sched!.hearthHours).toHaveLength(24);

    // Windows are dark at noon, lit at 20:00 for an occupied house.
    expect(sched!.litHours[12]).toBe(false);
    expect(sched!.litHours[20]).toBe(true);

    // Every occupant has a 24-slot station table; night stations are non-null
    // (asleep at home), midday work stations may be null (out).
    for (const occ of sched!.occupants) {
      expect(occ.stationsByHour).toHaveLength(24);
      expect(occ.stationsByHour[2]).not.toBeNull(); // 02:00 asleep at home
    }
  });

  test('matches occupancyForPlot hour by hour', () => {
    const f = makePopulatedHousePlotFixture();
    const sched = occupancyScheduleForPlot(f.plotPop, f.allPlots, f.plotInput, f.seedPath, f.townSeed)!;
    for (let h = 0; h < 24; h++) {
      const single = occupancyForPlot(f.plotPop, f.allPlots, f.plotInput, f.seedPath, f.townSeed, h)!;
      expect(sched.litHours[h]).toBe(single.litWindows);
      expect(sched.hearthHours[h]).toBe(single.hearthLit);
      // Home members this hour line up with the single-hour stations.
      const homeThisHour = sched.occupants
        .filter((o) => o.stationsByHour[h] !== null)
        .map((o) => o.memberIndex)
        .sort((a, b) => a - b);
      expect(single.stations.map((s) => s.memberIndex).sort((a, b) => a - b)).toEqual(homeThisHour);
    }
  });

  test('reuses a precomputed blueprint without changing the full-day schedule', () => {
    const f = makePopulatedHousePlotFixture();

    // This is the production handoff: the world-load packet resolves one plan,
    // then occupancy projects its schedule from that exact blueprint instance.
    const blueprint = blueprintForPlot(f.plotInput, f.seedPath);
    const precomputed = occupancyScheduleForPlot(
      f.plotPop,
      f.allPlots,
      f.plotInput,
      f.seedPath,
      f.townSeed,
      blueprint,
    );

    // The optional handoff remains byte-equivalent to the standalone helper so
    // previews and isolated tests that omit a plan keep the old deterministic answer.
    const standalone = occupancyScheduleForPlot(
      f.plotPop,
      f.allPlots,
      f.plotInput,
      f.seedPath,
      f.townSeed,
    );
    expect(precomputed).toEqual(standalone);
  });

  test('an unpopulated plot (no household) yields undefined', () => {
    const civic: TownPlotPopulation = { residential: false, buildingType: 'civic' };
    const plotInput: InteriorPlotInput = { id: 99, footprint, role: 'civic', storeys: 1 };
    expect(occupancyScheduleForPlot(civic, [civic], plotInput, rootSeedPath(7), rootSeedPath(7))).toBeUndefined();
  });
});

describe('public-house visitors', () => {
  const town = rootSeedPath(11);

  /** A tavern run by the family living in the neighbouring home. */
  function tavernFixture(): {
    plotPop: TownPlotPopulation;
    allPlots: TownPlotPopulation[];
    plotInput: InteriorPlotInput;
  } {
    const home: TownPlotPopulation = {
      buildingType: 'townhouse', residential: true, occupants: 4,
      homeId: 'taverner-home', district: 'common',
    };
    const plotPop: TownPlotPopulation = {
      buildingType: 'tavern', residential: false,
      proprietorHomeId: 'taverner-home', district: 'common',
    };
    const plotInput: InteriorPlotInput = {
      id: 501, footprint, role: 'house', storeys: 2, buildingType: 'tavern',
    };
    return { plotPop, allPlots: [home, plotPop], plotInput };
  }

  it('bakes patron day-schedules past the household indices, in real feet', () => {
    const { plotPop, allPlots, plotInput } = tavernFixture();
    const sched = occupancyScheduleForPlot(plotPop, allPlots, plotInput, town, town)!;
    expect(sched).toBeDefined();

    const visitors = sched.occupants.filter((o) => o.visitor);
    expect(visitors.length).toBeGreaterThan(0);

    const plan = blueprintForPlot(plotInput, town);
    for (const v of visitors) {
      // Indices continue PAST the family so no patron can be mistaken for,
      // or collide with, a named household member.
      expect(v.memberIndex).toBeGreaterThanOrEqual(sched.household.members.length);
      expect(sched.household.members[v.memberIndex]).toBeUndefined();
      expect(v.ageBand).toBe('adult');
      expect(v.stationsByHour).toHaveLength(24);

      const evening = v.stationsByHour[19];
      expect(evening).not.toBeNull();
      expect(evening!.activity).toBe('visiting');
      // The patron stands inside a real room cell of the plan.
      expect(roomCellSet(plan, evening!.level))
        .toContain(`${Math.floor(evening!.xFt / 5)},${Math.floor(evening!.yFt / 5)}`);
      // And is gone by the small hours.
      expect(v.stationsByHour[3]).toBeNull();
      expect(v.stationsByHour[12]).toBeNull();
    }

    // Render ids stay unique across family and patrons alike.
    const indices = sched.occupants.map((o) => o.memberIndex);
    expect(new Set(indices).size).toBe(indices.length);
  });

  it('lights the taproom windows while patrons are in, and is deterministic', () => {
    const { plotPop, allPlots, plotInput } = tavernFixture();
    const sched = occupancyScheduleForPlot(plotPop, allPlots, plotInput, town, town)!;
    // A full taproom is never a dark building from the street.
    expect(sched.litHours[19]).toBe(true);
    expect(sched.litHours[3]).toBe(false);

    const again = occupancyScheduleForPlot(plotPop, allPlots, plotInput, town, town)!;
    expect(again).toEqual(sched);
  });

  it('leaves a private house with no visitors at all', () => {
    const f = makePopulatedHousePlotFixture();
    const sched = occupancyScheduleForPlot(
      f.plotPop, f.allPlots, f.plotInput, f.seedPath, f.townSeed,
    )!;
    expect(sched.occupants.some((o) => o.visitor)).toBe(false);
  });
});

describe('windowsLitAt (pure decision)', () => {
  it('needs BOTH occupancy and the dusk/night band', () => {
    expect(windowsLitAt(true, 19)).toBe(true);
    expect(windowsLitAt(true, DUSK_START_HOUR)).toBe(true);
    expect(windowsLitAt(true, DUSK_END_HOUR)).toBe(true);
    expect(windowsLitAt(false, 19)).toBe(false); // empty building stays dark
    expect(windowsLitAt(true, 12)).toBe(false); // occupied but broad daylight
    expect(windowsLitAt(true, 2)).toBe(false); // occupied but past the band
    expect(windowsLitAt(true, DUSK_START_HOUR - 1)).toBe(false);
    expect(windowsLitAt(true, DUSK_END_HOUR + 1)).toBe(false);
  });

  it('normalizes fractional / out-of-range hours', () => {
    expect(windowsLitAt(true, 19.9)).toBe(true); // floors to 19, in band
    expect(windowsLitAt(true, 19 + 24)).toBe(true); // wraps to 19
    expect(windowsLitAt(true, -5)).toBe(true); // -5 → 19, in band
    expect(windowsLitAt(true, 12 + 24)).toBe(false); // wraps to 12, daylight
  });
});


describe('current ancestry age at the real household workstation',()=>{
  it('keeps an underage owner out of the counter while preserving explicit historical reproduction',()=>{
    const f=makePopulatedHousePlotFixture(),plan=blueprintForPlot(f.plotInput,f.seedPath);
    const generated=householdForPlot(f.plotPop,f.allPlots,f.townSeed)!.household,head=generated.members[0];
    const memberId=householdMemberIdentity(generated,0),homePlotId=Number(generated.homeId.slice(1));
    const life:TownLifeState={canonicalPopulation:true,villagers:{40:{occupantId:40,name:head.name,householdMemberId:memberId,
      race:'Dwarf',bornDay:-29*365,homePlotId}}};
    const before=JSON.stringify({generated,life,plan});
    const current=householdFromTownLife(generated,life,0),historical=householdFromTownLife(generated,life,0,'legacy-human');
    expect(current.members[0]).toMatchObject({memberId,name:head.name,age:29,race:'Dwarf',ageBand:'child',occupation:head.occupation});
    expect(historical.members[0].ageBand).toBe('adult');
    const work=computeOccupancy(plan,current,{worksAtHome:true,workplaceOnly:true});
    expect(work.stationsByHour.flat().some(st=>st.memberIndex===0&&st.activity==='work')).toBe(false);
    const legacy=computeOccupancy(plan,historical,{worksAtHome:true,workplaceOnly:true});
    expect(legacy.stationsByHour.flat().some(st=>st.memberIndex===0&&st.activity==='work')).toBe(true);
    const schedule=occupancyScheduleForPlot(f.plotPop,f.allPlots,f.plotInput,f.seedPath,f.townSeed,plan,{life,day:0,ageBandPolicy:'legacy-human'})!;
    expect(schedule.household.members[0].ageBand).toBe('adult');
    expect(JSON.stringify({generated,life,plan})).toBe(before);
  });
});

it('uses the same persisted person age policy for interior and street life',async()=>{
 const {generateHousehold}=await import('../../town/household');
 const {DAYS_PER_YEAR}=await import('../../townsim/constants');
 const generated=generateHousehold(rootSeedPath(42),'b7',1);
 const life:TownLifeState={canonicalPopulation:true,villagers:{1:{occupantId:1,
  householdMemberId:'b7:head',name:generated.members[0].name,race:'Elf',
  bornDay:-100*DAYS_PER_YEAR,homePlotId:7,agePolicy:'ancestry-lifespan-v1'}}};
 const before=JSON.stringify(life),restored=JSON.parse(before) as TownLifeState;
 expect(householdFromTownLife(generated,restored,0,'legacy-human').members[0].ageBand).toBe('adult');
 delete (restored.villagers[1] as {agePolicy?:string}).agePolicy;
 expect(householdFromTownLife(generated,restored,0,'ancestry').members[0].ageBand).toBe('elder');
 expect(JSON.stringify(life)).toBe(before);
});

it('keeps a new-source moved child with a recorded co-resident parent without inventing headship',async()=>{
 const {generateHousehold}=await import('../../town/household');
 const {DAYS_PER_YEAR}=await import('../../townsim/constants');
 const home=generateHousehold(rootSeedPath(42),'b7',1);
 const life:TownLifeState={canonicalPopulation:true,villagers:{
  1:{occupantId:1,householdMemberId:'b99:head',name:'Moved parent',race:'Human',bornDay:-30*DAYS_PER_YEAR,homePlotId:7,agePolicy:'ancestry-lifespan-v1'},
  2:{occupantId:2,householdMemberId:'b99:child:2',name:'Moved child',race:'Human',bornDay:-5*DAYS_PER_YEAR,homePlotId:7,parentIds:[1],agePolicy:'ancestry-lifespan-v1'}}};
 const projected=householdFromTownLife(home,life,0);
 expect(projected.members.find(m=>m.memberId==='b99:child:2')?.role).toBe('child');
 expect(projected.members.find(m=>m.memberId==='b99:head')?.role).toBe('lodger');
});
