# Modularization Workflow

**Status**: canonical instruction for file splits
**Last updated**: 2026-11-25
**Repair surface**: `agora-modularization` (see section 6)

One file holds the procedure. Domain docs hold invariants; this doc holds *how* a split is done and
what proves it. [`AGENTS.md`](../../AGENTS.md) still decides *whether* a split is worth doing.

## MISSION

Split one oversized file into smaller modules without changing behavior, public API or tests.

The contract is exact: the barrel must export EXACTLY what the original did. A split that shortens
a file but widens its API has failed, even if every test passes.

## REQUIRED READING

Read in this order. Stop at the first one that says no.

| Read | To answer |
|---|---|
| [`AGENTS.md`](../../AGENTS.md) — Repo Intent, Risk Priorities | Is this split progress, or cleanup that erases unfinished intent? |
| [`docs/adr/0008-decision-blitz-2026-06-10.md`](../adr/0008-decision-blitz-2026-06-10.md) D6–D8 | Who owns this file's split plan, and which invariants must land first |
| `docs/architecture/domains/<domain>.md` — the "*Split Plan*" section | The seams, regression tests and stop conditions for this file |
| This doc | The procedure and the proof |
| [`tools/agora/AGENT.md`](../../tools/agora/AGENT.md) | Lock, scope and command rules |

There is no `docs/projects/code-modularization-audit/`. That project surface is gone (GG-692); do
not cite it, and do not look for its split plan there.

## EXECUTION STEPS

1. **Scope.** Lock only your packet's files (`node tools/agora/client.mjs lock <paths>`). One file
   per split unless the packet names a family.
2. **Baseline.** Before the first edit, save the two proofs and name the tests you will run:

   ```
   node tools/agora/exportSet.mjs <module> > .agent/exports.before
   node tools/agora/hookOrder.mjs <module> > .agent/hooks.before   # React component or hook only
   ```

3. **Choose the seam** in this order: pure helpers → scheduled/effect processing → reaction
   bridges → compatibility facade. Move code; do not rewrite it.
4. **Move.** Keep the original path as the facade that re-exports the new modules, so no call site
   changes.
5. **Prove the API.** Both diffs must be empty:

   ```
   node tools/agora/exportSet.mjs <module> > .agent/exports.after && diff .agent/exports.before .agent/exports.after
   node tools/agora/hookOrder.mjs <module> > .agent/hooks.after   && diff .agent/hooks.before .agent/hooks.after
   ```

6. **Test, scoped.** Never the full suite:

   ```
   npx vitest run <paths> --pool=threads --testTimeout=60000
   ```

   Include the direct importers of any shared file you touched, capped at about ten. `Test Files N`
   must equal the number of paths you named (WF-G137, WF-G167).
7. **Type, scoped.** `npm run typecheck:files -- <paths>` (WF-G208), not a repo-wide `tsc`.
8. **Report.** The result states line counts before and after, both empty diffs, the test counts,
   the typecheck result, and every export whose signature changed. Do not run the
   dependency-header `--sync`; the orchestrator runs one batched pass per wave (WF-G115).

## CONSTRAINTS

- Preserve behavior, intent and public API. Explain every removal of code, export, import or branch.
- A cut that needs `private` state made `public`, or mixins, is **not** a file cut. Stop and record
  the value-object refactor as the next action; GG-194 is that finding.
- No unrelated cleanup, rename or style work in the same edit. Expansion-first.
- No compensation: no broad type casts, no skipped tests, no weakened assertions to make the split
  pass.
- Tests move with their code. A moved suite keeps every case; a split suite keeps every case.
- If the packet forbids heavy commands, do not start a dev server or a full build for a split.

## DELIVERABLE

One task result, each line carrying real output:

```
split:   <module> <lines before> -> <lines after> (<n> modules)
exports: diff empty
hooks:   diff empty | n/a
tests:   <n> files, <tests passed>, 0 failed
types:   npm run typecheck:files -> 0 errors
changed exports: <none | list>
gaps:    <WF-G ids filed by section 6 | none>
```

## STOP CONDITIONS

Stop and revert at the first of these:

- `exportSet` or `hookOrder` differs, and the difference is not a rename the packet declared.
- Logs, callback counts, target IDs, HP/status mirrors, or phase order differ.
- A test that passed before now fails, or `Test Files` came back short.
- The seam needs new public state, mixins, or a behavior edit to work.

Report the stop with the failing diff. Do not "fix" it by widening the API.

## 6. WORKFLOW-GAP LOOP

This instruction is maintained through [`tools/agora/WORKFLOW_GAPS.md`](../../tools/agora/WORKFLOW_GAPS.md),
not by silent edits. When a split hits friction these steps do not cover, file a row:

```
node tools/agora/client.mjs gap add --project workflow \
  --surface agora-modularization \
  --classification docs \
  --gap "<what this instruction failed to say>" \
  --evidence "<file:line, or the command output>" \
  --why "<what an agent does wrong without it>" \
  --next "Edit docs/guides/MODULARIZATION_WORKFLOW.md section <n>: <the wording to add or change>" \
  --proof "<the check that shows the new wording works>" \
  --suggested-agent <agents.json key> \
  --detected-during "<your task id>"
```

Rules for the loop:

- The row's Next action names a section of this file. A row that cannot name one is not an
  instruction gap; it belongs in the owning domain's `GAPS.md`.
- Land the doc edit and the row's resolution in the same pass, with the diff as evidence.
- Change a rule only by a row that says why the old rule was wrong. No drive-by rewording.
- The beacon is the split bullet in [`tools/agora/AGENT.md`](../../tools/agora/AGENT.md). Change
  this file, not the beacon, unless the pointer itself is wrong.
