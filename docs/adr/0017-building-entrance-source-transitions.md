# 0017: Preserve resident provenance when admitting a measured entrance

Date: 2026-11-07

Status: Implemented; one normal entrance admission and named save/reload qualified. Complete passage and repaired native feedback remain open.

## Context

The Old Salve's observed three-foot opening cannot contain the measured player's minimum lateral envelope. Replacing an established building would lose the source protected by ADR 0012. Changing the full ground signature alone would also invalidate resident receipts, or falsely attribute old observations and unfinished route cursors to a new source.

## Decision

Retain the original observed building unchanged. Append an optional frozen `entranceRevision` containing a validated width-only plan, its original and resulting plan signatures, and admission time. Readers consume this explicit revision rather than rerunning a future repair recipe. Unsupported structural changes remain separate proposals.

Prepare the original and candidate through the complete production worker. Require exact current source and retained building identity, unchanged terrain and unrelated structures, current resident identities and revisions, and fresh measured player and resident bodies. Preflight closed and open leaf states and the full leaf sweep. The player must be stationary outside the whole building's three-meter margin, with no pending route. The current contract admits only a single-person party; it does not invent other party positions or property permissions.

Commit the entrance and all affected resident source transitions in one existing TownSim transaction. Each transition archives the previous raw resident state, its cause and the next source. Keep history as a linear append-only list; archived snapshots omit that list to avoid recursive growth. Preserve each old position, facing, timestamp, refusal and raw route cursor. An optional observation-source signature identifies its actual original source. It is not permission to relabel an old observation as newly observed.

Read an old route cursor only under the explicitly admitted source history and after revalidating its exact member, date, endpoints and corners. Stop the obsolete mounted generation from accepting motion after commit. A later actual observation may advance the resident normally; the archive is provenance, not another position authority or a rollback source.

Absent revision and history fields retain their legacy meaning. Do not add empty serialized histories, reset residents to schedules, move accepted feet, regenerate households or erase owned contents. Terrain and town-layout provenance remain governed by ADRs 0013, 0015 and 0016.

The review producer must commit this rare source action synchronously before reading the committed GameStore for feedback. It acknowledges only the exact expected plan signature. Ordinary React dispatch followed by an immediate read produced a false refusal after the actual successful admission. This does not change ordinary GameProvider commit semantics or bypass the reducer's fresh body/source guards.

## Evidence and limits

Normal in-app Review and outside Apply admitted shop 57's 4.5-foot opening over the unchanged observed source. The resulting full ground signature is `877813036fa8799271123b7de7fa894bfd642f0392d02d3edb762dbc9fe0221f`. A named normal save, full document reload and explicit Load preserve all 57 whole resident records and transition history, plus eight protected state groups, exactly. The early PLAYING clock advances seven seconds. Normal mounted Open/Close works.

This does not qualify complete entry, furnished circulation, NPC passage, camera comfort or pre-frame rendered hydration. The final newer normal checkpoint has 64 resident records; the named 57-record comparison does not prove post-walk 64-record equality. A real-provider regression reproduces the false-refusal defect before its source repair; repaired native success feedback has not been replayed.

History increases save size. Other structural migrations, multi-person parties, canopy/excavated source admission and unknown historical sources remain separate work. This decision adds no fictional renovation, ownership grant or new persistence database.

Current implementation, native evidence and next action live in the [town/interiors domain](../architecture/domains/town-map.md#a-measured-entrance-now-survives-normal-source-admission-and-reload) and [Gameplay Flow tracker](../projects/gameplay-flow/TRACKER.md).
