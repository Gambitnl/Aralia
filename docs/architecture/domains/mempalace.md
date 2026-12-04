# MemPalace (local search memory)

Verified: 2026-11-05 against mempalace 3.8.0, `repair-status`, `repair --dry-run`, and a read-only SQLite scan of the palace and its backups.

MemPalace is a local ChromaDB store that agents search for old code, docs and decisions. It holds **repo files only**. It holds no conversation transcripts (GG-666).

## Current state

- **Package:** Python `mempalace` 3.8.0 with chromadb 1.5.9. The bare `mempalace` command is not on the PATH. Use `python -m mempalace <command>`.
- **Palace:** `C:\Users\Gambit\.mempalace\palace` (about 1.8 GB). Config: `C:\Users\Gambit\.mempalace\config.json` and `F:\Repos\Aralia\mempalace.yaml` (wing `aralia`).
- **Collections:** `mempalace_drawers` (194,996 drawers on 2026-11-05) and `mempalace_closets` (11,139).
- **Sources:** every drawer `source_file` is under `F:\Repos` (the Aralia repo, its `.worktrees`, and two old dashboard repos). No drawer comes from a `.jsonl` transcript or a chat export.
- **MCP:** the `mempalace_*` MCP tools search the same palace.

## What the palace does not hold

AGENTS.md says the palace holds all past Claude Code and Codex transcripts. That is not true. A scan on 2026-11-05 found no transcript drawers in the live palace or in any backup back to 2026-08-29. Do not use MemPalace to recover a lost session. `python -m mempalace mine <dir> --mode convos` exists, but no scheduled job runs it.

## Health check

1. Run `python -m mempalace repair-status`. It is read-only and never opens a chromadb client. It compares the SQLite row count with the HNSW element count for each collection.
2. Read the status line. "OK" with a small divergence is normal flush lag. On 2026-11-05 the divergence was 141 drawers and 70 closets, both OK.
3. Look for a `.drift-<timestamp>` folder in the palace. None existed on 2026-11-05.

The skill `.codex/skills/mempalace-hnsw-drift-quarantine/SKILL.md` covers the automatic quarantine message that a mine can print.

## Repair

`python -m mempalace repair --dry-run` prints the plan and changes nothing. The default (legacy) mode plan on 2026-11-05:

1. Copy the palace to `C:\Users\Gambit\.mempalace\palace.backup`.
2. Delete the live `mempalace_drawers` collection and re-file all rows through a staged temp collection. It aborts if extraction returns fewer rows than SQLite holds (#1208 guard).
3. Rebuild FTS5 and VACUUM `chroma.sqlite3`.

A real repair rewrites the whole collection. Run it only when `repair-status` shows a fault, and only with Remy's approval (board task agora-2e50.2).

## Backups

Backups live on G:, not beside the palace: `G:\CDriveOffload\Users\Gambit\.mempalace-backups\`.

- `palace.pre-dryrun-20261105-150927`: full copy of the live palace before the 2026-11-05 dry run.
- `palace.pre-rebuild-20260829-221211` and `palace.recovered-20260829-230000`: the 2026-08-29 rebuild pair. Keep them.
- `palace.partial-pre-v380-activation-20260830-122930`: a partial copy (2,000 rows).

Make a backup with `robocopy <palace> <backup> /E /COPY:DAT`, then rerun with `/L` and confirm zero differences. For a read-only scan, open the backup copy of `chroma.sqlite3` with `?mode=ro`, not the live file.

## Known warnings

- Each search prints `EmbedderIdentityUnknownWarning`: the drawers collection has no recorded embedder, so the CLI assumes `minilm`. Do not run `palace set-embedder` until someone confirms the original model.
