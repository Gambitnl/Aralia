/**
 * This file tests usage/reference detection for the Dev Hub Repo & Asset
 * Visualizer (`assetLensUsage.ts` + `assetLensScanner.ts`).
 *
 * Why it exists: usage detection spans static ES/CJS imports, HTML tags, Vite
 * import.meta.glob patterns, template string loaders, Markdown/JSON paths, and
 * Aralia's orphan-triage.json dispositions. These tests verify each mechanism
 * on temporary fixture repos so unused files are distinguished honestly.
 *
 * Called by: Vitest
 * Depends on: scripts/vite-plugins/devhub/assetLensScanner.ts, ./assetLensUsage.ts
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clearScanResultCache, scanAssetLensDirectory } from '../assetLensScanner.ts';
import { clearUsageIndexCache } from '../assetLensUsage.ts';

// ============================================================================
// Temporary Fixture Setup
// ============================================================================

const tempDirs: string[] = [];

async function makeTempFixture() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'aralia-usage-lens-'));
  tempDirs.push(base);
  const araliaRoot = path.join(base, 'aralia');
  const wildkinRoot = path.join(base, 'wildkin');
  await fs.mkdir(araliaRoot, { recursive: true });
  await fs.mkdir(wildkinRoot, { recursive: true });
  return { araliaRoot, wildkinRoot };
}

async function writeText(rootDir: string, relPath: string, content: string) {
  const full = path.join(rootDir, relPath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, 'utf8');
}

afterEach(async () => {
  clearUsageIndexCache();
  clearScanResultCache();
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

// ============================================================================
// Usage Classification Tests
// ============================================================================

describe('assetLensUsage', () => {
  it('classifies HTML entry, script import, template loader, manifest ref, and orphan assets', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempFixture();

    await writeText(wildkinRoot, 'reviews/demo/index.html', '<script type="module" src="./viewer.js"></script>');
    await writeText(
      wildkinRoot,
      'reviews/demo/viewer.js',
      "fetch('catalog.json'); const p = `assets/${id}.glb`;",
    );
    await writeText(wildkinRoot, 'reviews/demo/catalog.json', '[{"id":"dwarf"}]');
    await writeText(wildkinRoot, 'reviews/demo/assets/dwarf.glb', 'GLB_DATA');
    await writeText(wildkinRoot, 'reviews/demo/unused_capture.png', 'PNG_DATA');

    const res = await scanAssetLensDirectory({
      root: 'wildkin',
      subpath: 'reviews/demo',
      araliaRoot,
      wildkinRoot,
      force: true,
    });

    expect(res.kind).toBe('files');
    expect(res.usageStats?.enabled).toBe(true);
    const byPath = new Map((res.files || []).map((f) => [f.path, f.usage!]));

    expect(byPath.get('index.html')?.status).toBe('entry');
    expect(byPath.get('viewer.js')?.status).toBe('imported');
    expect(byPath.get('catalog.json')?.status).toBe('referenced');
    expect(byPath.get('assets/dwarf.glb')?.status).toBe('referenced');
    expect(byPath.get('unused_capture.png')?.status).toBe('unreferenced');
  });

  it('respects repo-wide callers and orphan-triage dispositions when scanning a subfolder', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempFixture();

    await writeText(araliaRoot, 'src/App.tsx', "import { helper } from './utils/helper';\nvoid helper;");
    await writeText(araliaRoot, 'src/utils/helper.ts', 'export const helper = 1;');
    await writeText(araliaRoot, 'src/utils/dead.ts', 'export const dead = 2;');
    await writeText(araliaRoot, 'src/utils/triageGlob.ts', 'export const globbed = 3;');
    await writeText(
      araliaRoot,
      'scripts/quality/orphan-triage.json',
      JSON.stringify({
        entries: {
          'src/utils/triageGlob.ts': {
            disposition: 'GLOB-LOADED',
            evidence: 'import.meta.glob(./utils/*.ts)',
          },
          'src/utils/dead.ts': {
            disposition: 'SALVAGE-CANDIDATE',
            evidence: 'no static importer',
          },
        },
      }),
    );

    const res = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src/utils',
      araliaRoot,
      wildkinRoot,
      force: true,
    });

    const byPath = new Map((res.files || []).map((f) => [f.path, f.usage!]));
    expect(byPath.get('helper.ts')?.status).toBe('imported');
    expect(byPath.get('helper.ts')?.referencedBy).toContain('src/App.tsx');
    expect(byPath.get('triageGlob.ts')?.status).toBe('referenced');
    expect(byPath.get('dead.ts')?.status).toBe('unreferenced');
    expect(byPath.get('dead.ts')?.reason).toContain('SALVAGE-CANDIDATE');
  });

  it('computes per-bucket used/unreferenced counts in summary mode', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempFixture();

    await writeText(araliaRoot, 'index.html', '<script src="./pkg/used-0.js"></script>');
    for (let i = 0; i < 110; i++) {
      await writeText(araliaRoot, `pkg/used-${i}.js`, `// file ${i}`);
    }
    // Reference items 1..9 via catalog
    const refs = Array.from({ length: 9 }, (_, idx) => `"pkg/used-${idx + 1}.js"`).join(',');
    await writeText(araliaRoot, 'pkg/manifest.json', `[${refs}]`);

    const res = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'pkg',
      individualLimit: 100,
      araliaRoot,
      wildkinRoot,
      force: true,
    });

    expect(res.kind).toBe('summary');
    expect(res.usageStats?.enabled).toBe(true);
    const jsRow = (res.rows || []).find((r) => r.ext === '.js');
    expect(jsRow?.count).toBe(110);
    expect(jsRow?.usedCount).toBe(10);
    expect(jsRow?.unrefCount).toBe(100);
  });

  it('builds internal file/folder edges and external codebase anchors in connections graph', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempFixture();

    await writeText(araliaRoot, 'index.html', '<script type="module" src="/src/main.tsx"></script>');
    await writeText(araliaRoot, 'src/main.tsx', "import { App } from './App';\nvoid App;");
    await writeText(araliaRoot, 'src/App.tsx', "import { utilFn } from './utils/math';\nimport './spells.json';\nexport const App = () => utilFn();");
    await writeText(araliaRoot, 'src/spells.json', '{}');
    await writeText(araliaRoot, 'src/utils/math.ts', "import spells from '@/data/spells/fireball.json';\nexport const utilFn = () => spells;");
    await writeText(araliaRoot, 'public/data/spells/fireball.json', '{"name":"Fireball"}');
    await writeText(araliaRoot, 'misc/playground.html', '<script type="module" src="/src/utils/math.ts"></script>');

    const res = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src',
      araliaRoot,
      wildkinRoot,
      force: true,
    });

    expect(res.connections?.enabled).toBe(true);
    expect(res.connections?.granularity).toBe('file');
    const links = res.connections?.links || [];
    expect(links.some((l) => l.from === 'main.tsx' && l.to === 'App.tsx')).toBe(true);
    expect(links.some((l) => l.from === 'App.tsx' && l.to === 'utils/math.ts')).toBe(true);
    expect(links.some((l) => l.from === 'ext:index.html' && l.to === 'main.tsx')).toBe(true);
    expect(links.some((l) => l.from === 'ext:misc' && l.to === 'utils/math.ts')).toBe(true);
    expect(links.some((l) => l.from === 'utils/math.ts' && l.to === 'ext:public/data')).toBe(true);

    const appFile = (res.files || []).find((f) => f.path === 'App.tsx');
    expect(appFile?.usage?.uses).toContain('src/utils/math.ts');
  });

  it('keeps connections enabled for repo root even when cache/dot folders inflate totalFiles above 15,000', async () => {
    const { araliaRoot } = await makeTempFixture();
    await writeText(araliaRoot, 'index.html', '<script type="module" src="/src/main.tsx"></script>');
    await writeText(araliaRoot, 'src/main.tsx', "import { x } from './utils/x';\nvoid x;");
    await writeText(araliaRoot, 'src/utils/x.ts', 'export const x = 1;');

    const { getRepoReferenceIndex, buildScopeConnectionsFromIndex } = await import('../assetLensUsage.ts');
    const idx = await getRepoReferenceIndex(araliaRoot, { forceRefresh: true });
    const conns = buildScopeConnectionsFromIndex({ idx, subpath: '', summaryDepthCap: 3 });

    expect(conns.enabled).toBe(true);
    expect(conns.links.some((l) => l.from === '(root)' && l.to === 'src')).toBe(true);
  });

  it('marks sibling .d.ts files as referenced when their .ts/.tsx source is used, and keeps orphan .d.ts unreferenced', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempFixture();

    await writeText(araliaRoot, 'index.html', '<script type="module" src="/src/main.tsx"></script>');
    await writeText(araliaRoot, 'src/main.tsx', "import { Widget } from './Widget';\nimport { helper } from './helper';\nvoid Widget; void helper;");
    await writeText(araliaRoot, 'src/Widget.tsx', 'export const Widget = () => null;');
    await writeText(araliaRoot, 'src/Widget.d.ts', 'export declare const Widget: () => null;');
    await writeText(araliaRoot, 'src/helper.ts', 'export const helper = 42;');
    await writeText(araliaRoot, 'src/helper.d.ts', 'export declare const helper: number;');
    // Unwired source file + its sibling declaration should stay unreferenced
    await writeText(araliaRoot, 'src/dead.ts', 'export const dead = 1;');
    await writeText(araliaRoot, 'src/dead.d.ts', 'export declare const dead: number;');
    // Standalone ambient declaration without a sibling source file stays unreferenced unless cited
    await writeText(araliaRoot, 'src/ambient-orphan.d.ts', 'declare module "orphan-lib";');

    const res = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src',
      araliaRoot,
      wildkinRoot,
      force: true,
    });

    expect(res.kind).toBe('files');
    const byPath = new Map((res.files || []).map((f) => [f.path, f]));

    expect(byPath.get('Widget.d.ts')?.ext).toBe('.d.ts');
    expect(byPath.get('Widget.d.ts')?.usage?.status).toBe('referenced');
    expect(byPath.get('Widget.d.ts')?.usage?.referencedBy).toContain('src/Widget.tsx');

    expect(byPath.get('helper.d.ts')?.ext).toBe('.d.ts');
    expect(byPath.get('helper.d.ts')?.usage?.status).toBe('referenced');
    expect(byPath.get('helper.d.ts')?.usage?.referencedBy).toContain('src/helper.ts');

    expect(byPath.get('dead.ts')?.usage?.status).toBe('unreferenced');
    expect(byPath.get('dead.d.ts')?.usage?.status).toBe('unreferenced');
    expect(byPath.get('ambient-orphan.d.ts')?.usage?.status).toBe('unreferenced');
  });

  it('classifies unlinked inline .md/.txt docs separately from unreferenced runtime code in file and summary modes', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempFixture();

    await writeText(araliaRoot, 'index.html', '<script type="module" src="/src/main.ts"></script>');
    await writeText(araliaRoot, 'src/main.ts', 'export const boot = true;');
    await writeText(araliaRoot, 'src/README.md', '# Subsystem Notes\nSee [Guide](./GUIDE.md)');
    await writeText(araliaRoot, 'src/GUIDE.md', '# Linked Guide');
    await writeText(araliaRoot, 'src/notes.txt', 'plain text design notes');
    await writeText(araliaRoot, 'src/orphan.ts', 'export const orphan = true;');

    const fileRes = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src',
      araliaRoot,
      wildkinRoot,
      force: true,
    });

    const byPath = new Map((fileRes.files || []).map((f) => [f.path, f.usage!]));
    expect(byPath.get('README.md')?.status).toBe('doc');
    expect(byPath.get('notes.txt')?.status).toBe('doc');
    // GUIDE.md is linked by README.md, so it remains referenced rather than plain doc
    expect(byPath.get('GUIDE.md')?.status).toBe('referenced');
    expect(byPath.get('orphan.ts')?.status).toBe('unreferenced');

    expect(fileRes.usageStats?.docCount).toBe(2);
    expect(fileRes.usageStats?.unreferencedCount).toBe(1);

    // Verify summary mode keeps .d.ts in its own bucket and separates docCount from unrefCount
    await writeText(araliaRoot, 'src/main.d.ts', 'export declare const boot: boolean;');
    const summaryRes = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src',
      mode: 'summary',
      araliaRoot,
      wildkinRoot,
      force: true,
    });

    expect(summaryRes.kind).toBe('summary');
    const dtsRow = (summaryRes.rows || []).find((r) => r.ext === '.d.ts');
    expect(dtsRow?.count).toBe(1);
    expect(dtsRow?.usedCount).toBe(1);
    expect(dtsRow?.unrefCount).toBe(0);

    const mdRow = (summaryRes.rows || []).find((r) => r.ext === '.md');
    expect(mdRow?.count).toBe(2);
    expect(mdRow?.usedCount).toBe(1);
    expect(mdRow?.docCount).toBe(1);
    expect(mdRow?.unrefCount).toBe(0);

    const txtRow = (summaryRes.rows || []).find((r) => r.ext === '.txt');
    expect(txtRow?.count).toBe(1);
    expect(txtRow?.docCount).toBe(1);
    expect(txtRow?.unrefCount).toBe(0);
    // Summary mode also returns the exact unreferenced file list for root-level inspection
    expect(summaryRes.unreferencedFiles?.map((u) => u.path)).toEqual(['orphan.ts']);
  });

  it('detects multi-line ES imports and re-exports so real modules are not falsely marked unreferenced', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempFixture();

    await writeText(araliaRoot, 'index.html', '<script type="module" src="/src/main.tsx"></script>');
    await writeText(
      araliaRoot,
      'src/main.tsx',
      `import {\n  alpha,\n  beta,\n} from './selectors';\nexport {\n  gamma,\n} from './reexported';\nvoid alpha; void beta;`,
    );
    await writeText(araliaRoot, 'src/selectors.ts', 'export const alpha = 1;\nexport const beta = 2;');
    await writeText(araliaRoot, 'src/reexported.ts', 'export const gamma = 3;');
    await writeText(araliaRoot, 'src/trulyUnused.ts', 'export const unused = 4;');

    const res = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src',
      araliaRoot,
      wildkinRoot,
      force: true,
    });

    const byPath = new Map((res.files || []).map((f) => [f.path, f.usage!]));
    expect(byPath.get('selectors.ts')?.status).toBe('imported');
    expect(byPath.get('reexported.ts')?.status).toBe('imported');
    expect(byPath.get('trulyUnused.ts')?.status).toBe('unreferenced');
  });

  it('handles generic/cast/brace import.meta.glob (without comment-stripper eating /*), test snapshots, ambient .d.ts, and scan caching', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempFixture();

    await writeText(araliaRoot, 'tsconfig.json', '{"include":["src"]}');
    await writeText(araliaRoot, 'index.html', '<script type="module" src="/src/main.ts"></script>');
    await writeText(
      araliaRoot,
      'src/main.ts',
      [
        "const leaves = import.meta.glob('./leaves/*.{ts,tsx}', { eager: true });",
        "const extras = import.meta.glob<Record<string, unknown>>('./extras/*.ts');",
        "const plans = import.meta.glob('/src/data/plans/*.json', { eager: true });",
        '/** JSDoc after glob must not cause /* inside the glob string to be stripped! */',
        "const races = (import.meta as any).glob('./races/*.ts', { eager: true });",
        'void [leaves, extras, plans, races];',
      ].join('\n'),
    );
    await writeText(araliaRoot, 'src/leaves/elf.tsx', 'export const elf = 1;');
    await writeText(araliaRoot, 'src/leaves/dwarf.ts', 'export const dwarf = 2;');
    await writeText(araliaRoot, 'src/extras/foam.ts', 'export const foam = 3;');
    await writeText(araliaRoot, 'src/data/plans/beholder.json', '{"id":"beholder"}');
    await writeText(araliaRoot, 'src/races/human.ts', 'export const human = 4;');
    await writeText(araliaRoot, 'src/vite-env.d.ts', '/// <reference types="vite/client" />');
    await writeText(araliaRoot, 'src/types/vendor.d.ts', 'declare module "vendor-lib";');
    await writeText(araliaRoot, 'src/__tests__/foo.test.ts', 'export {};');
    await writeText(araliaRoot, 'src/__tests__/__snapshots__/foo.test.ts.snap', '// Vitest Snapshot v1');
    await writeText(araliaRoot, 'src/__tests__/stale.test.d.ts', 'export {};');
    await writeText(araliaRoot, 'src/realOrphan.ts', 'export const unused = true;');

    const first = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src',
      araliaRoot,
      wildkinRoot,
    });
    expect(first.cached).toBe(false);

    const byPath = new Map((first.files || []).map((f) => [f.path, f.usage!]));
    expect(byPath.get('leaves/elf.tsx')?.status).toBe('referenced');
    expect(byPath.get('leaves/dwarf.ts')?.status).toBe('referenced');
    expect(byPath.get('extras/foam.ts')?.status).toBe('referenced');
    expect(byPath.get('data/plans/beholder.json')?.status).toBe('referenced');
    expect(byPath.get('races/human.ts')?.status).toBe('referenced');
    expect(byPath.get('vite-env.d.ts')?.status).toBe('referenced');
    expect(byPath.get('types/vendor.d.ts')?.status).toBe('referenced');
    expect(byPath.get('__tests__/__snapshots__/foo.test.ts.snap')?.status).toBe('referenced');
    expect(byPath.get('__tests__/__snapshots__/foo.test.ts.snap')?.referencedBy).toContain('src/__tests__/foo.test.ts');
    // Stale test declaration and real orphan code stay unreferenced
    expect(byPath.get('__tests__/stale.test.d.ts')?.status).toBe('unreferenced');
    expect(byPath.get('realOrphan.ts')?.status).toBe('unreferenced');

    // Second scan without force should hit the server-side scan cache; force=true bypasses it
    const second = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src',
      araliaRoot,
      wildkinRoot,
    });
    expect(second.cached).toBe(true);

    const forced = await scanAssetLensDirectory({
      root: 'aralia',
      subpath: 'src',
      araliaRoot,
      wildkinRoot,
      force: true,
    });
    expect(forced.cached).toBe(false);
  });
});
