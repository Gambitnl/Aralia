/** WF-G374: seal one already captured proof without loading browser storage.
 * Run from checkout root: node scripts/proofArchive.mjs <scratch-file> <new-scratch-file.gz>
 * Both paths must already have parents under .agent/scratch (relocation OK).
 * This does not capture/restore saves, reserve disk space, or remove old proofs.
 */
import fs from 'node:fs/promises';
import { createReadStream, createWriteStream, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip, createGunzip } from 'node:zlib';

const MiB=1024*1024;
const defaultLimits=Object.freeze({raw:256*MiB, gzip:128*MiB, reserve:64*MiB});
const blockSize=64*1024;

function inside(root,target){
  const relative=path.relative(root,target);
  return !!relative && relative!=='..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
}

async function ensureNew(file) {
  try { await fs.lstat(file); }
  catch (error) { if(error.code==='ENOENT') return; throw error; }
  throw new Error('Proof archive already exists; preserve the earlier proof');
}

function boundedCount(limit,{label,hash}){
  let bytes=0;
  const count=chunk=>{
    bytes+=chunk.length;
    if(bytes>limit) throw new Error(label+' exceeds its byte budget ('+limit+')');
    hash?.update(chunk);
  };
  return {count,bytes:()=>bytes};
}

async function* originalChunks(handle,max){
  let offset=0;
  for(;;){
    // One extra byte detects growth without ever collecting the full proof.
    const block=Buffer.allocUnsafe(Math.min(blockSize,max+1-offset));
    const {bytesRead}=await handle.read(block,0,block.length,offset);
    if(!bytesRead)return;
    offset+=bytesRead;
    if(offset>max)throw new Error('Raw proof grew beyond its checked input size');
    yield block.subarray(0,bytesRead);
  }
}

export async function sealProofArchive(input,output,{
  cwd=process.cwd(), limits=defaultLimits, readDiskSpace=fs.statfs,
}={}){
  if(typeof input!=='string'||!input||typeof output!=='string'||!output.endsWith('.gz'))
    throw new Error('Expected an existing scratch proof and a new scratch .gz path');
  for(const key of ['raw','gzip','reserve']){
    if(!Number.isSafeInteger(limits[key])||limits[key]<(key==='reserve'?0:1)||limits[key]>defaultLimits[key])
      throw new Error('Invalid bounded proof archive limit: '+key);
  }
  const scratch=await fs.realpath(path.join(cwd,'.agent','scratch'));
  const src=await fs.realpath(path.resolve(cwd,input));
  const destination=path.resolve(cwd,output);
  const parent=await fs.realpath(path.dirname(destination));
  const archive=path.join(parent,path.basename(destination));
  if(!inside(scratch,src)||!inside(scratch,archive))throw new Error('Proof paths must resolve inside .agent/scratch');
  const name=path.basename(archive);
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]*\.gz$/.test(name)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name))
    throw new Error('Invalid archive filename');
  const sourceStat=await fs.stat(src);
  if(!sourceStat.isFile())throw new Error('Expected one regular proof file');
  await ensureNew(archive);
  const opened=await fs.open(src,'r');
  let scratchStage, stageFile;
  try{
    const before=await opened.stat({bigint:true});
    if(!before.isFile()||before.size>BigInt(limits.raw))throw new Error('Raw proof exceeds its byte budget ('+limits.raw+')');
    const rawBytes=Number(before.size);
    const disk=await readDiskSpace(parent,{bigint:true});
    const available=BigInt(disk.bavail)*BigInt(disk.bsize);
    const required=BigInt(limits.gzip)+BigInt(limits.reserve);
    if(available<required)throw new Error('Insufficient free space on the proof destination: need '+required+' bytes including reserve, available '+available);
    scratchStage=await fs.mkdtemp(path.join(parent,'.proof-archive-'));
    stageFile=path.join(scratchStage,'payload.gz');
    const rawHash=createHash('sha256');
    const rawSeen=boundedCount(rawBytes,{label:'Raw proof',hash:rawHash});
    const gzipSeen=boundedCount(limits.gzip,{label:'Compressed proof'});
    const meter=count=>new Transform({transform(chunk,_encoding,callback){
      try{count(chunk);callback(null,chunk);}catch(error){callback(error);}
    }});
    await pipeline(Readable.from(originalChunks(opened,rawBytes)),meter(rawSeen.count),
      createGzip(),meter(gzipSeen.count),createWriteStream(stageFile,{flags:'wx',mode:0o600}));
    const after=await opened.stat({bigint:true});
    if(rawSeen.bytes()!==rawBytes||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs)
      throw new Error('Source proof changed during capture; not publishing the archive');
    const rawSha256=rawHash.digest('hex');
    const roundHash=createHash('sha256');
    const roundSeen=boundedCount(rawBytes,{label:'Decompressed proof',hash:roundHash});
    await pipeline(createReadStream(stageFile),createGunzip(),new Writable({write(chunk,_encoding,callback){
      try{roundSeen.count(chunk);callback();}catch(error){callback(error);}
    }}));
    if(roundSeen.bytes()!==rawBytes||roundHash.digest('hex')!==rawSha256)
      throw new Error('Lossless decompression verification failed');
    // Same filesystem, atomic no-clobber publication. Never overwrite or
    // remove a prior archive, even if it appeared after the preflight.
    try { await fs.link(stageFile,archive); }
    catch (error) {
      if(error.code==='EEXIST')throw new Error('Proof archive appeared during capture; preserve the earlier proof');
      throw error;
    }
    return {rawBytes,compressedBytes:gzipSeen.bytes(),rawSha256,roundTripExact:true};
  }finally{
    await opened.close();
    if(stageFile)await fs.unlink(stageFile).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(scratchStage)await fs.rmdir(scratchStage);
  }
}

function isProofArchiveEntry() {
  if(!process.argv[1])return false;
  try {return realpathSync.native(process.argv[1])===realpathSync.native(fileURLToPath(import.meta.url));}
  catch {return false;}
}
if(isProofArchiveEntry()){
  try{
    if(process.argv.length!==4)throw new Error('Usage: node scripts/proofArchive.mjs <scratch-file> <new-scratch-file.gz>');
    console.log(JSON.stringify(await sealProofArchive(process.argv[2],process.argv[3])));
  }catch(error){console.error('Proof archive refused: '+error.message);process.exitCode=1;}
}
