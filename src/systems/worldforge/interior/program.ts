/**
 * @file program.ts — assign a purpose to every room on a floor.
 *
 * Task 4 of the Building Blueprint Pipeline. Detects corridors (including bent
 * five-foot runs that cannot contain a ten-foot-square room), marks the largest
 * non-corridor room as the main room with the building type's headline
 * purpose, then fills the remaining rooms from a per-type program: required
 * slots, optional slots decided by the RNG, then a filler purpose. Slots
 * with a placement preference are adjacency-aware — the kitchen prefers a
 * room sharing a wall with the main room (or a main-touching corridor),
 * and pantry/cellar prefer a room touching the kitchen; other slots go
 * largest-room-first. Storage is capped at 1 per building — no plan is
 * half storeroom.
 *
 * Deterministic: all randomness derives from the 'program' stream of the
 * given seed path. Pure data — no three.js, no rendering concerns.
 * Fresh current-household requests also balance larger single-floor programs
 * across both sides of a shared hall; otherwise refused wider sites can use
 * a transverse hall with a real shared front passage. Retained/founding briefs keep their
 * original planner; complete furniture and body checks still decide the fit.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 29/10/2026, 23:21:08
 * Dependents: systems/worldforge/interior/briefProgram.ts, systems/worldforge/interior/generateBuilding.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { BuildingType, RoomPurpose, Cell, BlueprintRoom, HouseholdBrief, ReturnStairLayout } from './blueprintTypes';
import type { BedroomAssignment } from './briefProgram';
import type { TradeRoomDemand } from './tradeRooms';
import { rngFromPath, streamPath, type SeedPath } from '../seedPath';

const CELL_FT = 5;

interface HouseholdRoomPlan {
  floors:Array<{level:number;rooms:BlueprintRoom[];grid:number[][]}>;
  layout:ReturnStairLayout|undefined;
  entry:{roomId:number;x:number;y:number};
}

/** Fresh rectangular family houses reserve shared access, and stairs where
 * needed, BEFORE sleeping rooms. These are blueprint cells, not renderer-only halls.
 * The caller still checks furniture, privacy and real body-width circulation.
 * Existing sources never select this plan implicitly. Authored courts/returns
 * trim the plan only when every room, route and stair remains supported;
 * unsupported sites refuse without inventing rooms, floors or neighboring land. */
export function planHouseholdDemandRooms(cols:number,rows:number,storeys:number,basement:boolean,
  brief:HouseholdBrief,bedrooms:BedroomAssignment[],required:RoomPurpose[],
  footprint?:readonly Cell[],stairSetback?:'front-passage-v1'):HouseholdRoomPlan|undefined {
  if(![cols,rows,storeys].every(Number.isInteger)||cols*rows*(storeys+(basement?1:0))>4096)return;
  // This explicit construction variant keeps the shaft behind an unfurnished
  // front passage. No-stair homes keep their ordinary small-house program;
  // unsupported narrow stair topology refuses without widening the parcel.
  // Already valid v1 and multi-floor v2 sources keep their exact geometry.
  if(stairSetback!==undefined&&(stairSetback!=='front-passage-v1'||(storeys>1||basement)&&cols<6))return;
  if(footprint){
    const base=planHouseholdDemandRooms(cols,rows,storeys,basement,brief,bedrooms,required,undefined,stairSetback);
    return base&&fitHouseholdRoomsToFootprint(base,footprint,cols,rows);
  }
  // Only explicit current groups select this fresh distribution. Retained
  // foundations remain the retained-source reader's responsibility.
  if(storeys===1&&(brief.bedroomGroups!==undefined||stairSetback!==undefined)&&(bedrooms.length>2||basement)){
    const balanced=planBalancedSingleFloorRooms(cols,rows,brief,bedrooms,required,basement,stairSetback!==undefined);
    if(balanced)return balanced;
    const wide=planWideSingleFloorRooms(cols,rows,brief,bedrooms,required,basement,stairSetback!==undefined);
    if(wide)return wide;
  }
  if(storeys===1&&!basement)return planSingleFloorHouseholdRooms(cols,rows,brief,bedrooms,required);
  if(cols>=3&&cols<6)return planNarrowHouseholdDemandRooms(cols,rows,storeys,basement,brief,bedrooms,required);
  const left=Math.max(3,Math.floor((cols-1)/2)),right=cols-left-1;
  if(cols<6||rows<6||storeys<2||left<3||right<2)return;
  const rect=(x:number,y:number,w:number,h:number):Cell[]=>Array.from({length:w*h},(_,i)=>({cx:x+i%w,cy:y+Math.floor(i/w)}));
  const frontRows=stairSetback?1:0,livingRow=2+frontRows;
  const layout:ReturnStairLayout={kind:'return',origin:{x:left*5,y:livingRow*5},runDir:{dx:-1,dy:0},acrossDir:{dx:0,dy:-1},
    shaftCells:rect(left-3,frontRows,3,2),landingCells:rect(left,frontRows,1,2),flightWidthFt:4.5,flightRunFt:10,landingDepthFt:5,risesPerFlight:10};
  const queue=bedrooms.map(b=>({slotTags:[...b.slotTags]}));
  const result:Array<{level:number;rooms:BlueprintRoom[];grid:number[][]}>=[];
  for(let level=basement?-1:0;level<storeys;level++){
    const rooms:BlueprintRoom[]=[];
    const add=(purpose:RoomPurpose,owned:Cell[],tags?:string[])=>{
      const r=buildRoom(rooms.length,purpose,owned,rooms.length===0,purpose==='corridor',tags?.join(','));rooms.push(r);return r;
    };
    add('corridor',[...rect(left,0,1,rows),...layout.shaftCells.map(c=>({...c})),
      ...rect(0,0,left,frontRows),...(left>3?rect(0,frontRows,left-3,2):[])]);
    // The wide shaft occupies only the front-left bay. Any space beside it
    // belongs to circulation; it cannot become an unreachable decorative room.
    const split=(x:number,y:number,w:number,h:number,purposes:RoomPurpose[],groups?:BedroomAssignment[])=>{
      if(!purposes.length||h<purposes.length*2)return false;
      let offset=0;
      for(let i=0;i<purposes.length;i++){
        const height=Math.floor((h-offset)/(purposes.length-i));
        add(purposes[i],rect(x,y+offset,w,height),groups?.[i]?.slotTags);offset+=height;
      }
      return true;
    };
    if(level===0){
      add('hall',rect(0,livingRow,left,rows-livingRow));
      if(!split(left+1,0,right,rows,required))return;
      const staff=rooms.find(r=>r.purpose==='servant-room');
      if(staff)staff.forSlot=brief.slots.filter(s=>s.role==='servant').map(s=>s.tag).join(',');
    }else if(level<0){
      add('storage',rect(0,livingRow,left,rows-livingRow));add('cellar',rect(left+1,0,right,rows));
    }else{
      const floorsLeft=storeys-level,needed=Math.ceil(queue.length/floorsLeft);
      const groups=queue.splice(0,needed),leftCount=Math.min(Math.ceil(groups.length/2),Math.floor((rows-livingRow)/2));
      const leftGroups=groups.slice(0,leftCount),rightGroups=groups.slice(leftCount);
      if(!split(0,livingRow,left,rows-livingRow,leftGroups.length?leftGroups.map(()=> 'bedroom' as const):['study'],leftGroups)
        ||!split(left+1,0,right,rows,rightGroups.length?rightGroups.map(()=> 'bedroom' as const):['study'],rightGroups))return;
    }
    const grid=Array.from({length:rows},()=>Array<number>(cols).fill(-1));
    for(const r of rooms)for(const c of r.cells){if(grid[c.cy][c.cx]!==-1)throw new Error('Household rooms overlap');grid[c.cy][c.cx]=r.id;}
    result.push({level,rooms,grid});
  }
  if(queue.length)return;
  return {floors:result,layout,entry:{roomId:0,x:left*5+2.5,y:0}};
}

/** Keep the authored court/return shape instead of occupying its empty cells.
 * Rebuild each room's anchor and bounds from its surviving cells. Empty or
 * disconnected rooms and unsupported stairs refuse; the caller still checks
 * the complete furnishings, private leaves and body-width routes afterward. */
function fitHouseholdRoomsToFootprint(base:HouseholdRoomPlan,footprint:readonly Cell[],cols:number,rows:number):HouseholdRoomPlan|undefined {
  const key=(c:Cell)=>c.cx+':'+c.cy,allowed=new Set(footprint.map(key));
  if(!allowed.size||allowed.size!==footprint.length||footprint.some(c=>!Number.isInteger(c.cx)||!Number.isInteger(c.cy)
    ||c.cx<0||c.cy<0||c.cx>=cols||c.cy>=rows))return;
  if(base.layout&&[...base.layout.shaftCells,...base.layout.landingCells].some(c=>!allowed.has(key(c))))return;
  const floors:HouseholdRoomPlan['floors']=[];
  for(const floor of base.floors){
    const rooms:BlueprintRoom[]=[],grid=Array.from({length:rows},()=>Array<number>(cols).fill(-1));
    for(const room of floor.rooms){
      const cells=room.cells.filter(c=>allowed.has(key(c)));
      if(!cells.length)return;
      const remaining=new Set(cells.map(key)),queue=[cells[0]];remaining.delete(key(cells[0]));
      for(let i=0;i<queue.length;i++)for(const [dx,dy]of [[1,0],[-1,0],[0,1],[0,-1]]){
        const next={cx:queue[i].cx+dx,cy:queue[i].cy+dy};
        if(remaining.delete(key(next)))queue.push(next);
      }
      if(remaining.size)return;
      const shaped=buildRoom(room.id,room.purpose,cells,room.isMain,room.isCorridor,room.forSlot);
      for(const c of cells){if(grid[c.cy][c.cx]!==-1)return;grid[c.cy][c.cx]=room.id;}
      rooms.push(shaped);
    }
    if(footprint.some(c=>grid[c.cy][c.cx]===-1))return;
    const shaft=new Set(base.layout?.shaftCells.map(key)??[]);
    const shared=new Set(rooms[0].cells.filter(c=>!shaft.has(key(c))).map(key));
    if(rooms.slice(1).some(room=>!room.cells.some(c=>[[1,0],[-1,0],[0,1],[0,-1]]
      .some(([dx,dy])=>shared.has(key({cx:c.cx+dx,cy:c.cy+dy}))))))return;
    floors.push({level:floor.level,rooms,grid});
  }
  // The street entry must still open into the exact shared room it names.
  const ground=floors.find(f=>f.level===0),entryCell={cx:Math.floor(base.entry.x/5),cy:0};
  if(!ground||ground.grid[entryCell.cy]?.[entryCell.cx]!==base.entry.roomId)return;
  return {...base,floors};
}

/** A deep rowhouse keeps the street's narrow frontage. Its return stairs sit
 * at the rear, beside the shared passage; upper chambers open off that passage.
 * The ground hall uses the whole frontage so meals do not occupy a ten-foot
 * strip. Extra stories must already be allocated by the town, never added here. */
function planNarrowHouseholdDemandRooms(cols:number,rows:number,storeys:number,basement:boolean,
  brief:HouseholdBrief,bedrooms:BedroomAssignment[],required:RoomPurpose[]){
  const hallRows=4,landingRow=rows-4,shaftRow=rows-3;
  if(rows<10||storeys<2||landingRow-hallRows<required.length*2)return;
  const rect=(x:number,y:number,w:number,h:number):Cell[]=>Array.from({length:w*h},(_,i)=>({cx:x+i%w,cy:y+Math.floor(i/w)}));
  const layout:ReturnStairLayout={kind:'return',origin:{x:10,y:shaftRow*5},runDir:{dx:0,dy:1},acrossDir:{dx:-1,dy:0},
    shaftCells:rect(0,shaftRow,2,3),landingCells:rect(0,landingRow,2,1),flightWidthFt:4.5,flightRunFt:10,landingDepthFt:5,risesPerFlight:10};
  const queue=bedrooms.map(b=>({slotTags:[...b.slotTags]}));
  const result:Array<{level:number;rooms:BlueprintRoom[];grid:number[][]}>=[];
  for(let level=basement?-1:0;level<storeys;level++){
    const rooms:BlueprintRoom[]=[];
    const add=(purpose:RoomPurpose,owned:Cell[],tags?:string[])=>{
      const r=buildRoom(rooms.length,purpose,owned,rooms.length===0,purpose==='corridor',tags?.join(','));rooms.push(r);return r;
    };
    const front=level===0?hallRows:0;
    add('corridor',[...rect(cols-1,front,1,landingRow-front),...rect(0,landingRow,cols,rows-landingRow)]);
    const split=(y:number,h:number,purposes:RoomPurpose[],groups?:BedroomAssignment[])=>{
      if(!purposes.length||h<purposes.length*2)return false;
      let offset=0;
      for(let i=0;i<purposes.length;i++){
        const height=Math.floor((h-offset)/(purposes.length-i));
        add(purposes[i],rect(0,y+offset,cols-1,height),groups?.[i]?.slotTags);offset+=height;
      }
      return true;
    };
    if(level===0){
      add('hall',rect(0,0,cols,hallRows));
      if(!split(hallRows,landingRow-hallRows,required))return;
      const staff=rooms.find(r=>r.purpose==='servant-room');
      if(staff)staff.forSlot=brief.slots.filter(s=>s.role==='servant').map(s=>s.tag).join(',');
    }else if(level<0){
      add('cellar',rect(0,0,cols-1,landingRow));
    }else{
      const groups=queue.splice(0,Math.ceil(queue.length/(storeys-level)));
      if(!split(0,landingRow,groups.length?groups.map(()=> 'bedroom' as const):['study'],groups))return;
    }
    const grid=Array.from({length:rows},()=>Array<number>(cols).fill(-1));
    for(const r of rooms)for(const c of r.cells){if(grid[c.cy][c.cx]!==-1)throw new Error('Narrow household rooms overlap');grid[c.cy][c.cx]=r.id;}
    result.push({level,rooms,grid});
  }
  if(queue.length)return;
  return {floors:result,layout,entry:{roomId:1,x:(cols-.5)*5,y:0}};
}

/** Modest households need not buy an extra floor merely to obtain private
 * sleeping rooms. A shared entrance passage serves a front living room,
 * sleeping chambers and cooking/work rooms on the same level. No shaft or
 * basement connection is invented; the complete furnishing audit still decides
 * whether this particular household can inhabit the allocated rectangle. */
function planBalancedSingleFloorRooms(cols:number,rows:number,brief:HouseholdBrief,
  bedrooms:BedroomAssignment[],required:RoomPurpose[],basement:boolean,stairFrontPassage=false):HouseholdRoomPlan|undefined {
  // Moving a cellar shaft consumes real space. Retain the existing usable
  // living bay by extending its reservation, then fit every sleeping group.
  // A shallow lot refuses instead of losing a bedroom or inventing a story.
  const frontRows=basement&&stairFrontPassage?1:0;
  const corridorWidth=brief.wealth==='wealthy'?2:1,hallRows=(basement&&brief.slots.length>8?6:4)+frontRows;
  const left=Math.max(3,Math.floor((cols-corridorWidth)/2)),right=cols-left-corridorWidth;
  if(right<2||rows<hallRows+2||!bedrooms.length)return;
  const leftCapacity=Math.floor((rows-hallRows)/2),rightCapacity=Math.floor(rows/2)-required.length;
  const minimumLeft=Math.max(0,bedrooms.length-rightCapacity),maximumLeft=Math.min(bedrooms.length,leftCapacity);
  if(minimumLeft>maximumLeft)return;
  const leftCount=Math.max(minimumLeft,Math.min(maximumLeft,Math.ceil((bedrooms.length+required.length-2)/2)));
  const rect=(x:number,y:number,w:number,h:number):Cell[]=>Array.from({length:w*h},(_,i)=>({cx:x+i%w,cy:y+Math.floor(i/w)}));
  const rooms:BlueprintRoom[]=[];
  const add=(purpose:RoomPurpose,cells:Cell[],tags?:string[])=>{
    const room=buildRoom(rooms.length,purpose,cells,rooms.length===0,purpose==='corridor',tags?.join(','));
    rooms.push(room);return room;
  };
  // Wealthy, larger homes reserve a ten-foot shared spine. Every room opens
  // independently onto it; bedrooms never become someone else's passage.
  const shaft=basement?rect(left-3,frontRows,3,2):[];
  const shared=[...rect(left,0,corridorWidth,rows),...shaft,...rect(0,0,left,frontRows)];
  const sharedKeys=new Set(shared.map(c=>c.cx+':'+c.cy));
  add('corridor',shared);
  // A real cellar retains the existing return stair in shared space. Keep
  // living furniture out of its shaft; do not erase the basement to fit beds.
  add('hall',rect(0,0,left,hallRows).filter(c=>!sharedKeys.has(c.cx+':'+c.cy)));
  const leftGroups=bedrooms.slice(0,leftCount),rightGroups=bedrooms.slice(leftCount);
  const split=(x:number,y:number,w:number,h:number,purposes:RoomPurpose[],groups:BedroomAssignment[])=>{
    if(!purposes.length||h<purposes.length*2)return false;
    let offset=0,bed=0;
    for(let i=0;i<purposes.length;i++){
      const height=Math.floor((h-offset)/(purposes.length-i)),purpose=purposes[i];
      const tags=purpose==='bedroom'?groups[bed++].slotTags
        :purpose==='servant-room'?brief.slots.filter(s=>s.role==='servant').map(s=>s.tag):undefined;
      add(purpose,rect(x,y+offset,w,height),tags);offset+=height;
    }
    return true;
  };
  if(!split(0,hallRows,left,rows-hallRows,leftGroups.length?leftGroups.map(()=> 'bedroom' as const):['storage'],leftGroups)
    ||!split(left+corridorWidth,0,right,rows,[...required,...rightGroups.map(()=> 'bedroom' as const)],rightGroups))return;
  const makeFloor=(level:number,list:BlueprintRoom[])=>{
    const grid=Array.from({length:rows},()=>Array<number>(cols).fill(-1));
    for(const room of list)for(const cell of room.cells){if(grid[cell.cy][cell.cx]!==-1)throw Error('Current household rooms overlap.');grid[cell.cy][cell.cx]=room.id;}
    return {level,rooms:list,grid};
  };
  const floors=[makeFloor(0,rooms)];
  let layout:ReturnStairLayout|undefined;
  if(basement){
    const lower:BlueprintRoom[]=[];
    const addLower=(purpose:RoomPurpose,cells:Cell[])=>lower.push(buildRoom(lower.length,purpose,cells,lower.length===0,purpose==='corridor'));
    addLower('corridor',shared.map(c=>({...c})));
    addLower('storage',rect(0,0,left,rows).filter(c=>!sharedKeys.has(c.cx+':'+c.cy)));
    addLower('cellar',rect(left+corridorWidth,0,right,rows));
    floors.unshift(makeFloor(-1,lower));
    layout={kind:'return',origin:{x:left*5,y:(2+frontRows)*5},runDir:{dx:-1,dy:0},acrossDir:{dx:0,dy:-1},
      shaftCells:shaft,landingCells:rect(left,frontRows,1,2),flightWidthFt:4.5,flightRunFt:10,landingDepthFt:5,risesPerFlight:10};
  }
  return {floors,layout,entry:{roomId:0,x:left*5+2.5,y:0}};
}


/** Wide current homes can turn the existing two-wing program across the plot.
 * A full-depth shared entry passage connects the street to the transverse hall;
 * rooms, cellar stair and ownership groups rotate together. This is only a
 * fallback for an otherwise refused fresh current single-floor room program. */
function planWideSingleFloorRooms(cols:number,rows:number,brief:HouseholdBrief,
 bedrooms:BedroomAssignment[],required:RoomPurpose[],basement:boolean,stairFrontPassage=false):HouseholdRoomPlan|undefined {
 const lane=brief.wealth==='wealthy'?2:1;
 if(cols<=rows+lane)return;
 const base=planBalancedSingleFloorRooms(rows,cols-lane,brief,bedrooms,required,basement,stairFrontPassage);
 if(!base)return;
 const cell=(c:Cell):Cell=>({cx:lane+c.cy,cy:rows-1-c.cx});
 const passage:Cell[]=Array.from({length:lane*rows},(_,i)=>({cx:i%lane,cy:Math.floor(i/lane)}));
 const floors=base.floors.map(f=>{
  const rooms=f.rooms.map(r=>buildRoom(r.id,r.purpose,
   [...r.cells.map(cell),...(r.isCorridor?passage.map(c=>({...c})):[])],r.isMain,r.isCorridor,r.forSlot));
  const grid=Array.from({length:rows},()=>Array<number>(cols).fill(-1));
  for(const room of rooms)for(const c of room.cells){if(grid[c.cy][c.cx]!==-1)throw Error('Wide current household rooms overlap.');grid[c.cy][c.cx]=room.id;}
  return{level:f.level,rooms,grid};
 });
 const direction=(d:{dx:number;dy:number})=>({dx:d.dy,dy:-d.dx});
 const layout=base.layout?{...base.layout,
  origin:{x:lane*5+base.layout.origin.y,y:rows*5-base.layout.origin.x},
  runDir:direction(base.layout.runDir),acrossDir:direction(base.layout.acrossDir),
  shaftCells:base.layout.shaftCells.map(cell),landingCells:base.layout.landingCells.map(cell)}:undefined;
 return{floors,layout,entry:{roomId:0,x:lane*5/2,y:0}};
}

function planSingleFloorHouseholdRooms(cols:number,rows:number,brief:HouseholdBrief,
  bedrooms:BedroomAssignment[],required:RoomPurpose[]){
  const left=Math.max(2,Math.floor((cols-1)/2)),right=cols-left-1;
  if(cols<5||rows<4||right<2||bedrooms.length===0)return;
  const rect=(x:number,y:number,w:number,h:number):Cell[]=>Array.from({length:w*h},(_,i)=>({cx:x+i%w,cy:y+Math.floor(i/w)}));
  const rooms:BlueprintRoom[]=[];
  const add=(purpose:RoomPurpose,cells:Cell[],tags?:string[])=>{
    const room=buildRoom(rooms.length,purpose,cells,rooms.length===0,purpose==='corridor',tags?.join(','));
    rooms.push(room);return room;
  };
  add('corridor',rect(left,0,1,rows));
  // A shallower, wider site divides its front and rear evenly; deeper sites
  // retain the fifteen-foot living bay. Furniture and door checks still apply.
  // A narrow rear bay cannot hold a furnished couple's room and its door.
  // For the compact one-bedroom program, cooking occupies that bay and the
  // bedroom gets the full opposite wing instead. No bed or clearance is dropped.
  const hallRows=rows===4?2:3;
  add('hall',rect(0,0,left,hallRows));
  if(rows-hallRows<2)return;
  const compact=left===2&&bedrooms.length===1&&required.length===1&&required[0]==='kitchen';
  add(compact?'kitchen':'bedroom',rect(0,hallRows,left,rows-hallRows),compact?undefined:bedrooms[0].slotTags);
  const purposes:RoomPurpose[]=compact?['bedroom']:[...required,...bedrooms.slice(1).map(()=> 'bedroom' as const)];
  if(!purposes.length||rows<purposes.length*2)return;
  let offset=0,bedroom=compact?0:1;
  for(let i=0;i<purposes.length;i++){
    const height=Math.floor((rows-offset)/(purposes.length-i)),purpose=purposes[i];
    const tags=purpose==='bedroom'?bedrooms[bedroom++].slotTags
      :purpose==='servant-room'?brief.slots.filter(s=>s.role==='servant').map(s=>s.tag):undefined;
    add(purpose,rect(left+1,offset,right,height),tags);offset+=height;
  }
  const grid=Array.from({length:rows},()=>Array<number>(cols).fill(-1));
  for(const room of rooms)for(const cell of room.cells)grid[cell.cy][cell.cx]=room.id;
  return {floors:[{level:0,rooms,grid}],layout:undefined as ReturnStairLayout|undefined,
    entry:{roomId:0,x:left*5+2.5,y:0}};
}

/** The main-room purpose per building type — the headline the largest room
 *  gets. Exported so briefProgram can drop a trade demand the headline already
 *  satisfies (e.g. a smithy's forge). */
export const HEADLINE: Record<BuildingType, RoomPurpose> = {
  cottage: 'hall',
  tavern: 'common-room',
  manor: 'great-hall',
  shop: 'shopfront',
  workshop: 'workshop',
  townhouse: 'hall',
  tenement: 'hall',
  farmstead: 'hall',
  smithy: 'forge',
  inn: 'common-room',
  storehouse: 'storage',
  temple: 'nave',
  keep: 'great-hall',
  civic: 'hall',
  // Named landmarks (town/population.ts caps how many a town may hold).
  library: 'study',
  guildhall: 'great-hall',
  granary: 'storage',
  windmill: 'workshop',
  lumbermill: 'workshop',
  school: 'hall',
  shrine: 'sanctuary',
  barracks: 'guard-room',
  bakery: 'shopfront',
};

/** One slot in a room program: min required, max allowed. */
export interface ProgramSlot { purpose: RoomPurpose; min: number; max: number; }

/** Optional household-brief inputs for {@link assignPurposes}. Every field is
 *  optional; passing none (or `{}`) reproduces the v1 program byte-for-byte. */
export interface AssignOptions {
  /** Extra slots appended AFTER the type program's slots. MUST arrive
   *  min === max (Task 6 guarantees this) so no extra 'program'-stream draws
   *  happen and optless calls stay byte-stable. */
  extraSlots?: ProgramSlot[];
  /** Trade-room placement constraints (street-facing / adjacency). */
  tradeDemands?: TradeRoomDemand[];
  /** Bedrooms to hand out ON THIS FLOOR. MUTATED: consumed entries are
   *  removed so a caller can thread one queue across floors. */
  bedroomQueue?: BedroomAssignment[];
}

/** Ordered slots (bigger rooms are assigned first), then a filler purpose. */
interface RoomProgram { slots: ProgramSlot[]; filler: RoomPurpose; }

const PROGRAMS: Record<BuildingType, RoomProgram> = {
  cottage: {
    slots: [
      { purpose: 'kitchen', min: 1, max: 1 },
      { purpose: 'bedroom', min: 1, max: 2 },
      { purpose: 'pantry', min: 0, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'bedroom',
  },
  tavern: {
    slots: [
      { purpose: 'kitchen', min: 1, max: 1 },
      { purpose: 'cellar', min: 0, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'guest-room',
  },
  manor: {
    slots: [
      { purpose: 'kitchen', min: 1, max: 1 },
      { purpose: 'solar', min: 1, max: 1 },
      { purpose: 'study', min: 0, max: 1 },
      { purpose: 'guard-room', min: 0, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'bedroom',
  },
  shop: {
    slots: [
      { purpose: 'workshop', min: 1, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
      { purpose: 'kitchen', min: 0, max: 1 },
    ],
    filler: 'bedroom',
  },
  workshop: {
    slots: [
      { purpose: 'storage', min: 0, max: 1 },
      { purpose: 'private-room', min: 1, max: 1 },
    ],
    filler: 'workshop',
  },
  townhouse: {
    slots: [
      { purpose: 'kitchen', min: 1, max: 1 },
      { purpose: 'bedroom', min: 1, max: 2 },
      { purpose: 'pantry', min: 0, max: 1 },
    ],
    filler: 'bedroom',
  },
  tenement: {
    slots: [
      { purpose: 'kitchen', min: 1, max: 1 },
    ],
    filler: 'private-room',
  },
  farmstead: {
    slots: [
      { purpose: 'kitchen', min: 1, max: 1 },
      { purpose: 'bedroom', min: 1, max: 2 },
      { purpose: 'pantry', min: 1, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'bedroom',
  },
  smithy: {
    slots: [
      { purpose: 'workshop', min: 1, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
      { purpose: 'bedroom', min: 0, max: 1 },
    ],
    filler: 'storage',
  },
  inn: {
    slots: [
      { purpose: 'kitchen', min: 1, max: 1 },
      { purpose: 'cellar', min: 0, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'guest-room',
  },
  storehouse: {
    slots: [
      { purpose: 'stockroom', min: 1, max: 1 },
    ],
    filler: 'storage',
  },
  temple: {
    slots: [
      { purpose: 'sanctuary', min: 1, max: 1 },
      { purpose: 'vestry', min: 1, max: 1 },
      { purpose: 'private-room', min: 0, max: 1 },
    ],
    filler: 'private-room',
  },
  keep: {
    slots: [
      { purpose: 'guard-room', min: 1, max: 1 },
      { purpose: 'armory', min: 1, max: 1 },
      { purpose: 'kitchen', min: 1, max: 1 },
      { purpose: 'solar', min: 0, max: 1 },
    ],
    filler: 'bedroom',
  },
  civic: {
    slots: [
      { purpose: 'study', min: 1, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'private-room',
  },
  // --- named landmarks ---
  // Each one reuses the existing RoomPurpose vocabulary: a landmark is a
  // recognizable ROOM MIX, not a new kind of room.
  library: {
    slots: [
      { purpose: 'study', min: 1, max: 2 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'study',
  },
  guildhall: {
    slots: [
      { purpose: 'counting-room', min: 1, max: 1 },
      { purpose: 'study', min: 0, max: 1 },
      { purpose: 'kitchen', min: 0, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'private-room',
  },
  granary: {
    slots: [
      { purpose: 'stockroom', min: 1, max: 1 },
    ],
    filler: 'storage',
  },
  windmill: {
    slots: [
      { purpose: 'storage', min: 1, max: 1 },
    ],
    filler: 'workshop',
  },
  lumbermill: {
    slots: [
      { purpose: 'stockroom', min: 1, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'workshop',
  },
  school: {
    slots: [
      { purpose: 'study', min: 1, max: 2 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'study',
  },
  shrine: {
    slots: [
      { purpose: 'vestry', min: 0, max: 1 },
    ],
    filler: 'sanctuary',
  },
  barracks: {
    slots: [
      { purpose: 'armory', min: 1, max: 1 },
      { purpose: 'kitchen', min: 1, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'bedroom',
  },
  bakery: {
    slots: [
      { purpose: 'workshop', min: 1, max: 1 },
      { purpose: 'pantry', min: 0, max: 1 },
      { purpose: 'storage', min: 0, max: 1 },
    ],
    filler: 'bedroom',
  },
};

/** A habitable room needs a 2x2-cell area for furniture beside circulation. */
function isCorridorShape(cells: Cell[]): boolean {
  if (cells.length < 3) return false;
  // A bent five-foot strip has a wide bounding box but still cannot hold a
  // bedroom. Inspect occupied cells, not bounding-box width, and retain the
  // narrow area as useful circulation rather than calling it a guest room.
  const occupied = new Set(cells.map(c => `${c.cx},${c.cy}`));
  return !cells.some(c => occupied.has(`${c.cx + 1},${c.cy}`)
    && occupied.has(`${c.cx},${c.cy + 1}`)
    && occupied.has(`${c.cx + 1},${c.cy + 1}`));
}

function bboxFeet(cells: Cell[]): BlueprintRoom['bbox'] {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const c of cells) {
    minX = Math.min(minX, c.cx); maxX = Math.max(maxX, c.cx);
    minY = Math.min(minY, c.cy); maxY = Math.max(maxY, c.cy);
  }
  return {
    x: minX * CELL_FT,
    y: minY * CELL_FT,
    w: (maxX - minX + 1) * CELL_FT,
    d: (maxY - minY + 1) * CELL_FT,
  };
}

/** Shared-edge counts between room ids: adj.get(a).get(b) = number of
 *  orthogonal cell pairs on the a|b boundary. Built once from rg; RNG-free. */
function buildAdjacency(rg: number[][]): Map<number, Map<number, number>> {
  const adj = new Map<number, Map<number, number>>();
  const bump = (a: number, b: number) => {
    let row = adj.get(a);
    if (!row) { row = new Map(); adj.set(a, row); }
    row.set(b, (row.get(b) ?? 0) + 1);
  };
  for (let y = 0; y < rg.length; y++) {
    for (let x = 0; x < rg[y].length; x++) {
      const id = rg[y][x];
      if (id < 0) continue;
      const right = x + 1 < rg[y].length ? rg[y][x + 1] : -1;
      const down = y + 1 < rg.length ? rg[y + 1][x] : -1;
      if (right >= 0 && right !== id) { bump(id, right); bump(right, id); }
      if (down >= 0 && down !== id) { bump(id, down); bump(down, id); }
    }
  }
  return adj;
}

/** The room cell closest to the room's centroid (ties: row-major first —
 *  cells arrive in row-major order and strict `<` keeps the first winner).
 *  Guaranteed to be a member of `cells`, unlike a bbox center. RNG-free. */
function anchorCell(cells: Cell[]): Cell {
  let sx = 0, sy = 0;
  for (const c of cells) { sx += c.cx; sy += c.cy; }
  const mx = sx / cells.length;
  const my = sy / cells.length;
  let best = cells[0];
  let bestD = Infinity;
  for (const c of cells) {
    const d = (c.cx - mx) * (c.cx - mx) + (c.cy - my) * (c.cy - my);
    if (d < bestD) { bestD = d; best = c; }
  }
  return { cx: best.cx, cy: best.cy };
}

/** Room ids, cells-by-id, corridor set and main room — the geometry analysis
 *  both {@link assignPurposes} and {@link assignUpperPurposes} share. RNG-free:
 *  the room grid alone determines every field. */
interface FloorRooms {
  ids: number[];
  cellsById: Map<number, Cell[]>;
  corridor: Set<number>;
  mainId: number;
}

/** Collect cells per room id, detect corridors and pick the main room. */
function analyzeFloor(path: SeedPath, rg: number[][]): FloorRooms {
  // Collect cells per room id (row-major, so cell order is deterministic).
  const cellsById = new Map<number, Cell[]>();
  for (let y = 0; y < rg.length; y++) {
    for (let x = 0; x < rg[y].length; x++) {
      const id = rg[y][x];
      if (id < 0) continue;
      let cells = cellsById.get(id);
      if (!cells) { cells = []; cellsById.set(id, cells); }
      cells.push({ cx: x, cy: y });
    }
  }
  if (cellsById.size === 0) {
    throw new Error(`program: empty room grid at ${path}`);
  }

  const ids = [...cellsById.keys()].sort((a, b) => a - b);
  const bySize = (a: number, b: number) =>
    (cellsById.get(b) as Cell[]).length - (cellsById.get(a) as Cell[]).length || a - b;
  const corridor = new Set<number>();
  for (const id of ids) {
    if (isCorridorShape(cellsById.get(id) as Cell[])) corridor.add(id);
  }
  // A floor must keep at least one real room; if everything reads as a
  // corridor (degenerate skinny footprint), the largest run is the room.
  if (corridor.size === ids.length) {
    corridor.delete([...ids].sort(bySize)[0]);
  }
  // Main room: largest non-corridor (ties broken by lowest id).
  const mainId = ids.filter((id) => !corridor.has(id)).sort(bySize)[0];
  return { ids, cellsById, corridor, mainId };
}

/** Ids of rooms that own a street-facing outer edge: a cell on the min-y
 *  boundary of its column whose north neighbor is outside. RNG-free. */
function streetRoomsOf(rg: number[][]): Set<number> {
  const cols = rg.reduce((m, row) => Math.max(m, row.length), 0);
  const minCyOfColumn = (cx: number): number => {
    for (let cy = 0; cy < rg.length; cy++) if ((rg[cy]?.[cx] ?? -1) >= 0) return cy;
    return Infinity;
  };
  const street = new Set<number>();
  for (let cx = 0; cx < cols; cx++) {
    const minCy = minCyOfColumn(cx);
    if (!Number.isFinite(minCy)) continue;
    const id = rg[minCy]?.[cx] ?? -1;
    // North neighbor of the top occupied cell is outside by construction.
    if (id >= 0 && (rg[minCy - 1]?.[cx] ?? -1) < 0) street.add(id);
  }
  return street;
}

/** Materialize a BlueprintRoom for one id from the shared floor analysis. */
function buildRoom(
  id: number,
  purpose: RoomPurpose,
  cells: Cell[],
  isMain: boolean,
  isCorridor: boolean,
  forSlot?: string,
): BlueprintRoom {
  const room: BlueprintRoom = {
    id,
    purpose,
    cells,
    area: cells.length,
    anchor: anchorCell(cells),
    bbox: bboxFeet(cells),
    isMain,
    isCorridor,
  };
  if (forSlot !== undefined) room.forSlot = forSlot;
  return room;
}

/**
 * Assign purposes to the rooms of a partitioned floor.
 *
 * @param path room-id grid from partition(): rg[y][x], -1 outside, ids
 *   compact from 0.
 * @param opts optional household-brief inputs (extra slots, trade demands,
 *   bedroom queue). Omitted or `{}` reproduces the v1 program byte-for-byte.
 * @returns one BlueprintRoom per id, ordered by id.
 */
export function assignPurposes(
  path: SeedPath,
  type: BuildingType,
  rg: number[][],
  opts?: AssignOptions,
): BlueprintRoom[] {
  const rng = rngFromPath(streamPath(path, 'program'));

  const { ids, cellsById, corridor } = analyzeFloor(path, rg);
  const cellsOf = (id: number) => cellsById.get(id) as Cell[];
  const bySize = (a: number, b: number) =>
    cellsOf(b).length - cellsOf(a).length || a - b;

  // Street ownership (RNG-free): rooms with a min-y outer edge front the road.
  const streetRooms = streetRoomsOf(rg);
  // Trade-room placement constraints, keyed by demanded purpose.
  const tradeByPurpose = new Map<RoomPurpose, TradeRoomDemand>();
  for (const d of opts?.tradeDemands ?? []) tradeByPurpose.set(d.purpose, d);

  // Main room: normally the largest non-corridor (size order). But when a
  // street-facing trade demand targets the HEADLINE purpose (e.g. a smithy's
  // forge), the headline IS the main room, so bias main selection to the
  // largest STREET-FACING candidate — an honest constraint, relaxed to size
  // order when no candidate fronts the street.
  const headlineDemand = tradeByPurpose.get(HEADLINE[type]);
  const nonCorridor = ids.filter((id) => !corridor.has(id)).sort(bySize);
  const mainId =
    headlineDemand?.streetFacing
      ? nonCorridor.find((id) => streetRooms.has(id)) ?? nonCorridor[0]
      : nonCorridor[0];

  // Build the purpose queue for the remaining rooms: required slots first,
  // RNG-decided optional extras, then filler. One rng draw per slot keeps
  // the stream consumption independent of room count.
  const program = PROGRAMS[type];
  const queue: RoomPurpose[] = [];
  for (const slot of program.slots) {
    const extra = slot.max > slot.min ? rng.nextInt(0, slot.max - slot.min + 1) : 0;
    for (let i = 0; i < slot.min + extra; i++) queue.push(slot.purpose);
  }
  // Brief extras append AFTER the type program. INVARIANT: every extra slot
  // arrives min === max (Task 6 emits only fixed slots), so no rng.nextInt
  // fires here — the 'program' stream stays byte-identical to the optless
  // path. A max > min extra would silently shift every downstream draw.
  const extraSlots = opts?.extraSlots ?? [];
  for (const slot of extraSlots) {
    if (slot.max !== slot.min) {
      throw new Error(
        `program: extra slot '${slot.purpose}' must be min===max (got ${slot.min}..${slot.max})`,
      );
    }
    for (let i = 0; i < slot.min; i++) queue.push(slot.purpose);
  }

  // Hand purposes to the remaining rooms. Base order is largest first, so
  // important program rooms (kitchen before pantry) land in the roomier
  // spaces — but kitchen prefers a room touching the main room (or, second
  // choice, a corridor that touches main), and pantry/cellar prefer a room
  // touching the kitchen. Selection is pure deterministic scoring over the
  // size-sorted list: no RNG draws, so the 'program' stream consumption is
  // unchanged. When no adjacent room is free we relax to the size-order
  // pick — a legitimate constraint relaxation, not a silent fallback.
  const rest = ids
    .filter((id) => id !== mainId && !corridor.has(id))
    .sort(bySize);
  const adj = buildAdjacency(rg);
  const sharedEdges = (a: number, b: number): number => adj.get(a)?.get(b) ?? 0;
  // Corridors that touch the main room: a kitchen off one of these still
  // "serves" the hall through the corridor (second-choice placement).
  const mainCorridors = [...corridor].filter((c) => sharedEdges(c, mainId) > 0);

  const unassigned = new Set(rest);
  /** Best unassigned room by score tier; ties resolve to the earliest entry
   *  in `rest` (largest room, then lowest id) via strict `>`. Score 0 for
   *  everything degrades to exactly the old size-order pick. */
  const pickBest = (score: (id: number) => number): number => {
    let best = -1;
    let bestScore = -1;
    for (const id of rest) {
      if (!unassigned.has(id)) continue;
      const s = score(id);
      if (s > bestScore) { bestScore = s; best = id; }
    }
    return best;
  };
  /** Kitchen placement score. Adjacency to main dominates; when a pantry or
   *  cellar is waiting in the program, a kitchen spot that still has a free
   *  neighbor for it outranks one boxed in by main/corridors/outside. */
  const kitchenScore = (id: number, wantsNeighbor: boolean): number => {
    // Keep cooking out of the only route to a guest wing. Count rooms that
    // become unreachable from the public main room if the kitchen is closed;
    // this circulation constraint takes precedence over pantry adjacency.
    const reachable = new Set([mainId]);
    const pending = [mainId];
    while (pending.length > 0) {
      const current = pending.pop()!;
      for (const neighbor of adj.get(current)?.keys() ?? []) {
        if (neighbor === id || reachable.has(neighbor)) continue;
        reachable.add(neighbor);
        pending.push(neighbor);
      }
    }
    const cutOffRooms = ids.length - 1 - reachable.size;
    // Detect a fifteen-foot cooking/work area rather than a ten-foot strip.
    // A narrow room touching three or more neighbors is likely to be the
    // central passage joining guest rooms to the common room.
    const kitchenCells = cellsOf(id);
    const occupied = new Set(kitchenCells.map(c => `${c.cx},${c.cy}`));
    const hasWorkArea = kitchenCells.some(c =>
      [0, 1, 2].every(dx => [0, 1, 2].every(dy => occupied.has(`${c.cx + dx},${c.cy + dy}`))));
    const base =
      sharedEdges(id, mainId) > 0 ? 2 // shares a wall with main
      : mainCorridors.some((c) => sharedEdges(id, c) > 0) ? 1 // via corridor
      : 0;
    const neighborBonus =
      wantsNeighbor &&
      rest.some((r) => r !== id && unassigned.has(r) && sharedEdges(id, r) > 0)
        ? 1 : 0;
    // Offset keeps every candidate score non-negative for the shared picker.
    const adjacencyScore = base * 2 + neighborBonus;
    if (type !== 'tavern' && type !== 'inn') return adjacencyScore;
    const narrowHub = !hasWorkArea && (adj.get(id)?.size ?? 0) >= 3;
    return (ids.length - cutOffRooms) * 1000
      + (narrowHub ? 0 : 100) + adjacencyScore;
  };

  // Assignment order: pantry/cellar move directly after the kitchen so
  // earlier plain slots (bedrooms) don't use up the kitchen-adjacent rooms
  // before the pantry gets its pick. Stable otherwise.
  const pantryLike = queue.filter((p) => p === 'pantry' || p === 'cellar');
  const others = queue.filter((p) => p !== 'pantry' && p !== 'cellar');
  const order: RoomPurpose[] = [];
  for (const p of others) {
    order.push(p);
    if (p === 'kitchen') { order.push(...pantryLike); pantryLike.length = 0; }
  }
  order.push(...pantryLike); // no kitchen in the queue: keep original spot

  const purposeById = new Map<number, RoomPurpose>();
  const forSlotById = new Map<number, string>();
  let storageCount = 0;
  let kitchenId = -1;
  // Already-placed room per purpose, for a demand's `adjacentTo` scoring.
  const placedByPurpose = new Map<RoomPurpose, number>();
  // Bedroom tags to hand out in order (mutated: consumed entries removed).
  const bedroomQueue = opts?.bedroomQueue;
  /** Trade-demand bonus: +4 street when demanded street-facing, +1 per shared
   *  edge with the already-placed `adjacentTo` room. Dominates kitchen scores.*/
  const tradeScore = (id: number, purpose: RoomPurpose): number => {
    const demand = tradeByPurpose.get(purpose);
    if (!demand) return 0;
    let s = 0;
    if (demand.streetFacing && streetRooms.has(id)) s += 4;
    if (demand.adjacentTo !== undefined) {
      const anchorId = placedByPurpose.get(demand.adjacentTo);
      if (anchorId !== undefined) s += sharedEdges(id, anchorId);
    }
    return s;
  };
  for (const purpose of order) {
    if (unassigned.size === 0) break;
    // Storage hard cap: no plan is half storeroom from its SLOT list. This
    // only guards slot-driven storage; the filler pass below is deliberately
    // exempt, so storehouse/smithy (`filler: 'storage'`) legitimately fill
    // their remaining rooms with storage.
    if (purpose === 'storage' && storageCount >= 1) continue;
    let id: number;
    if (tradeByPurpose.has(purpose)) {
      // Trade rooms lead with their brief constraint; relaxation stays honest
      // (no candidate scores > 0 → size-order pick).
      id = pickBest((r) => tradeScore(r, purpose));
      // A kitchen demanded as a trade room still anchors pantry/cellar.
      if (purpose === 'kitchen') kitchenId = id;
    } else if (purpose === 'kitchen') {
      const wantsNeighbor = order.some((p) => p === 'pantry' || p === 'cellar');
      id = pickBest((r) => kitchenScore(r, wantsNeighbor));
      kitchenId = id;
    } else if ((purpose === 'pantry' || purpose === 'cellar') && kitchenId >= 0) {
      id = pickBest((r) => (sharedEdges(r, kitchenId) > 0 ? 1 : 0));
    } else {
      id = pickBest(() => 0); // plain size order
    }
    if (purpose === 'storage') storageCount++;
    // A briefed bedroom consumes the next queue entry, stamping its tags.
    if (purpose === 'bedroom' && bedroomQueue && bedroomQueue.length > 0) {
      const next = bedroomQueue.shift() as BedroomAssignment;
      forSlotById.set(id, next.slotTags.join(','));
    }
    purposeById.set(id, purpose);
    placedByPurpose.set(purpose, id);
    unassigned.delete(id);
  }
  for (const id of unassigned) purposeById.set(id, program.filler);

  // A public house needs guest circulation, not bedrooms used as passageways.
  // When several spare rooms would all become guest rooms, keep the most
  // connected one as a public hall. Required service rooms and household
  // bedroom assignments have already been consumed and are never replaced.
  if ((type === 'tavern' || type === 'inn') && unassigned.size >= 2) {
    const candidates = [...unassigned].sort((a, b) =>
      (adj.get(b)?.size ?? 0) - (adj.get(a)?.size ?? 0) || bySize(a, b));
    const hallId = candidates[0];
    if ((adj.get(hallId)?.size ?? 0) >= 3) purposeById.set(hallId, 'hall');
  }

  return ids.map((id) => {
    const isMain = id === mainId;
    const isCorridor = corridor.has(id);
    const purpose: RoomPurpose = isMain
      ? HEADLINE[type]
      : isCorridor
        ? 'corridor'
        : (purposeById.get(id) as RoomPurpose);
    return buildRoom(id, purpose, cellsOf(id), isMain, isCorridor, forSlotById.get(id));
  });
}

/**
 * Assign purposes for a NON-ground floor (upper storey or basement).
 *
 * With an EMPTY `bedroomQueue` this reproduces the v1 `repurpose()` rule
 * exactly (upper: main/`id%3!==2` → bedroom, else guest-room; basement:
 * `id%2` cellar/storage; corridors stay corridors) so the briefless golden
 * never shifts. With a non-empty queue the largest rooms first each take one
 * queue entry (purpose 'bedroom', `forSlot` stamped); leftovers fall back to
 * the empty-queue rule. The queue is MUTATED — consumed entries are removed
 * so one queue can be threaded across floors.
 *
 * @param level floor level (> 0 upper, < 0 basement; never 0).
 * @param bedroomQueue tagged bedrooms to place here (consumed in place).
 * @param workplaceOnly explicit separate workplace; upper rooms follow the
 *   existing building-type filler instead of the legacy home-bedroom rule.
 */
export function assignUpperPurposes(
  path: SeedPath,
  type: BuildingType,
  rg: number[][],
  level: number,
  bedroomQueue: BedroomAssignment[],
  workplaceOnly = false,
): BlueprintRoom[] {
  const { ids, cellsById, corridor, mainId } = analyzeFloor(path, rg);
  const cellsOf = (id: number) => cellsById.get(id) as Cell[];

  // v1 repurpose rule for a single non-corridor room.
  const fillerPurpose = (id: number, isMain: boolean): RoomPurpose =>
    level < 0
      ? id % 2 === 0 ? 'cellar' : 'storage'
      // Separate workplaces use their existing type program upstairs too:
      // guest rooms at an inn, studies at a school, storage at a shop, etc.
      // Homes and legacy callers retain the original bedroom fallback.
      : workplaceOnly ? PROGRAMS[type].filler
        : isMain || id % 3 !== 2 ? 'bedroom' : 'guest-room';

  // Briefed bedrooms take the largest rooms first (ties: lowest id), one each.
  const forSlotById = new Map<number, string>();
  if (bedroomQueue.length > 0) {
    const bySize = (a: number, b: number) =>
      cellsOf(b).length - cellsOf(a).length || a - b;
    const candidates = ids.filter((id) => !corridor.has(id)).sort(bySize);
    for (const id of candidates) {
      if (bedroomQueue.length === 0) break;
      const next = bedroomQueue.shift() as BedroomAssignment;
      forSlotById.set(id, next.slotTags.join(','));
    }
  }

  return ids.map((id) => {
    const isMain = id === mainId;
    const isCorridor = corridor.has(id);
    const tagged = forSlotById.get(id);
    const purpose: RoomPurpose = isCorridor
      ? 'corridor'
      : tagged !== undefined
        ? 'bedroom'
        : fillerPurpose(id, isMain);
    return buildRoom(id, purpose, cellsOf(id), isMain, isCorridor, tagged);
  });
}
