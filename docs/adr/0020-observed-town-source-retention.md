# 0020: Retain observed town geometry alongside its recipe

Date: 2026-11-08

Status: Capture/read contract, actual producer sidecar and guarded normal-save first-observation TownSim custody are implemented and source-qualified. Isolated cross-runtime rendering remains qualified with synthetic mounted provenance. Guarded map/ground/survey/merchant/founder/building-choice reader routing is source-qualified; personality/wealth, history compaction and evolution/legacy reconciliation remain under audit. Native adoption/full reload remains incomplete.

## Context

The same Bagoldberg world/burg/layout recipe yields 39 normalized wards and 289 adapted plots in Node, versus 40 wards and 290 plots in the browser. Neutral traces isolate a tiny input perturbation changing greedy corner simplification, suburb admission and later plot associations. A revision number and numeric plot id cannot recover an accepted historical building. Globally snapping legacy geometry or adding an epsilon would silently rewrite existing towns.

## Decision

Retain both the original normalized engine plan and its already adapted feet geometry. The latter includes the artifact plan, walls, gates, open land, style family and any supplied prop parcels. Reconstructing the adapted geometry from a retained normalized plan would run floating-point filters again. Keep the original Region site, full world seed, burg and layout revision beside these facts.

An observation also retains its timestamp and complete physical-source receipt. Capture requires supplied normalized/adapted SHA-256 signatures matching the content and a valid same-world/burg/layout physical receipt. The physical producer must provide that evidence; the contract does not obtain it or grant adoption authority. Existing physical-source, resident, arrival and save owners remain responsible for admission.

Seal the complete JSON observation with SHA-256. Sort object keys for hashing, preserve array order, reject unsupported/nonfinite/cyclic data and unknown record shapes, and snapshot before asynchronous hashing. Capture/read return detached data so callers cannot poison original evidence. JSON loses shared references; after verifying the ordered flat plots agree with ward plots, restore the engine's documented flat/ward plot aliases without changing JSON facts.

Missing observations remain absent. Unsupported, changed or mismatched observations refuse with the original input untouched. Never regenerate a substitute town, reposition a party or infer a legacy observation from a seed. No current generator, layout default, physical source signature or NPC registry is changed by the observation contract. A source-qualified normal save can now append the first observation through the existing resident capture boundary; native adoption remains unqualified.

Custody uses optional TownSim.observedTownSource beside the existing retained source records. The actual producer supplies a separate sidecar, the mounted resident owner seals it only after complete physical hashing, and normal save admission requires its already admitted resident batch. The first qualified observation remains immutable; identical later town facts reuse it, conflicting facts refuse the whole save. Intentional structural evolution still needs existing history/source-transition admission. Guarded routing now reaches canonical plans, Local bridge/restore, ground builds, map/survey, merchant/founder and building-choice consumers. Remaining personality, history and evolution consumers must be audited before claiming complete coverage.

## Evidence and limits

Sixteen focused cases cover exact JSON round trip, shared-reference restoration, detached returns, asynchronous input mutation, mounted-content mismatch, full-world/burg/layout refusal, malformed/tampered records, unsupported data and the actual retained-world Bagoldberg recipe. Synchronous and asynchronous guarded readers reuse the qualified pure source digest writer and preserve the original WebCrypto fingerprints. Both scoped paths type-check with no errors or suppressed diagnostics. Initial fixture type errors and a restricted scratch-path failure are separate from the passing checks.

In an isolated maintained LocalMapView, the browser reads the Node geometry as 39 wards/289 plots unchanged while its own generator remains at 40/290. Both supplied geometry signatures and the complete observation seal match. Retained → runtime → retained and a full document reload repeat the retained canvas hash exactly. Original browser geometry and the supplied record remain unchanged. These proofs explicitly use a synthetic physical fingerprint; they do not capture or replace Hana's native 40-ward source and do not qualify gameplay admission or save persistence.

The actual producer/guarded normal-save custody wave passes48 distinct affected cases and13 scoped types with zero errors/suppressed diagnostics. Its real worker proof preserves the complete ground digest, and disposable save storage retains the first receipt and stays byte-identical after a conflicting capture. This is source/storage evidence, not a native mounted-save/reload qualification.

The retained-reader wave passes64 distinct cases/seven suites and19 scoped paths with zero errors or suppressed diagnostics, including an exact complete retained ground fingerprint. This is source evidence, not native adoption. Audit the remaining personality/wealth, history-compaction and evolution/legacy readers before claiming complete routing. Preserve complete physical/resident fingerprints and replay the original native journey, ordinary save and full reload before acceptance. The spatial feature producer and whole geography goal remain unadopted/open.
