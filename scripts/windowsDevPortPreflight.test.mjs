import assert from 'node:assert/strict';
import test from 'node:test';
import {EventEmitter} from 'node:events';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {windowsPort,listenerRows,excludedRanges,windowsPreflight,isDirectEntry,launch} from './windowsDevPortPreflight.mjs';
const ok=stdout=>({status:0,stdout,stderr:''});
const net=(rows='')=>'\uFEFFProtocol tcp Port Exclusion Ranges\r\n\r\nStart Port End Port\r\n---------- --------\r\n'+rows+'\r\n\r\n* - Administered port exclusions.\r\n';
test('exact defaults, explicit order, hostname and duplicate strictPort from caller',()=>{
 assert.equal(windowsPort([]),3000);assert.equal(windowsPort(['--host','127.0.0.1','--port','4179','--strictPort']),4179);
 assert.equal(windowsPort(['--port=65271','--host=::1','--force','--clearScreen','false']),65271);
 assert.equal(windowsPort(['--host','--port','4179']),4179);
});
test('unknown flags, roots/configs, shorthand and ambiguous values fail before spawn',()=>{
 for(const a of [['--port=0'],['--port=65536'],['--port','-1'],['--port','1','--port=2'],['--mode','verification-no-watch'],['--config','v.ts'],['-p','12'],['my/root'],['--host','file:///abc'],['--','--port','4321'],['--port=4179=2'],['--logLevel=invalid']])assert.throws(()=>windowsPort(a));
});
test('CIM empty/BOM, both-family identities and fail-closed data/errors',()=>{
 assert.deepEqual(listenerRows(ok('\uFEFF[]\r\n'),65271),[]);
 for(const LocalAddress of ['0.0.0.0','::','127.0.0.1','::1'])assert.equal(listenerRows(ok(JSON.stringify([{LocalAddress,LocalPort:65271,OwningProcess:42}])),65271)[0].LocalAddress,LocalAddress);
 for(const x of [ok('null'),ok(''),ok('{}'),ok('[null]'),{...ok('[]'),error:new Error('timeout')},{...ok('[]'),status:1},{...ok('[]'),stderr:'access denied'}])assert.throws(()=>listenerRows(x,65271));
});
test('netsh locale/structure/bounds and both end-points',()=>{
 assert.deepEqual(excludedRanges(ok(net('1 1\r\n 50000   50059 *'))),[[1,1],[50000,50059]]);
 assert.deepEqual(excludedRanges(ok(net())),[]);
 for(const x of [net('bad'),net('65536 65536'),net('12 10'),net('0 11'),net().replace('Start Port','Startpoort'),net().replace('--------','bad'),net().replace('Administered','wrong')]) assert.throws(()=>excludedRanges(ok(x)));
});
test('occupied before netsh, IPv6 alone and unknown command refuse; free checks three reads',()=>{
 const checked=[];const rows=JSON.stringify([{LocalAddress:'::',LocalPort:65271,OwningProcess:42}]);
 assert.throws(()=>windowsPreflight(65271,(...a)=>{checked.push(a);return ok(rows)},'C:/Windows'),/already listening/);
 assert.equal(checked.length,1);assert.match(checked[0][1].at(-1),/LocalPort = 65271 AND State = 2/);assert.equal(checked[0][2].timeout,4000);
 let i=0;assert.throws(()=>windowsPreflight(65271,()=>ok(['[]',net(),net('65265 65271 *')][i++]),'C:/Windows'),/ipv6 excluded/);
 i=0;assert.throws(()=>windowsPreflight(65271,()=>ok(['[]',net(),'not found'][i++]),'C:/Windows'),/Unrecognized/);
 i=0;assert.deepEqual(windowsPreflight(65271,()=>ok(['[]',net(),net()][i++]),'C:/Windows'),{port:65271,observedUnoccupied:true});
});
test('non-Windows invokes installed Vite exactly unchanged with no preflight, Windows preflights first and preserves host/args/exit',()=>{
 const proc=Object.assign(new EventEmitter(),{execPath:'fake-node',cwd:()=>fileURLToPath(new URL('../',import.meta.url))});
 const child=new EventEmitter(), calls=[];
 function spawnChild(...a){calls.push(a);return child;}
 const args=['--mode','verification-no-watch','--config','something'];
 launch(args,{platform:'linux',check:()=>assert.fail('preflight'),spawnChild,proc});
 assert.deepEqual(calls[0],['fake-node',['node_modules/vite/bin/vite.js','--strictPort',...args],{stdio:'inherit',shell:false}]);child.emit('exit',7,null);assert.equal(proc.exitCode,7);
 const wa=['--host','0.0.0.0','--port','4179'];
 launch(wa,{platform:'win32',check:p=>calls.push(p),spawnChild,proc}); assert.equal(calls[1],4179);assert.deepEqual(calls[2][1].slice(2),wa);
 proc.emit('SIGINT');child.emit('exit',null,'SIGINT');assert.equal(proc.exitCode,130);assert.equal(proc.listenerCount('SIGINT'),0);
 assert.throws(()=>launch(wa,{platform:'win32',check:()=>{throw Error('occupied')},spawnChild,proc}),/occupied/);assert.equal(calls.length,3);
});

test('guard rejects another working directory before a Windows OS probe',()=>{
 const proc=Object.assign(new EventEmitter(),{execPath:'fake-node',cwd:()=>fileURLToPath(new URL('./',import.meta.url))});
 assert.throws(()=>launch([],{platform:'win32',proc,check:()=>assert.fail('preflight'),spawnChild:()=>assert.fail('spawn')}),/checkout root/);
});

test('direct execution compares physical Windows file identity; imports cannot launch',()=>{
 const moduleURL=new URL('./windowsDevPortPreflight.mjs',import.meta.url).href;
 const physical=fileURLToPath(moduleURL), alias=resolve('alias/scripts/windowsDevPortPreflight.mjs');
 const canonicalPath=p=>p===alias?physical:p;
 const opts={platform:'win32',canonicalPath};
 assert.equal(isDirectEntry(alias,moduleURL,opts),true);
 assert.equal(isDirectEntry(resolve('unrelated-entry.mjs'),moduleURL,opts),false);
 assert.equal(isDirectEntry(undefined,moduleURL,opts),false);
 assert.equal(isDirectEntry(alias,moduleURL,{...opts,canonicalPath:()=>{throw Error('missing')}}),false);
 assert.equal(isDirectEntry(alias,moduleURL,{...opts,platform:'linux'}),false);
});
test('equivalent checkout junction works; unresolved identity fails before probe',()=>{
 const actual=fileURLToPath(new URL('../',import.meta.url));
 const alias=resolve('equivalent-checkout-link');
 const canonicalPath=p=>p===alias?actual:p;
 const proc=Object.assign(new EventEmitter(),{execPath:'fake-node',cwd:()=>alias});
 const child=new EventEmitter();
 let probes=0,spawns=0;
 const options={platform:'win32',proc,canonicalPath,check:p=>{assert.equal(p,4179);probes++;},spawnChild:()=>{spawns++;return child;}};
 assert.equal(launch(['--port=4179'],options),child);
 child.emit('exit',0,null);
 assert.throws(()=>launch([],{...options,canonicalPath:()=>{throw Error('missing')}}),/checkout root/);
 assert.equal(probes,1);assert.equal(spawns,1);
});
