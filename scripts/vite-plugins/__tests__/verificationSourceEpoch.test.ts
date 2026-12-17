// @vitest-environment node
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, resolveConfig } from 'vite';
import { expect, it } from 'vitest';
import { verificationSourceEpoch, VERIFICATION_SOURCE_EPOCH_PATH } from '../verificationSourceEpoch';
import { VERIFICATION_NO_WATCH_MODE } from '../verificationServerMode';

it('wires the probe only into verification-no-watch serving', async () => {
  const find = (config: Awaited<ReturnType<typeof resolveConfig>>) =>
    config.plugins.some(plugin => plugin.name === 'aralia-verification-source-epoch');
  expect(find(await resolveConfig({ mode: VERIFICATION_NO_WATCH_MODE }, 'serve'))).toBe(true);
  expect(find(await resolveConfig({ mode: 'development' }, 'serve'))).toBe(false);
  expect(find(await resolveConfig({ mode: VERIFICATION_NO_WATCH_MODE }, 'build'))).toBe(false);
});

it('flags the warmed producer edit before a late consumer and serves the new export after restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aralia-source-epoch-'));
  let server: Awaited<ReturnType<typeof createServer>> | undefined;
  const start = async () => {
    server = await createServer({
      configFile: false, root, base: '/Aralia/', mode: VERIFICATION_NO_WATCH_MODE,
      plugins: [verificationSourceEpoch()], optimizeDeps: { noDiscovery: true, include: [] },
      server: { host: '127.0.0.1', port: 0, watch: null, hmr: false },
    });
    await server.listen();
    expect(server.config.server.watch).toBeNull();
    return server.resolvedUrls!.local[0]!;
  };
  const get = (url: string, route: string) => fetch(new URL(route, url), { headers: { Connection: 'close' } });
  const probe = (url: string) => get(url, VERIFICATION_SOURCE_EPOCH_PATH);
  const producer = 'src/producer.js';
  const consumer = 'src/late-consumer.js';

  try {
    await mkdir(join(root, 'src'));
    await writeFile(join(root, producer), 'export const original = 1;');
    await writeFile(join(root, consumer), 'import { latest } from "./producer.js"; export const action = () => latest();');
    let url = await start();
    expect(await (await probe(url)).json()).toMatchObject({ status: 'no-observations', observed: 0 });
    expect(await (await get(url, producer)).text()).not.toContain('export const latest');
    const before = await (await probe(url)).json();
    expect(before).toMatchObject({ status: 'no-change-observed', observed: 1 });
    await writeFile(join(root, producer), 'export const original = 1; export const latest = () => 42;');
    const drift = await probe(url);
    expect(drift.status).toBe(409);
    expect(drift.headers.get('Cache-Control')).toBe('no-store');
    expect(await drift.json()).toMatchObject({ epoch: before.epoch, status: 'changed', changed: [producer] });
    expect(await (await get(url, consumer)).text()).toContain('import { latest }');
    expect(await (await get(url, producer)).text()).not.toContain('export const latest');

    await server!.close();
    server = undefined;
    url = await start();
    const servedProducer = await (await get(url, producer)).text();
    const servedConsumer = await (await get(url, consumer)).text();
    expect(servedProducer).toContain('export const latest');
    expect(servedConsumer).toContain('import { latest }');
    const asModule = (source: string) => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
    const servedModule = asModule(servedConsumer.replace('/Aralia/' + producer, asModule(servedProducer)));
    const evaluate = 'const m = await import(' + JSON.stringify(servedModule) + '); console.log(m.action());';
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', evaluate]);
    expect(stdout.trim()).toBe('42');
    const fresh = await (await probe(url)).json();
    expect(fresh).toMatchObject({ status: 'no-change-observed', observed: 2 });
    expect(fresh.epoch).not.toBe(before.epoch);
  } finally {
    await server?.close();
    await rm(root, { recursive: true, force: true });
  }
});
