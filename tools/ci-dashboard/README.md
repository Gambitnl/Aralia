# CI Lanes Dashboard

A static, per-lane view of the `🔒 CI` workflow: one overview page with a
card per lane, and a sub-dashboard per lane showing that lane's actual
problems — not just red/green.

## Open it

Open `ci-lanes.html` in any browser (plain `file://` works; the page fetches
nothing). Routes:

- `#/` — overview: every lane's status on the latest completed CI run, a
  headline per lane, and when CI was last fully green (the deploy lane only
  publishes after a green run, so that date is the live site's freeze point).
- `#/lane/<id>` — that lane's sub-dashboard: recent run history (last 15
  completed runs, hover a block for sha/date/result), then the lane detail:
  - `lint` — error totals, errors by rule, worst files, first errors verbatim
  - `quality` — staged debt totals and the ratchet increases by file
  - `build` — first-load gzip vs the 950 KiB budget (gauge), largest chunks
  - `typecheck` — written in plain language: how much code the checker must
    read through, when it stopped working, how much memory it really needs
    (measured), and a menu of fixes with steps for each
  - `test` / `heavy` — failed/passed totals, failing files, failing test
    names per file (from the Vitest JSON artifacts)
  - `policy` / `validate` / `node-tests` — steps run and verdict
  - `required` — the gate's own error line (the list of failed lanes)
  - `deploy` — publish state and last successful publish

## Refresh the snapshot

```bash
node tools/ci-dashboard/collect.mjs            # latest completed CI run
node tools/ci-dashboard/collect.mjs --run <id> # a specific run
node tools/ci-dashboard/collect.mjs --history 30
```

The collector reads job conclusions and logs via `gh`, downloads the
Vitest artifacts into `.agent/scratch/ci-dashboard/<runId>/` (reused on
re-runs), parses everything with the pure functions in `laneParsers.mjs`,
and rewrites `ci-lanes.html` + `ci-lanes-data.json`. It needs `gh`
authenticated for `Gambitnl/Aralia`.

## Tests

```bash
node --test tools/ci-dashboard/laneParsers.test.mjs
```

Fixtures are shaped like the real Dec 2026 log lines (ratchet output,
ESLint stylish + GitHub annotations, bundle-budget verdict, tsc OOM,
Vitest JSON). If GitHub changes its log dressing, the parsers are the
single place to fix.

## Why not the existing dashboards?

The Agora dashboards answer agent/coordination questions (board, colony,
environments, decisions, workflow map), Planmap tracks roadmap health,
and the Dev Hub visualizes code. None of them read CI runs. GitHub's own
Actions UI is per-lane raw logs; this page is the cross-lane triage view
on top of the same run, with the parsing done once instead of per visit.
