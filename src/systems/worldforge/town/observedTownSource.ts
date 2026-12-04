/** Retain the town that a physical producer actually supplied. Recipe numbers
 * cannot recover runtime-sensitive lot decisions. These detached observations
 * preserve both normalized map facts and the already adapted feet geometry.
 * They grant no arrival, discovery, source transition or save-write authority. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 09/11/2026, 04:40:51
 * Dependents: components/World3D/World3DWrapper.tsx, components/World3D/createWorldGenClient.ts, components/World3D/residentWorldOwner.ts, components/World3D/worldGenCore.ts, services/saveLoad/residentPhysicalCapture.ts, systems/worldforge/town/canonicalTown.ts, systems/worldforge/town/preparedHouseholdTown.ts, systems/worldforge/town/townBuildingVisit.ts, systems/worldforge/town/townSourceCustody.ts, systems/worldforge/townsim/registerBurgMerchants.ts, systems/worldforge/townsim/townSimRegistration.ts, systems/worldforge/townsim/types.ts
 * Imports: 7 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type {RegionTownSite} from '../artifacts';
import type {TownPlan} from './townEngine';
import type {AdaptedTownPlan} from './townPlanAdapter';
import type {StyleFamily} from './architectureStyle';
import type {TownLayoutRevision} from './townLayoutRevision';
import {requireTownLayoutRevision} from './townLayoutRevision';
import {sameResidentPhysicalSource,type ResidentPhysicalSource} from '../townsim/residentPhysicalState';
import {residentSourceDigest} from '../../../components/World3D/residentSourceDigest';

export interface TownSourceContent {
  worldSeed:number;
  burgId:number;
  layoutRevision:TownLayoutRevision;
  site:RegionTownSite;
  normalized:TownPlan;
  adapted:AdaptedTownPlan & {family:StyleFamily};
}
/** Hashes must come from the same completed physical generation. A caller
 * cannot qualify an old source just by declaring a matching layout revision. */
export interface TownSourceMountProof {
  physicalSource:ResidentPhysicalSource;
  normalizedSignature:string;
  adaptedSignature:string;
}
export interface ObservedTownSource extends TownSourceContent {
  version:1;
  provenance:'observed';
  observedAt:string;
  physicalSource:ResidentPhysicalSource;
  normalizedSignature:string;
  adaptedSignature:string;
  /** SHA-256 of the complete JSON observation, excluding this seal. This is a
   * drift detector, not a security credential or permission to adopt a source. */
  signature:string;
}
export interface TownSourceIdentity {
  worldSeed:number;
  burgId:number;
  layoutRevision:TownLayoutRevision;
}
export type ObservedTownSourceRead = {status:'absent'}
  |{status:'rejected';reason:string}
  |{status:'ready';source:ObservedTownSource};

function jsonValue(value:unknown,active=new Set<object>()):unknown {
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'&&Number.isFinite(value))return value;
  if(!value||typeof value!=='object'||active.has(value))throw Error('Town source contains unsupported JSON data.');
  active.add(value);
  let result:unknown;
  if(Array.isArray(value))result=Array.from(value,item=>jsonValue(item,active));
  else {
    if(Object.getPrototypeOf(value)!==Object.prototype)throw Error('Town source needs an explicit data reader.');
    result=Object.fromEntries(Object.keys(value).sort().filter(key=>(value as Record<string,unknown>)[key]!==undefined)
      .map(key=>[key,jsonValue((value as Record<string,unknown>)[key],active)]));
  }
  active.delete(value);return result;
}
/** The same JSON semantics on browser and worker; property insertion order
 * cannot turn a reloaded observation into a different source. */
export async function townSourceSignature(value:unknown):Promise<string> {
  return signatureNow(value);
}
// Reuse the qualified pure source-JSON/SHA writer. It imports no renderer or
// game state. Plain-data validation stays stricter than the resident writer;
// its digest is byte-compatible with the original WebCrypto observation.
const signatureNow=(value:unknown)=>residentSourceDigest(jsonValue(value));
const validId=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0;
const point=(p:unknown)=>Array.isArray(p)&&p.length===2&&p.every(n=>typeof n==='number'&&Number.isFinite(n));
function validateContent(content:TownSourceContent):void {
  if(!content||!validId(content.worldSeed)||!validId(content.burgId)||content.burgId===0)throw Error('Town source identity is invalid.');
  requireTownLayoutRevision(content.layoutRevision);
  const {site,normalized,adapted}=content;
  if(!site||site.burgId!==content.burgId||!site.envelope||![site.envelope.x,site.envelope.y,site.envelope.width,site.envelope.height].every(Number.isFinite)
    ||site.envelope.width<=0||site.envelope.height<=0||!Array.isArray(site.gates)||!site.gates.every(point))throw Error('Town source site is invalid.');
  if(!normalized||!Array.isArray(normalized.footprint)||normalized.footprint.length<3||!normalized.footprint.every(point)
    ||!Array.isArray(normalized.wards)||!Array.isArray(normalized.plots))throw Error('Town source normalized plan is invalid.');
  if(normalized.wards.some(ward=>!Array.isArray(ward.plots)))throw Error('Town source ward plots are invalid.');
  // JSON loses shared object references. Check the original ordered facts
  // before restoring the engine's documented wards/flat-plots alias on read.
  if(JSON.stringify(jsonValue(normalized.plots))!==JSON.stringify(jsonValue(normalized.wards.flatMap(ward=>ward.plots))))
    throw Error('Town source flat plots disagree with its wards.');
  if(!adapted||!adapted.plan||adapted.plan.burgId!==content.burgId||!adapted.family||typeof adapted.family.id!=='string'
    ||!Array.isArray(adapted.plan.plots)||!Array.isArray(adapted.plan.streets)||!Array.isArray(adapted.openLand)
    ||!adapted.walls||!Array.isArray(adapted.walls.ring)||!Array.isArray(adapted.walls.gatehouses)||!Array.isArray(adapted.walls.waterGates))
    throw Error('Town source adapted plan is invalid.');
  const ids=adapted.plan.plots.map(plot=>plot.id);
  if(ids.some(id=>!validId(id))||new Set(ids).size!==ids.length||adapted.plan.plots.some(plot=>
    !Array.isArray(plot.footprint)||plot.footprint.length<3||!plot.footprint.every(point)))throw Error('Town source plot identity is invalid.');
  jsonValue(content);
}
function validatePhysical(content:TownSourceContent,source:ResidentPhysicalSource):void {
  if(!sameResidentPhysicalSource(source,source)||source.worldSeed!==content.worldSeed||source.burgId!==content.burgId
    ||source.layoutRevision!==content.layoutRevision)throw Error('Town observation belongs to another physical source.');
}
function detach(source:ObservedTownSource):ObservedTownSource {
  const result=JSON.parse(JSON.stringify(source)) as ObservedTownSource;
  result.normalized.plots=result.normalized.wards.flatMap(ward=>ward.plots);
  return result;
}

/** Capture only a qualified mounted producer, never a recipe reconstructed
 * during map inspection. No caller currently enrolls a legacy save here. */
export async function captureObservedTownSource(content:TownSourceContent,observedAt:string,
  mount:TownSourceMountProof):Promise<ObservedTownSource> {
  validateContent(content);
  if(Object.keys(content).sort().join(',')!==['worldSeed','burgId','layoutRevision','site','normalized','adapted'].sort().join(','))
    throw Error('Town source capture needs an explicit data reader.');
  if(typeof observedAt!=='string'||!Number.isFinite(Date.parse(observedAt))||!mount)throw Error('A mounted town observation is required.');
  validatePhysical(content,mount.physicalSource);
  // Digesting yields to the event loop. Snapshot before the first await so a
  // live producer cannot change the candidate while this receipt is prepared.
  const frozen=JSON.parse(JSON.stringify(content)) as TownSourceContent;
  const proof=JSON.parse(JSON.stringify(mount)) as TownSourceMountProof;
  const normalizedSignature=await townSourceSignature(frozen.normalized),adaptedSignature=await townSourceSignature(frozen.adapted);
  if(normalizedSignature!==proof.normalizedSignature||adaptedSignature!==proof.adaptedSignature)
    throw Error('The mounted town source differs from this observation.');
  const observation={...frozen,version:1 as const,provenance:'observed' as const,observedAt,
    physicalSource:proof.physicalSource,normalizedSignature,adaptedSignature};
  return detach({...observation,signature:await townSourceSignature(observation)});
}

/** Load the actual observation, not today's generator. Refusal leaves original
 * bytes intact and must not trigger a fallback town or a party reposition. */
export function readObservedTownSourceSync(value:unknown,expected:TownSourceIdentity):ObservedTownSourceRead {
  if(value==null)return {status:'absent'};
  try {
    if(typeof value!=='object'||Array.isArray(value))throw Error('The retained town observation is malformed.');
    const keys=['worldSeed','burgId','layoutRevision','site','normalized','adapted','version','provenance','observedAt',
      'physicalSource','normalizedSignature','adaptedSignature','signature'];
    if(Object.keys(value).sort().join(',')!==keys.sort().join(','))throw Error('The retained town observation needs an explicit source reader.');
    jsonValue(value);
    const source=JSON.parse(JSON.stringify(value)) as ObservedTownSource;
    if(source.version!==1||source.provenance!=='observed')
      throw Error('The retained town observation needs an explicit source reader.');
    validateContent(source);validatePhysical(source,source.physicalSource);
    if(source.worldSeed!==expected.worldSeed||source.burgId!==expected.burgId||source.layoutRevision!==expected.layoutRevision)
      throw Error('The retained town belongs to another world, burg or layout.');
    if(typeof source.observedAt!=='string'||!Number.isFinite(Date.parse(source.observedAt)))throw Error('The town observation time is invalid.');
    const {signature,...payload}=source;
    if(signatureNow(payload)!==signature||signatureNow(source.normalized)!==source.normalizedSignature
      ||signatureNow(source.adapted)!==source.adaptedSignature)throw Error('The retained town source has changed.');
    return {status:'ready',source:detach(source)};
  }catch(error){return {status:'rejected',reason:(error instanceof Error?error.message:'The retained town is unsupported.')+' The original source was preserved.'};}
}

/** Existing asynchronous preparation can await this API; synchronous map and
 * worker generators use the same guarded reader before choosing any recipe. */
export async function readObservedTownSource(value:unknown,expected:TownSourceIdentity):Promise<ObservedTownSourceRead> {
  return readObservedTownSourceSync(value,expected);
}

/** Plain source data can be validated without claiming it was physically
 * observed. Fresh history preparation uses this same schema, never a fake
 * observation receipt. The mounted capture path keeps its existing checks. */
export function assertTownSourceContent(content:TownSourceContent):void {
 validateContent(content);
 if(Object.keys(content).sort().join(',')!=='adapted,burgId,layoutRevision,normalized,site,worldSeed')
  throw Error('Town source data needs an explicit reader.');
}
