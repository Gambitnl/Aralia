/**
 * This file walks Aralia and Wildkin folders on disk to report live file counts,
 * byte sizes, and extension breakdowns for the Repo & Asset Visualizer page.
 *
 * Why it exists: the existing Codebase Visualizer only parses TypeScript/JavaScript
 * source imports under Aralia's src/ folder, which skips PNG captures, GLB 3D
 * models, JSON receipts, HTML reports, and sibling Wildkin review workspaces.
 * This scanner reads filesystem metadata directly so asset-heavy folders show
 * exact totals without parsing source code.
 *
 * Called by: scripts/vite-plugins/devhub/assetLensRoutes.ts
 * Depends on: Node built-in fs/promises, path, and ./assetLensUsage.ts
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  buildScopeConnections,
  buildScopeConnectionsFromIndex,
  classifyFileUsage,
  getRepoReferenceIndex,
  MAX_USAGE_SCAN_FILES,
  type ConnectionGraphSummary,
  type FileUsageInfo,
  type UsageSummaryStats,
} from './assetLensUsage.ts';

// ============================================================================
// Constants and Safety Bounds
// ============================================================================
// These limits keep directory walks fast on huge asset folders (like Wildkin's
// research directory) and stop browsers from choking on tens of thousands of
// individual SVG shapes at once.
// ============================================================================

const DEFAULT_WILDKIN_ROOT = 'F:\\Repos\\Wildkin';

// Build caches, dependencies, and VCS directories inflate file counts by tens of
// thousands without helping asset or source audits unless explicitly requested.
const DEFAULT_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.cache',
  '.vite',
  'coverage',
  '.playwright-cli',
]);

const BUILD_DIRS = new Set([
  'dist',
  'dist-ssr',
]);

// Up to this many files, the UI renders every file as its own node. Beyond this
// point, the scanner folds leaves into per-(folder, extension) buckets so huge
// folders still finish quickly and show 100% exact totals.
export const DEFAULT_INDIVIDUAL_FILE_LIMIT = 2500;
export const MAX_INDIVIDUAL_FILE_LIMIT = 5000;

// When a large summary scan spans thousands of nested folders (e.g. research/),
// cap bucket paths at this folder depth so the visualizer tree stays responsive.
export const DEFAULT_SUMMARY_DEPTH_CAP = 3;

const STAT_BATCH_SIZE = 32;
const MAX_WALK_DEPTH = 24;
// Cap the exact unreferenced file list attached to summary-mode responses so large
// directories stay lightweight while still exposing every unwired file in src/.
const MAX_SUMMARY_UNREF_LIST = 500;
// Cache recent scan responses briefly so switching between presets (Aralia src/,
// misc/, Wildkin) is instant; clicking Rescan (force=1) always bypasses this cache.
const SCAN_CACHE_TTL_MS = 60_000;
const MAX_SCAN_CACHE_ENTRIES = 16;

const scanResultCache = new Map<string, { result: AssetLensScanResult; cachedAt: number }>();

export function clearScanResultCache() {
  scanResultCache.clear();
}

// ============================================================================
// Types
// ============================================================================

export type RootKey = 'wildkin' | 'aralia';

export type ScanMode = 'auto' | 'files' | 'summary';

export interface ApprovedRoot {
  key: RootKey;
  label: string;
  dir: string;
  exists: boolean;
}

export interface AssetLensPreset {
  id: string;
  label: string;
  root: RootKey;
  subpath: string;
  note: string;
}

export interface IndividualFileRecord {
  path: string;
  ext: string;
  bytes: number;
  usage?: FileUsageInfo;
}

export interface SummaryBucketRecord {
  sec: string;
  ext: string;
  count: number;
  bytes: number;
  usedCount?: number;
  usedBytes?: number;
  docCount?: number;
  docBytes?: number;
  unrefCount?: number;
  unrefBytes?: number;
}

export interface UnreferencedFileEntry {
  path: string;
  ext: string;
  bytes: number;
  reason: string;
}

export interface AssetLensScanResult {
  root: RootKey;
  rootLabel: string;
  rootDir: string;
  subpath: string;
  fullPath: string;
  kind: 'files' | 'summary';
  requestedMode: ScanMode;
  foldedToSummary: boolean;
  summaryDepthCap: number | null;
  includeBuild: boolean;
  totalFiles: number;
  totalBytes: number;
  skippedDirs: number;
  scanMs: number;
  scannedAt: string;
  cached?: boolean;
  usageStats?: UsageSummaryStats;
  connections?: ConnectionGraphSummary;
  files?: IndividualFileRecord[];
  rows?: SummaryBucketRecord[];
  unreferencedFiles?: UnreferencedFileEntry[];
}

export interface ScannerEnvConfig {
  araliaRoot?: string;
  wildkinRoot?: string;
}

export class AssetLensPathError extends Error {
  statusCode: number;
  suggestedRoot?: RootKey;
  suggestedSubpath?: string;

  constructor(
    message: string,
    statusCode: number,
    suggestion?: { suggestedRoot?: RootKey; suggestedSubpath?: string },
  ) {
    super(message);
    this.name = 'AssetLensPathError';
    this.statusCode = statusCode;
    this.suggestedRoot = suggestion?.suggestedRoot;
    this.suggestedSubpath = suggestion?.suggestedSubpath;
  }
}

// ============================================================================
// Approved Roots & Presets
// ============================================================================
// Only paths inside the Aralia checkout or the configured Wildkin checkout can
// be queried. This keeps the endpoint strictly scoped to the developer's two
// working repositories instead of acting as an arbitrary disk browser.
// ============================================================================

export async function getApprovedRoots(config: ScannerEnvConfig = {}): Promise<Record<RootKey, ApprovedRoot>> {
  const araliaDir = path.resolve(config.araliaRoot || process.cwd());
  const wildkinDir = path.resolve(config.wildkinRoot || process.env.WILDKIN_ROOT || DEFAULT_WILDKIN_ROOT);

  const [araliaExists, wildkinExists] = await Promise.all([
    isExistingDirectory(araliaDir),
    isExistingDirectory(wildkinDir),
  ]);

  return {
    wildkin: { key: 'wildkin', label: 'Wildkin', dir: wildkinDir, exists: wildkinExists },
    aralia: { key: 'aralia', label: 'Aralia', dir: araliaDir, exists: araliaExists },
  };
}

export async function listAssetLensRoots(config: ScannerEnvConfig = {}) {
  const roots = await getApprovedRoots(config);

  // Curate high-value entry points first so the user can jump right to races-m8,
  // full reviews, research, or Aralia's source/misc directories in one click.
  const candidatePresets: AssetLensPreset[] = [
    { id: 'wildkin:reviews/races-m8', label: 'Wildkin · reviews/races-m8', root: 'wildkin', subpath: 'reviews/races-m8', note: 'Race model & gallery captures' },
    { id: 'wildkin:reviews', label: 'Wildkin · reviews/', root: 'wildkin', subpath: 'reviews', note: 'All 23 review subsections' },
    { id: 'wildkin:research', label: 'Wildkin · research/', root: 'wildkin', subpath: 'research', note: 'Research experiments & renders' },
    { id: 'wildkin:', label: 'Wildkin · repo root', root: 'wildkin', subpath: '', note: 'Whole Wildkin workspace' },
    { id: 'aralia:src', label: 'Aralia · src/', root: 'aralia', subpath: 'src', note: 'Application source tree' },
    { id: 'aralia:misc', label: 'Aralia · misc/', root: 'aralia', subpath: 'misc', note: 'Dev tools & playgrounds' },
    { id: 'aralia:docs', label: 'Aralia · docs/', root: 'aralia', subpath: 'docs', note: 'Architecture & project docs' },
    { id: 'aralia:', label: 'Aralia · repo root', root: 'aralia', subpath: '', note: 'Whole Aralia workspace' },
  ];

  const presets: AssetLensPreset[] = [];
  for (const preset of candidatePresets) {
    const rootInfo = roots[preset.root];
    if (!rootInfo.exists) continue;
    const absTarget = path.resolve(rootInfo.dir, preset.subpath);
    if (await isExistingDirectory(absTarget)) {
      presets.push(preset);
    }
  }

  // Also discover direct child folders for quick dropdown navigation (plus
  // Wildkin reviews/ subsections since that folder holds 20+ review milestones).
  const subdirs: Record<RootKey, string[]> = { wildkin: [], aralia: [] };
  for (const key of ['wildkin', 'aralia'] as RootKey[]) {
    const rootInfo = roots[key];
    if (!rootInfo.exists) continue;
    const top = await listChildDirectories(rootInfo.dir, '');
    const items = [...top];
    if (key === 'wildkin' && top.includes('reviews')) {
      const reviewSubs = await listChildDirectories(path.join(rootInfo.dir, 'reviews'), 'reviews');
      items.push(...reviewSubs);
    }
    if (key === 'aralia' && top.includes('src')) {
      const srcSubs = await listChildDirectories(path.join(rootInfo.dir, 'src'), 'src');
      items.push(...srcSubs);
    }
    subdirs[key] = items.sort((a, b) => a.localeCompare(b));
  }

  return {
    scannedAt: new Date().toISOString(),
    roots: Object.values(roots),
    presets,
    subdirs,
  };
}

// ============================================================================
// Path Normalization and Containment
// ============================================================================

async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const st = await fs.lstat(dirPath);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function listChildDirectories(absDir: string, prefix: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(absDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => !DEFAULT_SKIP_DIRS.has(name) && !BUILD_DIRS.has(name))
      .map((name) => (prefix ? `${prefix}/${name}` : name));
  } catch {
    return [];
  }
}

// Keep TypeScript declaration extensions (.d.ts/.d.mts/.d.cts) distinct from
// runtime .ts/.mts/.cts files so summary buckets and UI filters can isolate or
// hide declaration files cleanly without mixing them into runtime code buckets.
function normalizeExtension(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.d.ts')) return '.d.ts';
  if (lower.endsWith('.d.mts')) return '.d.mts';
  if (lower.endsWith('.d.cts')) return '.d.cts';
  const dot = fileName.lastIndexOf('.');
  if (dot < 0) return '(none)';
  if (dot === 0) return lower;
  return lower.slice(dot);
}

export async function resolveTargetDirectory(
  rootKeyInput: string,
  subpathInput: string,
  config: ScannerEnvConfig = {},
): Promise<{ rootInfo: ApprovedRoot; subpath: string; absDir: string }> {
  if (rootKeyInput !== 'wildkin' && rootKeyInput !== 'aralia') {
    throw new AssetLensPathError(`Unknown repo root "${rootKeyInput}". Expected "wildkin" or "aralia".`, 400);
  }

  const roots = await getApprovedRoots(config);
  const rootInfo = roots[rootKeyInput];
  if (!rootInfo.exists) {
    throw new AssetLensPathError(`Root directory for ${rootInfo.label} was not found at ${rootInfo.dir}.`, 404);
  }

  // Normalize slashes and strip leading/trailing separators so empty subpaths
  // map cleanly to the repository root without confusing path containment checks.
  const normalizedSub = (subpathInput || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');

  if (path.isAbsolute(normalizedSub) || /^[a-zA-Z]:/.test(normalizedSub)) {
    throw new AssetLensPathError('Absolute subpaths are not allowed; provide a relative path inside the repo.', 403);
  }

  const resolved = normalizedSub ? path.resolve(rootInfo.dir, normalizedSub) : rootInfo.dir;
  const rel = path.relative(rootInfo.dir, resolved);

  // Check relative containment case-insensitively on Windows; also ensure rel
  // never walks upward with ".." or hops to another drive root.
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new AssetLensPathError(`Blocked path outside ${rootInfo.label} root: ${subpathInput}`, 403);
  }

  let stat;
  try {
    stat = await fs.lstat(resolved);
  } catch {
    // Check if the subpath exists under the sibling repository root so UI can offer a 1-click switch.
    const otherKey: RootKey = rootKeyInput === 'aralia' ? 'wildkin' : 'aralia';
    const otherRoot = roots[otherKey];
    let suggestion: { suggestedRoot?: RootKey; suggestedSubpath?: string } | undefined;
    if (normalizedSub && otherRoot.exists) {
      const otherResolved = path.resolve(otherRoot.dir, normalizedSub);
      const otherRel = path.relative(otherRoot.dir, otherResolved);
      if (!otherRel.startsWith('..') && !path.isAbsolute(otherRel) && await isExistingDirectory(otherResolved)) {
        suggestion = { suggestedRoot: otherKey, suggestedSubpath: otherRel.replace(/\\/g, '/') };
      }
    }
    throw new AssetLensPathError(`Directory not found in ${rootInfo.label}: ${normalizedSub || rootInfo.label}`, 404, suggestion);
  }
  if (!stat.isDirectory()) {
    throw new AssetLensPathError(`Target is not a directory: ${normalizedSub || rootInfo.label}`, 400);
  }

  const cleanSubpath = rel.replace(/\\/g, '/');
  return { rootInfo, subpath: cleanSubpath, absDir: resolved };
}

// ============================================================================
// Adaptive Filesystem Walk
// ============================================================================
// Performs one non-blocking traversal over the target directory:
// - Collects exact per-file rows while totalFiles stays <= individualLimit.
// - Once totalFiles crosses individualLimit (or if mode === 'summary'), folds
//   records cleanly into (dir, ext) summary buckets so giant folders like
//   Wildkin/research (58k+ files) still report exact counts & byte totals fast.
// ============================================================================

function capBucketDir(relDir: string, depthCap: number): string {
  if (!relDir) return '(root)';
  const parts = relDir.split('/');
  if (parts.length <= depthCap) return relDir;
  return parts.slice(0, depthCap).join('/');
}

export interface ScanOptions extends ScannerEnvConfig {
  root: RootKey | string;
  subpath?: string;
  mode?: ScanMode | string;
  includeBuild?: boolean;
  usage?: boolean;
  force?: boolean;
  individualLimit?: number;
  summaryDepthCap?: number;
}

export async function scanAssetLensDirectory(options: ScanOptions): Promise<AssetLensScanResult> {
  const startedAt = Date.now();
  const { rootInfo, subpath, absDir } = await resolveTargetDirectory(
    String(options.root || 'wildkin'),
    String(options.subpath || ''),
    options,
  );

  const requestedMode: ScanMode =
    options.mode === 'files' || options.mode === 'summary' ? options.mode : 'auto';
  const includeBuild = Boolean(options.includeBuild);

  // Clamp requested individual limit to keep response payloads bounded even if
  // callers explicitly request individual file listing.
  const limitRaw = typeof options.individualLimit === 'number'
    ? options.individualLimit
    : requestedMode === 'files'
      ? MAX_INDIVIDUAL_FILE_LIMIT
      : DEFAULT_INDIVIDUAL_FILE_LIMIT;
  const individualLimit = Math.max(100, Math.min(MAX_INDIVIDUAL_FILE_LIMIT, limitRaw));
  const summaryDepthCap = Math.max(1, options.summaryDepthCap ?? DEFAULT_SUMMARY_DEPTH_CAP);
  const usageWanted = options.usage !== false;

  const cacheKey = [
    rootInfo.dir.toLowerCase(),
    subpath.toLowerCase(),
    requestedMode,
    includeBuild ? '1' : '0',
    usageWanted ? '1' : '0',
    individualLimit,
    summaryDepthCap,
  ].join('::');

  if (!options.force) {
    const cached = scanResultCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < SCAN_CACHE_TTL_MS) {
      return { ...cached.result, cached: true, scanMs: 0 };
    }
  }

  let inSummary = requestedMode === 'summary';
  let foldedToSummary = false;
  let totalFiles = 0;
  let totalBytes = 0;
  let skippedDirs = 0;
  let usageCandidates: Array<{ relPath: string; ext: string; bucketKey: string; bytes: number }> = [];

  let collectedFiles: IndividualFileRecord[] = [];
  const buckets = new Map<string, SummaryBucketRecord>();

  const addBucket = (relDir: string, ext: string, count: number, bytes: number) => {
    const sec = capBucketDir(relDir, summaryDepthCap);
    const key = `${sec}\u0000${ext}`;
    let row = buckets.get(key);
    if (!row) {
      row = { sec, ext, count: 0, bytes: 0 };
      buckets.set(key, row);
    }
    row.count += count;
    row.bytes += bytes;
    return key;
  };

  // Convert accumulated individual files into folder+extension buckets once we
  // cross the threshold so we never throw away already-counted files.
  const foldCollectedIntoSummary = () => {
    inSummary = true;
    foldedToSummary = true;
    for (const file of collectedFiles) {
      const slash = file.path.lastIndexOf('/');
      const relDir = slash >= 0 ? file.path.slice(0, slash) : '';
      addBucket(relDir, file.ext, 1, file.bytes);
    }
    collectedFiles = [];
  };

  // Iterative queue avoids deep recursion and limits simultaneous open handles.
  const queue: Array<{ abs: string; relDir: string; depth: number }> = [
    { abs: absDir, relDir: '', depth: 0 },
  ];

  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(current.abs, { withFileTypes: true });
    } catch {
      continue;
    }

    const fileEntries: Array<{ name: string; abs: string }> = [];

    for (const entry of entries) {
      // Skip symlinks and NTFS junctions so circular links cannot cause loops.
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (DEFAULT_SKIP_DIRS.has(entry.name) || (!includeBuild && BUILD_DIRS.has(entry.name))) {
          skippedDirs++;
          continue;
        }
        if (current.depth < MAX_WALK_DEPTH) {
          queue.push({
            abs: path.join(current.abs, entry.name),
            relDir: current.relDir ? `${current.relDir}/${entry.name}` : entry.name,
            depth: current.depth + 1,
          });
        }
      } else if (entry.isFile()) {
        fileEntries.push({ name: entry.name, abs: path.join(current.abs, entry.name) });
      }
    }

    // Stat files in small parallel batches for fast throughput on Windows disks
    // without exhausting file descriptor limits.
    for (let i = 0; i < fileEntries.length; i += STAT_BATCH_SIZE) {
      const batch = fileEntries.slice(i, i + STAT_BATCH_SIZE);
      const stats = await Promise.all(
        batch.map(async (item) => {
          try {
            const st = await fs.lstat(item.abs);
            return st.isFile() ? st.size : 0;
          } catch {
            return 0;
          }
        }),
      );

      for (let j = 0; j < batch.length; j++) {
        const name = batch[j].name;
        const bytes = stats[j];
        const ext = normalizeExtension(name);
        totalFiles++;
        totalBytes += bytes;

        if (!inSummary && totalFiles > individualLimit) {
          foldCollectedIntoSummary();
        }

        const relPath = current.relDir ? `${current.relDir}/${name}` : name;
        if (inSummary) {
          const bKey = addBucket(current.relDir, ext, 1, bytes);
          if (usageWanted) {
            if (totalFiles <= MAX_USAGE_SCAN_FILES) {
              usageCandidates.push({ relPath, ext, bucketKey: bKey, bytes });
            } else if (usageCandidates.length > 0) {
              usageCandidates = [];
            }
          }
        } else {
          collectedFiles.push({ path: relPath, ext, bytes });
          if (usageWanted && totalFiles <= MAX_USAGE_SCAN_FILES) {
            const sec = capBucketDir(current.relDir, summaryDepthCap);
            usageCandidates.push({ relPath, ext, bucketKey: `${sec}\u0000${ext}`, bytes });
          }
        }
      }
    }
  }

  // Classify files as actively used (entry / static import / string+glob+triage ref)
  // vs unreferenced when directory size stays within MAX_USAGE_SCAN_FILES (15,000),
  // and build the directional dependency/reference graph between files/folders and
  // the surrounding repository.
  let usageStats: UsageSummaryStats | undefined;
  let connections: ConnectionGraphSummary | undefined;
  let summaryUnreferencedFiles: UnreferencedFileEntry[] | undefined;
  if (usageWanted) {
    if (totalFiles <= MAX_USAGE_SCAN_FILES) {
      const idx = await getRepoReferenceIndex(rootInfo.dir, {
        includeBuild,
        forceRefresh: Boolean(options.force),
        scanAbsDir: absDir,
      });
      const stats: UsageSummaryStats = {
        enabled: true,
        entryCount: 0,
        importedCount: 0,
        referencedCount: 0,
        docCount: 0,
        unreferencedCount: 0,
        usedBytes: 0,
        docBytes: 0,
        unreferencedBytes: 0,
        indexMs: idx.buildMs,
        note: 'Static imports, HTML links, Vite globs, template paths, sibling/ambient .d.ts, test snapshots, inline .md/.txt docs, JSON/MD refs, and Aralia orphan-triage ledger',
      };
      const repoPrefix = subpath ? `${subpath}/` : '';

      if (inSummary) {
        const unrefList: UnreferencedFileEntry[] = [];
        for (const row of buckets.values()) {
          row.usedCount = 0;
          row.usedBytes = 0;
          row.docCount = 0;
          row.docBytes = 0;
          row.unrefCount = 0;
          row.unrefBytes = 0;
        }
        for (const item of usageCandidates) {
          const info = classifyFileUsage(`${repoPrefix}${item.relPath}`, idx);
          const row = buckets.get(item.bucketKey);
          if (info.status === 'entry') stats.entryCount++;
          else if (info.status === 'imported') stats.importedCount++;
          else if (info.status === 'referenced') stats.referencedCount++;
          else if (info.status === 'doc') stats.docCount++;
          else stats.unreferencedCount++;

          if (info.status === 'unreferenced') {
            stats.unreferencedBytes += item.bytes;
            if (row) { row.unrefCount = (row.unrefCount || 0) + 1; row.unrefBytes = (row.unrefBytes || 0) + item.bytes; }
            if (unrefList.length < MAX_SUMMARY_UNREF_LIST) {
              unrefList.push({
                path: item.relPath,
                ext: item.ext,
                bytes: item.bytes,
                reason: info.reason,
              });
            }
          } else if (info.status === 'doc') {
            stats.docBytes += item.bytes;
            if (row) { row.docCount = (row.docCount || 0) + 1; row.docBytes = (row.docBytes || 0) + item.bytes; }
          } else {
            stats.usedBytes += item.bytes;
            if (row) { row.usedCount = (row.usedCount || 0) + 1; row.usedBytes = (row.usedBytes || 0) + item.bytes; }
          }
        }
        unrefList.sort((a, b) => a.path.localeCompare(b.path));
        summaryUnreferencedFiles = unrefList;
      } else {
        for (const file of collectedFiles) {
          const info = classifyFileUsage(`${repoPrefix}${file.path}`, idx);
          file.usage = info;
          if (info.status === 'entry') stats.entryCount++;
          else if (info.status === 'imported') stats.importedCount++;
          else if (info.status === 'referenced') stats.referencedCount++;
          else if (info.status === 'doc') stats.docCount++;
          else stats.unreferencedCount++;

          if (info.status === 'unreferenced') stats.unreferencedBytes += file.bytes;
          else if (info.status === 'doc') stats.docBytes += file.bytes;
          else stats.usedBytes += file.bytes;
        }
      }

      const connectionItems = inSummary
        ? usageCandidates.map((u) => {
            const sep = u.bucketKey.indexOf('\u0000');
            return { relPath: u.relPath, sec: sep >= 0 ? u.bucketKey.slice(0, sep) : '(root)' };
          })
        : collectedFiles.map((f) => {
            const slash = f.path.lastIndexOf('/');
            const relDir = slash >= 0 ? f.path.slice(0, slash) : '';
            return { relPath: f.path, sec: capBucketDir(relDir, summaryDepthCap) };
          });

      connections = buildScopeConnections({
        idx,
        subpath,
        items: connectionItems,
        preferGranularity: inSummary ? 'folder' : 'file',
      });
      usageStats = stats;
    } else {
      // Directory on disk exceeds 15,000 files (for example repo root with .agent/ or browser
      // profile caches). Skip per-file classification over those scratch files, but still build
      // the repository Connections graph from the clean indexed source/web/config tree.
      const idx = await getRepoReferenceIndex(rootInfo.dir, {
        includeBuild,
        forceRefresh: Boolean(options.force),
      });
      connections = buildScopeConnectionsFromIndex({
        idx,
        subpath,
        summaryDepthCap,
      });
      usageStats = {
        enabled: false,
        entryCount: 0,
        importedCount: 0,
        referencedCount: 0,
        docCount: 0,
        unreferencedCount: 0,
        usedBytes: 0,
        docBytes: 0,
        unreferencedBytes: 0,
        indexMs: idx.buildMs,
        note: connections.enabled
          ? `Per-file usage skipped above ${MAX_USAGE_SCAN_FILES.toLocaleString('en-US')} files on disk; codebase Connections graph still active (${connections.totalEdges.toLocaleString('en-US')} links).`
          : `Usage & connections skipped above ${MAX_USAGE_SCAN_FILES.toLocaleString('en-US')} files; drill into a smaller subfolder to inspect.`,
      };
    }
  }

  const scanMs = Date.now() - startedAt;

  // Store the completed scan in the short-lived server cache (evicting the oldest
  // entry if the cache reaches capacity) so switching presets feels instant.
  const storeInCache = (res: AssetLensScanResult): AssetLensScanResult => {
    if (scanResultCache.size >= MAX_SCAN_CACHE_ENTRIES) {
      const oldestKey = scanResultCache.keys().next().value;
      if (oldestKey) scanResultCache.delete(oldestKey);
    }
    scanResultCache.set(cacheKey, { result: res, cachedAt: Date.now() });
    return res;
  };

  if (inSummary) {
    const rows = Array.from(buckets.values()).sort(
      (a, b) => a.sec.localeCompare(b.sec) || b.count - a.count || a.ext.localeCompare(b.ext),
    );
    return storeInCache({
      root: rootInfo.key,
      rootLabel: rootInfo.label,
      rootDir: rootInfo.dir,
      subpath,
      fullPath: absDir,
      kind: 'summary',
      requestedMode,
      foldedToSummary,
      summaryDepthCap,
      includeBuild,
      totalFiles,
      totalBytes,
      skippedDirs,
      scanMs,
      scannedAt: new Date().toISOString(),
      cached: false,
      usageStats,
      connections,
      rows,
      ...(summaryUnreferencedFiles ? { unreferencedFiles: summaryUnreferencedFiles } : {}),
    });
  }

  collectedFiles.sort((a, b) => a.path.localeCompare(b.path));
  return storeInCache({
    root: rootInfo.key,
    rootLabel: rootInfo.label,
    rootDir: rootInfo.dir,
    subpath,
    fullPath: absDir,
    kind: 'files',
    requestedMode,
    foldedToSummary: false,
    summaryDepthCap: null,
    includeBuild,
    totalFiles,
    totalBytes,
    skippedDirs,
    scanMs,
    scannedAt: new Date().toISOString(),
    cached: false,
    usageStats,
    connections,
    files: collectedFiles,
  });
}
