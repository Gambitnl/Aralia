/**
 * Keep a fresh home's current sleeping program with its plot through JSON and
 * ordinary map/physical readers. This records a design-time census, not live
 * TownSim, land ownership, player access, physical observation or admission.
 * The existing household planner supplies the brief; this module preserves it.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 09/11/2026, 09:44:12
 * Dependents: systems/worldforge/town/buildingPlotInput.ts, systems/worldforge/town/preparedHouseholdTown.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {HouseholdBrief,BuildingEventHistory,BuildingEvent,StyleContext} from '../interior/blueprintTypes';
import type {SeedPath} from '../seedPath';
import type {TownSimState} from '../townsim/types';
import {residentSourceDigest as digest} from '../../../components/World3D/residentSourceDigest';

export interface CurrentHouseholdProgram {
 kind:'current-household-program-v1';
 townSeed:SeedPath;burgId:number;plotId:number;homeId:string;atDay:number;
 sourceKey:string;baseSignature:string;demandSignature:string;
 residents:Array<{occupantId:number;memberId:string;slotTag:string}>;
 household:HouseholdBrief;
 /** Chosen property age, means and culture cannot reroll with a moved parcel. */
 style:StyleContext;
 eventLog?:BuildingEventHistory | readonly BuildingEvent[];
 /** Drift detection only; a matching seal grants no permission or adoption. */
 signature:string;
}
type Identity=Pick<CurrentHouseholdProgram,'townSeed'|'burgId'|'plotId'|'homeId'>;
const fail=():never=>{throw Error('The current household program is unavailable or inconsistent.');};
const text=(s:unknown):s is string=>typeof s==='string'&&s.trim().length>0;
const id=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const copy=<T>(v:T):T=>JSON.parse(JSON.stringify(v)) as T;
const keys=(v:object)=>Object.keys(v).sort().join(',');

/** Fingerprint the caller's census/history without retaining mutable life. */
export function currentHouseholdDemandSignature(
 state:Pick<TownSimState,'burgId'|'lastSimDay'|'villagers'|'buildingEvents'>,
):string {
 return digest({burgId:state.burgId,atDay:state.lastSimDay,
  villagers:state.villagers,buildingEvents:state.buildingEvents??{}});
}

/** Bind a snapshot to this exact town/home before ordinary input generation.
 * A moved person's original member key stays intact beside its local slot tag.
 * Omitted programs never enter this reader and retain historical generation. */
export function readCurrentHouseholdProgram(value:CurrentHouseholdProgram,identity:Identity):CurrentHouseholdProgram {
 if(!value||value.kind!=='current-household-program-v1')return fail();
 const {signature,...body}=value;
 const bodyKeys=Object.keys(body).filter(k=>k!=='eventLog').sort().join(',');
 if(bodyKeys!=='atDay,baseSignature,burgId,demandSignature,homeId,household,kind,plotId,residents,sourceKey,style,townSeed'
  ||!Number.isSafeInteger(value.atDay)||!id(value.burgId)||value.burgId===0||!id(value.plotId)
  ||!text(value.homeId)||!text(value.townSeed)||!text(value.sourceKey)
  ||!text(value.baseSignature)||!text(value.demandSignature)
  ||value.townSeed!==identity.townSeed||value.burgId!==identity.burgId
  ||value.plotId!==identity.plotId||value.homeId!==identity.homeId||signature!==digest(body))return fail();
 const style=value.style;
 if(!style||!text(style.cultureType)||!['temperate','cold','arid','marsh'].includes(style.climate)
  ||!['poor','common','wealthy'].includes(style.wealth)||!['new','aged','old','ancient'].includes(style.ageBand)
  ||!style.architecture||!Object.values(style.architecture).every(text)
  ||keys(style.architecture)!=='buildingKey,districtKey,settlementKey'
  ||keys(style)!=='ageBand,architecture,climate,cultureType,wealth')return fail();
 const h=value.household;
 if(!h||Object.keys(h).filter(k=>k!=='residential').sort().join(',')!=='bedroomGroups,homeId,slots,trade,wealth,worksAtHome'
  ||h.homeId!==value.homeId||!text(h.trade)||typeof h.worksAtHome!=='boolean'
  ||(h.residential!==undefined&&h.residential!==true)||h.wealth!==style.wealth
  ||!Array.isArray(h.slots)||!h.slots.length||!Array.isArray(h.bedroomGroups)
  ||!Array.isArray(value.residents)||value.residents.length!==h.slots.length)return fail();
 const tags=h.slots.map(s=>s.tag),members=value.residents.map(r=>r.memberId),occupants=value.residents.map(r=>r.occupantId);
 if(tags.some(t=>!text(t))||new Set(tags).size!==tags.length
  ||h.slots.some(s=>keys(s)!=='ageBand,role,tag'||!['head','spouse','child','elder','kin','lodger','servant'].includes(s.role)
    ||!['child','adult','elder'].includes(s.ageBand))
  ||members.some(m=>!text(m))||new Set(members).size!==members.length
  ||occupants.some(n=>!id(n))||new Set(occupants).size!==occupants.length)return fail();
 const prefix=value.homeId+':';
 if(value.residents.some((r,i)=>keys(r)!=='memberId,occupantId,slotTag'||r.slotTag!==tags[i]
  ||r.slotTag!==(r.memberId.startsWith(prefix)?r.memberId.slice(prefix.length):r.memberId)))return fail();
 if(h.bedroomGroups.some(g=>!Array.isArray(g)||g.length<1||g.length>2))return fail();
 const claims=h.bedroomGroups.flat();
 if(claims.length!==tags.length||new Set(claims).size!==claims.length||claims.some(t=>!tags.includes(t)))return fail();
 // Return detached data: UI readers or downstream fitting cannot edit the
 // source packet by changing a returned brief or property-history array.
 return copy(value);
}

/** The source preparation owner supplies the already checked live brief and
 * minimal identity projection. Full villagers, stock and tenure stay with
 * their existing owners. The census/history digest describes no goods or
 * access rights and never substitutes for those separate ownership records. */
export function prepareCurrentHouseholdProgram(body:Omit<CurrentHouseholdProgram,'signature'>):CurrentHouseholdProgram {
 return readCurrentHouseholdProgram({...copy(body),signature:digest(body)},body);
}

