// Real copied CLI tools and a disposable daemon prove refusal-before-write.
// Never run reconcile's historical ignored --file flag against the real map.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {pathToFileURL} from 'node:url';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {createAgoraServer} from './server.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)),run=promisify(execFile);

async function fixture() {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agora-owned-wiring-'));
  const source=path.join(root,'tools','agora');fs.mkdirSync(source,{recursive:true});
  for(const name of ['lockGuard.mjs','lockSnapshots.mjs','planmap-add.mjs','planmap-reconcile.mjs','planmap-reconcile-lib.mjs','visualTaskKind.mjs','validate-planmap.mjs']) {
    // An explicit local proof run may supply exact before-images. Default
    // tracked tests always use the current source; production has no bypass.
    const old=process.env.WF370_BEFORE_ROOT&&['lockGuard.mjs','planmap-add.mjs','planmap-reconcile.mjs'].includes(name)
      ?path.join(process.env.WF370_BEFORE_ROOT,'before-'+name):null;
    fs.copyFileSync(old||path.join(here,name),path.join(source,name));
  }
  fs.writeFileSync(path.join(root,'.gitignore'),'.agent/\n');execFileSync('git',['init','-q',root],{stdio:'ignore'});
  const file=path.join(root,'public','planmap','topics.json');fs.mkdirSync(path.dirname(file),{recursive:true});
  const raw=JSON.stringify({campaigns:{tooling:{label:'Tooling',color:'teal'}},topics:[{id:'existing-topic',title:'Existing',campaign:'tooling',status:'parked',features:[{title:'Old step',status:'parked'}]}]},null,2)+'\n';fs.writeFileSync(file,raw);
  const app=createAgoraServer({dir:path.join(root,'.agent','state'),seatRosterPath:null,syncRunner:()=>{},campaignIntake:'legacy'});
  await new Promise(resolve=>app.listen(0,resolve));const base='http://127.0.0.1:'+app.server.address().port;
  const request=async(method,url,body,token,status=200)=>{
    const response=await fetch(base+url,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
    const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data;
  };
  const pets=(await request('GET','/pets')).pets;
  const owner=await request('POST','/agents/register',{handle:'owned-fixture',model:'node-fixture',petSlug:pets[0].slug,sessionId:'fixture-session'},null,201);
  const peer=await request('POST','/agents/register',{handle:'peer-fixture',model:'node-fixture',petSlug:pets[1].slug,sessionId:'peer-session'},null,201);
  const identities=path.join(root,'.agent','identities');fs.mkdirSync(identities);
  fs.writeFileSync(path.join(identities,'client-identity.fixture.json'),JSON.stringify({[base]:{agentId:owner.agentId,token:owner.token,sessionId:'fixture-session'}}));
  const env={...process.env,AGORA_URL:base,AGORA_DIR:identities,AGORA_AGENT_ID:'fixture',AGORA_SESSION_ID:'fixture-session'};
  const call=async(tool,extra=[],override={})=>{
    const args=tool==='planmap-add.mjs'?['--topic','existing-topic','--feature','Guarded step','--no-validate']:['--apply'];
    try{const r=await run(process.execPath,[path.join(source,tool),...args,...extra],{env:{...env,...override},timeout:20000,maxBuffer:128*1024,windowsHide:true});return{code:0,output:r.stdout+r.stderr};}
    catch(error){return{code:Number.isInteger(error.code)?error.code:1,output:(error.stdout||'')+(error.stderr||'')};}
  };
  const task=await request('POST','/tasks',{title:'Private completed fixture',body:'Synthetic completion only.',refs:['planmap:existing-topic/old-step']},owner.token,201);
  await request('POST','/tasks/'+task.task.id+'/claim',{},owner.token);
  await request('POST','/tasks/'+task.task.id+'/state',{state:'done',result:'private fixture only',reason:'private fixture'},owner.token);
  return{root,file,raw,app,owner,peer,request,call,env,
    grant:async agent=>(await request('POST','/locks',{paths:[file],reason:'private exact-file fixture'},agent.token,201)).lock,
    async cleanup(){await app.close();assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.match(path.basename(root),/^agora-owned-wiring-/);fs.rmSync(root,{recursive:true,force:true});}};
}

for(const tool of ['planmap-add.mjs','planmap-reconcile.mjs']) {
  test(`WF-G370 ${tool}: refused parent lock cannot continue writing or claiming success`,async()=>{
    const f=await fixture();
    try{
      const peer=await f.grant(f.peer);
      await f.request('POST','/locks',{paths:[f.file],reason:'must refuse'},f.owner.token,409);
      const before=fs.readFileSync(f.file);
      const result=await f.call(tool,['--force-no-lock'],{AGORA_HELD_LOCK:peer.id});
      assert.equal(result.code,2,result.output);
      assert.deepEqual(fs.readFileSync(f.file),before);
      assert.doesNotMatch(result.output,/added feature|planmap:existing-topic\/guarded|applied \d|written\.|released/i);
      assert.ok(f.app.store.listLocks().some(lock=>lock.id===peer.id));
      assert.equal(fs.existsSync(f.file+'.tmp'),false);
    }finally{await f.cleanup();}
  });

  test(`WF-G370 ${tool}: exact owned grant commits but session mismatch cannot`,async()=>{
    const f=await fixture();
    try{
      await f.grant(f.owner);
      const wrong=await f.call(tool,[],{AGORA_SESSION_ID:'wrong-session'});
      assert.equal(wrong.code,2,wrong.output);assert.equal(fs.readFileSync(f.file,'utf8'),f.raw);
      const sentinel=f.file+'.tmp';fs.writeFileSync(sentinel,'unrelated pre-existing stage');
      const good=await f.call(tool);assert.equal(good.code,0,good.output);
      assert.notEqual(fs.readFileSync(f.file,'utf8'),f.raw);
      assert.equal(fs.readFileSync(sentinel,'utf8'),'unrelated pre-existing stage');
      assert.equal(f.app.store.listLocks().length,1,'a file write never releases its grant');
    }finally{await f.cleanup();}
  });

  test(`WF-G370 ${tool}: changed grant at commit preserves bytes and suppresses success`,async()=>{
    const f=await fixture();
    try{
      const owned=await f.grant(f.owner);let reads=0;
      f.app.server.prependListener('request',req=>{
        if(req.url!=='/locks'||++reads!==2)return;
        f.app.store.releaseLock({lockId:owned.id,agentId:f.owner.agentId});
        f.app.store.acquireLock({agentId:f.peer.agentId,paths:[f.file],reason:'handoff during review'});
      });
      const result=await f.call(tool);assert.equal(result.code,2,result.output);
      assert.equal(fs.readFileSync(f.file,'utf8'),f.raw);
      assert.doesNotMatch(result.output,/added feature|applied \d|written\./i);
      assert.ok(f.app.store.listLocks().some(lock=>lock.agentId===f.peer.agentId));
    }finally{await f.cleanup();}
  });

  test(`WF-G370 ${tool}: intervening source edit is preserved despite unchanged lease`,async()=>{
    const f=await fixture();
    try{
      await f.grant(f.owner);let reads=0;
      const later=f.raw.replace('"title": "Existing"','"title": "Later peer observation"');
      f.app.server.prependListener('request',req=>{if(req.url==='/locks'&&++reads===2)fs.writeFileSync(f.file,later);});
      const result=await f.call(tool);assert.equal(result.code,2,result.output);
      assert.equal(fs.readFileSync(f.file,'utf8'),later);
      assert.doesNotMatch(result.output,/added feature|applied \d|written\./i);
    }finally{await f.cleanup();}
  });

  test(`WF-G370 ${tool}: distinct invalid UTF-8 bytes cannot hide an intervening edit`,async()=>{
    const f=await fixture();
    try{
      await f.grant(f.owner);let reads=0;
      // Both byte values decode to the same replacement character. A text
      // comparison would silently erase the later writer's actual bytes.
      const initial=Buffer.from(f.raw),index=initial.indexOf('Existing');initial[index]=0x80;
      const later=Buffer.from(initial);later[index]=0x81;fs.writeFileSync(f.file,initial);
      assert.equal(initial.toString('utf8'),later.toString('utf8'));
      f.app.server.prependListener('request',req=>{if(req.url==='/locks'&&++reads===2)fs.writeFileSync(f.file,later);});
      const result=await f.call(tool);assert.equal(result.code,2,result.output);
      assert.deepEqual(fs.readFileSync(f.file),later);
      assert.doesNotMatch(result.output,/added feature|applied \d|written\./i);
    }finally{await f.cleanup();}
  });

  test(`WF-G370 ${tool}: failed readback after rename retains original and candidate`,async()=>{
    const f=await fixture();
    try{
      await f.grant(f.owner);
      // Only the copied CLI is instrumented. This models another writer after
      // rename, without adding a production failure hook or touching real data.
      const hook=path.join(f.root,'rename-readback.mjs');
      fs.writeFileSync(hook,`import fs from 'node:fs';const rename=fs.renameSync;fs.renameSync=(from,to)=>{rename(from,to);fs.writeFileSync(to,'later writer after rename');};`);
      const result=await f.call(tool,[],{NODE_OPTIONS:'--import='+pathToFileURL(hook).href});
      assert.equal(result.code,1,result.output);
      assert.equal(fs.readFileSync(f.file,'utf8'),'later writer after rename');
      assert.doesNotMatch(result.output,/added feature|applied \d|written\./i);
      const base=path.join(f.root,'.agent','agora','planmap-staging');
      const dirs=fs.readdirSync(base).filter(name=>name.startsWith('agora-planmap-'));
      assert.equal(dirs.length,1);
      const retained=path.join(base,dirs[0]);
      assert.deepEqual(fs.readFileSync(path.join(retained,'before.bin')),Buffer.from(f.raw));
      const candidate=JSON.parse(fs.readFileSync(path.join(retained,'candidate.json'),'utf8'));
      assert.notDeepEqual(candidate,JSON.parse(f.raw),'the complete intended mutation survives the consumed rename payload');
    }finally{await f.cleanup();}
  });
}

// Windows can reject replacement rename while a viewer has the target open.
// A private child hook exercises that real fallback path on every host, without
// forcing a sharing violation on the user's roadmap or changing its holder.
for (const mode of ['commit','lease-lost-on-retry','lease-lost-on-fallback','partial-write']) {
  test(`WF-G370 capture Windows fallback: ${mode}`,async()=>{
    const f=await fixture();
    try {
      const owned=await f.grant(f.owner);let reads=0;
      const loseAt=mode==='lease-lost-on-retry'?3:mode==='lease-lost-on-fallback'?8:0;
      f.app.server.prependListener('request',req=>{
        if(req.url!=='/locks'||++reads!==loseAt)return;
        f.app.store.releaseLock({lockId:owned.id,agentId:f.owner.agentId});
        f.app.store.acquireLock({agentId:f.peer.agentId,paths:[f.file],reason:'private retry handoff'});
      });
      const hook=path.join(f.root,'windows-fallback.mjs'),counter=path.join(f.root,'attempts.txt');
      fs.writeFileSync(hook,`import fs from 'node:fs';
Atomics.wait=()=> 'timed-out';
fs.renameSync=()=>{fs.appendFileSync(${JSON.stringify(counter)},'rename\\n');throw Object.assign(new Error('private busy fixture'),{code:'EBUSY'});};
${mode==='partial-write'?`const open=fs.openSync,write=fs.writeSync;let targetFd=-1,wrote=false;
fs.openSync=(name,flags,...rest)=>{const fd=open(name,flags,...rest);if(name===${JSON.stringify(f.file)}&&typeof flags==='number'&&(flags&fs.constants.O_RDWR))targetFd=fd;return fd;};
fs.writeSync=(fd,buffer,offset,length,position)=>{if(fd!==targetFd)return write(fd,buffer,offset,length,position);if(wrote)throw new Error('private interrupted write');wrote=true;return write(fd,buffer,offset,Math.max(1,length-1),position);};`:''}`);
      const result=await f.call('planmap-add.mjs',[],{NODE_OPTIONS:'--import='+pathToFileURL(hook).href});
      const attempts=fs.readFileSync(counter,'utf8').trim().split('\n').length;
      assert.equal(attempts,mode==='lease-lost-on-retry'?1:6);
      if(mode==='commit') {
        assert.equal(result.code,0,result.output);
        assert.match(result.output,/added feature "Guarded step"/);
        assert.equal(JSON.parse(fs.readFileSync(f.file)).topics[0].features.length,2);
        assert.equal(f.app.store.listLocks()[0].id,owned.id);
        assert.deepEqual(fs.readdirSync(path.join(f.root,'.agent','agora','planmap-staging')),[]);
      } else {
        assert.equal(result.code,mode==='partial-write'?1:2,result.output);
        assert.doesNotMatch(result.output,/added feature|planmap:existing-topic\/guarded/i);
        const base=path.join(f.root,'.agent','agora','planmap-staging');
        const retained=path.join(base,fs.readdirSync(base)[0]);
        assert.deepEqual(fs.readFileSync(path.join(retained,'before.bin')),Buffer.from(f.raw));
        assert.equal(JSON.parse(fs.readFileSync(path.join(retained,'candidate.json'))).topics[0].features.length,2);
        if(mode==='partial-write') {
          assert.notDeepEqual(fs.readFileSync(f.file),Buffer.from(f.raw));
          assert.match(result.output,/Do not retry automatically/);
          assert.equal(f.app.store.listLocks()[0].id,owned.id);
        } else {
          assert.deepEqual(fs.readFileSync(f.file),Buffer.from(f.raw));
          assert.equal(f.app.store.listLocks()[0].agentId,f.peer.agentId);
        }
      }
    } finally { await f.cleanup(); }
  });
}
