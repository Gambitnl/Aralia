import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEnvironmentRegistry } from './environment-registry.mjs';
import { createEmptyState, createReducers, createStateHelpers, loadSnapshotInto, applyJournalText } from './store-reducers.mjs';
import { createStore } from './store.mjs';
import { createAgoraServer } from './server.mjs';
import { run } from './client-runtime.mjs';

const declaration = { machine:'test-host', url:'http://127.0.0.1:5192/Aralia/', repo:'F:/Repos/Aralia', purpose:'Private fixture', ownership:'owner', pid:123, processStartedAt:'start-A', mode:'no-watch', sourceCut:'source-A', harness:'Codex Desktop' };
function fixture() {
  let time = 1000;
  let seq = 0;
  const state = createEmptyState();
  for (const id of ['a','b']) state.agents.set(id, { id, handle:id, sessionId:`session-${id}`, model:'gpt-6', lastMeaningfulAt:time });
  state.tasks.set('agora-test', { id:'agora-test', title:'Fixture task', state:'claimed', campaignId:'campaign-test' });
  const reducers = createReducers(state, createStateHelpers(state));
  const journal = [];
  const registry = createEnvironmentRegistry({ state, now:() => time, randomId:() => `env-${++seq}`, emit:(type,payload) => {
    journal.push({ seq:journal.length+1, type, payload }); reducers[type](payload);
  } });
  const registered = registry.mutate('a','register',declaration);
  assert.equal(registered.ok,true);
  return { state, registry, journal, id:registered.environment.id, time:next => { time = next; } };
}
test('server owner, multiple consumers, task/session/harness/model and protection remain separate', () => {
  const f = fixture();
  for (const agent of ['a','b']) assert.equal(f.registry.mutate(agent,'use',{ id:f.id, taskIds:['agora-test'], harness:agent==='a'?'Codex Desktop':'Claude', protection:'protected', refreshPermission:'forbidden', handoff:'held', browserLabel:`Browser ${agent}`, saveLane:'Draft' }).ok,true);
  const row = f.registry.list()[0];
  assert.equal(row.owner.id,'a'); assert.equal(row.uses.length,2);
  assert.equal(row.uses[1].harness,'Claude'); assert.equal(row.uses[1].agent.model,'gpt-6');
  assert.equal(row.uses[1].agent.sessionId,'session-b'); assert.equal(row.uses[1].tasks[0].campaignId,'campaign-test');
  assert.equal(row.uses[1].protection,'protected');
  assert.equal(f.registry.mutate('b','update-server',{id:f.id, purpose:'Stolen'}).status,403);
  assert.equal(f.registry.mutate('b','release-server',{id:f.id}).status,403);
});
test('PID reuse creates a new revision; reported observations cannot qualify the replacement', () => {
  const f = fixture();
  assert.equal(f.registry.mutate('b','observe',{id:f.id, kind:'process',result:'present',evidence:'PID 123/start-A observed'}).ok,true);
  assert.equal(f.registry.mutate('a','update-server',{id:f.id,processStartedAt:'start-B'}).ok,true);
  const row=f.registry.list()[0];
  assert.equal(row.revision,2); assert.equal(row.pid,123); assert.equal(row.observations[0].currentRevision,false);
  assert.equal(row.history[0].processStartedAt,'start-A'); assert.equal(row.history.at(-1).processStartedAt,'start-B');
});
test('same port declarations conflict without merging localhost storage or base paths', () => {
  const f = fixture();
  const second=f.registry.mutate('b','register',{...declaration,url:'http://localhost:5192/Other/',processStartedAt:'start-B'});
  const rows=f.registry.list();
  assert.equal(rows.length,2); assert.notEqual(rows[0].origin,rows[1].origin);
  assert.deepEqual(rows[0].conflicts,[second.environment.id]);
  f.registry.mutate('b','release-server',{id:second.environment.id});
  assert.deepEqual(f.registry.list()[0].conflicts,[]);
});
test('retirement, stale declarations and released use never imply a stopped process or grant refresh', () => {
  const f=fixture();
  f.registry.mutate('b','use',{id:f.id,protection:'protected',refreshPermission:'forbidden'});
  f.time(31*60*1000); f.state.agents.get('a').lastMeaningfulAt=31*60*1000;
  assert.match(f.registry.list()[0].ownerFreshness,/stale/);
  f.registry.mutate('b','update-use',{id:f.id,note:'Still using it'});
  assert.match(f.registry.list()[0].ownerFreshness,/stale/); // consumer cannot refresh server owner
  f.state.agents.delete('a');
  const row=f.registry.list()[0]; assert.match(row.ownerFreshness,/retired/); assert.equal(row.pid,123);
  f.registry.mutate('b','release-use',{id:f.id});
  assert.equal(f.registry.list()[0].uses[0].freshness,'released');
  assert.equal(f.registry.list()[0].uses[0].refreshPermission,'forbidden');
});
test('unknown owners and observation absence stay unknown; ownership requires an explicit choice', () => {
  const f=fixture();
  const unknown=f.registry.mutate('b','register',{...declaration,ownership:'unverified',pid:null,processStartedAt:null});
  const row=f.registry.list().find(row=>row.id===unknown.environment.id);
  assert.equal(row.owner,null); assert.equal(row.ownerFreshness,'unknown owner'); assert.deepEqual(row.observations,[]);
  assert.equal(f.registry.mutate('b','register',{...declaration,ownership:undefined}).ok,false);
});
test('reject malformed locations, incomplete process identity, unknown task and fabricated harness', () => {
  const f=fixture();
  for (const url of ['file:///etc/passwd','http://user:secret@localhost:5192/','http://localhost:5192/?save=secret']) assert.equal(f.registry.mutate('a','register',{...declaration,url}).ok,false);
  assert.equal(f.registry.mutate('a','register',{...declaration,processStartedAt:null}).ok,false);
  assert.equal(f.registry.mutate('a','use',{id:f.id,taskIds:['missing']}).ok,false);
  assert.equal(f.registry.mutate('a','use',{id:f.id,harness:'gpt-6'}).ok,false);
});
test('updates are self-owned; release/re-adoption retains use and protection history', () => {
  const f=fixture();
  assert.equal(f.registry.mutate('b','update-use',{id:f.id}).ok,false);
  f.registry.mutate('b','use',{id:f.id,protection:'protected'});
  assert.equal(f.registry.mutate('b','use',{id:f.id}).status,409);
  f.time(1001); f.registry.mutate('b','update-use',{id:f.id,protection:'disposable'});
  f.time(1002); f.registry.mutate('b','release-use',{id:f.id});
  f.time(1003); f.registry.mutate('b','use',{id:f.id});
  const row=f.registry.list()[0]; assert.equal(row.uses.length,2);
  assert.equal(row.history.find(event=>event.action==='use').use.protection,'protected');
  assert.equal(row.uses[1].protection,'unknown');
  f.registry.mutate('a','release-server',{id:f.id});
  assert.equal(f.registry.list()[0].uses[1].releasedAt,null,'owner release preserves other consumers');
  assert.equal(f.registry.mutate('a','use',{id:f.id}).status,409,'new use needs a new ownership declaration');
  assert.equal(f.registry.mutate('b','update-use',{id:f.id,protection:'protected'}).ok,true,'existing consumer can still report protection');
});
test('shared journal reducers and old/new snapshots preserve registry without changing Presence', () => {
  const f=fixture();
  const replay=createEmptyState(); loadSnapshotInto(replay,{});
  applyJournalText(replay,createReducers(replay,createStateHelpers(replay)), f.journal.map(JSON.stringify).join('\n'),0);
  assert.deepEqual(replay.environments.get(f.id),f.state.environments.get(f.id));
  const restored=createEmptyState(); loadSnapshotInto(restored,{environments:[...replay.environments.values()]});
  assert.equal(restored.environments.size,1); assert.equal(restored.agents.size,0);
});
test('real store survives close and restart, including pre-snapshot journal tail', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agora-environment-store-'));
  let store;
  try {
    store=createStore({dir,seatRosterPath:null});
    const agent=store.registerAgent({handle:'env-owner',petSlug:'gf-sd'});
    const result=store.mutateEnvironment(agent.id,'register',declaration);
    assert.equal(result.ok,true);
    const snapshot=createEmptyState();
    applyJournalText(snapshot,createReducers(snapshot,createStateHelpers(snapshot)),fs.readFileSync(path.join(dir,'journal.jsonl'),'utf8'),0);
    assert.equal(snapshot.environments.size,1);
    store.close(); store=createStore({dir,seatRosterPath:null});
    assert.equal(store.listEnvironments()[0].id,result.environment.id);
  } finally { store?.close(); fs.rmSync(dir,{recursive:true,force:true}); }
});
test('fresh HTTP server supports authenticated CLI registration/listing and read-only dashboard; legacy fails closed', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agora-environment-http-'));
  const app=createAgoraServer({dir,seatRosterPath:null});
  try {
    await new Promise(resolve=>app.listen(0,resolve));
    const baseUrl=`http://127.0.0.1:${app.server.address().port}`;
    const agent=app.store.registerAgent({handle:'env-http',petSlug:'gf-sd'});
    const input=path.join(dir,'server.json'); fs.writeFileSync(input,JSON.stringify(declaration));
    const cli=await run(['environment','register','--file',input,'--token',agent.token],{baseUrl});
    assert.equal(cli.code,0); assert.equal(cli.environment.owner.id,agent.id);
    assert.equal((await run(['environment','list'],{baseUrl})).environments.length,1);
    assert.equal((await fetch(baseUrl+'/environments',{method:'POST',body:'{}'})).status,401);
    assert.equal((await fetch(baseUrl+'/environments',{method:'POST',headers:{Authorization:`Bearer ${agent.token}`},body:'invalid'})).status,400);
    const sequence=app.store.lastSeq;
    assert.match(await (await fetch(baseUrl+'/dashboard/environments.html')).text(),/Environments/);
    assert.match(await (await fetch(baseUrl+'/dashboard/environments.mjs')).text(),/Registry UNAVAILABLE/);
    assert.equal(app.store.lastSeq,sequence);
    const missing=await run(['environment','list'],{baseUrl:baseUrl+'/legacy'});
    assert.equal(missing.code,1); assert.match(missing.lines.join('\n'),/unavailable/);
  } finally { await app.close(); fs.rmSync(dir,{recursive:true,force:true}); }
});
