/**
 * This file tests the live directory scanner used by the Dev Hub Repo & Asset
 * Visualizer (`assetLensScanner.ts`).
 *
 * Why it exists: the scanner reads real project trees across Aralia and Wildkin,
 * blocks upward path escapes, skips noisy build/cache directories, and adapts
 * huge folders into (folder, extension) summary buckets. These tests prove all
 * four contracts using disposable temporary directories on disk.
 *
 * Called by: Vitest
 * Depends on: scripts/vite-plugins/devhub/assetLensScanner.ts
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AssetLensPathError,
  listAssetLensRoots,
  resolveTargetDirectory,
  scanAssetLensDirectory,
} from '../assetLensScanner.ts';

// ============================================================================
// Temporary Fixture Helpers
// ============================================================================

const createdTempDirs: string[] = [];

async function makeTempRepos() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'aralia-asset-lens-'));
  createdTempDirs.push(base);
  const araliaRoot = path.join(base, 'aralia');
  const wildkinRoot = path.join(base, 'wildkin');
  await fs.mkdir(araliaRoot, { recursive: true });
  await fs.mkdir(wildkinRoot, { recursive: true });
  return { base, araliaRoot, wildkinRoot };
}

async function writeFixtureFile(rootDir: string, relPath: string, bytes = 12) {
  const full = path.join(rootDir, relPath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, Buffer.alloc(bytes, 65));
}

afterEach(async () => {
  while (createdTempDirs.length > 0) {
    const dir = createdTempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// Containment and Preset Discovery
// ============================================================================

describe('assetLensScanner', () => {
  it('lists existing repo roots and curated presets', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempRepos();
    await writeFixtureFile(wildkinRoot, 'reviews/races-m8/viewer.js', 100);
    await writeFixtureFile(wildkinRoot, 'reviews/races-m8/gallery/human.png', 200);
    await writeFixtureFile(araliaRoot, 'src/main.ts', 150);
    await writeFixtureFile(araliaRoot, 'misc/dev_hub.html', 80);

    const info = await listAssetLensRoots({ araliaRoot, wildkinRoot });
    expect(info.roots.every((r) => r.exists)).toBe(true);
    expect(info.presets.map((p) => p.id)).toContain('wildkin:reviews/races-m8');
    expect(info.presets.map((p) => p.id)).toContain('aralia:src');
    expect(info.subdirs.wildkin).toContain('reviews/races-m8');
    expect(info.subdirs.aralia).toContain('src');
  });

  it('blocks path traversal and absolute paths outside the approved root', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempRepos();
    await expect(
      resolveTargetDirectory('wildkin', '../aralia', { araliaRoot, wildkinRoot }),
    ).rejects.toThrow(AssetLensPathError);

    await expect(
      resolveTargetDirectory('aralia', 'C:\\Windows', { araliaRoot, wildkinRoot }),
    ).rejects.toThrow(AssetLensPathError);

    await expect(
      resolveTargetDirectory('other', '', { araliaRoot, wildkinRoot }),
    ).rejects.toThrow(AssetLensPathError);
  });

  it('skips VCS/dependency/dist dirs by default and includes dist when requested', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempRepos();
    await writeFixtureFile(wildkinRoot, 'reviews/races-m8/viewer.js', 50);
    await writeFixtureFile(wildkinRoot, 'reviews/races-m8/gallery/elf.png', 120);
    await writeFixtureFile(wildkinRoot, 'node_modules/pkg/index.js', 999);
    await writeFixtureFile(wildkinRoot, '.git/HEAD', 32);
    await writeFixtureFile(wildkinRoot, 'dist/bundle.js', 500);

    const clean = await scanAssetLensDirectory({
      root: 'wildkin',
      subpath: '',
      araliaRoot,
      wildkinRoot,
    });
    expect(clean.kind).toBe('files');
    expect(clean.totalFiles).toBe(2);
    expect(clean.totalBytes).toBe(170);
    expect(clean.skippedDirs).toBe(3);

    const withDist = await scanAssetLensDirectory({
      root: 'wildkin',
      subpath: '',
      includeBuild: true,
      araliaRoot,
      wildkinRoot,
    });
    expect(withDist.totalFiles).toBe(3);
    expect(withDist.totalBytes).toBe(670);
    expect(withDist.skippedDirs).toBe(2);
  });

  it('folds large directories into exact summary buckets beyond the individual limit', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempRepos();
    // Create 120 files across nested dirs with individualLimit = 100 (clamped minimum)
    for (let i = 0; i < 120; i++) {
      const folder = i < 70 ? 'gallery' : 'captures/sub/deep/extra';
      const ext = i % 2 === 0 ? '.png' : '.json';
      await writeFixtureFile(wildkinRoot, `${folder}/item-${i}${ext}`, 10);
    }

    const res = await scanAssetLensDirectory({
      root: 'wildkin',
      subpath: '',
      individualLimit: 100,
      summaryDepthCap: 2,
      araliaRoot,
      wildkinRoot,
    });

    expect(res.kind).toBe('summary');
    expect(res.foldedToSummary).toBe(true);
    expect(res.totalFiles).toBe(120);
    expect(res.totalBytes).toBe(1200);
    expect(res.rows?.some((r) => r.sec === 'captures/sub')).toBe(true);
    const summed = (res.rows || []).reduce((acc, r) => acc + r.count, 0);
    expect(summed).toBe(120);
  });

  it('suggests the sibling root when a folder exists in Wildkin instead of Aralia', async () => {
    const { araliaRoot, wildkinRoot } = await makeTempRepos();
    await writeFixtureFile(wildkinRoot, 'reviews/races-m8/index.html', 40);

    try {
      await resolveTargetDirectory('aralia', 'reviews/races-m8', { araliaRoot, wildkinRoot });
      throw new Error('Expected AssetLensPathError');
    } catch (err) {
      expect(err).toBeInstanceOf(AssetLensPathError);
      const pathErr = err as AssetLensPathError;
      expect(pathErr.statusCode).toBe(404);
      expect(pathErr.suggestedRoot).toBe('wildkin');
      expect(pathErr.suggestedSubpath).toBe('reviews/races-m8');
    }
  });
});
