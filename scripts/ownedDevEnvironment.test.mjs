import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer as createSocket} from 'node:net';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAgoraServer} from '../tools/agora/server.mjs';
import {publishClient,RELEASE_FILES} from '../tools/agora/client-release.mjs';
import {EventEmitter} from 'node:events';
import {trackOwnedDevEnvironment} from './ownedDevEnvironment.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const bind=server=>new Promise((resolve,reject)=>{
  server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port));
});
const close=server=>new Promise(resolve=>server.close(resolve));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(reader,limit=15_000){
  const end=Date.now()+limit;
  do { const value=await reader(); if(value)return value; await sleep(100); } while(Date.now()<end);
  throw Error('Timed out waiting for fixture state.');
}

test('disposable guarded launcher registers only its own loopback child and releases only its own declaration', {skip:process.platform!=='win32'}, async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'aralia-owned-dev-test-'));
  const scripts=path.join(root,'scripts'), app=path.join(root,'tools','agora'), idDir=path.join(root,'.agent','agora');
  const daemon=createAgoraServer({dir:path.join(root,'daemon'),seatRosterPath:null});
  const reserved=createSocket();let child, childPid;
  try {
    await Promise.all([scripts,app,idDir,path.join(root,'node_modules','vite','bin')].map(p=>fs.mkdir(p,{recursive:true})));
    await fs.copyFile(path.join(here,'windowsDevPortPreflight.mjs'),path.join(scripts,'windowsDevPortPreflight.mjs'));
    if(await fs.stat(path.join(here,'ownedDevEnvironment.mjs')).catch(()=>null))
      await fs.copyFile(path.join(here,'ownedDevEnvironment.mjs'),path.join(scripts,'ownedDevEnvironment.mjs'));
    for(const name of new Set([...RELEASE_FILES,'client.mjs','client-release.mjs']))
      await fs.copyFile(path.join(here,'..','tools','agora',name),path.join(app,name));
    await publishClient({repoRoot:root}); // copy only; never switches the shared checkout.
    await fs.writeFile(path.join(root,'node_modules','vite','bin','vite.js'),`
const net=require('node:net');
const port=process.argv[process.argv.indexOf('--port')+1];
const base=process.argv[process.argv.indexOf('--base')+1];
if(!process.argv.includes('--strictPort')||base!=='/Aralia/')process.exit(51);
const server=net.createServer(sock=>sock.destroy());
server.listen(Number(port),'127.0.0.1',()=>console.log('fixture-pid='+process.pid));
process.stdin.once('data',()=>{process.stdin.pause();server.close();});
`);
    await new Promise(resolve=>daemon.listen(0,resolve));
    const base='http://127.0.0.1:'+daemon.server.address().port;
    const owner=daemon.store.registerAgent({handle:'owned-vite-fixture',petSlug:'gf-sd'});
    const peer=daemon.store.registerAgent({handle:'peer-vite-fixture',petSlug:'ramanujan'});
    const port=await bind(reserved);await close(reserved);
    const peerResult=daemon.store.mutateEnvironment(peer.id,'register',{
      machine:'peer',url:'http://127.0.0.1:2999/',repo:'protected peer',purpose:'peer fixture',ownership:'owner',
      pid:null,mode:'other',sourceCut:'unknown',harness:'other',
    });
    assert.equal(peerResult.ok,true);
    await fs.writeFile(path.join(idDir,'client-identity.owner-fixture.json'),JSON.stringify({
      [base]:{agentId:owner.id,handle:owner.handle,token:owner.token},
    }));
    const declaration=path.join(root,'owner.json');
    await fs.writeFile(declaration,JSON.stringify({harness:'Codex CLI',purpose:'Exact disposable fixture',sourceCut:'reviewed fixture'}));
    child=spawn(process.execPath,[path.join(scripts,'windowsDevPortPreflight.mjs'),'--host','127.0.0.1','--port',String(port),
      '--agora-environment='+declaration],{cwd:root,env:{...process.env,AGORA_DIR:idDir,AGORA_AGENT_ID:'owner-fixture',AGORA_URL:base},stdio:['pipe','pipe','pipe'],windowsHide:true});
    const output=[];child.stdout.on('data',d=>output.push(String(d)));child.stderr.on('data',d=>output.push(String(d)));
    const ended=new Promise(resolve=>child.once('close',code=>resolve(code)));
    const active=await waitFor(async()=>{
      if(child.exitCode!==null)throw Error('Launcher exited before declaration: '+output.join(''));
      const {environments}=await (await fetch(base+'/environments')).json();
      return environments.find(x=>x.owner?.id===owner.id&&x.observations?.length);
    });
    childPid=Number(/fixture-pid=(\d+)/.exec(output.join(''))?.[1]);
    assert.ok(Number.isInteger(childPid)&&childPid>0);
    assert.equal(active.pid,childPid);assert.notEqual(active.pid,child.pid);
    assert.equal(active.url,`http://127.0.0.1:${port}/Aralia/`);
    assert.equal(active.mode,'HMR');assert.equal(active.ownerHarness,'Codex CLI');
    assert.equal(active.sourceCut,'reviewed fixture');
    assert.ok(Date.parse(active.processStartedAt)>0);
    assert.deepEqual(active.observations.map(x=>[x.kind,x.result]),[['process','matching']]);
    assert.deepEqual(active.uses,[]);
    child.stdin.end('close fixture');
    assert.equal(await ended,0);
    const {environments}=await (await fetch(base+'/environments')).json();
    assert.ok(environments.find(x=>x.id===active.id)?.releasedAt);
    assert.equal(environments.find(x=>x.id===peerResult.environment.id)?.releasedAt,null);
    assert.ok(!output.join('').includes(owner.token));
  } finally{
    if(reserved.listening)await close(reserved);
    if(child&&child.exitCode===null){child.stdin.end('close fixture');await waitFor(()=>child.exitCode!==null,5000).catch(()=>{});}
    await daemon.close();
    await fs.rm(root,{recursive:true,force:true});
  }
});


test('only an unchanged direct-child proof renews, never the replacement listener; exit releases the exact owned row', async()=>{
  const child=Object.assign(new EventEmitter(),{pid:128,exitCode:null,signalCode:null});
  const actions=[];let proof='current-process', observed=0;
  trackOwnedDevEnvironment(child,{root:'fixture',port:5024,config:{daemon:'fixture',purpose:'fixture',harness:'other',sourceCut:'unknown'},env:{}},{
    repeatMs:20,retryMs:1,readinessMs:40,
    observe:async()=>{observed++;return proof;},
    submit:async({action,body})=>{actions.push([action,body]);return 'owned-row';},
  });
  await waitFor(()=>actions.some(([action])=>action==='update-server'),1000);
  proof='a-different-process';
  const updates=actions.filter(([action])=>action==='update-server').length;
  const priorObservations=observed;
  await waitFor(()=>observed>priorObservations,1000);
  assert.equal(actions.filter(([action])=>action==='update-server').length,updates);
  assert.equal(actions.filter(([action])=>action==='register').length,1);
  child.exitCode=0;child.emit('exit',0,null);
  await waitFor(()=>actions.some(([action])=>action==='release-server'),1000);
  assert.deepEqual(actions.at(-1),['release-server',{id:'owned-row'}]);
});
