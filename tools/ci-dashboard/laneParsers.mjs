/**
 * @file Pure parsers for GitHub Actions CI job logs and test artifacts.
 *
 * WHY THIS FILE EXISTS
 * The CI lanes dashboard (template.html) must show what is wrong per lane,
 * not just red/green. The evidence lives in three awkward places: job logs
 * (timestamped, ANSI-coloured, wrapped), the Vitest JSON artifacts, and the
 * ratchet/budget tools' one-line verdicts. Every extraction rule is here as
 * a pure function of lines/JSON so `laneParsers.test.mjs` can pin the real
 * log shapes without touching the network.
 *
 * DESIGN CHOICES
 * - `cleanLogLine` is the only place that knows about GitHub's log dressing
 *   (leading ISO timestamp, ANSI escapes). Parsers below see plain text.
 * - Parsers never throw on unexpected input: a missing summary yields null
 *   counts, and the dashboard renders "no summary captured" instead of
 *   inventing numbers.
 * - Caps are deliberate (200 lint errors, 25 type errors, 30 annotation
 *   lines). The full log stays one click away in GitHub; this page is a
 *   triage view, not an archive.
 */

const ANSI_RE = /\[[0-9;]*m/g;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/;

/** Strip ANSI escapes and the leading GitHub timestamp from one log line. */
export function cleanLogLine(line) {
  return String(line).replace(TIMESTAMP_RE, '').replace(ANSI_RE, '');
}

/** Clean a whole log blob into an array of plain lines. */
export function toLines(text) {
  return String(text).split(/\r?\n/).map(cleanLogLine);
}

/**
 * Lines GitHub surfaces as step annotations (`##[error]...`) plus the exit
 * code line. These are the closest thing to a lane's own error summary.
 */
export function annotationLines(lines, cap = 40) {
  const out = [];
  for (const line of lines) {
    if (line.startsWith('##[error]') || /Process completed with exit code/.test(line)) {
      out.push(line.replace(/^##\[error\]\s*/, ''));
      if (out.length >= cap) break;
    }
  }
  return out;
}

/**
 * Quality-scan ratchet output, e.g.
 *   Staged production debt (stage intended edits first): {"anyType":314,...}
 *   INCREASE src/components/Worldforge/surveyBrowsingState.ts anyType: 6 > 0
 *   FAIL: 1 production debt increases; baseline was not changed.
 */
export function parseQualityRatchet(lines) {
  let stagedTotals = null;
  const increases = [];
  let failLine = null;
  for (const line of lines) {
    const staged = line.match(/Staged production debt[^:]*: (\{.*\})/);
    if (staged) {
      try { stagedTotals = JSON.parse(staged[1]); } catch { stagedTotals = null; }
    }
    const inc = line.match(/^INCREASE\s+(\S+)\s+(\w+):\s+(\d+)\s+>\s+(\d+)/);
    if (inc) increases.push({ path: inc[1], kind: inc[2], actual: Number(inc[3]), baseline: Number(inc[4]) });
    if (/^FAIL:/.test(line)) failLine = line;
  }
  return { stagedTotals, increases, failLine };
}

const LINT_FILE_RE = /^([A-Za-z]:\\.*|\/.*\.(?:ts|tsx|js|jsx|mjs|cjs))$/;
const LINT_PROBLEM_RE = /^\s*(\d+):(\d+)\s+(error|warning)\s+(.*?)(?:\s{2,}(\S+))?\s*$/;

/**
 * ESLint "stylish" output as printed by GitHub, including the duplicated
 * `##[error]` annotation copies of error lines. The summary line
 * (`3467 problems (24 errors, 3443 warnings)`) is the count of record;
 * per-line rows are deduplicated by (file,line,col,severity,message).
 */
export function parseLint(lines) {
  let summary = null;
  const errors = [];
  const warningsByRule = {};
  const errorsByRule = {};
  const byFile = new Map();
  const seen = new Set();
  let file = null;
  const bump = (f, severity) => {
    const row = byFile.get(f) ?? { file: f, errors: 0, warnings: 0 };
    row[severity === 'error' ? 'errors' : 'warnings'] += 1;
    byFile.set(f, row);
  };
  for (const raw of lines) {
    const line = raw.replace(/^##\[error\]\s*/, '').replace(/^##\[warning\]\s*/, '');
    const s = line.match(/(\d+) problems \((\d+) errors?, (\d+) warnings?\)/);
    if (s) summary = { problems: Number(s[1]), errors: Number(s[2]), warnings: Number(s[3]) };
    const fh = line.trim().match(LINT_FILE_RE);
    if (fh) { file = fh[1]; continue; }
    const p = line.match(LINT_PROBLEM_RE);
    if (!p) continue;
    const rule = p[5] && /^[\w@][\w@/.-]*$/.test(p[5]) ? p[5] : '(no rule)';
    // Dedupe on position+rule, not message: GitHub's ##[error] annotation
    // copies truncate the message, so the same problem appears twice with
    // different text but the same file/line/col/rule.
    const key = `${file}|${p[1]}|${p[2]}|${p[3]}|${rule}`;
    if (seen.has(key)) continue;
    seen.add(key);
    bump(file ?? '(file header not captured)', p[3]);
    if (p[3] === 'error') {
      errorsByRule[rule] = (errorsByRule[rule] ?? 0) + 1;
      if (errors.length < 200) {
        errors.push({ file: file ?? '(file header not captured)', line: Number(p[1]), col: Number(p[2]), message: p[4], rule });
      }
    } else {
      warningsByRule[rule] = (warningsByRule[rule] ?? 0) + 1;
    }
  }
  const files = [...byFile.values()].sort((a, b) => (b.errors - a.errors) || (b.warnings - a.warnings));
  return { summary, errors, errorsByRule, warningsByRule, files };
}

/**
 * Build lane verdict: Vite chunk sizes plus the bundle-budget gate lines
 * (`First-load JS: 11 files, 5840 KiB raw, 1814 KiB gzip (budget 950 KiB gzip).`
 * and the FAIL line that follows it).
 */
export function parseBundle(lines) {
  let verdict = null;
  const chunks = [];
  const firstLoad = [];
  for (const line of lines) {
    const fl = line.match(/^\s*([\d,]+) KiB gzip\s+assets\/([\w.-]+\.js)/);
    if (fl) firstLoad.push({ name: fl[2], gzipKiB: Number(fl[1].replace(/,/g, '')) });
    const v = line.match(/First-load JS: (\d+) files, ([\d,]+) KiB raw, ([\d,]+) KiB gzip \(budget ([\d,]+) KiB gzip\)/);
    if (v) {
      verdict = {
        files: Number(v[1]),
        rawKiB: Number(v[2].replace(/,/g, '')),
        gzipKiB: Number(v[3].replace(/,/g, '')),
        budgetKiB: Number(v[4].replace(/,/g, '')),
      };
      verdict.overKiB = verdict.gzipKiB - verdict.budgetKiB;
    }
    const c = line.match(/assets\/([\w.-]+\.js)\s+([\d,]+(?:\.\d+)?)\s*kB.*?gzip:\s*([\d,]+(?:\.\d+)?)\s*kB/);
    if (c) {
      chunks.push({
        name: c[1],
        rawKiB: Number(c[2].replace(/,/g, '')),
        gzipKiB: Number(c[3].replace(/,/g, '')),
      });
    }
  }
  chunks.sort((a, b) => b.gzipKiB - a.gzipKiB);
  const failLine = lines.find((l) => /FAIL: first-load JS/.test(l)) ?? null;
  return { verdict, failLine, chunks: chunks.slice(0, 20), firstLoad };
}

/**
 * Typecheck lane: full `tsc --noEmit`. Two failure shapes exist — real
 * diagnostics (`path(line,col): error TSxxxx:`) and the CI heap OOM
 * (`FATAL ERROR: Ineffective mark-compacts near heap limit`), where no
 * verdict about the code was reached at all. They must not be conflated.
 */
export function parseTypecheck(lines) {
  const oomLines = lines.filter((l) => /heap out of memory|Allocation failed|Ineffective mark-compacts/.test(l));
  const byCode = {};
  const samples = [];
  for (const line of lines) {
    const m = line.match(/error TS(\d+):/);
    if (m) {
      byCode[`TS${m[1]}`] = (byCode[`TS${m[1]}`] ?? 0) + 1;
      if (samples.length < 25) samples.push(line.trim());
    }
  }
  return { oom: oomLines.length > 0, oomLines: oomLines.slice(0, 3), byCode, samples };
}

/** Strip the runner's checkout prefix from a Vitest result path. */
function shortPath(name) {
  const s = String(name);
  const idx = s.indexOf('src/');
  return idx >= 0 ? s.slice(idx) : s.split(/[\\/]/).pop();
}

/**
 * Vitest JSON reporter artifact (`application-test-results` /
 * `heavy-test-results`). Counts of record are the reporter's own totals;
 * the failed-files list is derived from `testResults` so file counts match
 * the "Test Files N failed" line in the log (the reporter's
 * numFailedTestSuites counts nested suites, not files).
 */
export function parseVitestArtifact(json) {
  const results = Array.isArray(json?.testResults) ? json.testResults : [];
  const failedFiles = [];
  for (const r of results) {
    if (r.status !== 'failed') continue;
    const failedAssertions = (r.assertionResults ?? []).filter((a) => a.status === 'failed');
    const failed = failedAssertions.map((a) => a.fullName ?? a.title ?? '(unnamed test)');
    // First failure line per test (capped): the investigation clusters
    // failures by shared messages (stale mocks, missing files, masked
    // STACK_TRACE_ERROR placeholders) without shipping whole stack traces.
    const samples = failedAssertions.slice(0, 3).map((a) => {
      const raw = String((a.failureMessages ?? [''])[0] ?? '');
      const message = raw.replace(ANSI_RE, '').split('\n').map((s) => s.trim()).filter(Boolean)[0]?.slice(0, 200) ?? '';
      return { name: a.fullName ?? a.title ?? '(unnamed test)', message, masked: raw.includes('STACK_TRACE_ERROR') };
    });
    failedFiles.push({
      file: shortPath(r.name),
      passed: (r.assertionResults ?? []).filter((a) => a.status === 'passed').length,
      failed,
      samples,
      maskedCount: failedAssertions.filter((a) => String((a.failureMessages ?? [''])[0] ?? '').includes('STACK_TRACE_ERROR')).length,
    });
  }
  failedFiles.sort((a, b) => b.failed.length - a.failed.length);
  return {
    totals: {
      tests: json?.numTotalTests ?? null,
      passed: json?.numPassedTests ?? null,
      failed: json?.numFailedTests ?? null,
      pending: json?.numPendingTests ?? null,
    },
    filesFailed: failedFiles.length,
    failedFiles,
  };
}

/**
 * `tsc --extendedDiagnostics` tail (the `Files:` / `Memory used:` /
 * `Check time:` block printed at the end of a completed compile). Used for
 * the optional local probe: a raised-heap run on the dirty tree that
 * measures the program's real memory peak, which CI's OOM log cannot.
 * Missing keys come back null rather than 0 — 0 would read as "measured".
 */
export function parseExtendedDiagnostics(lines) {
  const num = (re) => {
    for (const line of lines) {
      const m = line.match(re);
      if (m) return Number(m[1].replace(/,/g, ''));
    }
    return null;
  };
  const exit = num(/EXIT:(\d+)/);
  return {
    files: num(/Files:\s+([\d,]+)/),
    tsLines: num(/Lines of TypeScript:\s+([\d,]+)/),
    jsonLines: num(/Lines of JSON:\s+([\d,]+)/),
    types: num(/Types:\s+([\d,]+)/),
    instantiations: num(/Instantiations:\s+([\d,]+)/),
    memoryKB: num(/Memory used:\s+([\d,]+)K/),
    checkSec: num(/Check time:\s+([\d.]+)s/),
    totalSec: num(/Total time:\s+([\d.]+)s/),
    exitCode: exit,
    diagnostics: lines.filter((l) => /error TS\d+:/.test(l)).length,
  };
}

/** One-line Vitest summary from a job log, as a cross-check on the artifact. */
export function parseVitestLogSummary(lines) {
  let summary = null;
  for (const line of lines) {
    const f = line.match(/Test Files\s+(\d+) failed \| (\d+) passed \((\d+)\)/);
    const t = line.match(/Tests\s+(\d+) failed \| (\d+) passed(?: \| (\d+) skipped)? \((\d+)\)/);
    if (f) summary = { ...(summary ?? {}), filesFailed: Number(f[1]), filesPassed: Number(f[2]), filesTotal: Number(f[3]) };
    if (t) summary = { ...(summary ?? {}), testsFailed: Number(t[1]), testsPassed: Number(t[2]), testsSkipped: Number((t[3] ?? '0')), testsTotal: Number(t[4]) };
  }
  return summary;
}
