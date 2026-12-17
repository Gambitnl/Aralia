import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createGunzip, gunzipSync } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { sealProofArchive } from './proofArchive.mjs';

const cli=fileURLToPath(new URL('./proofArchive.mjs',import.meta.url));
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'aralia-proof-test-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const scratch=path.join(root,'.agent','scratch');
  await fs.mkdir(scratch,{recursive:true});
  const real=await fs.realpath(scratch);
  const input=path.join(real,'fixture.bin'),output=path.join(real,'accepted.gz');
  return {root,real,input,output};
}
const ample=async()=>({bavail:100_000_000n,bsize:4n});

test('real proof archive CLI streams bytes with bounded stdout, exact roundtrip and no overwrite',async t=>{
  const f=await fixture(t);
  const bytes=Buffer.concat([Buffer.alloc(1024*1024,65),Buffer.from([0,255,1,128])]);
  await fs.writeFile(f.input,bytes);
  const run=()=>spawnSync(process.execPath,[cli,f.input,f.output],{cwd:f.root,encoding:'utf8',maxBuffer:2048,timeout:15_000});
  const result=run();assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
  const proof=JSON.parse(result.stdout), archived=await fs.readFile(f.output);
  assert.deepEqual(proof,{rawBytes:bytes.length,compressedBytes:archived.length,
    rawSha256:createHash('sha256').update(bytes).digest('hex'),roundTripExact:true});
  assert.deepEqual(gunzipSync(archived),bytes);
  assert.deepEqual(await fs.readFile(f.input),bytes);
  const duplicate=run();assert.equal(duplicate.status,1);assert.equal(duplicate.stdout,'');
  assert.match(duplicate.stderr,/preserve the earlier proof/);
  assert.deepEqual(await fs.readFile(f.output),archived);
  assert.deepEqual((await fs.readdir(f.real)).sort(),['accepted.gz','fixture.bin']);
});

test('raw budget and exact destination-volume shortfall refuse before any output',async t=>{
  const f=await fixture(t),payload=Buffer.alloc(17,8);
  await fs.writeFile(f.input,payload);
  const opts={cwd:f.root,limits:{raw:16,gzip:128,reserve:16},readDiskSpace:()=>assert.fail('disk reads before raw size check')};
  await assert.rejects(sealProofArchive(f.input,f.output,opts),/Raw proof exceeds/);
  await assert.rejects(sealProofArchive(f.input,f.output,{...opts,limits:{raw:17,gzip:128,reserve:16},
    readDiskSpace(dir,o){assert.equal(dir,f.real);assert.deepEqual(o,{bigint:true});return {bavail:143n,bsize:1n};}}),/need 144 bytes.*available 143/);
  assert.deepEqual(await fs.readdir(f.real),['fixture.bin']);
  assert.deepEqual(await fs.readFile(f.input),payload);
});

test('oversized compressed stream and outside scratch targets publish nothing',async t=>{
  const f=await fixture(t),payload=randomBytes(1024);
  await fs.writeFile(f.input,payload);
  const opts={cwd:f.root,limits:{raw:1024,gzip:16,reserve:0},readDiskSpace:ample};
  await assert.rejects(sealProofArchive(f.input,f.output,opts),/Compressed proof exceeds/);
  await assert.rejects(sealProofArchive(f.input,path.join(f.root,'escape.gz'),opts),/inside .agent\/scratch/);
  assert.deepEqual(await fs.readdir(f.real),['fixture.bin']);
  assert.deepEqual(await fs.readFile(f.input),payload);
});

test('relocated scratch checks the physical proof destination volume',async t=>{
  const f=await fixture(t),physical=path.join(f.root,'relocated');
  await fs.mkdir(physical);
  await fs.rmdir(f.real);
  await fs.symlink(physical,f.real,'junction');
  await fs.writeFile(f.input,'fixture data');
  await sealProofArchive(f.input,f.output,{cwd:f.root,limits:{raw:128,gzip:128,reserve:0},
    readDiskSpace(dir){assert.equal(dir,physical);return {bavail:128n,bsize:1n};}});
  assert.equal(gunzipSync(await fs.readFile(f.output)).toString(),'fixture data');
});
test('real CLI seals a synthetic archive larger than the historical 64 MiB stdout overflow',async t=>{
  const f=await fixture(t),handle=await fs.open(f.input,'wx');
  const slab=Buffer.alloc(64*1024,65), bytes=66*1024*1024, expected=createHash('sha256');
  try {
    for(let i=0;i<bytes/slab.length;i++){
      await handle.writeFile(slab);expected.update(slab);
    }
  }finally{await handle.close();}
  const result=spawnSync(process.execPath,[cli,f.input,f.output],{cwd:f.root,encoding:'utf8',maxBuffer:2048,timeout:15_000});
  assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
  const proof=JSON.parse(result.stdout),expectedHex=expected.digest('hex');
  assert.equal(proof.rawBytes,bytes);assert.equal(proof.rawSha256,expectedHex);
  assert.ok(result.stdout.length<512);
  const reopened=createHash('sha256');
  for await(const chunk of createReadStream(f.output).pipe(createGunzip())) reopened.update(chunk);
  assert.equal(reopened.digest('hex'),expectedHex);
  assert.equal((await fs.stat(f.input)).size,bytes);
});

test('a concurrent final-name claim or changed source leaves no published candidate',async t=>{
  const f=await fixture(t);
  await fs.writeFile(f.input,'proof');
  const opts={cwd:f.root,limits:{raw:128,gzip:128,reserve:0}};
  await assert.rejects(sealProofArchive(f.input,f.output,{...opts,readDiskSpace:async()=>{
    await fs.appendFile(f.input,' changed');return ample();
  }}),/grew beyond/);
  assert.deepEqual(await fs.readdir(f.real),['fixture.bin']);
  await assert.rejects(sealProofArchive(f.input,f.output,{...opts,readDiskSpace:async()=>{
    await fs.writeFile(f.output,'peer proof',{flag:'wx'});return ample();
  }}),/appeared during capture/);
  assert.equal(await fs.readFile(f.output,'utf8'),'peer proof');
  assert.equal(await fs.readFile(f.input,'utf8'),'proof changed');
});
