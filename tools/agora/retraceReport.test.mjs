// WF-G366: resource limits and containment apply to disposable fixtures only.
// Failed exports may leave a labeled partial artifact, never edited source.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {buildRetraceReport,RETRACE_TERMINAL_BYTES} from './retraceReport.mjs';

function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agora-retrace-report-'));
  t.after(()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));fs.rmSync(root,{recursive:true,force:true});});
  const git=(...args)=>execFileSync('git',['-c','core.fsmonitor=false',...args],{cwd:root,stdio:'ignore'});
  git('init','-q');git('config','user.name','Fixture');git('config','user.email','fixture@example.invalid');git('config','core.autocrlf','false');
  fs.writeFileSync(path.join(root,'.gitignore'),'.agent/\n');fs.mkdirSync(path.join(root,'src'));
  fs.writeFileSync(path.join(root,'src/a.txt'),'before\n');fs.writeFileSync(path.join(root,'src/b.txt'),'sibling\n');
  git('add','.');git('commit','-qm','fixture');
  const task={id:'agora-report',title:'Recovery fixture',reapCount:2,retrace:{agent:{handle:'old-worker'},files:['src/'],filesHeld:[],checkpoint:{did:'preserve this intent',files:['src/a.txt']}}};
  return {root,git,task,report:extra=>buildRetraceReport({repoRoot:root,task,...extra})};
}

test('WF-G366: unsafe, unrecorded, wildcard and directory filters refuse without artifacts',async t=>{
  const f=fixture(t);
  for(const file of ['../outside','/absolute','C:/outside','src/*.txt','src/','src','unknown.txt','.git/index'])
    await assert.rejects(()=>f.report({paths:[file]}));
  assert.equal(fs.existsSync(path.join(f.root,'.agent')),false);
  f.task.retrace.files=['src/**/*.txt'];
  const positive=await f.report({paths:['src/a.txt']});assert.equal(positive.code,0);assert.deepEqual(positive.selectedPaths,['src/a.txt']);
});

test('WF-G366: ignored new artifacts require checked space and cannot overwrite files or follow junctions',async t=>{
  const f=fixture(t),source=fs.readFileSync(path.join(f.root,'src/a.txt'));
  for(const fullOutput of ['tracked-export.txt','../outside.txt','.agent/agora/runtime.txt','src/a.txt','.agent/NUL.txt','.agent/aliased.txt.','.agent/dir /out.txt'])
    await assert.rejects(()=>f.report({paths:['src/a.txt'],fullOutput}));
  await assert.rejects(()=>f.report({paths:['src/a.txt'],fullOutput:'.agent/low.txt',freeBytes:()=>0n}),/free disk space/);
  assert.equal(fs.existsSync(path.join(f.root,'.agent')),false);
  fs.mkdirSync(path.join(f.root,'.agent'));fs.mkdirSync(path.join(f.root,'outside-folder'));
  fs.symlinkSync(path.join(f.root,'outside-folder'),path.join(f.root,'.agent/link'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(()=>f.report({paths:['src/a.txt'],fullOutput:'.agent/link/report.txt'}),/junctions\/symlinks/);
  assert.equal(fs.existsSync(path.join(f.root,'outside-folder/report.txt')),false);
  assert.deepEqual(fs.readFileSync(path.join(f.root,'src/a.txt')),source);
});

test('WF-G366: export overflow is bounded, nonzero and explicitly incomplete; sources and index stay unchanged',async t=>{
  const f=fixture(t),content='large selected recovery line\n'.repeat(60000);
  fs.writeFileSync(path.join(f.root,'src/a.txt'),content);
  const index=fs.readFileSync(path.join(f.root,'.git/index'));
  const report=await f.report({paths:['src/a.txt'],fullOutput:'.agent/partial.txt',maxOutputMiB:1});
  assert.equal(report.code,1);assert.equal(report.artifact.complete,false);assert.ok(report.artifact.bytes<=1024*1024);
  const output=fs.readFileSync(path.join(f.root,'.agent/partial.txt'),'utf8');assert.match(output,/^INCOMPLETE:/m);assert.doesNotMatch(output,/^COMPLETE:/m);
  assert.ok(Buffer.byteLength(report.lines.join('\n'))<=RETRACE_TERMINAL_BYTES);
  assert.equal(fs.readFileSync(path.join(f.root,'src/a.txt'),'utf8'),content);assert.deepEqual(fs.readFileSync(path.join(f.root,'.git/index')),index);
});

test('WF-G366: metadata and Unicode summaries remain bounded; over-budget dossier creates no output',async t=>{
  const f=fixture(t);f.task.retrace.sayTail=Array.from({length:50},()=>({body:'\u{1f642}'.repeat(40000)}));
  const summary=await f.report();assert.equal(summary.code,0);assert.ok(Buffer.byteLength(summary.lines.join('\n'))<=RETRACE_TERMINAL_BYTES);
  await assert.rejects(()=>f.report({fullOutput:'.agent/too-large.txt',maxOutputMiB:1}),/dossier exceeds/);
  assert.equal(fs.existsSync(path.join(f.root,'.agent/too-large.txt')),false);
  for(const maxOutputMiB of [0,65,1.5,NaN])await assert.rejects(()=>f.report({maxOutputMiB}),/budget/);
  f.task.retrace.sayTail=[];f.task.retrace.files=Array.from({length:20},(_,i)=>'recorded-'+i+'-'+'\u4e2d'.repeat(500)+'.txt');
  const clipped=await f.report();assert.ok(Buffer.byteLength(clipped.lines.join('\n'))<=RETRACE_TERMINAL_BYTES);
  assert.match(clipped.lines.join('\n'),/summary abridged/);
});

test('WF-G366: Git failure is unavailable, never a clean recovery',async t=>{
  const f=fixture(t);fs.mkdirSync(path.join(f.root,'not-a-repository'));
  const report=await buildRetraceReport({repoRoot:path.join(f.root,'not-a-repository'),task:{...f.task,retrace:{files:['absent.txt']}}});
  // A nested directory belongs to the parent repository. A separate temp root
  // is used below so Git genuinely has no repository to resolve.
  assert.equal(report.code,0);
  const outside=fs.mkdtempSync(path.join(os.tmpdir(),'agora-retrace-no-git-'));
  try{const failed=await buildRetraceReport({repoRoot:outside,task:{...f.task,retrace:{files:['absent.txt']}}});assert.equal(failed.code,1);assert.match(failed.lines.join('\n'),/unavailable/);}
  finally{assert.equal(path.dirname(outside),path.resolve(os.tmpdir()));fs.rmSync(outside,{recursive:true,force:true});}
});

test('WF-G366: exact filtering cannot widen the recorded Git glob',async t=>{
  const f=fixture(t);fs.writeFileSync(path.join(f.root,'src/ba.txt'),'must not be exported\n');
  f.task.retrace.files=['src/**/a.txt'];
  await assert.rejects(()=>f.report({paths:['src/ba.txt'],fullOutput:'.agent/widened.txt'}),/recorded recovery scope/);
  assert.equal(fs.existsSync(path.join(f.root,'.agent/widened.txt')),false);
  const selected=await f.report({paths:['src/a.txt']});assert.equal(selected.code,0);
});

test('WF-G366: contained absolute historical tokens still support exact relative review',async t=>{
  const f=fixture(t);f.task.retrace.files=[path.join(f.root,'src/a.txt')];
  const report=await f.report({paths:['src/a.txt']});assert.equal(report.code,0);assert.deepEqual(report.selectedPaths,['src/a.txt']);
  assert.deepEqual(report.recordedPaths,f.task.retrace.files,'the original historical token is not rewritten');
});

test('WF-G366: an ignored tracked deletion is not an export destination',async t=>{
  const f=fixture(t);fs.mkdirSync(path.join(f.root,'.agent'));fs.writeFileSync(path.join(f.root,'.agent/retained.txt'),'historical tracked intent\n');
  f.git('add','-f','.agent/retained.txt');f.git('commit','-qm','retained fixture');fs.unlinkSync(path.join(f.root,'.agent/retained.txt'));
  const index=fs.readFileSync(path.join(f.root,'.git/index'));
  await assert.rejects(()=>f.report({paths:['src/a.txt'],fullOutput:'.agent/retained.txt'}),/tracked/);
  await assert.rejects(()=>f.report({paths:['src/a.txt'],fullOutput:'.agent/retained.txt.'}),/alias/);
  assert.equal(fs.existsSync(path.join(f.root,'.agent/retained.txt')),false);assert.deepEqual(fs.readFileSync(path.join(f.root,'.git/index')),index);
});

test('WF-G366: staged and historical deletions are never recreated as proof files',async t=>{
  const f=fixture(t);fs.mkdirSync(path.join(f.root,'.agent'));fs.writeFileSync(path.join(f.root,'.agent/staged.txt'),'retained source intent\n');
  f.git('add','-f','.agent/staged.txt');f.git('commit','-qm','retained staged fixture');f.git('rm','.agent/staged.txt');
  const index=fs.readFileSync(path.join(f.root,'.git/index'));
  await assert.rejects(()=>f.report({paths:['src/a.txt'],fullOutput:'.agent/staged.txt'}),/tracked|histor/);
  assert.equal(fs.existsSync(path.join(f.root,'.agent/staged.txt')),false);assert.deepEqual(fs.readFileSync(path.join(f.root,'.git/index')),index);
  f.git('commit','-qm','record deletion');
  await assert.rejects(()=>f.report({paths:['src/a.txt'],fullOutput:'.agent/staged.txt'}),/tracked|histor/);
  f.task.retrace.files.push('.agent/not-created.txt');
  await assert.rejects(()=>f.report({paths:['src/a.txt'],fullOutput:'.agent/not-created.txt'}),/recorded|reviewed/);
  assert.equal(fs.existsSync(path.join(f.root,'.agent/not-created.txt')),false);
});
