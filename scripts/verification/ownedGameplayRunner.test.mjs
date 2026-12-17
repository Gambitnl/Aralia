import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

test('same isolated Chrome page survives timeout, then permits exactly one ordinary click', {timeout:30000}, async () => {
  let visits = 0;
  const server = createServer((req,res) => {
    if (req.url !== '/') { res.writeHead(404).end(); return; }
    visits++;
    res.writeHead(200, {'content-type':'text/html'}).end('<button onclick="this.outerHTML=\'<h1>Done</h1>\'">Continue</button>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const child = spawn(process.execPath,['scripts/verification/ownedGameplayRunner.mjs','http://127.0.0.1:'+server.address().port+'/','--headless'],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  const exit=once(child,'exit');
  let stderr='';
  child.stderr.on('data',d=>stderr+=d);
  const responses=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const next=async()=>{const line=await responses.next(); assert.equal(line.done,false,stderr); return JSON.parse(line.value);};
  const send=async value=>{child.stdin.write(JSON.stringify(value)+'\n');return next();};
  try {
    const ready=await next();
    assert.equal(ready.status,'ready');
    const missing=await send({op:'observe',role:'button',name:'Missing',timeoutMs:100});
    assert.equal(missing.status,'timeout');
    assert.deepEqual(missing.receipt,ready.receipt);
    const visible=await send({op:'observe',role:'button',name:'Continue'});
    assert.equal(visible.status,'ok');
    assert.deepEqual(visible.receipt,ready.receipt);
    const wrong=await send({op:'click',role:'button',name:'Continue',ownerId:'another-browser',revision:0});
    assert.equal(wrong.status,'error');
    const click={op:'click',role:'button',name:'Continue',ownerId:ready.receipt.ownerId,revision:0};
    assert.equal((await send(click)).status,'input-sent');
    assert.equal((await send(click)).status,'error');
    const done=await send({op:'checkpoint',role:'heading',name:'Done',stage:'fixture/done'});
    assert.equal(done.receipt.stage,'fixture/done');
    assert.equal(visits,1,'did not replace or reload the owned page');
    child.stdin.write(JSON.stringify({op:'close'})+'\n');
    assert.deepEqual(await exit,[0,null],stderr);
  } finally {
    child.stdin.end();
    if(child.exitCode===null && child.signalCode===null) child.kill();
    await new Promise(resolve=>server.close(resolve));
  }
});
