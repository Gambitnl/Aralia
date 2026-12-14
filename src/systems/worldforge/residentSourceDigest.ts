/** Moved from components/World3D/residentSourceDigest.ts (2026-12-14) so
 * systems-layer importers satisfy the C11 layering rule; the old path now
 * re-exports this module for component importers.
 *
 * Hash the complete resident source without copying a whole town into JSON.
 * The byte format is the original sourceValue/JSON.stringify contract. Keeping
 * those bytes exact lets established saves keep their source identities.
 * Work remains synchronous: doors or actor updates cannot change the source
 * halfway through this snapshot. This bounds temporary text, not town size or
 * hashing time; very large towns still need a separate responsiveness check. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 13:11:46
 * Dependents: components/World3D/residentWorldOwner.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import {sha256} from '@noble/hashes/sha2.js';

const TEXT_CHUNK=65536;

/** Emit the existing canonical JSON in bounded text chunks. Container values
 * are visited directly; no expanded clone or whole-source string is created.
 * Map order, typed-array names, sparse array holes and JavaScript's integer
 * property ordering are part of the old persisted fingerprint contract. */
export function writeResidentSourceJson(value:unknown,consume:(text:string)=>void):void {
  let pieces:string[]=[],length=0;
  const active=new WeakSet<object>();
  const flush=()=>{if(length){consume(pieces.join(''));pieces=[];length=0;}};
  const write=(text:string)=>{
    if(text.length>TEXT_CHUNK){
      flush();
      for(let start=0;start<text.length;){
        let end=Math.min(start+TEXT_CHUNK,text.length);
        // TextEncoder must see an intact pair, even at a chunk boundary.
        if(end<text.length&&text.charCodeAt(end-1)>=0xd800&&text.charCodeAt(end-1)<=0xdbff)end--;
        consume(text.slice(start,end));start=end;
      }
    }else{
      if(length+text.length>TEXT_CHUNK)flush();
      pieces.push(text);length+=text.length;
    }
  };
  const visit=(item:unknown):void=>{
    if(item===null||typeof item==='string'||typeof item==='boolean'){write(JSON.stringify(item));return;}
    if(typeof item==='number'){
      if(!Number.isFinite(item))throw new Error('Resident source contains a non-finite number');
      write(JSON.stringify(item));return;
    }
    if(!item||typeof item!=='object')throw new Error('Resident source contains unsupported data');
    if(active.has(item))throw new Error('Resident source contains a cycle');
    active.add(item);
    try{
      if(item instanceof Map){
        write('{"map":[');let first=true;
        for(const[key,entry]of item){if(!first)write(',');first=false;write('[');visit(key);write(',');visit(entry);write(']');}
        write(']}');
      }else if(ArrayBuffer.isView(item)){
        write('{"typed":');visit(item.constructor.name);write(',"values":[');
        const values=item as unknown as ArrayLike<number>;
        for(let i=0;i<values.length;i++){if(i)write(',');visit(values[i]);}
        write(']}');
      }else if(Array.isArray(item)){
        write('[');
        for(let i=0;i<item.length;i++){if(i)write(',');if(i in item)visit(item[i]);else write('null');}
        write(']');
      }else{
        const entries=Object.entries(item).filter(([,entry])=>entry!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0);
        // Object.fromEntries in the previous encoder reordered integer keys
        // before JSON.stringify. Preserve that order, including 2 before 10.
        const index=(key:string)=>String(Number(key)>>>0)===key&&key!=='4294967295';
        const ordered=[...entries.filter(([key])=>index(key)).sort(([a],[b])=>Number(a)-Number(b)),...entries.filter(([key])=>!index(key))];
        write('{');let first=true;
        for(const[key,entry]of ordered){if(!first)write(',');first=false;visit(key);write(':');visit(entry);}
        write('}');
      }
    }finally{active.delete(item);}
  };
  visit(value);flush();
}

export function residentSourceDigest(value:unknown):string {
  const hash=sha256.create(),encoder=new TextEncoder();
  writeResidentSourceJson(value,text=>hash.update(encoder.encode(text)));
  return Array.from(hash.digest(),byte=>byte.toString(16).padStart(2,'0')).join('');
}
