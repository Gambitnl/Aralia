# 0018: Preserve numeric feature ids and add explicit source ownership

Date: 2026-11-08

Status: Identity and replay support implemented and source-qualified. Generation adoption, legacy-source manifests and native source admission remain open.

## Context

Local windows currently seed individual plants from their selected parent and rounded center. The same terrain can contain unrelated vegetation in two overlapping windows. Fixed-window candidates reduce that ambiguity, but combining them produces duplicate numeric ids. Those ids already select plant variants, saved feature edits and targetable world objects. Renumbering a retained source would change its scenery and identities.

## Decision

Keep every legacy numeric id, seed path, generation recipe and saved record unchanged. Add an optional immutable `ownerKey` to explicitly owned features. Its primary identity is the owner/id pair; its numeric variant id remains unchanged. Legacy features omit the owner and retain the exact target spelling `feature:<id>`. Owned targets encode the pair with JSON, so punctuation cannot create an ambiguous concatenation.

A composed Local view explicitly declares its `featureOwners`, including sources whose current crop contains no features. Inspection and delta replay must never invent this declaration for an old artifact. The ground adapter carries ownership only when present; an unowned ground feature acquires no extra serialized property.

Owner keys are opaque to replay. The eventual source producer must namespace them by the full world identity and explicit recipe revision, independently of the inspecting parent. This decision does not supply or admit that producer; a string from a preview is not authority to enroll a saved source.

Keep operation version 1 as the default for existing writers. It retains artifact-path routing and operates only on unowned features. A version 1 record that tries to introduce ownership is skipped with a warning, retaining the original record.

Opt-in operation version 2 is feature-only. Its envelope names `featureOwnerKey` and the canonical owner/id entity key. The authoring artifact path remains evidence; replay routes through the declared owner rather than the current view path. Causal order is shared across authoring crops. Removal, state and replacement affect only that owner/id pair. Additions outside a view remain saved and appear in their containing crop. Malformed ownership, identity, position or operation kind is skipped with a warning. Older readers reject operation version 2 rather than silently applying its numeric id to a different plant.

The existing JSON envelope remains version 1 and retains every record, including skipped records. No new database, migration or default placement profile is introduced.

## Evidence and limits

Focused replay tests cover colliding ids, overlapping crops, source declaration, causal ordering, legacy behavior, malformed records and serialization. The real Local-to-Ground-to-targetable-object bridge preserves three distinct targets sharing numeric id 7, including the exact legacy target key.

An ignored retained-world candidate has 11,957 features and 244 duplicate numeric ids. Owner/id keys are all distinct; one version 2 removal removes exactly the same shared plant in two views. The accepted source, all accepted legacy features, complete original input and both supplied views remain unchanged. Hana's existing Region, Local, address and input hashes match the earlier preservation checkpoint.

This does not adopt the candidate scatter or alter existing worlds. A canonical cross-parent producer, world/source revision, conflicting historical source policy, legacy-edit projection and actual-arrival/resident-source admission still need implementation and native verification. Adding owner metadata to an accepted old source would change its structural signature and is expressly outside this decision. The whole geography objective remains open.

Current implementation and verification live in the [World Map domain](../architecture/domains/world-map.md) and the [Gameplay Flow tracker](../projects/gameplay-flow/TRACKER.md).
