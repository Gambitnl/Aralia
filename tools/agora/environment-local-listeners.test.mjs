import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import * as net from 'node:net';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {publishClient,RELEASE_FILES} from './client-release.mjs';

const execute=promisify(execFile);
const cwd=path.dirname(fileURLToPath(import.meta.url));
const bind=server=>new Promise((resolve,reject)=>{
  server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port));
});
const close=server=>new Promise(resolve=>server.close(resolve));

test('WF-G392: isolated stable client entry reports the exact observed PID separately from declarations', {skip:process.platform!=='win32'}, async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agora-local-listeners-test-'));
  const app=path.join(root,'tools','agora');
  let hits=0, connections=0;
  const fixture=createServer((req,res)=>{
    hits++;
    assert.equal(req.method,'GET');assert.equal(req.url,'/environments');
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({observedAt:123,environments:[
      {id:'stale-history',ownerFreshness:'stale (agent retired or unavailable)',pid:process.pid,
        history:[{raw:'DO_NOT_PRINT_HISTORY'}]},
      {id:'on-daemon',ownerFreshness:'declared (not process proof)',pid:13},
    ]}));
  });
  const listener=net.createServer(socket=>{connections++;socket.destroy();});
  const unrelated=net.createServer(socket=>{connections++;socket.destroy();});
  try{
    await fs.mkdir(app,{recursive:true});
    for(const name of new Set([...RELEASE_FILES,'client.mjs','client-release.mjs'])) {
      await fs.copyFile(path.join(cwd,name),path.join(app,name));
    }
    await publishClient({repoRoot:root}); // disposable file set/pointer only
    const base=await bind(fixture), selected=await bind(listener), absent=await bind(unrelated);
    const call=(...args)=>execute(process.execPath,[path.join(app,'client.mjs'),'environment','list',...args,
      '--url','http://127.0.0.1:'+base],{cwd:root,timeout:14000,windowsHide:true});
    const result=await call('--summary','--active','--local-listeners='+selected);
    const response=JSON.parse(result.stdout);
    assert.deepEqual(response.counts,{declared:1,stale:1,released:0,unknown:0});
    assert.deepEqual(response.environments.map(x=>x.id),['on-daemon']);
    const observation=response.localListeners;
    assert.equal(observation.state,'observed');
    assert.equal(observation.scope,'cli-machine');
    assert.deepEqual(observation.queriedPorts,[selected]);
    assert.deepEqual(observation.listeners.map(x=>[x.port,x.pid,x.bind,x.ownership]),[[selected,process.pid,'loopback','unknown']]);
    assert.ok(Date.parse(observation.listeners[0].processStartedAt)>0);
    assert.ok(observation.observedAt>123);
    assert.ok(!result.stdout.includes('DO_NOT_PRINT_HISTORY'));
    assert.ok(!observation.listeners.some(x=>x.port===absent));
    assert.equal(connections,0); // Never connects to a target socket.
    assert.equal(hits,1); // One standalone read only; no registry mutation.
    await assert.rejects(call('--local-listeners=3000,0'),error=>error.code===1&&/TCP port/.test(error.stdout));
    assert.equal(hits,1); // Refuses malformed ports before even querying the registry.
    const standard=JSON.parse((await call('--summary')).stdout);
    assert.equal(Object.hasOwn(standard,'localListeners'),false);
    assert.equal(hits,2);
  } finally{
    await Promise.all([fixture,listener,unrelated].filter(x=>x.listening).map(close));
    await fs.rm(root,{recursive:true,force:true});
  }
});
