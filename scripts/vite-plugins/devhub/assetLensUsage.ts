/**
 * This file classifies files in a scanned repository folder as actively used
 * (entry point, static import/HTML tag, or string/glob/manifest/sibling-.d.ts
 * reference), inline documentation (.md/.txt), or unreferenced runtime/asset
 * files across both code and non-code assets (.png, .glb, .json, .md).
 *
 * Why it exists: AST/import scanners see only static TS/JS import edges, so they
 * miss HTML pages, Vite globs, dynamic JSON manifests, template asset loaders
 * (`assets/${id}.glb`), sibling TypeScript declaration files (`.d.ts`) paired
 * with active source modules, and string-referenced files tracked in Aralia's
 * orphan-triage ledger. Separating inline `.md`/`.txt` notes from unreferenced
 * runtime code keeps the Usage Reach signal focused on genuinely unwired files.
 *
 * Called by: scripts/vite-plugins/devhub/assetLensScanner.ts
 * Depends on: Node built-in fs/promises and path modules only
 */

import fs from 'node:fs/promises';
import path from 'node:path';

// ============================================================================
// Constants & Types
// ============================================================================

export type UsageStatus = 'entry' | 'imported' | 'referenced' | 'doc' | 'unreferenced';
export type ConnectionEdgeKind = 'import' | 'html' | 'glob' | 'ref';

export interface FileUsageInfo {
  status: UsageStatus;
  reason: string;
  referencedBy: string[];
  uses?: string[];
}

export interface ConnectionLink {
  from: string;
  to: string;
  count: number;
  kinds: ConnectionEdgeKind[];
  examples: string[];
}

export interface ExternalAnchor {
  id: string;
  label: string;
  inboundCount: number;
  outboundCount: number;
}

export interface ConnectionGraphSummary {
  enabled: boolean;
  granularity: 'file' | 'folder';
  totalEdges: number;
  withinScopeEdges: number;
  externalInboundEdges: number;
  externalOutboundEdges: number;
  links: ConnectionLink[];
  externalAnchors: ExternalAnchor[];
}

export interface UsageSummaryStats {
  enabled: boolean;
  entryCount: number;
  importedCount: number;
  referencedCount: number;
  docCount: number;
  unreferencedCount: number;
  usedBytes: number;
  docBytes: number;
  unreferencedBytes: number;
  indexMs: number;
  note: string;
}

interface GlobPatternRule {
  baseDirLower: string;
  prefixLower: string;
  suffixesLower: string[];
  recursive: boolean;
  caller: string;
  kind: 'glob' | 'template';
}

interface RawOutboundEdge {
  callerLower: string;
  callerRel: string;
  kind: ConnectionEdgeKind;
  cands: string[];
}

export interface RepoReferenceIndex {
  repoDir: string;
  builtAt: number;
  buildMs: number;
  repoFiles: Map<string, string>; // lower repo path -> canonical repo rel path
  entryFiles: Map<string, string>; // lower repo path -> reason
  entryBasenames: Map<string, string>; // lower basename from rollup inputs / scripts
  staticImports: Map<string, Set<string>>; // target lower repo path -> Set<caller rel path>
  pathRefs: Map<string, Set<string>>; // target lower repo path -> Set<caller rel path>
  basenameRefs: Map<string, Set<string>>; // lower basename -> Set<caller rel path>
  outEdges: Map<string, Map<string, Set<ConnectionEdgeKind>>>; // caller lower -> target lower -> kinds
  inEdges: Map<string, Map<string, Set<ConnectionEdgeKind>>>; // target lower -> caller lower -> kinds
  rawOutbound: RawOutboundEdge[];
  globRules: GlobPatternRule[];
  triageEntries: Map<string, { disposition: string; evidence: string }>;
}

const INDEX_TTL_MS = 15_000;
const MAX_TEXT_FILE_BYTES = 512 * 1024;
const MAX_USAGE_SCAN_FILES = 15_000;

const CODE_TEXT_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const EXTRA_TEXT_EXTS = new Set(['.html', '.htm', '.css', '.json', '.md', '.txt']);

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.cache',
  '.vite',
  'coverage',
  '.playwright-cli',
]);

// Directories excluded during repo-wide caller indexing so huge research dumps,
// agent/metadata dot-folders (.understand-anything, .jules, .claude), prose docs,
// deprecated backups, or build caches never pass as live codebase callers. Direct
// scans inside these folders still index all local text files under that directory.
const REPO_CALLER_SKIP_DIRS = new Set([
  ...SKIP_DIRS,
  'dist',
  'dist-ssr',
  'research',
  'docs',
  'deprecated',
  'docs-site',
  'verification',
]);

// Cache the repo reference index briefly so toggling tabs or presets stays instant.
const indexCache = new Map<string, RepoReferenceIndex>();

// ============================================================================
// Regex Extractors for Imports, HTML Tags, Globs, Templates, and Strings
// ============================================================================

// Match static single-line and multi-line ES imports/re-exports (`import {\n  a,\n} from './x'`),
// dynamic `import()`, CommonJS `require()`, side-effect `import './x'`, and `new URL(..., import.meta.url)`.
const JS_IMPORT_RE = /^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]|new\s+URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/gm;
const HTML_TAG_RE = /\b(?:src|href)\s*=\s*["']([^"'#?]+)(?:[?#][^"']*)?["']/gi;
const CSS_URL_RE = /@import\s+["']([^"']+)["']|url\(\s*["']?([^"')#?]+)(?:[?#][^"')]*)?["']?\s*\)/gi;
// Match Vite import.meta.glob(...) including TypeScript generic type args
// (`import.meta.glob<Mod>(...)`), cast forms (`(import.meta as any).glob(...)`),
// multiline formatting, and single-string or string-array arguments.
const GLOB_CALL_RE = /(?:import\.meta|\(\s*import\.meta\s+as\s+[^)]+\))\.glob(?:Eager)?(?:<[^()]*?>)?\(\s*(\[[\s\S]*?\]|['"`][^'"`]+['"`])/g;
const STRING_LITERAL_RE = /['"`]([^'"`]+)['"`]/g;
// Strip /* ... */ and // ... comments while preserving string/template literals so
// glob paths like '/src/data/creatures3d/plans/*.json' (which contain '/*') are never eaten.
const COMMENT_PRESERVE_STRINGS_RE = /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const TEMPLATE_ASSET_RE = /`([A-Za-z0-9_./-]*?)\$\{[^}`]+\}([A-Za-z0-9_./-]*)`/g;
const QUOTED_TOKEN_RE = /["']([A-Za-z0-9_@./-]+\.[A-Za-z0-9]{1,10})(?:[?#][^"']*)?["']/g;
const MD_LINK_RE = /\]\(\s*<?([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,10})(?:[?#][^)\s>]*)?>?\s*\)/g;

const CODE_CANDIDATE_SUFFIXES = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

// ============================================================================
// Small Path Helpers
// ============================================================================

function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

function normLower(p: string): string {
  const clean = path.posix.normalize(toPosix(p || '.')).replace(/^(\.\/)+/, '').replace(/^\/+|\/+$/g, '');
  return (clean === '.' ? '' : clean).toLowerCase();
}

function cleanSpecifier(raw: string): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^(https?:|data:|mailto:|tel:|javascript:|blob:|about:|#|file:)/i.test(s)) return null;
  return s.split(/[?#]/)[0];
}

// Expand simple brace groups in glob suffixes (e.g. `.{ts,tsx}` -> `['.ts', '.tsx']`)
// so Vite multi-extension globs match every listed extension cleanly.
function expandBraceSuffix(rawSuffix: string): string[] {
  const low = rawSuffix.toLowerCase();
  const m = low.match(/^(.*)\{([^{}]+)\}(.*)$/);
  if (!m) return [low];
  const [, pre, body, post] = m;
  return body
    .split(',')
    .map((part) => `${pre}${part.trim()}${post}`)
    .filter(Boolean);
}

function matchesGlobRule(lower: string, rule: GlobPatternRule): boolean {
  const prefixOk = !rule.prefixLower || lower.startsWith(rule.prefixLower);
  if (!prefixOk) return false;
  const suffixOk =
    rule.suffixesLower.length === 0 ||
    rule.suffixesLower.some((suf) => !suf || lower.endsWith(suf));
  if (!suffixOk) return false;
  if (rule.kind === 'glob' && !rule.recursive) {
    const inner = lower.slice(rule.prefixLower.length);
    if (inner.includes('/')) return false;
  }
  return true;
}

function addToMapSet(map: Map<string, Set<string>>, key: string, val: string) {
  let set = map.get(key);
  if (!set) {
    set = new Set<string>();
    map.set(key, set);
  }
  if (set.size < 12) set.add(val);
}

function addEdgeKind(
  edgeMap: Map<string, Map<string, Set<ConnectionEdgeKind>>>,
  a: string,
  b: string,
  kind: ConnectionEdgeKind,
) {
  let inner = edgeMap.get(a);
  if (!inner) {
    inner = new Map<string, Set<ConnectionEdgeKind>>();
    edgeMap.set(a, inner);
  }
  let kinds = inner.get(b);
  if (!kinds) {
    kinds = new Set<ConnectionEdgeKind>();
    inner.set(b, kinds);
  }
  kinds.add(kind);
}

function resolveCandidatePaths(repoDir: string, fromDirRel: string, spec: string): string[] {
  const cleaned = cleanSpecifier(spec);
  if (!cleaned) return [];

  const results: string[] = [];
  let baseRel: string | null = null;

  if (cleaned.startsWith('@/data/spells/')) {
    baseRel = toPosix(path.posix.join('public/data/spells', cleaned.slice('@/data/spells/'.length)));
  } else if (cleaned.startsWith('@/')) {
    baseRel = toPosix(path.posix.join('src', cleaned.slice(2)));
  } else if (cleaned.startsWith('/Aralia/')) {
    baseRel = cleaned.slice('/Aralia/'.length);
  } else if (cleaned.startsWith('/')) {
    baseRel = cleaned.slice(1);
  } else if (cleaned.startsWith('./') || cleaned.startsWith('../')) {
    const joined = fromDirRel ? path.posix.join(fromDirRel, cleaned) : path.posix.join('.', cleaned);
    if (!joined.startsWith('..')) baseRel = joined;
  } else if (cleaned.includes('/')) {
    // Plain relative path like "assets/races.json" or "captures/foo.png"
    const joined = fromDirRel ? path.posix.join(fromDirRel, cleaned) : cleaned;
    if (!joined.startsWith('..')) results.push(normLower(joined));
    baseRel = cleaned;
  } else {
    // Single filename like "catalog.json" resolved against caller directory
    baseRel = fromDirRel ? path.posix.join(fromDirRel, cleaned) : cleaned;
  }

  if (!baseRel || baseRel.startsWith('..')) return results;
  const baseLower = normLower(baseRel);
  results.push(baseLower);

  const ext = path.posix.extname(baseLower);
  if (!ext) {
    for (const suffix of CODE_CANDIDATE_SUFFIXES) {
      results.push(baseLower + suffix);
      results.push(`${baseLower}/index${suffix}`);
    }
  } else if (['.js', '.jsx', '.mjs', '.cjs'].includes(ext)) {
    const stem = baseLower.slice(0, -ext.length);
    results.push(`${stem}.ts`, `${stem}.tsx`);
  }

  void repoDir;
  return results;
}

// ============================================================================
// Reference Indexing
// ============================================================================

async function tryReadText(absPath: string): Promise<string | null> {
  try {
    const st = await fs.lstat(absPath);
    if (!st.isFile() || st.size > MAX_TEXT_FILE_BYTES) return null;
    return await fs.readFile(absPath, 'utf8');
  } catch {
    return null;
  }
}

async function indexSingleTextFile(
  idx: RepoReferenceIndex,
  absFile: string,
  relPosix: string,
  content?: string,
): Promise<void> {
  const ext = path.posix.extname(relPosix).toLowerCase();
  if (!CODE_TEXT_EXTS.has(ext) && !EXTRA_TEXT_EXTS.has(ext)) return;

  const text = content ?? (await tryReadText(absFile));
  if (text == null) return;

  const dirRel = path.posix.dirname(relPosix);
  const cleanDir = dirRel === '.' ? '' : dirRel;
  const callerLower = relPosix.toLowerCase();

  if (CODE_TEXT_EXTS.has(ext)) {
    // Strip comments while preserving string/template literals so commented-out
    // imports are ignored without accidentally eating '/*' inside glob patterns.
    const stripped = text.replace(COMMENT_PRESERVE_STRINGS_RE, (match, str) => (str ? match : ''));

    for (const m of stripped.matchAll(JS_IMPORT_RE)) {
      const spec = m[1] || m[2] || m[3] || m[4] || m[5];
      const cands = resolveCandidatePaths(idx.repoDir, cleanDir, spec);
      if (cands.length > 0) {
        idx.rawOutbound.push({ callerLower, callerRel: relPosix, kind: 'import', cands });
        for (const cand of cands) {
          addToMapSet(idx.staticImports, cand, relPosix);
        }
      }
    }

    for (const m of stripped.matchAll(GLOB_CALL_RE)) {
      const argText = m[1] || '';
      const patterns: string[] = [];
      for (const sm of argText.matchAll(STRING_LITERAL_RE)) {
        const pat = sm[1];
        if (pat && !pat.startsWith('!')) patterns.push(pat);
      }
      for (const pattern of patterns) {
        // Convert glob pattern relative to caller dir into normalized prefix + expanded suffixes
        const starIdx = pattern.indexOf('*');
        const rawPrefix = starIdx >= 0 ? pattern.slice(0, starIdx) : pattern;
        const rawSuffix = starIdx >= 0 ? pattern.slice(pattern.lastIndexOf('*') + 1) : '';
        const resolvedPrefix = rawPrefix.startsWith('@/')
          ? 'src/' + rawPrefix.slice(2)
          : rawPrefix.startsWith('/')
            ? rawPrefix.slice(1)
            : cleanDir
              ? path.posix.join(cleanDir, rawPrefix)
              : rawPrefix;
        const normPrefix = normLower(resolvedPrefix);
        const baseLower = normLower(cleanDir);
        const finalPrefix = normPrefix ? normPrefix + (rawPrefix.endsWith('/') ? '/' : '') : (baseLower ? baseLower + '/' : '');
        idx.globRules.push({
          baseDirLower: baseLower,
          prefixLower: finalPrefix,
          suffixesLower: expandBraceSuffix(rawSuffix),
          recursive: pattern.includes('**'),
          caller: relPosix,
          kind: 'glob',
        });
      }
    }

    for (const m of stripped.matchAll(TEMPLATE_ASSET_RE)) {
      const rawPrefix = m[1] || '';
      const rawSuffix = m[2] || '';
      if (!rawPrefix && !rawSuffix) continue;
      // Require an explicit folder segment before interpolation, OR keep bare-suffix
      // patterns scoped tightly inside the caller's own folder so `${id}.png`
      // does not falsely mark unrelated images across the whole repository.
      if (!rawPrefix.includes('/') && !rawSuffix.startsWith('.')) continue;
      const resolvedPrefix = rawPrefix.startsWith('/')
        ? rawPrefix.slice(1)
        : cleanDir
          ? path.posix.join(cleanDir, rawPrefix)
          : rawPrefix;
      const normPrefix = normLower(resolvedPrefix);
      const baseLower = normLower(cleanDir);
      const scopedPrefix = normPrefix ? normPrefix + (rawPrefix.endsWith('/') ? '/' : '') : (baseLower ? baseLower + '/' : '');
      if (!rawPrefix.includes('/') && !scopedPrefix) continue;
      idx.globRules.push({
        baseDirLower: baseLower,
        prefixLower: scopedPrefix,
        suffixesLower: [rawSuffix.toLowerCase()],
        recursive: false,
        caller: relPosix,
        kind: 'template',
      });
    }
  }

  if (ext === '.html' || ext === '.htm') {
    for (const m of text.matchAll(HTML_TAG_RE)) {
      const cands = resolveCandidatePaths(idx.repoDir, cleanDir, m[1]);
      if (cands.length > 0) {
        idx.rawOutbound.push({ callerLower, callerRel: relPosix, kind: 'html', cands });
        for (const cand of cands) {
          addToMapSet(idx.staticImports, cand, relPosix);
        }
      }
    }
  }

  if (ext === '.css') {
    for (const m of text.matchAll(CSS_URL_RE)) {
      const spec = m[1] || m[2];
      const cands = resolveCandidatePaths(idx.repoDir, cleanDir, spec);
      if (cands.length > 0) {
        idx.rawOutbound.push({ callerLower, callerRel: relPosix, kind: 'import', cands });
        for (const cand of cands) {
          addToMapSet(idx.staticImports, cand, relPosix);
        }
      }
    }
  }

  // Quoted file references across HTML/JS/TS/JSON (e.g. fetch('catalog.json'), manifest rows)
  for (const m of text.matchAll(QUOTED_TOKEN_RE)) {
    const token = cleanSpecifier(m[1]);
    if (!token) continue;
    const cands = resolveCandidatePaths(idx.repoDir, cleanDir, token);
    if (cands.length > 0) {
      idx.rawOutbound.push({ callerLower, callerRel: relPosix, kind: 'ref', cands });
      for (const cand of cands) {
        addToMapSet(idx.pathRefs, cand, relPosix);
      }
    }
    const base = path.posix.basename(token).toLowerCase();
    // Avoid overly generic root config filenames colliding across unrelated folders
    if (base && base !== 'index.html' && base !== 'package.json' && base !== 'index.ts' && base !== 'index.js') {
      addToMapSet(idx.basenameRefs, base, relPosix);
    }
  }

  // Markdown links (`[label](relative/file.md)`) and inline link paths
  if (ext === '.md') {
    for (const m of text.matchAll(MD_LINK_RE)) {
      const cands = resolveCandidatePaths(idx.repoDir, cleanDir, m[1]);
      if (cands.length > 0) {
        idx.rawOutbound.push({ callerLower, callerRel: relPosix, kind: 'ref', cands });
        for (const cand of cands) {
          addToMapSet(idx.pathRefs, cand, relPosix);
        }
      }
    }
  }
}

async function seedRepoEntryPoints(idx: RepoReferenceIndex): Promise<void> {
  const pkgText = await tryReadText(path.join(idx.repoDir, 'package.json'));
  if (pkgText) {
    idx.entryFiles.set('package.json', 'Root package.json manifest');
    try {
      const pkg = JSON.parse(pkgText);
      const scripts = pkg.scripts || {};
      for (const [scriptName, cmd] of Object.entries(scripts)) {
        if (typeof cmd !== 'string') continue;
        for (const m of cmd.matchAll(/([A-Za-z0-9_./-]+\.(?:[cm]?[jt]s|tsx|jsx|ps1|sh))(?=\s|$|['"&|;])/g)) {
          const p = normLower(m[1]);
          idx.entryFiles.set(p, `npm script "${scriptName}" in package.json`);
        }
      }
    } catch { /* ignore malformed package.json */ }
  }

  // Aralia / Wildkin Vite rollup entries & config files
  for (const cfgName of ['vite.config.ts', 'vite.config.js', 'tsconfig.json', 'index.html']) {
    const cfgText = await tryReadText(path.join(idx.repoDir, cfgName));
    if (cfgText !== null) {
      idx.entryFiles.set(cfgName.toLowerCase(), 'Repository root config / entry file');
      if (cfgName.startsWith('vite.config')) {
        for (const m of cfgText.matchAll(/['"]([A-Za-z0-9_./-]+\.(?:html|[tj]sx?))['"]/g)) {
          const rawTok = normLower(m[1]);
          if (rawTok.includes('/')) {
            idx.entryFiles.set(rawTok, `Rollup/Vite entry in ${cfgName}`);
          } else if (rawTok.endsWith('.html') || rawTok.includes('-entry.')) {
            idx.entryBasenames.set(rawTok, `Rollup/Vite entry in ${cfgName}`);
          }
        }
      }
    }
  }

  // Aralia orphan triage ledger provides pre-computed disposition evidence for src/ files
  const triageText = await tryReadText(path.join(idx.repoDir, 'scripts', 'quality', 'orphan-triage.json'));
  if (triageText) {
    try {
      const parsed = JSON.parse(triageText);
      const entries = parsed.entries || {};
      for (const [fileRel, info] of Object.entries(entries)) {
        const row = info as { disposition?: string; evidence?: string };
        if (row && typeof row.disposition === 'string') {
          idx.triageEntries.set(normLower(fileRel), {
            disposition: row.disposition,
            evidence: row.evidence || row.disposition,
          });
        }
      }
    } catch { /* ignore malformed triage json */ }
  }

  // Wildkin dist/main-app-runtime-assets.json or tools/main-app-assets.mjs explicit runtime assets
  const runtimeAssetsText = await tryReadText(path.join(idx.repoDir, 'dist', 'main-app-runtime-assets.json'));
  if (runtimeAssetsText) {
    try {
      const parsed = JSON.parse(runtimeAssetsText);
      for (const item of parsed.assets || []) {
        if (item && typeof item.path === 'string') {
          idx.entryFiles.set(normLower(item.path), 'Listed in dist/main-app-runtime-assets.json');
        }
      }
    } catch { /* ignore */ }
  }
}

export async function getRepoReferenceIndex(
  repoDir: string,
  options: { includeBuild?: boolean; forceRefresh?: boolean; scanAbsDir?: string } = {},
): Promise<RepoReferenceIndex> {
  const key = `${path.resolve(repoDir).toLowerCase()}::${options.includeBuild ? 1 : 0}`;
  const cached = indexCache.get(key);
  if (!options.forceRefresh && cached && Date.now() - cached.builtAt < INDEX_TTL_MS && !options.scanAbsDir) {
    return cached;
  }

  const startedAt = Date.now();
  const idx: RepoReferenceIndex = {
    repoDir: path.resolve(repoDir),
    builtAt: Date.now(),
    buildMs: 0,
    repoFiles: new Map(),
    entryFiles: new Map(),
    entryBasenames: new Map(),
    staticImports: new Map(),
    pathRefs: new Map(),
    basenameRefs: new Map(),
    outEdges: new Map(),
    inEdges: new Map(),
    rawOutbound: [],
    globRules: [],
    triageEntries: new Map(),
  };

  await seedRepoEntryPoints(idx);

  // Walk repository code/HTML/config directories to index callers even when the user
  // is currently focused inside a nested subfolder (so src/App.tsx -> src/utils/x.ts shows up).
  const queue: string[] = [idx.repoDir];
  const indexedPaths = new Set<string>();

  const walkAndIndex = async (startDir: string, allowSkippedSubtree: boolean) => {
    const q: string[] = [startDir];
    while (q.length > 0) {
      const cur = q.shift()!;
      let entries;
      try {
        entries = await fs.readdir(cur, { withFileTypes: true });
      } catch {
        continue;
      }

      const filesToRead: Array<{ abs: string; relPosix: string }> = [];
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const abs = path.join(cur, entry.name);
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue;
          if (!allowSkippedSubtree && (entry.name.startsWith('.') || REPO_CALLER_SKIP_DIRS.has(entry.name))) continue;
          if (!options.includeBuild && (entry.name === 'dist' || entry.name === 'dist-ssr')) continue;
          q.push(abs);
        } else if (entry.isFile()) {
          const rel = toPosix(path.relative(idx.repoDir, abs));
          const low = rel.toLowerCase();
          // Skip self-referential orphan/debt audit ledgers so SALVAGE-CANDIDATE rows
          // inside the ledger are classified by triage disposition, not text-matched as callers.
          if (low === 'scripts/quality/orphan-triage.json' || path.posix.basename(low).startsWith('orphan-triage')) {
            continue;
          }
          // Record every non-skipped file (including .png/.glb/.json) so extracted
          // import/HTML/asset edges resolve cleanly against actual files on disk.
          if (!idx.repoFiles.has(low)) {
            idx.repoFiles.set(low, rel);
          }
          const ext = path.posix.extname(rel).toLowerCase();
          if (CODE_TEXT_EXTS.has(ext) || EXTRA_TEXT_EXTS.has(ext)) {
            if (!indexedPaths.has(low)) {
              indexedPaths.add(low);
              filesToRead.push({ abs, relPosix: rel });
            }
          }
        }
      }

      for (let i = 0; i < filesToRead.length; i += 24) {
        const batch = filesToRead.slice(i, i + 24);
        await Promise.all(batch.map((f) => indexSingleTextFile(idx, f.abs, f.relPosix)));
      }
    }
  };

  void queue;
  await walkAndIndex(idx.repoDir, false);

  // If the scanned subfolder sits inside an excluded tree (like Wildkin/research or .agent),
  // also index text files inside that target directory so local references still work.
  if (options.scanAbsDir) {
    const relTarget = toPosix(path.relative(idx.repoDir, options.scanAbsDir));
    if (relTarget && relTarget !== '.') {
      await walkAndIndex(options.scanAbsDir, true);
    }
  }

  // Resolve extracted specifiers against known repository files to build exact
  // forward (`outEdges`) and reverse (`inEdges`) dependency adjacency maps.
  for (const raw of idx.rawOutbound) {
    let resolvedLower: string | undefined;
    for (const cand of raw.cands) {
      if (idx.repoFiles.has(cand)) {
        resolvedLower = cand;
        break;
      }
    }
    if (!resolvedLower || resolvedLower === raw.callerLower) continue;
    addEdgeKind(idx.outEdges, raw.callerLower, resolvedLower, raw.kind);
    addEdgeKind(idx.inEdges, resolvedLower, raw.callerLower, raw.kind);
  }
  idx.rawOutbound.length = 0;

  idx.buildMs = Date.now() - startedAt;
  indexCache.set(key, idx);
  return idx;
}

// ============================================================================
// Per-File Classification
// ============================================================================

function getOutboundUses(lower: string, idx: RepoReferenceIndex, limit = 8): string[] {
  const out = idx.outEdges.get(lower);
  const results: string[] = [];
  if (out) {
    // Prefer direct imports/HTML links ahead of loose quoted string refs.
    const ranked = Array.from(out.entries()).sort((a, b) => {
      const pa = a[1].has('import') || a[1].has('html') ? 0 : 1;
      const pb = b[1].has('import') || b[1].has('html') ? 0 : 1;
      return pa - pb || a[0].localeCompare(b[0]);
    });
    for (const [targetLower] of ranked) {
      const canonical = idx.repoFiles.get(targetLower) || targetLower;
      results.push(canonical);
      if (results.length >= limit) return results;
    }
  }
  return results;
}

// Extensions treated as inline documentation rather than unwired runtime code
// when no explicit import, HTML link, glob, or Markdown link points to them.
const INLINE_DOC_EXTS = new Set(['.md', '.txt']);

// Map each TypeScript declaration suffix to the runtime source extensions that
// can own it as a sibling file (e.g. `Foo.d.ts` paired with `Foo.tsx` or `Foo.ts`).
const DECLARATION_SIBLING_EXTS: Array<{ declSuffix: string; sourceExts: string[] }> = [
  { declSuffix: '.d.ts', sourceExts: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx'] },
  { declSuffix: '.d.mts', sourceExts: ['.mts', '.mjs'] },
  { declSuffix: '.d.cts', sourceExts: ['.cts', '.cjs'] },
];

// Check whether a declaration file (.d.ts/.d.mts/.d.cts) sits next to an actively
// used runtime source file of the same stem (e.g. `Foo.d.ts` beside a used `Foo.tsx`).
// Uses a `visited` guard so recursive classification can never loop.
function findUsedDeclarationSibling(
  lower: string,
  idx: RepoReferenceIndex,
  visited: Set<string>,
): string | null {
  for (const { declSuffix, sourceExts } of DECLARATION_SIBLING_EXTS) {
    if (!lower.endsWith(declSuffix)) continue;
    const stem = lower.slice(0, -declSuffix.length);
    for (const srcExt of sourceExts) {
      const siblingLower = `${stem}${srcExt}`;
      const siblingCanonical = idx.repoFiles.get(siblingLower);
      if (!siblingCanonical || visited.has(siblingLower)) continue;
      const siblingInfo = classifyFileUsage(siblingCanonical, idx, visited);
      if (
        siblingInfo.status === 'entry' ||
        siblingInfo.status === 'imported' ||
        siblingInfo.status === 'referenced'
      ) {
        return siblingCanonical;
      }
    }
    break;
  }
  return null;
}

const AMBIENT_DECL_BASENAMES = new Set([
  'vite-env.d.ts',
  'env.d.ts',
  'global.d.ts',
  'globals.d.ts',
  'ambient.d.ts',
]);

// Identify global ambient declaration files (such as `src/vite-env.d.ts` or `src/types/*.d.ts`)
// that TypeScript automatically includes via tsconfig.json without explicit runtime imports.
// Declarations paired with an unwired sibling source file or stale `*.test.d.ts` files are excluded.
function isAmbientDeclaration(lower: string, idx: RepoReferenceIndex): boolean {
  if (!idx.entryFiles.has('tsconfig.json')) return false;
  if (!/\.d\.[cm]?ts$/.test(lower)) return false;
  if (/\.(test|spec)\.d\.[cm]?ts$/.test(lower)) return false;

  // If a matching sibling source file exists (even if unreferenced), this is a sibling
  // module declaration rather than a standalone ambient declaration.
  for (const { declSuffix, sourceExts } of DECLARATION_SIBLING_EXTS) {
    if (!lower.endsWith(declSuffix)) continue;
    const stem = lower.slice(0, -declSuffix.length);
    if (sourceExts.some((srcExt) => idx.repoFiles.has(`${stem}${srcExt}`))) {
      return false;
    }
    break;
  }

  const base = path.posix.basename(lower);
  if (AMBIENT_DECL_BASENAMES.has(base)) return true;
  return /(?:^|\/)types\/[^/]+\.d\.[cm]?ts$/.test(lower);
}

// Match Vitest/Jest snapshot files (`.../__snapshots__/Foo.test.ts.snap`) to their
// owning test suite file (`.../Foo.test.ts`) when that test file is active.
function findSnapshotOwnerTest(
  lower: string,
  idx: RepoReferenceIndex,
  visited: Set<string>,
): string | null {
  if (!lower.endsWith('.snap')) return null;
  const snapMarker = '/__snapshots__/';
  const markerIdx = lower.lastIndexOf(snapMarker);
  if (markerIdx < 0) return null;
  const ownerLower = `${lower.slice(0, markerIdx)}/${lower.slice(markerIdx + snapMarker.length, -'.snap'.length)}`;
  const ownerCanonical = idx.repoFiles.get(ownerLower);
  if (!ownerCanonical || visited.has(ownerLower)) return null;
  const ownerInfo = classifyFileUsage(ownerCanonical, idx, visited);
  if (
    ownerInfo.status === 'entry' ||
    ownerInfo.status === 'imported' ||
    ownerInfo.status === 'referenced'
  ) {
    return ownerCanonical;
  }
  return null;
}

export function classifyFileUsage(
  repoRelPosix: string,
  idx: RepoReferenceIndex,
  visited: Set<string> = new Set<string>(),
): FileUsageInfo {
  const lower = normLower(repoRelPosix);
  visited.add(lower);
  const base = path.posix.basename(lower);
  const ext = path.posix.extname(lower);
  const uses = getOutboundUses(lower, idx);

  // 1. Entry points: HTML pages, root configs, Vite inputs, test files, Wildkin runtime assets
  if (idx.entryFiles.has(lower)) {
    return { status: 'entry', reason: idx.entryFiles.get(lower)!, referencedBy: [], uses };
  }
  if (idx.entryBasenames.has(base)) {
    return { status: 'entry', reason: idx.entryBasenames.get(base)!, referencedBy: [], uses };
  }
  if (ext === '.html' || ext === '.htm') {
    return { status: 'entry', reason: 'Standalone HTML entry page', referencedBy: [], uses };
  }
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(lower)) {
    return { status: 'entry', reason: 'Test suite entry file', referencedBy: [], uses };
  }
  if (/^scripts\/[^/]+\.[cm]?[jt]s$/.test(lower) || /^tools\/[^/]+\.[cm]?js$/.test(lower)) {
    return { status: 'entry', reason: 'Top-level CLI / utility script', referencedBy: [], uses };
  }

  // 2. Direct static code imports or HTML <script>/<img>/<link> references
  const directImporters = idx.staticImports.get(lower);
  if (directImporters && directImporters.size > 0) {
    const callers = Array.from(directImporters).filter((c) => c.toLowerCase() !== lower);
    if (callers.length > 0) {
      return {
        status: 'imported',
        reason: `Imported / linked directly by ${callers[0]}${callers.length > 1 ? ` (+${callers.length - 1} more)` : ''}`,
        referencedBy: callers.slice(0, 6),
        uses,
      };
    }
  }

  // 3. Explicit glob / template literal loaders (e.g. Vite import.meta.glob, `assets/${id}.glb`)
  const globCallers: string[] = [];
  for (const rule of idx.globRules) {
    if (rule.caller.toLowerCase() === lower) continue;
    if (matchesGlobRule(lower, rule)) {
      globCallers.push(`${rule.caller} (${rule.kind})`);
      if (globCallers.length >= 4) break;
    }
  }
  if (globCallers.length > 0) {
    return {
      status: 'referenced',
      reason: `Matched by dynamic pattern in ${globCallers[0]}`,
      referencedBy: globCallers,
      uses,
    };
  }

  // 4. Quoted path tokens & Markdown links
  const pathCallers = idx.pathRefs.get(lower);
  if (pathCallers && pathCallers.size > 0) {
    const callers = Array.from(pathCallers).filter((c) => c.toLowerCase() !== lower);
    if (callers.length > 0) {
      return {
        status: 'referenced',
        reason: `Path referenced in ${callers[0]}${callers.length > 1 ? ` (+${callers.length - 1} more)` : ''}`,
        referencedBy: callers.slice(0, 6),
        uses,
      };
    }
  }

  // 5. Unique non-code filename match in manifests/HTML/code (e.g. gallery.json or image referenced locally)
  const baseCallers = idx.basenameRefs.get(base);
  if (baseCallers && baseCallers.size > 0) {
    const callers = Array.from(baseCallers).filter((c) => c.toLowerCase() !== lower);
    // Prefer callers sitting near the asset directory so common names require locality
    const dirPrefix = path.posix.dirname(lower).split('/')[0] || '';
    const nearby = callers.filter((c) => !dirPrefix || c.toLowerCase().startsWith(dirPrefix.toLowerCase()));
    const picked = nearby.length > 0 ? nearby : callers;
    if (picked.length > 0 && (picked.length <= 4 || nearby.length > 0)) {
      return {
        status: 'referenced',
        reason: `Filename cited in ${picked[0]}${picked.length > 1 ? ` (+${picked.length - 1} more)` : ''}`,
        referencedBy: picked.slice(0, 6),
        uses,
      };
    }
  }

  // 6. Sibling TypeScript declaration files (.d.ts/.d.mts/.d.cts) paired with a used source module,
  // plus global ambient declaration files (vite-env.d.ts, src/types/*.d.ts) included by tsconfig.json.
  const usedSibling = findUsedDeclarationSibling(lower, idx, visited);
  if (usedSibling) {
    return {
      status: 'referenced',
      reason: `TypeScript declaration sibling of used ${usedSibling}`,
      referencedBy: [usedSibling],
      uses,
    };
  }
  if (isAmbientDeclaration(lower, idx)) {
    return {
      status: 'referenced',
      reason: 'Ambient TypeScript declaration included by tsconfig.json',
      referencedBy: ['tsconfig.json'],
      uses,
    };
  }

  // 6b. Vitest/Jest snapshot files (`__snapshots__/<testFile>.snap`) paired with an active test suite.
  const snapOwner = findSnapshotOwnerTest(lower, idx, visited);
  if (snapOwner) {
    return {
      status: 'referenced',
      reason: `Test snapshot owned by ${snapOwner}`,
      referencedBy: [snapOwner],
      uses,
    };
  }

  // 7. Aralia orphan-triage ledger fallback
  const triage = idx.triageEntries.get(lower);
  if (triage) {
    if (triage.disposition === 'BUILD-ENTRY') {
      return { status: 'entry', reason: `orphan-triage: ${triage.evidence}`, referencedBy: ['scripts/quality/orphan-triage.json'], uses };
    }
    if (triage.disposition === 'GLOB-LOADED' || triage.disposition === 'NAME-REFERENCED') {
      return { status: 'referenced', reason: `orphan-triage (${triage.disposition}): ${triage.evidence}`, referencedBy: ['scripts/quality/orphan-triage.json'], uses };
    }
    if (triage.disposition === 'SALVAGE-CANDIDATE') {
      return { status: 'unreferenced', reason: `orphan-triage (SALVAGE-CANDIDATE): ${triage.evidence}`, referencedBy: [], uses };
    }
  }

  // 8. Inline documentation files (.md/.txt) that are not explicitly linked or imported.
  // Classified separately from unreferenced runtime code so READMEs and design notes
  // do not drown real unwired code in Usage Reach counts.
  if (INLINE_DOC_EXTS.has(ext)) {
    return {
      status: 'doc',
      reason: 'Inline documentation file (.md/.txt), separate from runtime code',
      referencedBy: [],
      uses,
    };
  }

  return {
    status: 'unreferenced',
    reason: 'No static import, HTML link, glob, or manifest path reference found in repo',
    referencedBy: [],
    uses,
  };
}

// ============================================================================
// Scoped Dependency & Reference Graph Aggregation
// ============================================================================
// Turns file-to-file edges across the repo into compact, zoom-friendly links
// connecting scanned files/folders both to each other and to external repo
// anchors (e.g. index.html, misc/, scripts/, public/).
// ============================================================================

const EXTERNAL_PREFIX = 'ext:';
const MAX_RAW_FILE_LINKS = 2200;
const MAX_EXTERNAL_ANCHORS = 20;

function toExternalAnchor(repoRel: string, subpath: string): { id: string; label: string } {
  const parts = repoRel.split('/');
  if (parts.length === 1) {
    return { id: EXTERNAL_PREFIX + repoRel, label: repoRel };
  }
  if (subpath.startsWith('src/') && parts[0].toLowerCase() === 'src') {
    if (parts.length === 2) {
      return { id: EXTERNAL_PREFIX + repoRel, label: repoRel };
    }
    const seg = `${parts[0]}/${parts[1]}`;
    return { id: EXTERNAL_PREFIX + seg, label: `${seg}/` };
  }
  if ((parts[0].toLowerCase() === 'reviews' && subpath.startsWith('reviews/')) || parts[0].toLowerCase() === 'public') {
    if (parts.length === 2 && parts[1].includes('.')) {
      return { id: EXTERNAL_PREFIX + repoRel, label: repoRel };
    }
    const seg = `${parts[0]}/${parts[1]}`;
    return { id: EXTERNAL_PREFIX + seg, label: `${seg}/` };
  }
  return { id: EXTERNAL_PREFIX + parts[0], label: `${parts[0]}/` };
}

export function buildScopeConnections(params: {
  idx: RepoReferenceIndex;
  subpath: string;
  items: Array<{ relPath: string; sec: string }>;
  preferGranularity: 'file' | 'folder';
}): ConnectionGraphSummary {
  const { idx, subpath, items, preferGranularity } = params;
  const repoPrefix = subpath ? `${subpath}/` : '';

  const scannedByLower = new Map<string, { relPath: string; sec: string; repoRel: string }>();
  const relToSec = new Map<string, string>();
  for (const item of items) {
    const repoRel = `${repoPrefix}${item.relPath}`;
    scannedByLower.set(repoRel.toLowerCase(), { relPath: item.relPath, sec: item.sec, repoRel });
    relToSec.set(item.relPath, item.sec);
  }

  interface RawPair {
    fromId: string;
    toId: string;
    extFrom: { id: string; label: string } | null;
    extTo: { id: string; label: string } | null;
    kinds: Set<ConnectionEdgeKind>;
    example: string;
  }

  const rawPairs = new Map<string, RawPair>();
  let totalEdges = 0;

  const recordFileEdge = (
    fromRepoLower: string,
    fromRepoRel: string,
    toRepoLower: string,
    toRepoRel: string,
    kinds: Iterable<ConnectionEdgeKind>,
  ) => {
    const fromScan = scannedByLower.get(fromRepoLower);
    const toScan = scannedByLower.get(toRepoLower);
    if (!fromScan && !toScan) return;

    totalEdges++;
    const fromId = fromScan
      ? (preferGranularity === 'folder' ? fromScan.sec : fromScan.relPath)
      : toExternalAnchor(fromRepoRel, subpath).id;
    const toId = toScan
      ? (preferGranularity === 'folder' ? toScan.sec : toScan.relPath)
      : toExternalAnchor(toRepoRel, subpath).id;
    if (fromId === toId) return;

    const key = `${fromId}\u0000${toId}`;
    let entry = rawPairs.get(key);
    const exFrom = fromScan ? fromScan.relPath : fromRepoRel;
    const exTo = toScan ? toScan.relPath : toRepoRel;
    if (!entry) {
      entry = {
        fromId,
        toId,
        extFrom: fromScan ? null : toExternalAnchor(fromRepoRel, subpath),
        extTo: toScan ? null : toExternalAnchor(toRepoRel, subpath),
        kinds: new Set<ConnectionEdgeKind>(),
        example: `${exFrom} -> ${exTo}`,
      };
      rawPairs.set(key, entry);
    }
    for (const k of kinds) entry.kinds.add(k);
  };

  // Deduplicate exact (fromLower -> toLower) pairs across direct edges + globs
  const seenFilePairs = new Set<string>();
  const addUniquePair = (
    fromLower: string,
    fromRel: string,
    toLower: string,
    toRel: string,
    kinds: Iterable<ConnectionEdgeKind>,
  ) => {
    const pKey = `${fromLower}\u0000${toLower}`;
    if (seenFilePairs.has(pKey)) return;
    seenFilePairs.add(pKey);
    recordFileEdge(fromLower, fromRel, toLower, toRel, kinds);
  };

  // 1. Scanned file outbound edges (covers internal->internal and internal->external)
  for (const [low, info] of scannedByLower) {
    const out = idx.outEdges.get(low);
    if (out) {
      for (const [targetLower, kinds] of out) {
        const targetRel = idx.repoFiles.get(targetLower) || targetLower;
        addUniquePair(low, info.repoRel, targetLower, targetRel, kinds);
      }
    }

    // 2. Inbound edges from files OUTSIDE the scanned directory
    const inn = idx.inEdges.get(low);
    if (inn) {
      for (const [callerLower, kinds] of inn) {
        if (scannedByLower.has(callerLower)) continue;
        const callerRel = idx.repoFiles.get(callerLower) || callerLower;
        addUniquePair(callerLower, callerRel, low, info.repoRel, kinds);
      }
    }

    // 3. Glob & template asset loaders matching this scanned file
    for (const rule of idx.globRules) {
      const callerLower = rule.caller.toLowerCase();
      if (callerLower === low) continue;
      if (!matchesGlobRule(low, rule)) continue;
      addUniquePair(callerLower, rule.caller, low, info.repoRel, ['glob']);
    }
  }

  // Collapse file links -> folder bucket links cleanly if dense individual scans exceed cap
  let granularity: 'file' | 'folder' = preferGranularity;
  const linkMap = new Map<string, {
    from: string;
    to: string;
    count: number;
    kinds: Set<ConnectionEdgeKind>;
    examples: string[];
  }>();

  const collapseToFolder = preferGranularity === 'file' && rawPairs.size > MAX_RAW_FILE_LINKS;
  if (collapseToFolder) granularity = 'folder';

  // Aggregate unique pairs into folder links (or keep file links directly)
  const extStats = new Map<string, ExternalAnchor>();
  let withinScopeEdges = 0;
  let externalInboundEdges = 0;
  let externalOutboundEdges = 0;

  for (const pKey of seenFilePairs) {
    const sep = pKey.indexOf('\u0000');
    const fromLower = pKey.slice(0, sep);
    const toLower = pKey.slice(sep + 1);
    const fromScan = scannedByLower.get(fromLower);
    const toScan = scannedByLower.get(toLower);
    const fromRepoRel = fromScan ? fromScan.repoRel : (idx.repoFiles.get(fromLower) || fromLower);
    const toRepoRel = toScan ? toScan.repoRel : (idx.repoFiles.get(toLower) || toLower);

    const extFromInfo = fromScan ? null : toExternalAnchor(fromRepoRel, subpath);
    const extToInfo = toScan ? null : toExternalAnchor(toRepoRel, subpath);

    const fromNode = fromScan
      ? (granularity === 'folder' ? fromScan.sec : fromScan.relPath)
      : extFromInfo!.id;
    const toNode = toScan
      ? (granularity === 'folder' ? toScan.sec : toScan.relPath)
      : extToInfo!.id;

    if (fromScan && toScan) withinScopeEdges++;
    else if (!fromScan && toScan) {
      externalInboundEdges++;
      const cur = extStats.get(extFromInfo!.id) || { ...extFromInfo!, inboundCount: 0, outboundCount: 0 };
      cur.inboundCount++;
      extStats.set(extFromInfo!.id, cur);
    } else if (fromScan && !toScan) {
      externalOutboundEdges++;
      const cur = extStats.get(extToInfo!.id) || { ...extToInfo!, inboundCount: 0, outboundCount: 0 };
      cur.outboundCount++;
      extStats.set(extToInfo!.id, cur);
    }

    if (fromNode === toNode) continue;

    // Look up edge kinds from prebuilt maps / glob check
    const rawKey = `${fromScan ? (preferGranularity === 'folder' ? fromScan.sec : fromScan.relPath) : extFromInfo!.id}\u0000${toScan ? (preferGranularity === 'folder' ? toScan.sec : toScan.relPath) : extToInfo!.id}`;
    const rawEntry = rawPairs.get(rawKey);
    const linkKey = `${fromNode}\u0000${toNode}`;
    let link = linkMap.get(linkKey);
    if (!link) {
      link = { from: fromNode, to: toNode, count: 0, kinds: new Set(), examples: [] };
      linkMap.set(linkKey, link);
    }
    link.count++;
    if (rawEntry) {
      for (const k of rawEntry.kinds) link.kinds.add(k);
    }
    if (link.examples.length < 3) {
      const ex = `${fromScan ? fromScan.relPath : fromRepoRel} -> ${toScan ? toScan.relPath : toRepoRel}`;
      if (!link.examples.includes(ex)) link.examples.push(ex);
    }
  }

  // Keep only the top external anchors if noisy, remapping overflow into a clean bucket
  const sortedAnchors = Array.from(extStats.values()).sort(
    (a, b) => (b.inboundCount + b.outboundCount) - (a.inboundCount + a.outboundCount) || a.id.localeCompare(b.id),
  );
  const keptAnchorIds = new Set(sortedAnchors.slice(0, MAX_EXTERNAL_ANCHORS).map((a) => a.id));
  const finalAnchors = sortedAnchors.slice(0, MAX_EXTERNAL_ANCHORS);

  let links = Array.from(linkMap.values())
    .filter((l) => (!l.from.startsWith(EXTERNAL_PREFIX) || keptAnchorIds.has(l.from)) && (!l.to.startsWith(EXTERNAL_PREFIX) || keptAnchorIds.has(l.to)))
    .map((l) => ({
      from: l.from,
      to: l.to,
      count: l.count,
      kinds: Array.from(l.kinds),
      examples: l.examples,
    }))
    .sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

  void relToSec;
  return {
    enabled: true,
    granularity,
    totalEdges,
    withinScopeEdges,
    externalInboundEdges,
    externalOutboundEdges,
    links,
    externalAnchors: finalAnchors,
  };
}

/**
 * Builds folder-level connections directly from the active repository index
 * (`idx.repoFiles`) without requiring a per-file list over huge cache/research trees.
 */
export function buildScopeConnectionsFromIndex(params: {
  idx: RepoReferenceIndex;
  subpath: string;
  summaryDepthCap: number;
}): ConnectionGraphSummary {
  const { idx, subpath, summaryDepthCap } = params;
  const repoPrefix = subpath ? `${subpath}/` : '';
  const items: Array<{ relPath: string; sec: string }> = [];

  for (const rel of idx.repoFiles.values()) {
    if (repoPrefix && !rel.startsWith(repoPrefix)) continue;
    const relPath = repoPrefix ? rel.slice(repoPrefix.length) : rel;
    const slash = relPath.lastIndexOf('/');
    const relDir = slash >= 0 ? relPath.slice(0, slash) : '';
    let sec = '(root)';
    if (relDir) {
      const parts = relDir.split('/');
      sec = parts.length <= summaryDepthCap ? relDir : parts.slice(0, summaryDepthCap).join('/');
    }
    items.push({ relPath, sec });
  }

  if (items.length === 0) {
    return {
      enabled: false,
      granularity: 'folder',
      totalEdges: 0,
      withinScopeEdges: 0,
      externalInboundEdges: 0,
      externalOutboundEdges: 0,
      links: [],
      externalAnchors: [],
    };
  }

  return buildScopeConnections({
    idx,
    subpath,
    items,
    preferGranularity: 'folder',
  });
}

export function clearUsageIndexCache() {
  indexCache.clear();
}

export { MAX_USAGE_SCAN_FILES };
