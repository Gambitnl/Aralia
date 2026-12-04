// WF-G366: make interrupted-work review bounded without discarding its evidence.
// The CLI prints a short dossier and Git counts. Full historical text and scoped
// patches go only to an explicitly requested, ignored, new local artifact.
// This reads current files; it neither restores them nor grants edit permission.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync,spawn} from 'node:child_process';

export const RETRACE_TERMINAL_BYTES=16*1024;
const GIT_BYTES=64*1024,TIMEOUT=5000,RESERVE=1024;
const gitEnv={...process.env,GIT_OPTIONAL_LOCKS:'0'};
const gitPrefix=['-c','core.fsmonitor=false','-c','color.ui=false','--no-pager'];
const list=value=>Array.isArray(value)?value:[];
const unique=value=>[...new Set(value)];
const text=(value,limit=512)=>JSON.stringify(String(value??'').slice(0,limit)).slice(1,-1)+(String(value??'').length>limit?' [abridged]':'');
function relativeFile(root,value){
  if(typeof value!=='string'||!value||value.length>4096||/[\x00-\x1f\x7f*?\[\]{}:]/.test(value))throw new Error('need an exact contained relative file, not a glob');
  const rel=value.replace(/\\/g,'/');
  if(path.posix.isAbsolute(rel)||rel.split('/').some(part=>!part||part==='.'||part==='..')||/^\.git(?:\/|$)/i.test(rel))throw new Error('unsafe or outside-checkout file');
  if(rel.split('/').some(part=>/[. ]$/.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw new Error('unsupported Windows device or trailing-dot/space path alias');
  const target=path.resolve(root,rel);
  if(fs.existsSync(target)&&fs.statSync(target).isDirectory())throw new Error('--path requires a file, not a directory');
  return rel;
}
function recordedScope(rt){
  const held=list(rt.filesHeld);
  return unique([...list(rt.files),...held.flatMap(row=>[...list(row.paths),...list(row.globs)])].filter(value=>typeof value==='string'&&value));
}
function selectScope(root,rt,paths){
  const recorded=recordedScope(rt);
  if(recorded.length>4096)throw new Error('recorded scope exceeds4096 tokens; inspect the canonical task before recovery');
  if(paths.length>128)throw new Error('at most128 exact --path filters are supported');
  const selected=unique(paths.map(value=>relativeFile(root,value)));
  const normalized=recorded.map(token=>{
    const value=token.replace(/\\/g,'/');
    return path.isAbsolute(value)?path.relative(root,path.resolve(value)).replace(/\\/g,'/'):value;
  });
  // Historical tokens can be directories or globs. Prefix their Git meaning
  // explicitly, rather than allowing a recorded token to inject Git options.
  const spec=value=>{
    const normalized=value.replace(/\\/g,'/');
    if(!normalized||normalized.length>4096||/[\x00-\x1f\x7f:]/.test(normalized)||path.posix.isAbsolute(normalized)
      ||normalized.split('/').some(part=>part==='..'||part==='.')||/^\.git(?:\/|$)/i.test(normalized))throw new Error('unsupported recorded path; choose exact --path filters');
    return (!/[\*?]/.test(normalized)?':(literal)':':(glob)')+normalized;
  };
  // Ask Git itself whether a narrower file belongs to a directory/glob scope.
  // Lock-overlap matchers are deliberately conservative and can widen it.
  const unresolved=selected.filter(file=>!normalized.includes(file));
  if(unresolved.length){
    if(recorded.length>256)throw new Error('scope matching exceeds256 tokens; use an exact recorded file');
    let matching;
    try{matching=new Set(gitRead(root,['ls-files','--cached','--others','--exclude-standard','-z','--',...normalized.map(spec)],1024*1024).split('\0'));}
    catch{throw new Error('recorded scope matching unavailable within1MiB/5seconds; use an exact recorded file');}
    for(const file of unresolved)if(!matching.has(file))throw new Error('file is not in the recorded recovery scope: '+file);
  }
  const chosen=selected.length?selected:normalized;
  if(chosen.length>256)throw new Error('default scope exceeds256 tokens; use exact --path filters');
  const specs=chosen.map(spec);
  return {recorded,selected:chosen,specs};
}
function gitRead(root,args,maxBuffer=GIT_BYTES){
  return execFileSync('git',[...gitPrefix,...args],{cwd:root,env:gitEnv,encoding:'utf8',timeout:TIMEOUT,maxBuffer,stdio:['ignore','pipe','pipe']});
}
function safeParents(root,target,{create=false}={}){
  let cursor=root;
  for(const part of path.relative(root,path.dirname(target)).split(path.sep).filter(Boolean)){
    cursor=path.join(cursor,part);
    if(!fs.existsSync(cursor)&&create)fs.mkdirSync(cursor,{mode:0o700});
    if(!fs.existsSync(cursor))break;
    const s=fs.lstatSync(cursor);
    if(!s.isDirectory()||s.isSymbolicLink())throw new Error('artifact parents must be real checkout directories; no junctions/symlinks');
  }
}
function artifactPlan(root,value,recorded,limit,freeBytes){
  const rel=relativeFile(root,value),target=path.resolve(root,rel);
  if(/^\.agent\/agora(?:\/|$)/i.test(rel))throw new Error('Agora runtime storage is not an export destination');
  if(fs.existsSync(target))throw new Error('artifact already exists; choose a new ignored output file');
  if(recorded.some(file=>path.resolve(root,file).toLowerCase()===target.toLowerCase()))throw new Error('artifact cannot replace a recorded recovery file');
  safeParents(root,target);
  try{gitRead(root,['check-ignore','--quiet','--no-index','--',rel]);}catch{throw new Error('artifact must already be gitignored; do not change ignore rules for this export');}
  let tracked=false;
  try{gitRead(root,['ls-files','--error-unmatch','--',':(literal)'+rel]);tracked=true;}
  catch(error){if(error.status!==1)throw new Error('artifact index membership is unavailable');}
  if(tracked)throw new Error('tracked paths, including tracked deletions, are not export destinations');
  // The index alone misses staged deletions. Known Git history also protects
  // intentionally removed source from being recreated as an unrelated report.
  let history;
  try{history=gitRead(root,['log','-1','--format=%H','--',':(literal)'+rel]);}
  catch{throw new Error('artifact history is unavailable; no export file was created');}
  if(history.trim())throw new Error('historically tracked paths are not export destinations');
  let ancestor=path.dirname(target);while(!fs.existsSync(ancestor))ancestor=path.dirname(ancestor);
  if(freeBytes(ancestor)<BigInt(2*limit+16*1024*1024))throw new Error('insufficient checked free disk space for the export budget');
  return {rel,target};
}
function streamGit(root,args,write){
  return new Promise((resolve,reject)=>{
    const child=spawn('git',[...gitPrefix,...args],{cwd:root,env:gitEnv,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let problem,stderr='',stderrBytes=0;
    const stop=error=>{problem||=error;child.kill();};
    const timer=setTimeout(()=>stop(new Error('Git export exceeded5000ms')),TIMEOUT);
    child.stdout.on('data',chunk=>{if(!problem)try{write(chunk);}catch(error){stop(error);}});
    child.stderr.on('data',chunk=>{stderrBytes+=chunk.length;if(stderrBytes>GIT_BYTES)stop(new Error('Git diagnostic output exceeded64KiB'));else stderr+=chunk;});
    child.on('error',error=>{clearTimeout(timer);reject(error);});
    child.on('close',code=>{clearTimeout(timer);if(problem)reject(problem);else if(code!==0)reject(new Error('Git export failed: '+text(stderr||code,300)));else resolve();});
  });
}
function bounded(lines){
  const joined=lines.join('\n');
  if(Buffer.byteLength(joined)<=RETRACE_TERMINAL_BYTES-1)return lines;
  const suffix='\n[terminal summary abridged; narrow --path or request --full-output]';
  const budget=RETRACE_TERMINAL_BYTES-Buffer.byteLength(suffix)-1;
  let prefix=Buffer.from(joined).subarray(0,budget).toString('utf8');
  while(Buffer.byteLength(prefix)>budget)prefix=prefix.slice(0,-1);
  return [prefix+suffix];
}

/** The optional disk observation is injectable for deterministic low-space tests.
 * Artifact writes are bounded and exclusive, not a transaction or a same-user
 * security sandbox. Changing working-tree files during review remains visible
 * to the caller's normal preservation/ownership checks. */
export async function buildRetraceReport({task,repoRoot,paths=[],fullOutput,maxOutputMiB=8,
  freeBytes=folder=>{const s=fs.statfsSync(folder,{bigint:true});return s.bavail*s.bsize;}}){
  if(!task?.retrace||typeof task.retrace!=='object'||Array.isArray(task.retrace))throw new Error('recovery dossier is unavailable or malformed');
  const root=fs.realpathSync(repoRoot),rt=task.retrace,lines=[];
  if(!Number.isInteger(maxOutputMiB)||maxOutputMiB<1||maxOutputMiB>64)throw new Error('export budget must be an integer from1 to64MiB');
  const scope=selectScope(root,rt,paths),a=rt.agent||{};
  lines.push(`retrace ${text(task.id)}  "${text(task.title)}"`,`  reaped: ${text(a.handle||'unknown')}${a.model?' ('+text(a.model)+')':''} at ${text(rt.reapedAt||'unknown')}`);
  if(a.role||a.type||a.spawnedBy)lines.push(`  identity: role=${text(a.role)} type=${text(a.type)} spawnedBy=${text(a.spawnedBy)}`);
  if(task.reapCount)lines.push('  reapCount: '+text(task.reapCount));
  lines.push(`  files: ${scope.recorded.length} recorded token(s); selected ${scope.selected.length}`);
  for(const file of scope.selected.slice(0,20))lines.push('    '+text(file));
  if(scope.selected.length>20)lines.push('    [remaining selected paths omitted from terminal]');
  const held=list(rt.filesHeld).flatMap(h=>[...list(h.paths),...list(h.globs)]);
  lines.push('  filesHeld: '+(held.length?held.slice(0,10).map(p=>text(p,160)).join(', '):'(none live at reap; durable files above may come from expired locks or checkpoints)'));
  if(rt.checkpoint){lines.push('  checkpoint:');for(const k of ['did','next'])if(rt.checkpoint[k])lines.push(`    ${k}: ${text(rt.checkpoint[k],1024)}`);
    if(list(rt.checkpoint.files).length)lines.push('    files: '+rt.checkpoint.files.slice(0,10).map(p=>text(p,160)).join(', '));}
  else lines.push('  checkpoint: (none left)');
  if(list(rt.sayTail).length){lines.push('  sayTail:');for(const m of rt.sayTail.slice(-5))lines.push('    '+text(m.body,512));if(rt.sayTail.length>5)lines.push('    [earlier breadcrumbs omitted from terminal]');}
  lines.push('  Historical involvement is not current authorship or edit permission.');
  const sections=[
    {title:'unstaged git diff',summary:['diff','--no-ext-diff','--no-textconv','--numstat'],full:['diff','--no-ext-diff','--no-textconv'],empty:'no unstaged changes'},
    {title:'staged git diff',summary:['diff','--no-ext-diff','--no-textconv','--cached','--numstat'],full:['diff','--no-ext-diff','--no-textconv','--cached'],empty:'no staged changes'},
    {title:'untracked/new files',summary:['ls-files','--others','--exclude-standard'],full:['ls-files','--others','--exclude-standard'],empty:'no untracked/new files'},
  ];
  let code=0,artifact;
  // Validate output conditions before creating directories or export files.
  const limit=maxOutputMiB*1024*1024;
  const destination=fullOutput?artifactPlan(root,fullOutput,scope.recorded,limit,freeBytes):null;
  for(const section of sections){
    lines.push(`  --- ${section.title} -- ${scope.selected.slice(0,5).map(p=>text(p,200)).join(' ')} ---`);
    if(!scope.specs.length){lines.push('  (no recorded file scope; no Git command run)');continue;}
    try{const output=gitRead(root,[...section.summary,'--',...scope.specs]);lines.push(output.trim()?output.trimEnd():`  (${section.empty})`);}
    catch(error){code=1;lines.push('  (unavailable: '+text(error.message,300)+')');}
  }
  if(destination){
    const header=Buffer.from('AGORA RETRACE '+task.id+'\n'+JSON.stringify({taskId:task.id,title:task.title,retrace:rt,selected:scope.selected},null,2)+'\n');
    if(header.length>limit-RESERVE)throw new Error('dossier exceeds requested artifact budget; increase --max-output-mib');
    safeParents(root,destination.target,{create:true});safeParents(root,destination.target);
    const fd=fs.openSync(destination.target,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);
    try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1)throw new Error('artifact must be a regular single-link file');}
    catch(error){fs.closeSync(fd);throw error;}
    let bytes=0,complete=false;
    const write=(data,reserved=false)=>{
      const buffer=Buffer.isBuffer(data)?data:Buffer.from(data);
      if(bytes+buffer.length>limit-(reserved?0:RESERVE))throw new Error('full output exceeded the checked artifact byte budget');
      let offset=0;while(offset<buffer.length){const n=fs.writeSync(fd,buffer,offset,buffer.length-offset);if(!n)throw new Error('artifact write made no progress');offset+=n;bytes+=n;}
    };
    try{
      write(header);
      for(const section of sections){write('\n--- '+section.title+' ---\n');if(scope.specs.length)await streamGit(root,[...section.full,'--',...scope.specs],write);else write('(no recorded file scope)\n');}
      write('\nCOMPLETE: dossier and selected Git surfaces captured.\n',true);complete=true;
    }catch(error){code=1;try{write('\nINCOMPLETE: '+text(error.message,300)+'\n',true);}catch{}lines.push('  Full output incomplete: '+text(error.message,300));}
    finally{fs.closeSync(fd);}
    artifact={file:destination.rel,bytes,complete,budgetBytes:limit};lines.push(`  Full output: ${destination.rel} (${bytes} bytes; ${complete?'COMPLETE':'INCOMPLETE'})`);
  }else lines.push('  Full patches are not printed. Use --full-output <new ignored file> when needed.');
  lines.push(`  Decide keep / extend / request recovery, then report the exact task ${text(task.id)}. No automatic restoration was performed.`);
  return {code,lines:bounded(lines),artifact,selectedPaths:scope.selected,recordedPaths:scope.recorded};
}
