# 0021: Retain the entered dungeon source beside expedition progress

Date: 2026-11-09

Status: Implemented and source-qualified. Actual legacy mismatch refusal and save preservation are verified in the in-app browser. Newly entered source-backed gameplay/save/reload and recovery of Sana's historical source remain incomplete.

## Context

Sana's saved map retains 1686 known cells; the current browser source places 179 on nonfloor tiles. The Node source fails 875 marks, including the entrance. Identical province-sort input and RNG state consume different native comparator calls across engines, changing downstream source inputs. This proves a current generation instability, not the historical origin of Sana's extra marks. A seed alone cannot authorize replacement geometry or occupants.

## Decision

Keep an optional versioned immutable source on the existing expedition record. On a new ordinary entry, retain the complete existing three-page stack, full world seed and canonical dungeon identity. Preserve all plan facts, including history, inhabitants, objects and rewards. Serialize the four typed arrays as number arrays and restore detached runtime copies. Validate identity, shape and a stable key-order-independent checksum before reading. The checksum detects accidental inconsistency; it is not a security signature.

All existing entry, level, resume, combat-return and object/reward readers use the retained source when present. Invalid or conflicting source refuses rather than falling back to generation. Progress, visits, injuries, discoveries, accepted encounters and claimed rewards remain in their existing ledger owners. Future intentional structural changes must use explicit accepted deltas or a qualified transition; this baseline is not permission to erase consequences.

Capture no legacy source on load or revisit. A legacy recipe may be used only through existing compatibility checks; it does not become historical provenance. Check remembered floors and accepted landing before normal load adopts the Chronicle or publishes campaign state. Keep unreadable or incompatible saves intact and explain the refusal. Retreated legacy sites are checked on actual revisit, and terminal Game Over records retain their existing reading path.

## Evidence and limits

85 distinct affected cases across16 suites pass, and20 changed paths type-check with zero errors or suppressed imported diagnostics. Existing journey/combat fixture failures were missing browser Web Locks; the existing fixture repairs them without changing production save admission. Integration fixtures do not establish earned native victories.

One real-entry disposable world42 receipt is666699 bytes. All three complete plans and the signature survive Node-to-in-app-browser transport exactly; typed arrays are restored, tampering refuses and no discovery or reward is granted. The complete stack increases save size; one fixture is not a general storage budget.

The actual in-app normal Load of latest Sana8877 autosave displays the historical source mismatch. All five raw stored rows remain byte-exact after refusal and full document reload, with no party or3D canvas mounted. This verifies preservation/refusal, not source recovery or new source-backed play. The complete clue-to-expedition-to-return goal, historical179-mark source, new-entry persistence, victories, retreats, revisits, failures and town consequences remain open.

See [Dungeon expeditions](../architecture/domains/dungeon-expeditions.md#retained-entered-source-and-ordinary-load-admission) and [GF-G84](../projects/gameplay-flow/GAPS.md#gf-g84-in-app-saved-map-source-mismatch).
