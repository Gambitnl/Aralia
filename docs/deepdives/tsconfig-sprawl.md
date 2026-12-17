# TypeScript config ownership and CI parity

Verified 2026-12-16 on local Aralia. Agora: agora-0519.45. This is a read-only source audit apart from this document; no compiler settings or thresholds were changed.

## Which lane is authoritative?

- **Full local diagnostics:** `npm run typecheck` → `tsc --noEmit` against root `tsconfig.json` (when run at the repository root). This is the canonical configuration for the application. It has strict checking, ES2022, bundler module resolution, React JSX, JS inclusion, and both `@/*` and the more specific public-spell alias. The roots are `src`, `vite.config.ts`, and `scripts/**/*.ts`; exclusions remain in the base.
- **CI parity:** `.github/workflows/ci.yml` runs `npx tsc --noEmit -p <config>` for each of the three `tsconfig.check-*.json` components/systems/rest shards. Each extends the root and inherits its compiler options/exclusions. This is a resource partition, not three separate standards: CI documents the monolithic check exceeding default Node heap. Imported files are traversed independently of the starting roots, and shared declarations/setup appear in multiple shards.
- **Vite build is not the typecheck:** `npm run build` generates data and runs `vite build`; the workflow's separate Build job also checks first-load bundle size. Application Tests separately run `npm run test:types`, a focused tsd spell API assertion, not a substitute for the shards.
- **Scoped local diagnostics:** `npm run typecheck:files -- <paths>` uses `scripts/typecheck-files.mjs`, creating a temporary project and partitioning diagnostics into target files and imported/out-of-scope files. The domain scripts route through `--domain <config>`, whose parsed start files become the target set. This is intentionally narrower than a clean CI claim.

## Root config inventory

| File | Parsed roots | Real consumer | Compiler options / last source change |
| --- | ---: | --- | --- |
| tsconfig.json | 5,804 | Full local app check and base for all except node | strict; ES2022; bundler; JSX; both aliases. 0183d871a (2026-10-03) |
| tsconfig.check-components.json | 1,798 | Required CI components shard | extends base; noEmit. e8e50cf28 (2026-12-13) |
| tsconfig.check-systems.json | 2,233 | Required CI systems shard | extends base; noEmit. e8e50cf28 (2026-12-13) |
| tsconfig.check-rest.json | 1,791 | Required CI rest shard; other app directories and scripts | extends base; noEmit. e8e50cf28 (2026-12-13) |
| tsconfig.character.json | 184 | npm run typecheck:character; character helpers/data and related hooks | extends base; noEmit. c929d523f (2026-05-28) |
| tsconfig.combat.json | 423 | npm run typecheck:combat; combat hooks/utils, spells and combat systems | extends base; noEmit. c929d523f (2026-05-28) |
| tsconfig.services.json | 167 | npm run typecheck:services; services and selected integration/AI entry points | extends base; noEmit. c929d523f (2026-05-28) |
| tsconfig.world.json | 130 | npm run typecheck:world; world/travel, context and action hooks | extends base; noEmit. c929d523f (2026-05-28) |
| tsconfig.scripts.json | 230 | npm run typecheck:scripts | extends base; ESNext/bundler explicitly repeat base. c04dc6572 (2026-11-02) |
| tsconfig.node.json | 39 | npm run typecheck:node; Vite and roadmap tooling | standalone composite; no explicit strict, no DOM/JSX override, only general alias; ES2022/bundler. c04dc6572 (2026-11-02) |

All ten files parse without diagnostics. None has a TypeScript `references` graph. `extends` shares options; it does not create `tsc -b` projects. The character-atelier tool separately documents a nested eponymous tsconfig that extends the base and is not one of the CI shards.

## Verified overlap and recommendations

The installed TypeScript parser expanded each config from the root using `ts.readConfigFile` and `ts.parseJsonConfigFileContent`. The unique CI shard roots are **5,804**, exactly matching the full root set: missing **0**, extra **0**, with **18** duplicate shard root entries beyond the union. These counts describe the checked local filesystem, not the size of the transitive program, the state of a CI job, or a full diagnostic run. In particular, a new unlisted top-level `src/` directory can be silently omitted by the explicit rest include list.

1. Add a cheap CI root-parity assertion using TypeScript's parser. Fail with the missing and extra relative paths; allow deliberate shared roots. Verify using a fixture with a new root directory. Do not remove the sharding that prevents heap exhaustion.
2. Keep the node/roadmap lane separate and explicitly decide whether to promote it to a required CI check. Its current strictness and alias differences are real; baseline actual diagnostics and document intended differences before toggling either.
3. Keep the domain shortcuts; all six have live package entries. Do not build a solution-style project graph merely to reduce the file count: the domains overlap by intent, and references would impose different project boundaries and output contracts.
