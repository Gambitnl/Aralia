/** Opt-in ordinary Aralia dev launcher. On Windows, fail closed before Vite
 * on any exact-port listener or exclusion. Read-only preflight is not a reservation.
 * From the checkout root: node scripts/windowsDevPortPreflight.mjs --host 127.0.0.1 --port 3000
 * Explicit Windows only: add --agora-environment=<owner.json> and set your
 * registered AGORA_AGENT_ID/loopback AGORA_URL. JSON: purpose, harness, sourceCut.
 */
import {spawn,spawnSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {isIP} from 'node:net';
import {resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {ownedEnvironmentOption,trackOwnedDevEnvironment} from './ownedDevEnvironment.mjs';

const boundedPort = p => Number.isInteger(p) && p>=1 && p<=65535;
const requireArg = (msg) => { throw new Error(msg); };
export function windowsPort(args) {
  let port = 3000;
  const seen = new Set();
  for(let i=0;i<args.length;i++){
    const [flag,...rest] = args[i].split('=');
    const inline = rest.length ? rest.join('=') : undefined;
    if(!['--port','--host','--strictPort','--force','--clearScreen','--logLevel'].includes(flag) || seen.has(flag)) requireArg('Unsupported or duplicate Windows npm dev option: '+args[i]);
    seen.add(flag);
    const optional = flag==='--host' || flag==='--clearScreen';
    if(flag==='--force'||flag==='--strictPort'){
      if(inline!==undefined) requireArg(flag+' takes no value in guarded dev');
      continue;
    }
    const value = inline ?? (args[i+1] && !args[i+1].startsWith('-') ? args[++i] : undefined);
    if(value===undefined && optional) continue;
    if(!value) requireArg('Missing value for '+flag);
    if(flag==='--port'){
      if(!/^\d{1,5}$/.test(value) || !boundedPort(Number(value))) requireArg('Expected an explicit TCP port from 1 to 65535');
      port=Number(value);
    } else if(flag==='--host' && !isIP(value) && !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(value)) requireArg('Invalid host');
    else if(flag==='--clearScreen'&&!['true','false'].includes(value)) requireArg('Invalid clearScreen');
    else if(flag==='--logLevel'&&!['info','warn','error','silent'].includes(value)) requireArg('Invalid logLevel');
  }
  return port;
}

function stdout(result) {
  if(result?.error || result?.status!==0 || result?.signal || typeof result?.stdout!=='string' || (result.stderr??'').trim()) throw Error('Windows command unavailable or incomplete');
  return result.stdout.replace(/^\uFEFF/,'').trim();
}
export function listenerRows(result,port){
  const rows=JSON.parse(stdout(result));
  if(!Array.isArray(rows) || rows.some(r=>!r || r.LocalPort!==port || !Number.isInteger(r.OwningProcess)||r.OwningProcess<0||isIP(r.LocalAddress??'')===0)) throw Error('Unrecognized exact-port listener records');
  return rows;
}
export function excludedRanges(result){
  const lines=stdout(result).split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  if(lines[0]!=='Protocol tcp Port Exclusion Ranges'||!/^Start Port\s+End Port$/.test(lines[1]??'')||! /^-{3,}\s+-{3,}$/.test(lines[2]??'')||!/^\*\s*-\s*Administered port exclusions\.$/.test(lines.at(-1)??'') ) throw Error('Unrecognized Windows excluded-range format or language');
  return lines.slice(3,-1).map(l=>{
    const row=/^(\d{1,5})\s+(\d{1,5})(?:\s*\*)?$/.exec(l), lo=Number(row?.[1]), hi=Number(row?.[2]);
    if(!boundedPort(lo)||!boundedPort(hi)||lo>hi) throw Error('Invalid Windows excluded range');
    return [lo,hi];
  });
}
export function windowsPreflight(port,run=spawnSync,root=process.env.SystemRoot){
  if(!boundedPort(port) || !root) throw Error('Windows exact-port evidence unavailable');
  const options={encoding:'utf8',timeout:4000,maxBuffer:64*1024,windowsHide:true};
  const command="\$ErrorActionPreference='Stop'; \$ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new(\$false); \$rows=@(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Filter 'LocalPort = "+port+" AND State = 2' | Select-Object LocalAddress,LocalPort,OwningProcess); ConvertTo-Json -Compress -InputObject \$rows".replaceAll('\\$','$');
  const rows=listenerRows(run(join(root,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',command],options),port);
  if(rows.length) throw Error('TCP '+port+' already listening: '+rows.map(r=>r.LocalAddress+' (PID '+r.OwningProcess+')').join(', ')+'; no listener was changed');
  for(const family of ['ipv4','ipv6']){
    const ranges=excludedRanges(run(join(root,'System32','netsh.exe'),['interface',family,'show','excludedportrange','protocol=tcp'],options));
    if(ranges.some(([lo,hi])=>lo<=port&&port<=hi)) throw Error('TCP '+port+' lies in a Windows '+family+' excluded range');
  }
  return {port,observedUnoccupied:true}; // no process reservation or guarantee against an external race
}
function sameWindowsPhysicalPath(left,right,canonicalPath){
  try { return canonicalPath(left)===canonicalPath(right); }
  catch { return false; }
}

export function isDirectEntry(argvEntry,moduleURL,{platform=process.platform,canonicalPath=realpathSync.native}={}){
  if(!argvEntry) return false;
  const entry=resolve(argvEntry);
  // Node's module URL may resolve a junction even when argv keeps its alias.
  return platform==='win32'
    ? sameWindowsPhysicalPath(entry,fileURLToPath(moduleURL),canonicalPath)
    : pathToFileURL(entry).href===moduleURL;
}

export function launch(args,{platform=process.platform,check=windowsPreflight,spawnChild=spawn,proc=process,canonicalPath=realpathSync.native}={}){
  const selection=ownedEnvironmentOption(args,platform,proc.env);
  let port;
  if(platform==='win32'){
    const expectedRoot=fileURLToPath(new URL('../',import.meta.url));
    if(!sameWindowsPhysicalPath(proc.cwd(),expectedRoot,canonicalPath)) throw Error('Run the opt-in ordinary dev launcher from its checkout root');
    port=windowsPort(selection.args);
    check(port);
  }
  const child=spawnChild(proc.execPath,['node_modules/vite/bin/vite.js','--strictPort',...selection.args,
    ...(selection.config?['--base','/Aralia/']:[])],{stdio:'inherit',shell:false});
  if(selection.config)trackOwnedDevEnvironment(child,{root:proc.cwd(),port,config:selection.config,env:proc.env});
  // Shared terminal delivers interactive Ctrl+C to both; keep npm wrapper alive
  // until its directly owned Vite child exits. Do not locate or signal by port.
  const waiting=()=>{};
  proc.on('SIGINT',waiting);
  const cleanup=()=>proc.removeListener('SIGINT',waiting);
  child.once('error',e=>{cleanup(); console.error(e.message);proc.exitCode=1;});
  child.once('exit',(code,signal)=>{cleanup();if(code!=null)proc.exitCode=code;else if(signal==='SIGINT')proc.exitCode=130;else if(signal==='SIGTERM')proc.exitCode=143;else proc.exitCode=1;});
  return child;
}
if(isDirectEntry(process.argv[1],import.meta.url)){
  try{launch(process.argv.slice(2));}catch(e){console.error('Aralia dev preflight: '+e.message);process.exitCode=1;}
}

