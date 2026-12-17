import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { windowsPreflight } from './windowsDevPortPreflight.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const npm = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
const run = promisify(execFile);
const listen = (server, options) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(options, () => {
    server.removeListener('error', reject);
    resolve(server.address().port);
  });
});
const close = server => new Promise((resolve, reject) => {
  if (!server.listening) return resolve();
  server.close(error => error ? reject(error) : resolve());
});

test('Windows npm dev checks both exact-port loopback listeners and changes neither', {
  skip: process.platform !== 'win32',
  timeout: 25000,
}, async () => {
  const token4 = randomUUID();
  const token6 = randomUUID();
  const ipv4 = createServer((_, response) => response.end(token4));
  const ipv6 = createServer((_, response) => response.end(token6));
  const options = { headers: { Connection: 'close' }, signal: AbortSignal.timeout(3000) };
  let port;
  try {
    port = await listen(ipv4, { host: '127.0.0.1', port: 0 });
    await listen(ipv6, { host: '::1', port, ipv6Only: true });

    await assert.rejects(run(process.execPath, [npm, 'run', 'dev', '--', '--host', '127.0.0.1', '--port', String(port)],
      { cwd: root, timeout: 12000, windowsHide: true }), error => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, new RegExp('Aralia dev preflight: TCP ' + port + ' already listening'));
      assert.ok(error.stderr.includes('127.0.0.1 (PID ' + process.pid + ')'));
      assert.ok(error.stderr.includes('::1 (PID ' + process.pid + ')'));
      assert.match(error.stderr, /no listener was changed/);
      return true;
    });

    assert.equal(await (await fetch('http://127.0.0.1:' + port, options)).text(), token4);
    assert.equal(await (await fetch('http://[::1]:' + port, options)).text(), token6);
  } finally {
    await Promise.all([close(ipv4), close(ipv6)]);
  }
  assert.equal(ipv4.listening, false);
  assert.equal(ipv6.listening, false);
  assert.deepEqual(windowsPreflight(port), { port, observedUnoccupied: true });
});
