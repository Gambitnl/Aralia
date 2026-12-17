import path from 'path';
import fs from 'fs';
import { defineConfig, loadEnv, type PluginOption } from 'vite';
import type { ServerResponse } from 'http';
import react from '@vitejs/plugin-react';

import {
  roadmapLauncherManager,
  roadmapManager,
  getRoadmapDevServerStatus,
  ROADMAP_DEV_PORT,
  ROADMAP_DEV_OPEN_PATH
} from './scripts/vite-plugins/roadmapManagers';

import { visualizerManager } from './scripts/vite-plugins/visualizerManager';
import { devHubApiManager } from './scripts/vite-plugins/devHubApiManager';
import { atlasApiManager } from './scripts/vite-plugins/atlasApiManager';

import {
  devHubLauncherManager,
  getDevHubDevServerStatus,
  DEVHUB_DEV_PORT,
  DEVHUB_DEV_OPEN_PATH
} from './scripts/vite-plugins/devHubLauncherManager';

import { codexRunManager, codexChatManager } from './scripts/vite-plugins/codexManagers';

// Lazy wrapper: keeps agentUsageProbe.ts OUT of vite's config-dependency watch
// list, so editing probe recipes doesn't restart the dev server (and kill PTY
// sessions / in-flight probes). See skill: vite-dynamic-import-config-deps.
const agentUsageProbe = () => ({
  name: 'agent-usage-probe-lazy',
  async configureServer(server: unknown) {
    const mod = await import('./scripts/vite-plugins/agentUsageProbe');
    return (mod.agentUsageProbe() as { configureServer: (s: unknown) => void }).configureServer(server);
  },
});

// Same lazy pattern for the pane catalog's Recapture route: editing the route
// must not restart the dev server, because a restart would kill the headless
// capture the route had just started.
const catalogRecapture = () => ({
  name: 'catalog-recapture-lazy',
  async configureServer(server: unknown) {
    const mod = await import('./scripts/vite-plugins/catalogRecapture');
    return (mod.catalogRecapture() as { configureServer: (s: unknown) => void }).configureServer(server);
  },
});

// Same lazy pattern: agent-session tiles plugin stays out of the config watch
// list so editing it doesn't restart the server and kill live agent PTYs.
const agentSessionManager = () => ({
  name: 'agent-session-manager-lazy',
  async configureServer(server: unknown) {
    const mod = await import('./scripts/vite-plugins/agentSessionManager');
    return (mod.agentSessionManager() as { configureServer: (s: unknown) => void }).configureServer(server);
  },
});


// Same lazy pattern: the sticky PTY + shell terminals hold live node-pty
// processes and WebSocket servers. Keeping them OUT of the config-dependency
// watch list means editing the manager no longer triggers a full server
// restart (which used to kill the live terminals — and, when a restart raced a
// second config-dep change, crashed the whole dev server with
// ERR_SERVER_ALREADY_LISTEN).
const ptyTerminalManager = () => ({
  name: 'pty-terminal-manager-lazy',
  async configureServer(server: unknown) {
    const mod = await import('./scripts/vite-plugins/ptyTerminalManager');
    return (mod.ptyTerminalManager() as { configureServer: (s: unknown) => void }).configureServer(server);
  },
});
const shellTerminalManager = () => ({
  name: 'shell-terminal-manager-lazy',
  async configureServer(server: unknown) {
    const mod = await import('./scripts/vite-plugins/ptyTerminalManager');
    return (mod.shellTerminalManager() as { configureServer: (s: unknown) => void }).configureServer(server);
  },
});
// Lazy wrapper so editing the MotionBricks sidecar start/stop plugin never restarts Vite.
const motionBricksSidecarManager = () => ({
  name: 'motionbricks-sidecar-manager-lazy',
  async configureServer(server: unknown) {
    const mod = await import('./scripts/vite-plugins/motionBricksSidecarManager');
    return (mod.motionBricksSidecarManager() as { configureServer: (s: unknown) => void }).configureServer(server);
  },
});
import { portraitApiManager } from './scripts/vite-plugins/portraitApiManager';
import { sceneApiManager } from './scripts/vite-plugins/sceneApiManager';
import { groqProxyManager } from './scripts/vite-plugins/groqProxyManager';
import { lessonsManager } from './scripts/vite-plugins/lessonsManager';
import { spellIconPicksManager } from './scripts/vite-plugins/spellIconPicksManager';

import {
  scanManager,
  gitStatusManager,
  scriptRegistryManager,
  glossaryIndexManager,
  glossarySpellGateManager,
  traitApprovalManager
} from './scripts/vite-plugins/miscManagers';

import { addProxyDiagnostics } from './scripts/vite-plugins/localServiceProxy';
import { verificationSourceEpoch, VERIFICATION_SOURCE_EPOCH_PATH } from './scripts/vite-plugins/verificationSourceEpoch';
import {
  isVerificationNoWatchServer,
  selectMainAppWatchOptions,
  selectVerificationCacheDir,
  VERIFICATION_NO_WATCH_PORT,
} from './scripts/vite-plugins/verificationServerMode';

/**
 * This file configures every Aralia Vite build and local development-server mode.
 *
 * It connects the game and its specialist preview pages to React, local development
 * APIs, dependency optimization, proxy routes, and build entry points. Named modes
 * reuse this shared configuration while narrowing only the behavior they explicitly
 * own, such as the verification server's filesystem watcher.
 */


const PLANMAP_DEV_PORT = 5183;

// Dedicated "planmap" dev server: a lean static server (no React, no app
// plugins) that serves public/planmap through Vite's built-in static + /@fs
// bridge — so the map, its spec links, and the glossary all keep working — and
// redirects the app root to the plan-map so the preview panel lands there.
const planmapRedirect = () => ({
  name: 'planmap-redirect',
  configureServer(server: { middlewares: { use: (fn: (req: { url?: string }, res: ServerResponse, next: () => void) => void) => void } }) {
    server.middlewares.use((req, res, next) => {
      const p = (req.url || '').split('?')[0];
      if (p === '/' || p === '/Aralia' || p === '/Aralia/') {
        res.statusCode = 302;
        res.setHeader('Location', '/Aralia/planmap/index.html');
        res.end();
        return;
      }
      next();
    });
  },
});

export default defineConfig(async ({ mode, command }) => {
  const env = loadEnv(mode, '.', '');
  const isDevServer = command === 'serve';
  const isRoadmapMode = mode === 'roadmap';
  const isHubMode = mode === 'hub';
  const isPlanmapMode = mode === 'planmap';
  const isVerificationNoWatchDev = isVerificationNoWatchServer({ command, mode });

  const isRoadmapOnlyDev = isDevServer && isRoadmapMode;
  const isHubOnlyDev = isDevServer && isHubMode;
  const isPlanmapOnlyDev = isDevServer && isPlanmapMode;

  const roadmapServer = isRoadmapOnlyDev ? await getRoadmapDevServerStatus() : null;
  const devHubServer = isHubOnlyDev ? await getDevHubDevServerStatus() : null;

  const ollamaTarget = 'http://localhost:11434/api';
  const imageTarget = 'http://localhost:3001';

  const mainDevRoadmapWatchIgnored = [
    // CRASH FIX (2026-06-12): chokidar holds one OS handle per watched file.
    // The .agent tree is agent working-state (captures, logs, probe caches,
    // trackers) that NOTHING served by vite imports, yet it's written
    // constantly during agent/orchestration work. Watching it accumulated
    // ~1 handle per file with no upper bound across a session, exhausting the
    // process handle budget and killing the dev server silently in ~30-60 min.
    // Empirically verified: writing 400 files into .agent added exactly 401
    // handles. Ignore the whole transient tree (supersets the roadmap globs
    // below) plus the vendored .tmp source. Source under src/ is unaffected.
    '**/.agent/**',
    // Gemini's local Chrome profile contains thousands of browser cache files.
    // Watching it can stall document requests after Vite reports ready. It is
    // browser runtime state, so exclude it while retaining source hot reload.
    '**/.chrome-gemini-profile/**',
    // Generated project-map HTML is a separate static review surface. Its
    // routine refresh must not reload Design Preview and erase live water.
    '**/.project-map/**',
    '**/.tmp/**',
    '**/.agent/roadmap/**',
    '**/.agent/roadmap-local/**',
    '**/devtools/roadmap/**'
  ];

  // The main app gets the tools it needs.
  // Roadmap mode gets only Roadmap + React.
  // Hub mode gets Dev Hub + React + tools.
  const mainPlugins = [
    react(),
    visualizerManager(),
    roadmapManager(),
    roadmapLauncherManager(),
    devHubLauncherManager(),
    scanManager(),
    gitStatusManager(),
    devHubApiManager(),
    atlasApiManager(),
    glossarySpellGateManager(),
    glossaryIndexManager(),
    traitApprovalManager(),
    scriptRegistryManager(),
    portraitApiManager(),
    sceneApiManager(),
    codexRunManager(),
    codexChatManager(),
    ptyTerminalManager(),
    shellTerminalManager(),
    agentUsageProbe(),
    lessonsManager(),
    spellIconPicksManager(),
    agentSessionManager(),
    catalogRecapture(),
    groqProxyManager()
  ];
  const roadmapOnlyPlugins = [react(), roadmapManager()];
  const hubOnlyPlugins = [
    react(),
    visualizerManager(),
    roadmapLauncherManager(),
    devHubLauncherManager(),
    scanManager(),
    gitStatusManager(),
    devHubApiManager(),
    atlasApiManager(),
    glossarySpellGateManager(),
    glossaryIndexManager(),
    traitApprovalManager(),
    scriptRegistryManager(),
    portraitApiManager(),
    sceneApiManager(),
    codexRunManager(),
    codexChatManager(),
    ptyTerminalManager(),
    shellTerminalManager(),
    agentUsageProbe(),
    lessonsManager(),
    agentSessionManager()
  ];

  const planmapOnlyPlugins = [planmapRedirect()];
  const plugins: PluginOption[] = isRoadmapOnlyDev ? roadmapOnlyPlugins
    : isHubOnlyDev ? hubOnlyPlugins
    : isPlanmapOnlyDev ? planmapOnlyPlugins
    : mainPlugins;

  if (isVerificationNoWatchDev) plugins.push(verificationSourceEpoch());

  // Install only the thin message hook before the React module graph can cache
  // scheduler callbacks. Production HTML and the lazy renderer boundary stay intact.
  if (isDevServer) plugins.push(motionBricksSidecarManager());
  if (isDevServer) plugins.push({
    name: 'early-page-message-work',
    transformIndexHtml: {
      order: 'pre',
      handler: () => [{tag:'script',attrs:{type:'module',src:'/src/devtools/perf/earlyPageWork.ts'},injectTo:'head-prepend'}],
    },
  });

  // Browser stack sampling is an explicit diagnostic reload, never a default
  // document policy: some browsers incur profiling overhead even before capture.
  // This grants no remote transport and changes no game or save behavior.
  if (isDevServer) plugins.push({
    name: 'optional-perf-js-sampling',
    configureServer(server) {
      server.middlewares.use((req: {url?: string}, res: ServerResponse, next: () => void) => {
        const parsed = new URL(req.url ?? '/', 'http://localhost');
        if (
          parsed.pathname === '/api/motionbricks-health' ||
          parsed.pathname === '/Aralia/api/motionbricks-health'
        ) {
          // Optional local MotionBricks CUDA sidecar status probe: check TCP 8791
          // server-side and answer HTTP 200 `{ ok: false }` when offline so browser
          // consoles and Playwright verification runs stay free of ERR_CONNECTION_REFUSED
          // spam while preserving live sidecar recovery detection.
          fetch('http://127.0.0.1:8791/health', { signal: AbortSignal.timeout(2500) })
            .then(async (upstream) => {
              const body = upstream.ok ? await upstream.text() : JSON.stringify({ ok: false });
              if (!res.headersSent) {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/json');
                res.end(body);
              }
            })
            .catch(() => {
              if (!res.headersSent) {
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/json');
                res.end(JSON.stringify({ ok: false }));
              }
            });
          return;
        }
        if (parsed.searchParams.get('perfSampling') === '1') {
          res.setHeader('Document-Policy', 'js-profiling');
        }
        next();
      });
    },
  });

  const includeRoadmapBuildEntries = isRoadmapMode;

  if (isDevServer) {
    if (isRoadmapOnlyDev) {
      if (roadmapServer?.running) {
        console.info(`[dev] Roadmap server already active on port ${ROADMAP_DEV_PORT}.`);
        console.info(`[dev] Open: ${roadmapServer.openUrl}`);
        setTimeout(() => process.exit(0), 0);
      }
      console.info('[dev] Mode: roadmap-only (isolated from main app HMR).');
      console.info(`[dev] Roadmap server port: ${ROADMAP_DEV_PORT}`);
      console.info(`[dev] Open: ${ROADMAP_DEV_OPEN_PATH}`);
    } else if (isHubOnlyDev) {
      if (devHubServer?.running) {
        console.info(`[dev] DevHub server already active on port ${DEVHUB_DEV_PORT}.`);
        console.info(`[dev] Open: ${devHubServer.openUrl}`);
        setTimeout(() => process.exit(0), 0);
      }
      console.info('[dev] Mode: hub-only (isolated from main app HMR).');
      console.info(`[dev] DevHub server port: ${DEVHUB_DEV_PORT}`);
      console.info(`[dev] Open: ${DEVHUB_DEV_OPEN_PATH}`);
    } else if (isPlanmapOnlyDev) {
      console.info('[dev] Mode: planmap-only (static plan-map, no app HMR).');
      console.info(`[dev] Planmap server port: ${PLANMAP_DEV_PORT}`);
      console.info('[dev] Open: /Aralia/planmap/index.html (root redirects here)');
    } else if (isVerificationNoWatchDev) {
      // Render verification uses the complete main app and normal dependency optimizer.
      // Only filesystem watching is absent, so the initial watcher crawl cannot delay
      // the document and `/@vite/client` responses required by screenshot tooling.
      console.info('[dev] Mode: verification-only (main app without filesystem watching or HMR updates).');
      console.info(`[dev] Verification server port: ${VERIFICATION_NO_WATCH_PORT}`);
      console.info('[dev] Before verification actions, check /Aralia/' + VERIFICATION_SOURCE_EPOCH_PATH + ' for changed observed source.');
    } else {
      console.info('[dev] Mode: main-app (roadmap APIs and roadmap watch paths are disabled).');
      console.info('[dev] Proxy routes:');
      console.info('[dev] /api/ollama -> ' + ollamaTarget + ' (Ollama server)');
      console.info('[dev] /api/image-gen -> ' + imageTarget + ' (image server)');
      console.info('[dev] /generated -> ' + imageTarget + ' (image server)');
    }
  }

  let port = 3000;
  if (isRoadmapOnlyDev) port = ROADMAP_DEV_PORT;
  if (isHubOnlyDev) port = DEVHUB_DEV_PORT;
  if (isPlanmapOnlyDev) port = PLANMAP_DEV_PORT;
  if (isVerificationNoWatchDev) port = VERIFICATION_NO_WATCH_PORT;

  return {
    base: '/Aralia/',
    cacheDir: selectVerificationCacheDir({ command, mode }),
    server: {
      port,
      // Specialist servers fail rather than drifting onto another lane's port.
      // In particular, verification must never fall back to shared port 3000.
      strictPort: isRoadmapOnlyDev || isHubOnlyDev || isPlanmapOnlyDev || isVerificationNoWatchDev,
      host: '0.0.0.0',
      // The planmap server is static — don't warm the React entry (no react
      // plugin in that mode, so transforming index.tsx would just error).
      ...(isPlanmapOnlyDev ? {} : { warmup: { clientFiles: ['./index.tsx', './src/App.tsx'] } }),
      ...(isRoadmapOnlyDev || isPlanmapOnlyDev
        ? {}
        : {
            watch: selectMainAppWatchOptions(
              { command, mode },
              { ignored: mainDevRoadmapWatchIgnored },
            ),
            proxy: {
              '/api/ollama': addProxyDiagnostics(
                '/api/ollama',
                {
                  target: ollamaTarget,
                  changeOrigin: true,
                  rewrite: (path) => path.replace(/^\/api\/ollama/, ''),
                },
                'Start Ollama (ollama serve) or update the target in vite.config.ts.'
              ),
              '/api/image-gen': addProxyDiagnostics(
                '/api/image-gen',
                {
                  target: imageTarget,
                  changeOrigin: true,
                },
                'Start the image server on port 3001 or update the target in vite.config.ts.'
              ),
              '/generated': addProxyDiagnostics(
                '/generated',
                {
                  target: imageTarget,
                  changeOrigin: true,
                },
                'Start the image server on port 3001 or update the target in vite.config.ts.'
              )
            }
          })
    },
    plugins,
    // SECURITY: do NOT inject the Gemini API key into the client bundle. GitHub Pages is a
    // public static host, so anything `define`d here is extractable from the shipped JS
    // (a real leak happened this way). The browser reads the key only from
    // `import.meta.env.VITE_GEMINI_API_KEY` (set locally via .env for dev); the public
    // build ships no key and simply gates AI features off. See src/config/env.ts getApiKey().
    resolve: {
      // Preserve symlinks so junctioned directories under src/ (e.g. src/data/spells -> public/data/spells)
      // are treated as module paths in src/ and not canonicalized into public/.
      // Without this, importing '@/data/spells/*.json' resolves to the realpath in public/ and triggers Vite's
      // "Assets in public directory cannot be imported from JavaScript" warning spam during dev and build.
      preserveSymlinks: true,
      dedupe: ['three', '@react-three/fiber', '@react-three/drei'],
      alias: {
      // THE SPELL CORPUS HAS ONE HOME: public/data/spells.
      // `src/data/spells` used to be a symbolic link to it, made by hand on
      // 12 August, created by no script and repaired by none. 135 test files
      // import single spell JSON through `@/data/spells/...`, so the link was
      // load-bearing while being invisible to git, which tracked 483 duplicate
      // blobs on both sides. This alias does the same job in the build config,
      // where it is checked in, reviewable, and identical on every machine.
      // It MUST stay above the plain '@' entry: Vite takes the first prefix
      // that matches.
      '@/data/spells': path.resolve(__dirname, 'public/data/spells'),
        '@': path.resolve(__dirname, 'src'),
      }
    },
    optimizeDeps: {
      include: [
        'three',
        '@react-three/fiber',
        '@react-three/drei',
        '@react-three/postprocessing',
        /* THE WEBGPU PAIR, PRE-BUNDLED ON PURPOSE.
         *
         * Every WebGPU surface we own — the droplets and legacy-grid water on
         * `?step=water`, the volume sandbox, the WebGPU battle map — reaches
         * `three/webgpu` and `three/tsl` through a `lazy(() => import(...))`
         * and NOTHING reaches them any earlier. Vite's cold-start dep scan
         * therefore finished without them, and the first click that armed one
         * of those scenes made the dev server DISCOVER two new dependencies,
         * re-bundle, and broadcast `{"type":"full-reload","path":"*"}`.
         *
         * What that looks like from a chair: you click Droplets, the page goes
         * blank, the console is empty, and it stays blank — because the reload
         * lands while esbuild is still writing the new bundle, so the module
         * requests stall and React never mounts. No error is thrown anywhere,
         * so no error boundary can catch it and nothing is logged to find.
         * `?step=water` died this way under Remy on 2026-08-11, and the
         * "mid-carve page loss" the volume page's `vite:beforeFullReload`
         * tripwire was built to chase (ADR 0002, round 9) is the same event.
         *
         * Naming them here makes them part of the FIRST optimize pass, so
         * there is nothing left to discover and no reason to reload. */
        'three/webgpu',
        'three/tsl',
        // The world post chain loads these together after the renderer starts.
        // Discovering them then can invalidate the optimizer epoch and return
        // 504 Outdated Optimize Dep, leaving a plain world with no live river.
        // Warm the actual installed display modules with the existing GPU pair.
        'three/examples/jsm/tsl/display/GTAONode.js',
        'three/examples/jsm/tsl/display/DenoiseNode.js',
        'three/examples/jsm/tsl/display/SMAANode.js',
        /* THE ENTITY-GENERATOR EXAMPLES, same reasoning as the WebGPU pair.
         *
         * `entities3d` reaches three deep `three/examples` modules, and every
         * one of them sits behind a lazy path the cold-start scan never walks:
         * GLTFLoader and SkeletonUtils load only when a clip plays (the entity
         * debugger's `?clip=1`), BufferGeometryUtils only when crowd baking
         * runs. The first request down any of those paths made the dev server
         * DISCOVER a new dependency and re-bundle mid-session.
         *
         * From a chair that looks like `504 (Outdated Optimize Dep)` and a
         * server that is LISTENING but answers nothing — during the entity
         * quality campaign it ate hours across several agents and left the
         * capture rig timing out against a wedged port. Naming them here puts
         * them in the FIRST optimize pass so there is nothing to discover. */
        'three/examples/jsm/loaders/GLTFLoader.js',
        'three/examples/jsm/utils/SkeletonUtils.js',
        'three/examples/jsm/utils/BufferGeometryUtils.js',
        /* THE IMG2THREEJS REFERENCE MODEL, third instance of the same failure.
         *
         * `src/systems/entities3d/vendor/img2threejs/createEarthGolemModel.ts` is the
         * vendored earth golem shown by the entity debugger's Elemental subtype
         * dropdown (`?step=entitydebug&mode=creature&type=Elemental&subtype=img2threejs`).
         * It is reached ONLY through a `lazy(() => import(...))` behind that dropdown,
         * so the cold-start scan never walks it — and it imports six three/examples
         * modules nothing else in the app touches. Picking the golem from the dropdown
         * would otherwise be the request that makes the dev server discover six new
         * dependencies at once and re-bundle mid-session. */
        'three/examples/jsm/environments/RoomEnvironment.js',
        'three/examples/jsm/postprocessing/EffectComposer.js',
        'three/examples/jsm/postprocessing/RenderPass.js',
        'three/examples/jsm/postprocessing/BokehPass.js',
        'three/examples/jsm/postprocessing/UnrealBloomPass.js',
        'three/examples/jsm/controls/OrbitControls.js',
      ],
      // three's TSL BloomNode example imports `PostProcessingUtils`, which the
      // installed three build does not export, so esbuild can't pre-bundle it and
      // the whole dep-optimize pass fails (taking the combat chunk down with it).
      // It is only reached via a lazy dynamic import inside the WebGPU battle-map
      // scene, so excluding it from pre-bundling lets it load on demand without
      // poisoning optimization. Remove once three's TSL display modules match the
      // installed core build.
      exclude: [
        'three/examples/jsm/tsl/display/BloomNode.js',
      ],
    },
    // Workers build as ES modules (2026-11-02, CI run 41363850920). Vite's
    // default worker format is "iife", and IIFE cannot hold more than one
    // chunk. worldGenWorker.ts loads prepareHistoricalTownLoad with a dynamic
    // import(), so its bundle splits and the build failed. Every worker in src
    // is created with `{ type: 'module' }`, so ES output matches how the app
    // already loads them (and how the dev server serves them).
    // `as const` keeps the literal: the async config callback widens a bare
    // 'es' to string, and defineConfig then rejects the whole config (TS2769).
    worker: {
      format: 'es' as const,
    },
    build: {
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'design.html'))
            ? { design: path.resolve(__dirname, 'misc', 'design.html') }
            : {}),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'dev_hub.html'))
            ? { dev_hub: path.resolve(__dirname, 'misc', 'dev_hub.html') }
            : {}),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'asset_lens.html'))
            ? { asset_lens: path.resolve(__dirname, 'misc', 'asset_lens.html') }
            : {}),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'url_directory.html'))
            && fs.existsSync(path.resolve(__dirname, 'src', 'url-directory-entry.ts'))
            ? { url_directory: path.resolve(__dirname, 'misc', 'url_directory.html') }
            : {}),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'spell_data_validation.html'))
            ? { spell_data_validation: path.resolve(__dirname, 'misc', 'spell_data_validation.html') }
            : {}),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'spell_pipeline_atlas.html'))
            ? { spell_pipeline_atlas: path.resolve(__dirname, 'misc', 'spell_pipeline_atlas.html') }
            : {}),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'agent_docs.html'))
            && fs.existsSync(path.resolve(__dirname, 'src', 'agent-docs-entry.tsx'))
            ? { agent_docs: path.resolve(__dirname, 'misc', 'agent_docs.html') }
            : {}),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'md_library.html'))
            && fs.existsSync(path.resolve(__dirname, 'src', 'md-library-entry.tsx'))
            ? { md_library: path.resolve(__dirname, 'misc', 'md_library.html') }
            : {}),
          ...(fs.existsSync(path.resolve(__dirname, 'misc', 'aralia_atlas.html'))
            && fs.existsSync(path.resolve(__dirname, 'src', 'atlas-entry.tsx'))
            ? { aralia_atlas: path.resolve(__dirname, 'misc', 'aralia_atlas.html') }
            : {}),
          ...(includeRoadmapBuildEntries && fs.existsSync(path.resolve(__dirname, 'devtools', 'roadmap', 'roadmap.html'))
            ? { roadmap: path.resolve(__dirname, 'devtools', 'roadmap', 'roadmap.html') }
            : {}),
          ...(includeRoadmapBuildEntries && fs.existsSync(path.resolve(__dirname, 'devtools', 'roadmap', 'roadmap_docs.html'))
            ? { roadmap_docs: path.resolve(__dirname, 'devtools', 'roadmap', 'roadmap_docs.html') }
            : {})
        },
        output: {
          manualChunks(id: string) {
            // Isolate Vite's __vitePreload helper into its own ~1KB chunk.
            // Otherwise Rollup parks it inside whichever vendor chunk it likes
            // (here: vendor-react-three, which statically pulls vendor-three).
            // Every lazy chunk imports the helper, so a heavy host chunk gets
            // dragged onto the eager critical path — ~1MB of three.js the menu
            // never renders. Keeping the helper standalone breaks that edge.
            if (id.includes('vite/preload-helper')) {
              return 'vendor-preload-helper';
            }
            if (id.includes('node_modules')) {
              if (id.includes('react-dom') || id.includes('react/') || id.includes('scheduler')) {
                return 'vendor-react';
              }
              if (id.includes('framer-motion')) {
                return 'vendor-framer-motion';
              }
              if (id.includes('lucide-react')) {
                return 'vendor-lucide';
              }
              // EARCUT HAS ITS OWN CHUNK (2026-11-02, agora-257c; CI Build job
              // 125586205920). It shared vendor-pixi, and the world road and
              // water meshes (world3d/roadGeometry.ts, waterGeometry.ts) import
              // it. roadGeometry sits in the main chunk, so main statically
              // imported vendor-pixi and the menu loaded 1.35 MB of pixi.js
              // (147 KiB gzip) for a 19 KB triangulator. Pixi still gets it,
              // through this chunk.
              if (/node_modules[\\/]earcut[\\/]/.test(id)) {
                return 'vendor-earcut';
              }
              if (id.includes('pixi.js') || id.includes('@pixi') || id.includes('mini-signals') || id.includes('ismobilejs')) {
                return 'vendor-pixi';
              }
              if (id.includes('@google/genai')) {
                return 'vendor-ai';
              }
              if (id.includes('zod')) {
                return 'vendor-zod';
              }
              if (id.includes('marked') || id.includes('dompurify') || id.includes('uuid')) {
                return 'vendor-markdown-utils';
              }
              // Heavy 3D libraries are ONLY reached through lazy-loaded 3D
              // components (Scene3D, World3DWrapper, BattleMap3D, dice, etc).
              // They must each get their own chunk so they are NOT glued into
              // a shared "vendor-others" bucket — otherwise a single eager
              // import that lands in that bucket forces the menu to preload
              // megabytes of 3D engine code it never renders (LCP killer).
              if (id.includes('@babylonjs')) {
                return 'vendor-babylon';
              }
              if (id.includes('@takram')) {
                return 'vendor-takram';
              }
              if (id.includes('@3d-dice')) {
                return 'vendor-dice';
              }
              if (id.includes('@dgreenheck') || id.includes('ez-tree')) {
                return 'vendor-eztree';
              }
              if (id.includes('postprocessing')) {
                return 'vendor-postprocessing';
              }
              if (id.includes('@react-three')) {
                return 'vendor-react-three';
              }
              // three core must come AFTER the @react-three/postprocessing
              // checks above so those keep their own chunks.
              if (id.includes('/three/') || id.includes('three-stdlib') || id.includes('/three-')) {
                return 'vendor-three';
              }
              // C13 (agora-9ed9.13): drei's own helpers that import three.js but
              // carry no "three" in their package name. Left in vendor-others,
              // @monogrid/gainmap-js made that EAGER chunk statically import
              // vendor-three, which dragged three.js, postprocessing and
              // @react-three onto the main page's first load (vendor-others also
              // holds motion-dom, which the menu really uses). They belong with
              // the drei code that uses them.
              if (/node_modules[\\/](@monogrid[\\/]gainmap-js|troika-|webgl-sdf-generator|bidi-js|meshline|camera-controls|stats-gl|stats\.js|detect-gpu|tunnel-rat|@mediapipe|hls\.js|maath|potpack|@use-gesture)/.test(id)) {
                return 'vendor-react-three';
              }
              return 'vendor-others';
            }
          }
        }
      }
    }
  };
});
