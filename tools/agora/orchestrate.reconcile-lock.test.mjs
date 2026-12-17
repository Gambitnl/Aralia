import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const sourceRoot = fileURLToPath(new URL('../..', import.meta.url));
const owner = '11111111-1111-4111-8111-111111111111';
const peer = '22222222-2222-4222-8222-222222222222';
const grant = '33333333-3333-4333-8333-333333333333';
const otherGrant = '44444444-4444-4444-8444-444444444444';
const origin = 'http://127.0.0.1:43991';
const files = ['docs/projects/a/GAPS.md', 'docs/projects/b/GAPS.md'];
const third = 'docs/projects/c/GAPS.md';

function copyModuleTree(file, destination, seen = new Set()) {
  if (seen.has(file)) return;
  seen.add(file);
  const original = path.join(sourceRoot, file), copy = path.join(destination, file);
  const text = fs.readFileSync(original, 'utf8');
  fs.mkdirSync(path.dirname(copy), {recursive:true});
  fs.copyFileSync(original, copy);
  for (const match of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"](\.[^'"\r\n]+\.mjs)['"]/g)) {
    const next = path.normalize(path.join(path.dirname(file), match[1]));
    if (!next.startsWith('..') && fs.existsSync(path.join(sourceRoot, next))) copyModuleTree(next, destination, seen);
  }
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agora-reconcile-fixture-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const put = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    fs.writeFileSync(path.join(root,file),value);
  };
  copyModuleTree('tools/agora/orchestrate.mjs',root);
  // The stable client publishes owner-reviewed releases. Substitute just its
  // read adapter here to avoid publication or relying on a fixture Git HEAD.
  // The real reconcile entry, formatter and lock guard remain unchanged.
  put('tools/agora/client.mjs',`
export async function run([which], {baseUrl}){
 if(which!=='locks'&&which!=='tasks')throw Error('unexpected CLI board operation');
 return (await fetch(baseUrl+'/'+which)).json();
}
`);
  for(const name of ['tools/agora/agents.json','tools/agora/dashboard/pets/pets.json']){
    put(name,fs.readFileSync(path.join(sourceRoot,name)));
  }
  fs.symlinkSync(path.join(sourceRoot,'node_modules'),path.join(root,'node_modules'),'junction');
  execFileSync('git',['init','-q',root],{stdio:'ignore'});
  put('.gitignore','.agent/\n');
  for(const [i,file] of [...files,third].entries()) put(file,
    '| Gap ID | Status | Gap | Evidence |\n|---|---|---|---|\n| GG-'+(i+1)+' | open | fixture | original |\n');
  put('.agent/agora/ids/orchestrator-fixture/client-identity.fixture.json',
    JSON.stringify({[origin]:{agentId:owner,token:'dummy',sessionId:'fixture-session'}}));
  put('plan.json',JSON.stringify({wave:'fixture',pet:'cyberman',baseUrl:origin,packets:[
    {id:'P1',handle:'fixture-one',scope:'fixture',files:['docs/projects/a/GAPS.md'],pet:'cyberman',agent:'claude'},
  ]}));
  // Every board response is in-memory. A stray method/origin/path is a test
  // error, not a way to contact a daemon.
  const preload = `
globalThis.fetch = async (input, options={}) => {
 const u=new URL(String(input)), request=String(options.method||'GET').toUpperCase();
 if(u.origin!==${JSON.stringify(origin)}||request!=='GET') throw Error('unexpected board traffic');
 const {locks,tasks,agent,recheckLocks}=JSON.parse(process.env.RECONCILE_FIXTURE);
 if(u.pathname==='/locks'){
   globalThis.__fixtureLockReads=(globalThis.__fixtureLockReads||0)+1;
   return Response.json({locks:recheckLocks && globalThis.__fixtureLockReads>2 ? recheckLocks : locks});
 }
 if(u.pathname==='/tasks')return Response.json({tasks});
 if(u.pathname==='/agents/me')return Response.json({agent});
 throw Error('unexpected board route '+u.pathname);
};`;
  put('preload.mjs',preload);
  const initial=[...files,third].map(file=>fs.readFileSync(path.join(root,file)));
  const current=()=>[...files,third].map(file=>fs.readFileSync(path.join(root,file)));
  const owned = (paths,id=grant,agentId=owner) => ({id,agentId,paths,globs:[],createdAt:Date.now()-50,expiresAt:Date.now()+60_000});
  function run(locks, apply=true, recheckLocks){
    const tasks=files.map((_,i)=>({id:'f'+i,state:'done',title:'Proved '+i,refs:[(i?'b':'a')+':GG-'+(i+1)],result:'Accepted proof'}));
    const r=spawnSync(process.execPath,['--import',pathToFileURL(path.join(root,'preload.mjs')).href,'tools/agora/orchestrate.mjs',
      'reconcile','plan.json',...(apply?['--apply']:[])],
      {cwd:root,env:{...process.env,AGORA_AGENT_ID:'fixture',AGORA_SESSION_ID:'fixture-session',
        RECONCILE_FIXTURE:JSON.stringify({locks,tasks,recheckLocks,agent:{id:owner,sessionId:'fixture-session'}})},
        encoding:'utf8',timeout:15000});
    assert.ifError(r.error);
    return {code:r.status, output:r.stdout+r.stderr};
  }
  return {run,initial,current,owned};
}
test('real reconcile --apply stops the whole batch when only its second registry conflicts', t => {
  const f=fixture(t);
  const result=f.run([f.owned([files[0]]),f.owned([files[1]],otherGrant,peer)]);
  assert.equal(result.code,1,result.output);
  assert.match(result.output,/another agent holds overlapping scope/,result.output);
  assert.deepEqual(f.current(),f.initial);
  assert.doesNotMatch(result.output,/row updated|released/i);
});
test('real reconcile --apply needs own exact authority on every target, not an available path',t=>{
  const f=fixture(t), result=f.run([f.owned([files[0]])]);
  assert.equal(result.code,1,result.output);
  assert.match(result.output,/unique exact owned file lease/,result.output);
  assert.deepEqual(f.current(),f.initial);
  assert.doesNotMatch(result.output,/row updated|released/i);
});
test('real reconcile applies exactly both granted registries; dry-run needs no lease',t=>{
  const f=fixture(t);
  const preview=f.run([],false);
  assert.equal(preview.code,1,preview.output);
  assert.match(preview.output,/is DONE on the board/g,preview.output);
  assert.deepEqual(f.current(),f.initial);
  const result=f.run([f.owned(files)]);
  assert.equal(result.code,1,result.output); // Preserve historical stale-open report exit.
  assert.equal((result.output.match(/row updated/g)||[]).length,2,result.output);
  assert.doesNotMatch(result.output,/released/i);
  const current=f.current();
  for(const i of [0,1]) assert.match(current[i].toString(),/resolved.*Accepted proof/);
  assert.deepEqual(current[2],f.initial[2]);
});

test('real reconcile rechecks both staged grants before installing either candidate',t=>{
  const f=fixture(t);
  const own=f.owned(files);
  const swapped=[{...own,paths:[files[0]]},f.owned([files[1]],otherGrant,peer)];
  const result=f.run([own],true,swapped);
  assert.equal(result.code,1,result.output);
  assert.match(result.output,/another agent holds overlapping scope/,result.output);
  assert.deepEqual(f.current(),f.initial);
  assert.doesNotMatch(result.output,/row updated|released/i);
});
