# Project progress in Planmap

Verified: 2026-11-09 for the Project progress wrapper and canonical-record reader routing.

Planmap's Project progress view embeds the existing ignored project-map snapshot.
Open /Aralia/planmap/index.html?view=project-progress on the current dev server.
The optional focus parameter scrolls to an existing project section; the generic
view shows all panels. The earlier gameplay-flow view remains an alias.

## Owners

public/planmap/project-view.mjs owns the wrapper's opening, focus, background
inertness, Escape and return to the roadmap. The generated .project-map/index.html
is backing cache, with presentation preferences in the same ignored directory.
Neither owns task status, curated feature status, evidence or project intent.
Agora, public/planmap/topics.json and the owning canonical project records retain
their existing authority. See [Planning stack](../../../tools/agora/PLANNING-STACK.md).

If the cache is absent or a server returns its HTML shell, the wrapper shows an
honest unavailable notice and canonical links. It infers no progress. An explicit
focus does not filter peer panels or copy their statuses.

## Canonical records stay readable in the pane

Ordinary primary clicks on same-origin repository Markdown under docs/, tools/
or public/agent-docs/ use the existing Planmap document drawer in index.html.
The wrapper closes and restores the roadmap before calling that reader, so its
background is interactive again. The same routing covers header record links
and ordinary links in the same-origin embedded snapshot. External links, page
anchors and modified clicks keep their existing destinations and behavior.
The existing document bridge chooses local checkout or canonical static-host
content; this adds no document fetcher, status store or reconciler.

The reader opens the owning document. Its existing Markdown renderer does not
navigate document fragments. Closing it returns to the roadmap; Project progress
reopens the snapshot with the saved focus parameter. Collapsed source disclosures
inside a panel must be expanded before their links are interactive.
The existing reader caches document text for the life of the page. Reload
Planmap after canonical records change to review their latest text.

Actual in-app desktop verification opens the Tracker header link and the
expanded dungeon evidence link into this reader. Both owning documents render
beside the roadmap in the same pane. The wrapper's served bytes match disk and
syntax/diff checks pass. Game state and five protected raw saves remain unchanged.
This verifies record navigation, not any gameplay or project-completion claim.
