/** Private World Map QA worker. The inherited IPC channel is its sole owner.
 * The startup receipt identifies the exact child and port; IPC closure stops
 * this process even when Vite is still starting. No PID/port lookup or kill.
 */

const [portValue, token] = process.argv.slice(2);
const port = Number(portValue);
if (!process.connected || !Number.isInteger(port) || port < 1 || port > 65535
  || !/^[0-9a-f-]{36}$/.test(token ?? '')) {
  throw new Error('An inherited owner channel, loopback port and startup token are required.');
}

let server;
let stopping = false;
async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  // This process owns only the disposable Vite instance. A stuck plugin
  // cannot keep its server resident indefinitely after the owner disconnects.
  const limit = setTimeout(() => process.exit(1), 2_500);
  try { await server?.close(); }
  catch (error) { console.error(error); code = 1; }
  finally { clearTimeout(limit); process.exit(code); }
}

process.once('disconnect', () => { void shutdown(0); });
process.on('message', request => {
  if (request?.event === 'stop-owned-vite' && request.token === token) void shutdown(0);
});
try {
  const { createServer } = await import('vite');
  server = await createServer({ mode: 'verification-no-watch', server: { host: '127.0.0.1', port, strictPort: true } });
  await server.listen();
  const bound = server.httpServer?.address();
  if (!bound || typeof bound !== 'object' || bound.address !== '127.0.0.1' || bound.port !== port) {
    throw new Error('Owned Vite did not bind the exact expected loopback endpoint.');
  }
  if (process.connected && !stopping) process.send({ event: 'vite-listening', pid: process.pid, port: bound.port, token });
} catch (error) {
  console.error(error);
  await shutdown(1);
}
