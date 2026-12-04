/**
 * Proposes real masonry approaches between a bridge and its source banks.
 * This is construction data, not permission to change an established world.
 * Existing decks without a profile keep their old geometry. Callers must still
 * qualify land use, bodies, water, source freshness and saved-position handling.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 07/11/2026, 07:09:35
 * Dependents: components/World3D/World3DDemo.tsx, systems/world3d/bridgeApproachFooting.ts, systems/world3d/bridgeConstructionFit.ts, systems/world3d/bridgePublicConnections.ts, systems/world3d/deckGeometry.ts, systems/worldforge/bridge/groundChunkLoader.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { ChunkGeometryArrays } from './types';
import { convexFootprint } from '../worldforge/props/propFootprint';

type Point = { x: number; z: number };
export interface BridgeApproachRow {
  distanceM: number;
  heightsM: number[];
  groundM: number[];
}
export interface BridgeApproachProfile {
  kind: 'bank-connected-bridge-v1' | 'bank-connected-bridge-v2';
  sourceKey: string;
  sourceRevision: string;
  cornersM: Point[];
  topY: number;
  /** New span joins measured banks; topY above retains the original source datum. */
  endHeightsM: [number, number];
  ends: [BridgeApproachRow[], BridgeApproachRow[]];
  /** V2 samples true cross-span distances, including supported side banks.
   * V1 retains its exact uniformly spaced original-width construction. */
  acrossM?: [number[], number[]];
}

const STEP_M = .25;
const MAX_ROWS = 65;
const MAX_COLUMNS = 65;
const EPS = 1e-6;
const MAX_SLOPE = Math.tan(40 * Math.PI / 180);
const FILL_SLOPE = Math.tan(20 * Math.PI / 180);

/** Use the same longer pair of edges as the existing arch builder. */
function frame(corners: readonly Point[]) {
  if (corners.length !== 4 || !corners.every(p => Number.isFinite(p.x) && Number.isFinite(p.z))) return null;
  const length = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.z - a.z);
  const [a, b] = length(corners[0], corners[1]) >= length(corners[1], corners[2])
    ? [[corners[0], corners[1]], [corners[3], corners[2]]]
    : [[corners[1], corners[2]], [corners[0], corners[3]]];
  const span = length(a[0], a[1]), width = length(a[0], b[0]);
  if (span < 1 || width < 1 || Math.abs(length(b[0], b[1]) - span) > EPS
    || Math.abs(length(a[1], b[1]) - width) > EPS) return null;
  const dx = (a[1].x - a[0].x) / span, dz = (a[1].z - a[0].z) / span;
  if (Math.abs(dx * (b[0].x - a[0].x) + dz * (b[0].z - a[0].z)) > EPS) return null;
  return { a, b, span, width, dx, dz };
}

function pointAt(f: NonNullable<ReturnType<typeof frame>>, end: number, distance: number, fraction: number): Point {
  const sign = end === 0 ? -1 : 1;
  return { x: f.a[end].x + (f.b[end].x - f.a[end].x) * fraction + f.dx * sign * distance,
    z: f.a[end].z + (f.b[end].z - f.a[end].z) * fraction + f.dz * sign * distance };
}

function gradesClear(rows: BridgeApproachRow[], width: number, offsets?: readonly number[]): boolean {
  const columns = rows[0].heightsM.length;
  for (let r = 1; r < rows.length; r++) for (let c = 1; c < columns; c++) {
    const across = offsets ? offsets[c]-offsets[c-1] : width / (columns - 1);
    const a = rows[r - 1].heightsM[c - 1], b = rows[r - 1].heightsM[c];
    const d = rows[r].heightsM[c - 1], e = rows[r].heightsM[c];
    const along = rows[r].distanceM - rows[r - 1].distanceM;
    // Each authored triangle has its own two-dimensional grade. Checking only
    // a centerline would miss a steep diagonal across a sloping bank.
    if (Math.hypot((b - a) / across, (e - b) / along) > MAX_SLOPE + EPS
      || Math.hypot((e - d) / across, (d - a) / along) > MAX_SLOPE + EPS) return false;
  }
  return true;
}

export function proposeBridgeApproachProfile(input: {
  cornersM: readonly Point[]; topY: number; sourceKey: string; sourceRevision: string;
  heightAt(xM: number, zM: number): number;
  /** Explicit street-facing side connections, selected by the source owner.
   * These add supported fill, never remove the existing side collision. */
  sideLandings?: [{left:boolean;right:boolean},{left:boolean;right:boolean}];
}): { ok: true; profile: BridgeApproachProfile } | { ok: false; reason: string } {
  const f = frame(input.cornersM);
  if (!f || !Number.isFinite(input.topY) || !input.sourceKey || !input.sourceRevision) return { ok: false, reason: 'invalid-source' };
  if(input.sideLandings!==undefined && (!Array.isArray(input.sideLandings)||input.sideLandings.length!==2
    ||!input.sideLandings.every(s=>s&&typeof s.left==='boolean'&&typeof s.right==='boolean')))return {ok:false,reason:'invalid-side-landings'};
  const columns = Math.ceil(f.width / .4) + 1;
  if (columns > MAX_COLUMNS) return { ok: false, reason: 'sampling-budget' };
  const ends: BridgeApproachProfile['ends'] = [[], []];
  const endHeightsM: [number, number] = [input.topY,input.topY];
  for (const end of [0, 1]) {
    for (let c = 0; c < columns; c++) {
      const p = pointAt(f,end,0,c/(columns-1)), y = input.heightAt(p.x,p.z);
      if (!Number.isFinite(y)) return {ok:false,reason:'unknown-bank'};
      endHeightsM[end] = Math.max(endHeightsM[end],y);
    }
    let joined = false;
    for (let row = 0; row < MAX_ROWS; row++) {
      const distanceM = row * STEP_M, groundM: number[] = [], heightsM: number[] = [];
      for (let c = 0; c < columns; c++) {
        const p = pointAt(f, end, distanceM, c / (columns - 1));
        const ground = input.heightAt(p.x, p.z);
        if (!Number.isFinite(ground)) return { ok: false, reason: 'unknown-bank' };
        groundM.push(ground);
        // Fill above retained ground; never silently excavate a higher bank.
        heightsM.push(row === 0 ? endHeightsM[end] : Math.max(ground, endHeightsM[end] - FILL_SLOPE * distanceM));
      }
      ends[end].push({ distanceM, groundM, heightsM });
      if (row >= 8 && heightsM.every((height, c) => Math.abs(height - groundM[c]) <= EPS)) { joined = true; break; }
    }
    if (!joined) return { ok: false, reason: 'bank-beyond-construction-budget' };
    if (!gradesClear(ends[end], f.width)) return { ok: false, reason: 'steep-bank' };
  }
  if (Math.abs(endHeightsM[1]-endHeightsM[0])/f.span>MAX_SLOPE) return {ok:false,reason:'steep-span'};
  const profile: BridgeApproachProfile = { kind: 'bank-connected-bridge-v1', sourceKey: input.sourceKey,
    sourceRevision: input.sourceRevision, cornersM: input.cornersM.map(p => ({x:p.x,z:p.z})), topY: input.topY, endHeightsM, ends };
  if(input.sideLandings?.some(s=>s.left||s.right)) return addSideLandings(profile,input.heightAt,input.sideLandings);
  return bridgeApproachProfileMatches(profile,input.cornersM,input.topY) ? {ok:true,profile} : {ok:false,reason:'inconsistent-source-profile'};
}

/** One unified top/bottom lattice replaces the vertical approach edge on a
 * requested street side. Its fill falls along AND across the approach until
 * every outer edge meets canonical ground. No internal retaining wall remains
 * hidden inside the new landing, and no source height is lowered or flattened. */
function addSideLandings(base: BridgeApproachProfile, heightAt:(x:number,z:number)=>number,
  sides:NonNullable<Parameters<typeof proposeBridgeApproachProfile>[0]['sideLandings']>)
  : ReturnType<typeof proposeBridgeApproachProfile> {
  const f=frame(base.cornersM)!;
  const ends:BridgeApproachProfile['ends']=[[],[]],acrossM:[number[],number[]]=[[],[]];
  for(const end of [0,1]){
    const core=base.ends[end][0].heightsM.map((_,c)=>f.width*c/(base.ends[end][0].heightsM.length-1));
    let left=sides[end].left?2:0,right=sides[end].right?2:0;
    for(;;){
      const offsets=[...Array.from({length:left},(_,c)=>(c-left)*STEP_M),...core,
        ...Array.from({length:right},(_,c)=>f.width+(c+1)*STEP_M)];
      if(offsets.length>MAX_COLUMNS)return {ok:false,reason:'side-sampling-budget'};
      const rows:BridgeApproachRow[]=[];
      for(let r=0;r<MAX_ROWS;r++){
        const distanceM=r*STEP_M,groundM:number[]=[],heightsM:number[]=[];
        for(const cross of offsets){
          const p=pointAt(f,end,distanceM,cross/f.width),ground=heightAt(p.x,p.z);
          if(!Number.isFinite(ground))return {ok:false,reason:'unknown-side-bank'};
          const outside=Math.max(0,-cross,cross-f.width);
          groundM.push(ground);heightsM.push(Math.max(ground,base.endHeightsM[end]-FILL_SLOPE*(distanceM+outside)));
        }
        rows.push({distanceM,groundM,heightsM});
        if(distanceM>=base.ends[end].at(-1)!.distanceM && heightsM.every((y,c)=>Math.abs(y-groundM[c])<=EPS))break;
      }
      if(!rows.at(-1)!.heightsM.every((y,c)=>Math.abs(y-rows.at(-1)!.groundM[c])<=EPS))return {ok:false,reason:'side-bank-beyond-construction-budget'};
      const leftJoined=!left||rows.every(r=>Math.abs(r.heightsM[0]-r.groundM[0])<=EPS);
      const rightJoined=!right||rows.every(r=>Math.abs(r.heightsM.at(-1)!-r.groundM.at(-1)!)<=EPS);
      if(!leftJoined||!rightJoined){
        if(!leftJoined)left++;if(!rightJoined)right++;
        if(left>16||right>16)return {ok:false,reason:'side-bank-beyond-construction-budget'};
        continue;
      }
      if(!gradesClear(rows,f.width,offsets))return {ok:false,reason:'steep-side-bank'};
      ends[end]=rows;acrossM[end]=offsets;break;
    }
  }
  const profile:BridgeApproachProfile={...base,kind:'bank-connected-bridge-v2',ends,acrossM};
  return bridgeApproachProfileMatches(profile,base.cornersM,base.topY)?{ok:true,profile}:{ok:false,reason:'inconsistent-side-profile'};
}

/** Refuse a stale/misattached or malformed packet, rather than drawing a
 * different support shape or quietly reverting an explicitly selected source. */
export function bridgeApproachProfileMatches(profile: BridgeApproachProfile, corners: readonly Point[], topY: number): boolean {
  const f = frame(corners);
  if (!f || !profile || !['bank-connected-bridge-v1','bank-connected-bridge-v2'].includes(profile.kind) || typeof profile.sourceKey !== 'string' || !profile.sourceKey
    || typeof profile.sourceRevision !== 'string' || !profile.sourceRevision || !Array.isArray(profile.cornersM) || !Array.isArray(profile.ends)
    || !Array.isArray(profile.endHeightsM) || profile.endHeightsM.length!==2 || !profile.endHeightsM.every(y=>Number.isFinite(y)&&y>=topY)
    || profile.topY !== topY || profile.cornersM.length !== 4 || profile.ends.length !== 2
    || !corners.every((p, i) => profile.cornersM[i] && Math.abs(p.x - profile.cornersM[i].x) <= EPS && Math.abs(p.z - profile.cornersM[i].z) <= EPS)) return false;
  if (Math.abs(profile.endHeightsM[1]-profile.endHeightsM[0])/f.span>MAX_SLOPE) return false;
  if(profile.kind==='bank-connected-bridge-v1' && profile.acrossM!==undefined)return false;
  if(profile.kind==='bank-connected-bridge-v2' && (!Array.isArray(profile.acrossM)||profile.acrossM.length!==2))return false;
  return profile.ends.every((rows,end) => {
    if (!Array.isArray(rows) || rows.length < 2 || rows.length > MAX_ROWS || !rows[0]
      || !Array.isArray(rows[0].heightsM) || rows[0].distanceM !== 0) return false;
    const columns = rows[0].heightsM.length;
    if (columns < 2 || columns > MAX_COLUMNS) return false;
    if(profile.kind==='bank-connected-bridge-v2'&&!Array.isArray(profile.acrossM?.[end]))return false;
    const across=profile.acrossM?.[end];
    if(across && (across.length!==columns||!across.every((x,c)=>Number.isFinite(x)&&x>=-4-EPS&&x<=f.width+4+EPS
      &&(c===0||x>across[c-1]&&x-across[c-1]<=.4+EPS))||!across.some(x=>Math.abs(x)<=EPS)
      ||!across.some(x=>Math.abs(x-f.width)<=EPS)))return false;
    if (!rows.every((row, r) => row && Array.isArray(row.heightsM) && Array.isArray(row.groundM)
      && Number.isFinite(row.distanceM) && row.distanceM >= 0 && row.distanceM <= 16
      && (r === 0 || row.distanceM > rows[r - 1].distanceM)
      && row.heightsM.length === columns && row.groundM.length === columns
      && row.heightsM.every((height, c) => Number.isFinite(height) && Number.isFinite(row.groundM[c]) && height >= row.groundM[c] - EPS))) return false;
    if(across && ((across[0]<-EPS&&!rows.every(r=>Math.abs(r.heightsM[0]-r.groundM[0])<=EPS))
      ||(across.at(-1)!>f.width+EPS&&!rows.every(r=>Math.abs(r.heightsM.at(-1)!-r.groundM.at(-1)!)<=EPS))))return false;
    return rows[0].heightsM.every((y,c) => across&&(across[c]<-EPS||across[c]>f.width+EPS)
      || Math.abs(y - profile.endHeightsM[end]) <= EPS)
      && rows.at(-1)!.heightsM.every((y, c) => Math.abs(y - rows.at(-1)!.groundM[c]) <= EPS) && gradesClear(rows, f.width,across);
  });
}

/** Full construction footprint for chunk inclusion. Finished triangles are
 * still clipped by the existing bridge mesh clipper, including long approaches. */
export function bridgeApproachFootprint(profile: BridgeApproachProfile): Point[] {
  if (!bridgeApproachProfileMatches(profile, profile.cornersM, profile.topY)) throw Error('Invalid bridge approach profile');
  const f = frame(profile.cornersM)!;
  if(profile.acrossM)return convexFootprint(bridgeApproachConstructionFootprints(profile).flat());
  return [pointAt(f, 0, profile.ends[0].at(-1)!.distanceM, 0), pointAt(f, 1, profile.ends[1].at(-1)!.distanceM, 0),
    pointAt(f, 1, profile.ends[1].at(-1)!.distanceM, 1), pointAt(f, 0, profile.ends[0].at(-1)!.distanceM, 1)];
}

/** Separate occupied-land checks avoid reserving the empty space between two
 * end landings as if a wider slab ran alongside the whole bridge. */
export function bridgeApproachConstructionFootprints(profile:BridgeApproachProfile):Point[][] {
  if(!bridgeApproachProfileMatches(profile,profile.cornersM,profile.topY))throw Error('Invalid bridge approach profile');
  if(!profile.acrossM)return [bridgeApproachFootprint(profile)];
  const f=frame(profile.cornersM)!;
  return [profile.cornersM.map(p=>({...p})),...[0,1].map(end=>{
    const offsets=profile.acrossM![end],lo=offsets[0]/f.width,hi=offsets.at(-1)!/f.width,d=profile.ends[end].at(-1)!.distanceM;
    return [pointAt(f,end,0,lo),pointAt(f,end,d,lo),pointAt(f,end,d,hi),pointAt(f,end,0,hi)];
  })];
}

/** Closed masonry wedges: visible top, sides and buried bottom all participate
 * in collision. Top triangles are not tagged as thin slabs: their real bottom
 * is already authored here, so a fabricated 45 cm underside would be wrong. */
export function buildBridgeApproachGeometry(profile: BridgeApproachProfile, origin: Point, color: readonly number[]): ChunkGeometryArrays & {colors:Float32Array} {
  if (!bridgeApproachProfileMatches(profile, profile.cornersM, profile.topY)) throw Error('Invalid bridge approach profile');
  if (![origin.x,origin.z,...color].every(Number.isFinite) || color.length !== 3) throw Error('Invalid bridge approach frame or color');
  const f = frame(profile.cornersM)!, positions: number[] = [], indices: number[] = [], normals: number[] = [], colors: number[] = [];
  type V = [number, number, number];
  const triangle = (a: V, b: V, c: V, direction: V) => {
    const normal = (p: V, q: V) => [(p[1]-a[1])*(q[2]-a[2])-(p[2]-a[2])*(q[1]-a[1]),
      (p[2]-a[2])*(q[0]-a[0])-(p[0]-a[0])*(q[2]-a[2]), (p[0]-a[0])*(q[1]-a[1])-(p[1]-a[1])*(q[0]-a[0])];
    let n = normal(b, c);
    if (n.reduce((sum, v, i) => sum + v * direction[i], 0) < 0) { [b, c] = [c, b]; n = normal(b, c); }
    const length = Math.hypot(...n);
    if (length < 1e-12) return;
    const start = positions.length / 3;
    for (const p of [a, b, c]) { positions.push(...p); normals.push(...n.map(v => v / length)); colors.push(...color); }
    indices.push(start, start + 1, start + 2);
  };
  for (const end of [0, 1]) {
    const rows = profile.ends[end], columns = rows[0].heightsM.length;
    const vertex = (r: number, c: number, bottom = false): V => {
      const p = pointAt(f, end, rows[r].distanceM, profile.acrossM ? profile.acrossM[end][c]/f.width : c / (columns - 1));
      return [p.x - origin.x, bottom ? rows[r].groundM[c] - .25 : rows[r].heightsM[c], p.z - origin.z];
    };
    for (let r = 1; r < rows.length; r++) for (let c = 1; c < columns; c++) {
      for (const bottom of [false, true]) {
        const a = vertex(r-1,c-1,bottom), b = vertex(r-1,c,bottom), d = vertex(r,c-1,bottom), e = vertex(r,c,bottom);
        const direction: V = [0, bottom ? -1 : 1, 0];
        triangle(a,b,e,direction); triangle(a,e,d,direction);
      }
    }
    const rim: [number, number][] = [];
    for (let c = 0; c < columns; c++) rim.push([0,c]);
    for (let r = 1; r < rows.length; r++) rim.push([r,columns-1]);
    for (let c = columns-2; c >= 0; c--) rim.push([rows.length-1,c]);
    for (let r = rows.length-2; r > 0; r--) rim.push([r,0]);
    const center = pointAt(f,end,rows.at(-1)!.distanceM/2,.5);
    for (let i = 0; i < rim.length; i++) {
      const [r,c] = rim[i], [nr,nc] = rim[(i+1)%rim.length];
      const a=vertex(r,c), b=vertex(nr,nc), d=vertex(r,c,true), e=vertex(nr,nc,true);
      const direction: V = [(a[0]+b[0])/2+origin.x-center.x,0,(a[2]+b[2])/2+origin.z-center.z];
      triangle(a,d,e,direction); triangle(a,e,b,direction);
    }
  }
  return { positions:new Float32Array(positions),indices:new Uint32Array(indices),normals:new Float32Array(normals),colors:new Float32Array(colors) };
}
