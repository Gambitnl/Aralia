import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import type { Plugin } from 'vite';

export const VERIFICATION_SOURCE_EPOCH_PATH = '__verification/source-epoch';
const digest = (source: string) => createHash('sha256').update(source.replace(/^\uFEFF/, '')).digest('hex');

/** Explicit no-watch preview check; does not establish dependency-graph coherence. */
export function verificationSourceEpoch(): Plugin {
  const epoch = randomUUID();
  const inputs = new Map<string, { path: string; digest: string }>();
  let root = '';

  return {
    name: 'aralia-verification-source-epoch',
    enforce: 'pre',
    configureServer(server) {
      root = server.config.root;
      const endpoint = server.config.base + VERIFICATION_SOURCE_EPOCH_PATH;
      server.middlewares.use((request, response, next) => {
        if (request.method !== 'GET' || request.url?.split('?')[0] !== endpoint) return next();
        void (async () => {
          const observed = [...inputs];
          const changed: string[] = [];
          // Explicit probe only: no startup scan, polling or filesystem watching.
          for (let i = 0; i < observed.length; i += 32) {
            await Promise.all(observed.slice(i, i + 32).map(async ([file, input]) => {
              try {
                if (digest(await readFile(file, 'utf8')) !== input.digest) changed.push(input.path);
              } catch {
                changed.push(input.path);
              }
            }));
          }
          response.statusCode = changed.length ? 409 : 200;
          response.setHeader('Cache-Control', 'no-store');
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({
            epoch, scope: 'observed-local-js-ts-inputs',
            status: changed.length ? 'changed' : observed.length ? 'no-change-observed' : 'no-observations',
            observed: observed.length, changed: changed.sort(),
          }));
        })().catch(next);
      });
    },
    transform(code, id, options) {
      if (!root || options?.ssr || !isAbsolute(id) || id.includes('?') || !/\.[cm]?[jt]sx?$/.test(id)) return;
      const file = relative(root, id).replaceAll('\\', '/');
      if (!(file.startsWith('src/') || /^index\.[jt]sx?$/.test(file)) || file.includes('/node_modules/')) return;
      if (!inputs.has(id)) inputs.set(id, { path: file, digest: digest(code) });
    },
  };
}
