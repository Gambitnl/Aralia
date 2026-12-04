# 0019: Build spatial feature ownership independently of the inspecting window

Date: 2026-11-08

Status: Opt-in producer implemented and source-qualified; isolated 2D overlap, return, revisit and document reload checked. No gameplay, default profile, saved manifest or physical-source adoption.

## Context

Two overlapping Local recipes can place unrelated plants at the same world position. ADR0018 supplies stable owned identities and edit replay, but it does not choose the owning geography. Replacing retained plants with a new recipe would erase accepted scenery and invalidate target identities.

## Decision

The explicit candidate producer uses fixed global 3,000-foot tiles. A tile's recipe names the full world seed, terrain-source revision, tile coordinates, nearest atlas cell at its fixed center, and biome profile. The inspecting parent, party and camera are not recipe inputs. Existing atlas hit testing and this producer share one nearest-site rule, including lowest-cell-id boundary ties. Candidate biome profiles come from intersecting Voronoi bounds; each generated feature is filtered by the biome at its actual world point. Tile centers never request a settlement dry floor.

Reuse existing Region and Local generators. Keep their existing defaults, old paths, numeric variant ids and accepted artifacts unchanged. The bounded cache holds derived copies; callers cannot mutate it through returned features. This is an opt-in feature projection, not a new terrain or town-plan producer.

Explicit retained original receipts overlay the candidate inside their exact original bounds. Replay original unowned edits against each original source before projection. Validate lineage, full world, terrain revision, ids and bounds. Preserve the supplied source order: identical overlaps coalesce under the first existing owner, while contradictory overlaps refuse composition and retain both originals. Appending an identical source cannot replace an existing owner. This projection adds ownership only to detached copies; it does not relabel an accepted physical source.

Future admission must persist and validate the ordered manifest, complete source fingerprints and resident/NPC lineage through the existing arrival/save owners. This ADR does not authorize that admission. Existing source signatures include features; adding ownership can change a signature even when every point remains exact. A candidate namespace alone cannot certify generator compatibility across runtimes or future code changes.

## Evidence and limits

Seventy-six distinct affected cases in five suites cover synthetic ownership/boundaries, real retained Bagoldberg, nonempty inland3033, an actual coastal biome edge, the maintained atlas renderer and existing cell-addressed entry. The six changed paths have clean scoped types. Initial empty natural Bagoldberg overlap and optional-biome fixture failures remain in ignored proof.

Actual maintained LocalMapView rendering preserves 11,689 shared retained features and 16,308 shared inland features through A/B/A/B and full document reload. Each frame's revisit crop repeats exactly. Between the two frames, a retained forest crop differs in four of 57,600 pixels by at most one channel level; the inland crop differs in 41,346 pixels by at most five levels. The existing raster normalizes shading per Local extent, so pixel equality across windows is not claimed.

A separate compatibility check finds 290 browser town plots versus 289 Node plots for the same retained recipe. Terrain, features, streets, gates, courtyards, civic grounds and town identity match; town plots do not. Neither result replaces a native source. Resolve this owning-project gap before treating a regenerated complete source as portable authority. These checks do not qualify native travel, interiors, shoreline joins, saved producer admission or the whole geography objective.
