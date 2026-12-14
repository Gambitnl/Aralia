import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanLogLine,
  parseBundle,
  parseExtendedDiagnostics,
  parseLint,
  parseQualityRatchet,
  parseTypecheck,
  parseVitestArtifact,
  parseVitestLogSummary,
} from './laneParsers.mjs';

test('cleanLogLine strips the GitHub timestamp and ANSI escapes', () => {
  const raw = '2026-12-04T23:52:14.5390688Z [36;1mStaged production debt[0m';
  assert.equal(cleanLogLine(raw), 'Staged production debt');
});

test('parseQualityRatchet reads staged totals and INCREASE rows', () => {
  const lines = [
    'Staged production debt (stage intended edits first): {"anyType":314,"anyAssertion":46,"eslintDisable":140,"tsIgnore":3,"tsExpectError":0,"tsNoCheck":0}',
    'INCREASE src/components/Worldforge/surveyBrowsingState.ts anyType: 6 > 0',
    'FAIL: 1 production debt increases; baseline was not changed.',
  ];
  const r = parseQualityRatchet(lines);
  assert.equal(r.stagedTotals.anyType, 314);
  assert.deepEqual(r.increases, [
    { path: 'src/components/Worldforge/surveyBrowsingState.ts', kind: 'anyType', actual: 6, baseline: 0 },
  ]);
  assert.match(r.failLine, /FAIL: 1 production debt/);
});

test('parseLint groups errors by file and rule and reads the summary', () => {
  const lines = [
    '/home/runner/work/Aralia/Aralia/src/systems/worldforge/resident/useResidentSource.ts',
    '  82:1  error    "../../../components/World3D/residentSourceDigest" import is restricted from being used by a pattern. systems/ and utils/ must not import components/ or hooks/ (C11). Move the shared piece into systems, utils, or types and re-export it from the old path  no-restricted-imports',
    '##[error]  82:1  error    "../../../components/World3D/residentSourceDigest" import is restricted  no-restricted-imports',
    '/home/runner/work/Aralia/Aralia/src/foo.ts',
    '  51:2  error  Unexpected newline between function and ( of function call  no-unexpected-multiline',
    '  10:5  warning  Unexpected console statement  no-console',
    '? 3467 problems (24 errors, 3443 warnings)',
  ];
  const r = parseLint(lines);
  assert.deepEqual(r.summary, { problems: 3467, errors: 24, warnings: 3443 });
  assert.equal(r.errorsByRule['no-restricted-imports'], 1);
  assert.equal(r.errorsByRule['no-unexpected-multiline'], 1);
  assert.equal(r.warningsByRule['no-console'], 1);
  assert.equal(r.files[0].errors, 1);
});

test('parseBundle reads the budget verdict and ranks chunks by gzip size', () => {
  const lines = [
    'dist/assets/main-Ap19NJj7.js                                3,336.56 kB │ gzip: 1,069.69 kB',
    'dist/assets/vendor-three-CLM0fivc.js                        1,880.31 kB │ gzip: 571.75 kB',
    '   1045 KiB gzip  assets/main-Ap19NJj7.js',
    '    558 KiB gzip  assets/vendor-three-CLM0fivc.js',
    'First-load JS: 11 files, 5840 KiB raw, 1814 KiB gzip (budget 950 KiB gzip).',
    'FAIL: first-load JS is 864 KiB gzip over budget. Find the eager chunk that grew (often a lazy-only library pulled in by a shared chunk); raise bundle-budget.json only on purpose.',
  ];
  const r = parseBundle(lines);
  assert.equal(r.verdict.gzipKiB, 1814);
  assert.equal(r.verdict.budgetKiB, 950);
  assert.equal(r.verdict.overKiB, 864);
  assert.equal(r.chunks[0].name, 'main-Ap19NJj7.js');
  assert.deepEqual(r.firstLoad, [
    { name: 'main-Ap19NJj7.js', gzipKiB: 1045 },
    { name: 'vendor-three-CLM0fivc.js', gzipKiB: 558 },
  ]);
  assert.match(r.failLine, /864 KiB gzip over budget/);
});

test('parseTypecheck separates the heap OOM from real diagnostics', () => {
  const oom = parseTypecheck(['FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory']);
  assert.equal(oom.oom, true);
  const diags = parseTypecheck([
    'src/a.ts(10,5): error TS2322: Type "x" is not assignable to type "y".',
    'src/b.ts(3,1): error TS2307: Cannot find module "./missing".',
  ]);
  assert.equal(diags.oom, false);
  assert.deepEqual(diags.byCode, { TS2322: 1, TS2307: 1 });
  assert.equal(diags.samples.length, 2);
});

test('parseVitestArtifact derives failed files and keeps reporter totals', () => {
  const json = {
    numTotalTests: 10, numPassedTests: 8, numFailedTests: 2, numPendingTests: 0,
    testResults: [
      {
        name: '/home/runner/work/Aralia/Aralia/src/components/World3D/__tests__/PlayerAvatar.test.tsx',
        status: 'failed',
        assertionResults: [
          { status: 'failed', fullName: 'player avatar movement holds position', failureMessages: ['Error: No "gameGarmentOptions" export is defined on the mock'] },
          { status: 'passed', fullName: 'player avatar movement renders' },
        ],
      },
      { name: '/home/runner/work/Aralia/Aralia/src/ok.test.ts', status: 'passed', assertionResults: [] },
    ],
  };
  const r = parseVitestArtifact(json);
  assert.equal(r.totals.failed, 2);
  assert.equal(r.filesFailed, 1);
  assert.equal(r.failedFiles[0].file, 'src/components/World3D/__tests__/PlayerAvatar.test.tsx');
  assert.equal(r.failedFiles[0].failed[0], 'player avatar movement holds position');
  assert.equal(r.failedFiles[0].samples[0].masked, false);
  assert.match(r.failedFiles[0].samples[0].message, /gameGarmentOptions/);
  assert.equal(r.failedFiles[0].maskedCount, 0);
});

test('parseExtendedDiagnostics reads the tsc tail block and counts diagnostics', () => {
  const lines = [
    'src/a.ts(1,1): error TS2322: x',
    'Files:                         8551',
    'Lines of TypeScript:        1776800',
    'Lines of JSON:                96841',
    'Types:                      1414574',
    'Instantiations:             2369126',
    'Memory used:               5787191K',
    'Check time:                 101.46s',
    'Total time:                 123.13s',
    'EXIT:2',
  ];
  const r = parseExtendedDiagnostics(lines);
  assert.equal(r.files, 8551);
  assert.equal(r.jsonLines, 96841);
  assert.equal(r.memoryKB, 5787191);
  assert.equal(r.checkSec, 101.46);
  assert.equal(r.exitCode, 2);
  assert.equal(r.diagnostics, 1);
});

test('parseVitestLogSummary reads the Test Files / Tests lines', () => {
  const lines = [
    ' Test Files  38 failed | 2131 passed (2169)',
    '      Tests  83 failed | 19598 passed | 4 skipped (19685)',
  ];
  const r = parseVitestLogSummary(lines);
  assert.deepEqual(r, { filesFailed: 38, filesPassed: 2131, filesTotal: 2169, testsFailed: 83, testsPassed: 19598, testsSkipped: 4, testsTotal: 19685 });
});
