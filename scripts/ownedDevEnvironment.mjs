/** Optional registry producer for a newly spawned direct Windows Vite child.
 * It observes only that child and exact loopback port, never adopts a listener.
 * No browser use, source freshness, or stopped/restart permission is inferred. */
import fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const exec=promisify(execFile);
const HARNESSES=['Codex Desktop','Codex CLI','Claude','Gemini','other','unknown'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const text=(value,n)=>typeof value==='string' && value.trim() && value.length<=n && !/[\r\n]/.test(value);

export function ownedEnvironmentOption(args,platform,env) {
  const options=args.filter(a=>/^--agora-environment(?:=|$)/.test(a));
  if(!options.length)return {args};
  if(platform!=='win32'||options.length!==1||!options[0].startsWith('--agora-environment='))
    throw Error('Owned Agora declaration needs Windows and exactly one --agora-environment=<metadata.json>');
  if(!/^[A-Za-z0-9._-]{1,80}$/.test(env?.AGORA_AGENT_ID??''))
    throw Error('Set your own registered AGORA_AGENT_ID for the exact local daemon');
  const daemon=new URL(env.AGORA_URL||'http://localhost:4319');
  if(daemon.protocol!=='http:'||!['localhost','127.0.0.1','[::1]'].includes(daemon.hostname)
    ||daemon.username||daemon.password||daemon.pathname!=='/'||daemon.search||daemon.hash)
    throw Error('Owned Agora declaration is restricted to this machine’s loopback daemon');
  const viteArgs=args.filter(a=>a!==options[0]);
  const host=viteArgs.findIndex(a=>a==='--host'||a.startsWith('--host='));
  if(host<0||!(viteArgs[host]==='--host=127.0.0.1'||viteArgs[host]==='--host'&&viteArgs[host+1]==='127.0.0.1'))
    throw Error('Owned Agora declaration requires explicit --host 127.0.0.1');
  const file=options[0].slice('--agora-environment='.length);
  if(!file||!fs.statSync(file).isFile()||fs.statSync(file).size>4096)throw Error('Use a small owner metadata JSON file');
  const meta=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  if(!meta||typeof meta!=='object'||Array.isArray(meta)||Object.keys(meta).some(k=>!['purpose','harness','sourceCut'].includes(k))
    ||!text(meta.purpose,160)||!HARNESSES.includes(meta.harness)||!text(meta.sourceCut??'unknown',128))
    throw Error('Owner metadata allows only a short purpose, actual harness, and sourceCut or unknown');
  return {args:viteArgs, config:{...meta,sourceCut:meta.sourceCut??'unknown',daemon:daemon.origin}};
}

async function observeOwnVite(port,pid) {
  if(!process.env.SystemRoot||!Number.isSafeInteger(port)||port<1||port>65535||!Number.isSafeInteger(pid)||pid<1)return null;
  const command=[
    "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)",
    "$rows=@(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter 'LocalPort = "+port+" AND State = 2')",
    "if($rows.Length -ne 1 -or $rows[0].LocalAddress -ne '127.0.0.1' -or $rows[0].OwningProcess -ne "+pid+") { 'null'; exit }",
    "$p=Get-Process -Id "+pid+"; $st=$p.StartTime.ToUniversalTime()",
    "if(!$rows[0].CreationTime -or $st -ge ([datetime]$rows[0].CreationTime).ToUniversalTime().AddSeconds(1)) { 'null'; exit }",
    "ConvertTo-Json -Compress -InputObject $st.ToString('o')",
  ].join('\n');
  try{
    const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout,stderr}=await exec(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',command],
      {encoding:'utf8',timeout:4500,maxBuffer:16384,windowsHide:true});
    const result=JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
    return !stderr.trim()&&typeof result==='string'&&Number.isFinite(Date.parse(result))?result:null;
  }catch{return null;}
}

async function submitOwnedEnvironment({root,daemon,action,body,env}) {
  const scratch=await fsp.mkdtemp(path.join(os.tmpdir(),'aralia-own-env-'));
  const file=path.join(scratch,'declaration.json');
  try{
    await fsp.writeFile(file,JSON.stringify(body),{flag:'wx'});
    const entry=await fsp.realpath(path.join(root,'tools','agora','client.mjs'));
    const {stdout}=await exec(process.execPath,[entry,
      'environment',action,'--file',file,'--url',daemon],{cwd:root,env,timeout:10_000,maxBuffer:128*1024,windowsHide:true});
    const result=JSON.parse(stdout);
    if(!result.ok||typeof result.environment?.id!=='string')throw Error('No confirmed registry receipt');
    return result.environment.id;
  }finally{await fsp.rm(file,{force:true});await fsp.rmdir(scratch);}
}

/** Lifecycle is deliberately optional and never controls, stops or restarts
 * the server. An uncertain mutation is not retried as a new declaration. */
export function trackOwnedDevEnvironment(child,{root,port,config,env},{
  observe=observeOwnVite,submit=submitOwnedEnvironment,report=msg=>console.warn(msg),
  repeatMs=10*60*1000,retryMs=350,readinessMs=12_000,
}={}) {
  let stopped=false, id, timer, startIdentity, active;
  const notify=msg=>{try{report(msg);}catch{}};
  const owned=()=>!stopped&&child.exitCode==null&&child.signalCode==null&&Number.isSafeInteger(child.pid)&&child.pid>0;
  const mutate=(action,body)=>submit({root,daemon:config.daemon,action,body,env});
  const evidence=()=>mutate('observe',{id,kind:'process',result:'matching',evidence:'Direct Vite child PID/start matched the sole exact loopback listener. No browser or source adoption asserted.'});
  const renew=async()=>{
    if(!owned()||await observe(port,child.pid)!==startIdentity||!owned())return;
    await mutate('update-server',{id});
    if(owned())await evidence();
  };
  const begin=async()=>{
    const deadline=Date.now()+readinessMs;
    while(owned()&&Date.now()<deadline){
      startIdentity=await observe(port,child.pid);
      if(startIdentity||!owned())break;
      await wait(retryMs);
    }
    if(!owned())return;
    if(!startIdentity){notify('Agora: exact owned listener was not confirmed; no declaration made.');return;}
    id=await mutate('register',{
      machine:os.hostname(),repo:root,url:'http://127.0.0.1:'+port+'/Aralia/',ownership:'owner',
      pid:child.pid,processStartedAt:startIdentity,mode:'HMR',purpose:config.purpose,
      harness:config.harness,sourceCut:config.sourceCut,
    });
    if(!owned())return;
    await evidence();
    if(!owned())return;
    timer=setInterval(()=>{
      if(active)return;
      active=renew().catch(()=>notify('Agora: current owned server evidence could not be renewed.')).finally(()=>{active=undefined;});
    },repeatMs);
    timer.unref();
  };
  const stop=()=>{
    if(stopped)return;
    stopped=true;
    clearInterval(timer);
    // If exit raced registration, wait for that exact result; release its row
    // only if a concrete ID returned. Never guess/find a row or retry register.
    void Promise.resolve(active).then(async()=>{if(id)await mutate('release-server',{id});})
      .catch(()=>notify('Agora: release not confirmed; ownership will age out independently.'));
  };
  child.once('exit',stop);child.once('error',stop);
  active=begin().catch(()=>notify('Agora: owned environment declaration was not fully confirmed.')).finally(()=>{active=undefined;});
}
