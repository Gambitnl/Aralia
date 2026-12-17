# Agora Colony (development-work projection)

Verified: 2026-12-07 (milestone 6: Time & World Events is the ninth region, drawn
as a small island off the south-east coast with a compact two-building interior.
Every Time room names a symbol that its first reference actually exports, and the
day-boundary call site is the reducer. R6 is backed by the MapPane season-contract
import and points consumer -> provider (World Exploration -> Time & World Events),
like R1-R4; R5 is now labelled a routing rule rather than an import. The world map,
six roads, replay, live feed, static copy and Offline state remain. Milestone 3
had proven the fresh-claim courier on the isolated fixture feed; no real mapped
claim was observed on the operating board. Three domains remain disclosed as
unmapped. Owner review of the island and its zone is pending)

## What this is

`/dashboard/colony.html` on the Agora daemon (`http://127.0.0.1:4319`) opens on a
top-down world map: nine real architecture domains drawn as provinces or islands,
with Agora off the eastern coast as an orchestration hub. Four regions have a
floor plan - World Exploration (four buildings), Character Creation (three),
Tactical Combat (three plus the Agora transit plate) and Time & World Events (two)
- and one World map action returns to the province the reader left. Time & World
Events stands on its own small island rather than being crammed into the mainland.
It is a **read-only projection**.
It renders real repo structure and reads live work from the existing Agora feed;
it is not a second task board, status store or roadmap.

It is deliberately separate from the Workflow visualizer
(`workflow.html` / `workflow.mjs` / `workflow-data.mjs`), which remains the static
"how the machine works" reference. The colony answers "where is the work right
now" and never edits the workflow page.

## Mapping model

The map uses one consistent vocabulary, and the vocabulary is the product:

| Concept | On the map |
|---|---|
| Architecture domain | a province or island on the world map (Tactical Combat, Character Creation, World Exploration, Settlements & NPCs, Inventory & Trade, Spells & Rituals, Quests & Puzzles, Dungeons & Depths, Time & World Events) |
| Verified dependency | a numbered road (`R1`-`R6`), backed by one import line or one routing rule |
| Orchestration hub | Agora, an island with exactly one road into the mainland |
| Feature | a plate inside a region (World Exploration, Character Creation, Tactical Combat, Time & World Events, Agora transit hub) |
| Subfeature / system | a building (Movement, Initiative, Reactions; Handoff Depot, Lock Registry, Presence Watch) |
| Stable subsystem | a room (Turn Order, Opportunity Fire, File Locks, ...) |
| Core file | an inspectable reference listed in the room inspector |
| Handoff | a parcel token waiting at the hub pad |

Room files are a reference set, not a claim of complete coverage. A subsystem
that outgrows its listed files should add references rather than rename the room.

## The world map (front door, milestone 4)

`WORLD` in the data module is the macro map: a coastline, a province polygon per
domain (or a `land` polygon for an island region), terrain motifs, six roads and an
off-shore hub. It is pure data, so the
test suite can check it without a browser. Every region carries:

- `owns`: two or three plain sentences about the subsystem it is responsible for.
- `files`: five or six anchor paths under `src/`, all of which must exist.
- `docs`: one or two files under `docs/architecture/domains/`.
- `interior`: the plate id, or `null`. Four regions have one: `world-exploration`
  (`world`), `character-creation` (`creator`), `tactical-combat` (`tactical`) and
  `time-events` (`time`).

Clicking a region reads it out in the inspector: what it owns, its source
references and its architecture docs. Regions without an interior say so twice -
on the map (`region · no interior`) and in the inspector as a caveat - rather
than showing made-up buildings. An interior region opens only its own plates, and
the header offers `← World map` to return to that province. A fresh live claim,
the scripted replay and a recorded trace all open the courier's interiors
automatically, because that is where the courier and the stop chips are drawn.

**Roads are evidence, not intent.** Each road stores the exact file, line and
source text it stands for; `colony.test.mjs` re-reads that line in the checkout
and fails when the import moves or disappears. The inspector prints the path,
the line number and the statement. Each road also declares its evidence `kind`,
and the inspector names it: six roads, five imports and one routing rule.

| Road | Kind | Reads | Evidence |
|---|---|---|---|
| R1 World Exploration → Dungeons & Depths | import | the atlas overlays the dungeon danger field | `src/components/Worldforge/atlasSvg/political.ts:27` |
| R2 Tactical Combat → Character Creation | import | combat pools are character resources | `src/utils/combat/archfeyUtils.ts:29` |
| R3 Quests & Puzzles → Inventory & Trade | import | a lock is opened with an item you carry | `src/components/puzzles/LockpickingModal.tsx:18` |
| R4 Quests & Puzzles → Character Creation | import | puzzle checks read the character record | `src/components/puzzles/LockpickingModal.tsx:17` |
| R5 Agora → Tactical Combat | routing | a claim lands only in a room its recorded file names | `tools/agora/dashboard/colony-live.mjs:167` |
| R6 World Exploration → Time & World Events | import | the world map prices travel with the season contract | `src/components/MapPane.tsx:92` |

A road means one recorded source line in one direction: an import, or the routing
function that decides where a claim lands. Import roads point consumer -> provider,
and R6 follows that rule; it crosses R5 between nodes, so the shared stretch reads
as an overpass rather than a junction. It is not a build order, a measure of
coupling or a claim about freshness, and the inspector says so. The legend says
"one recorded source line" for the same reason: R5 is not an import.

### The four interiors (milestones 5-6)

The zones are drawn from the same modules their domain docs name, and the test
suite re-checks every referenced path. None of the three non-courier zones has a
receiving pad: a zone is entered from the province, not couriered to, so `pad` is
`null` and the pad contract applies only to the two courier plates.

| Zone | Buildings | Rooms (entry points) |
|---|---|---|
| World Exploration | Atlas Forge, Travel Graph, Field Station, World Stage | world-generator (`worldforge/generate.ts`), region-forge (`region/generateRegion.ts`), route-terrain (`travel/routeTerrain.ts`), atlas-graph (`travel/atlasTravelGraph.ts`, `knownPorts.ts`), map-pane (`MapPane.tsx`), hidden-places (`discovery/hiddenPlaces.ts`), streamed-world (`world3d/chunkStreamer.ts`), terrain-sampling (`world3d/chunkSampler.ts`) |
| Character Creation | Creation Hall, Assembly Works, Record Office | step-flow (`CharacterCreator.tsx`), step-gates (`config/sidebarSteps.ts`), creator-state (`state/characterCreatorState.ts`), assembly (`hooks/useCharacterAssembly.ts`, `characterAssembly.ts`), starting-kit (`buildStartingLoadout.ts`), spell-slots (`spellSlotProgression.ts`), character-record (`types/character.ts`), sheet (`CharacterSheetModal.tsx`) |
| Time & World Events | Clockworks, Event Dispatch | game-clock (`timeUtils.ts` · `formatGameTime`), calendar (`CalendarSystem.ts` · `getGameDateStruct`), time-readout (`TimeWidget.tsx` · `TimeWidget`), seasons (`seasonContract.ts` · `getSeasonalTravelCostMultiplier`), world-events (`WorldEventManager.ts` · `processWorldEvents`, called by `worldReducer.ts:683`), day-boundary (`worldReducer.ts` · `ADVANCE_TIME`) |

Interior `links` are courtyard paving. They carry no `reads` and no `evidence`,
and a test refuses both, so a decorative path can never be cited as a dependency.
Roads (`R1`-`R6`) remain the only evidence-bearing edges.

**The Time rooms name symbols, not folders.** A room may declare `symbol` and, when
it is consumed elsewhere, `calledBy`. The test suite opens `files[0]` and requires
the symbol to appear in it, so a room cannot be backed by a folder that merely
exists. The day-boundary room records the reducer that actually calls
`processWorldEvents` on a new day; the seasons room records the multiplier MapPane
imports. Neither is an unused integration.

**The island is a real island.** `time-events` declares the same polygon as
`shape` and `land`; the renderer paints its own land, texture, wash and rim because
the mainland pass is clipped to `WORLD.coast`. The tests require the anchor to sit
on the island, every vertex to be off the mainland, and its bounds to be disjoint
from Agora's island. No ninth province was carved out of an existing domain.

### What the map leaves out

`WORLD.unmapped` names three domains the map does not draw: Crime & Intrigue,
Rest & Recovery, and Save & Load. Each carries a reason and a real domain doc,
re-checked by the test suite. This is disclosure, not a promise that the three
provinces are the whole repository. The page shows them in
a closed `Not on this map` disclosure under the legend. This is disclosure, not a
backlog: it exists so the atlas cannot be mistaken for complete coverage.

**The hub stands apart.** Agora is not a game domain, so it is an island rather
than a province. Its one drawn road enters Tactical Combat because that is the
only region with a receiving pad and an authored courier route. `locateWork` does
map a task file to any room in any plate, so a claim naming a World Exploration,
Character Creation or Time & World Events file is placed in that room as a marker;
it is not couriered, and no road is drawn for it. An unrouted claim stays at the hub instead of being
guessed into a region.

## Layout source and data flow

`tools/agora/dashboard/colony-data.mjs` is the single source of geometry and
copy. It is pure ES module data (no DOM, no fetch, no clock), which is what lets
`colony.test.mjs` verify the map without a browser. The renderer
(`colony.mjs`) draws a static tile layer once per plate and animates only the pad
pulse, torch flicker, token bob and the replay.

## The replay (milestone 2)

`REPLAY` in the data module is a hand-authored timeline, not a simulation. It
drives one courier from Intake Desk, down the depot corridor and through Pad
Hall, onto the sending pad; the jump is drawn as a light column on the sending
pad and a matching flare on the receiving pad; the courier then crosses the plaza
and enters Movement by its door to stand in Step Planner.

Three properties are enforced rather than intended:

- **No wall clipping.** `hubPath` and `tacticalPath` are tile waypoints. A test
  floors every point along each straight run and requires the tile to be plaza,
painted path, room floor, threshold or pad.
- **No cross-partition walking.** A room may declare `gaps` (side plus tile span).
  The renderer paints its partition in segments, and a second test checks that
  every room the route enters or leaves has a declared doorway at the exact tile
  offset it crosses.
- **It cannot look live.** `REPLAY.source` is `demo`, the Work panel and the map
  bar both say Replay at all times, the courier carries the same dashed ring as
  the demo legend row, and the timeline reads nothing.

The replay is a view of one claim, not of progress: the claim phase is labelled
as a claim with no work activity, which is exactly the distinction the legend
keeps (Claimed vs In progress).

The page reads the daemon's existing `GET /tasks`, `/agents`, `/locks` and the
`/events` stream. The static module stays the geometry; `colony-live.mjs` derives
state. There is no new endpoint, no truth store and no reconciler, and the view
never posts, claims or locks.

## The live binding (milestone 3)

`tools/agora/dashboard/colony-live.mjs` is the whole bridge. It is pure ES data
plus one `fetch` and one `EventSource`, so every rule below is unit-tested with
fixtures instead of a browser.

**What may be drawn.** A marker needs two independent records: a claim on a task
(`claimedBy`) held by an agent that is on the live roster, and a *recorded file*
that names a room. Files come from the task's own `deliverable` and
`retraceFiles`; a lock held by the same agent is used only when no task file
matched. No file match means the claim is drawn at the hub's Claim Gate as
`unrouted` with the reason shown - it is never guessed into a subsystem room.
Ambiguous matches (two rooms referencing the same file) are also refused and
reported as ambiguous.

**What may be claimed.** Status is derived in this order: `blocked` from the task
record (with its dependency count); `stale` when the claimant left the roster or
its presence is older than the map's 3-minute reading; `in-progress` only when a
real progress entry exists (a checkpoint, or a recorded move to `in_progress`)
and is newer than 15 minutes; otherwise `claimed`. A claim, a create event and a
heartbeat are explicitly NOT progress.

**Presence never places anything.** An online agent with no claim produces no
marker and no row. That is the invariant the pilot was approved for.

**A courier only for a fresh claim.** A `task.claim` frame received while the
session is already connected can start the courier, and nothing else can. The
frame must not be ring backfill, must not predate the session, and must not be a
duplicate; the snapshot that follows must then confirm the task is held, mapped,
and neither stale nor blocked. So initial sync, reconnects, backfill, duplicates,
unmapped claims and stale claims never move anything: they stay a marker, and the
bar says why. Only rooms with an authored route animate (`SUPPORTED_ROUTES`); any
other mapped claim gets a marker ring and a line of text rather than an invented
path, and with `prefers-reduced-motion` every claim takes that fallback.

**Progress needs an author.** `updatedAt` is not progress and neither is a
heartbeat. A row reads `in progress` only when the record says so AND there is a
checkpoint - or a recorded move to in progress - written after the claim by the
current claimant. The row prints that author and that time; when the evidence is
older than the activity threshold it says `no progress recorded since` instead of
downgrading a state the board itself holds.

**The modes are named.** The bar chip names what the map is showing: `Live`,
`Live claim` (a fresh claim being carried), `Demo` (the opt-in scripted replay),
`Recorded` (a real record's stops), `Offline`, `Connecting`, `Static` (a copy
served by a host that is not the daemon).

**Reachable when the daemon is down.** The page is normally served by the daemon
it monitors, so a dead daemon once meant a dead page - not even its Offline state
was visible. The same files are also served by the checkout's already-running
Vite host (`/Aralia/tools/agora/dashboard/colony.html`), which is not a new
server and needed no change to `server.mjs`. That copy never pretends to be live:
the daemon sends no CORS header, so a foreign origin cannot read `/tasks` at all.
`hostModeFor` decides, purely, whether a page is daemon-served (same-origin feed,
unchanged) or a static copy (feed unreachable by construction). The static copy
then calls `probeDaemon`, a `no-cors` GET of one documented endpoint: an opaque
answer proves the daemon is up, a rejected socket proves it is not, and the bar
states which of the two it saw and that nothing on the map is live. It re-checks
every ten seconds, so starting the daemon updates the line without a reload. The
`?daemon=` query parameter overrides the probed origin.

**Two authored routes.** `SUPPORTED_ROUTES` carries two hand-authored paths, and
a claim animates only along the one that ends in its own room: `step-planner`
(plaza -> Movement's door -> Step Planner) and `turn-order` (plaza -> Initiative's
own south door -> a declared doorway into Turn Order). Both are tile waypoints,
both are checked walkable and checked against declared `gaps` by
`colony.test.mjs`, and the fixture feed carries one claim per route
(`?feed=fixture&claim=turn-order`) so neither can rot unseen. Any other mapped
claim still gets a marker plus a reason instead of an invented path.

**The fixture feed.** The courier's live path is proven against `?feed=fixture`,
a labelled isolated test double (`colony-fixture.mjs`) with its own task, agent
and clock. It requests nothing and writes nothing, and the page says
`ISOLATED FIXTURE` for its whole life. It is not evidence about the operating
board and is never presented as such.

**Stable positions.** A marker's anchor is a function of the room rectangle and
the task's slot within it, so a snapshot-only board renders identically to a
streamed one. Nothing chases or wanders; markers pulse in place.

**Connection honesty.** A `hello` frame carries the full snapshot; other events
trigger a debounced re-read of the three GETs, plus a 15-second poll as the
freshness floor and the reconnect path. `FEED OFFLINE` keeps the last snapshot,
says when it was taken, and states that positions and states are frozen rather
than guessed. The badge, the Work header chip and the mode line all follow that
state.

**Recorded handoffs.** For a finished task whose history actually contains
`created`, `claimed` and a `done` state, and whose files name a room, the panel
offers a trace: numbered stops at the three real rooms with the real timestamps.
The label is `RECORDED`, and the caveat states that travel between stops is a
visual link, not recorded movement. No telemetry is synthesized; a task missing
any step is simply not offered.

**Replay stays separate.** The scripted demo replay is still opt-in, still
labelled Replay throughout, and dims (never deletes) the live markers while it
runs. The two views cannot run at once.

## Honesty invariants (enforced, not aspirational)

- `COLONY_MODE.dataSource === 'static-fixture'` until the live binding lands; the
  header badge and legend both state that the binding is off.
- Every handoff row carries `source: 'demo'` and is rendered with a DEMO badge.
  Nothing in this page is ever inserted into the real board.
- Rooms report `stable` (structural), never `claimed` / `in-progress`. Those words
  are reserved for evidence from the real feed.
- An unclaimed handoff is drawn as a parcel, never a pawn. The only pawn on the
  map is the replay courier, it exists solely while a labelled replay runs, and
  it stands for a recorded claim in a demo timeline - not for agent presence and
  not for editing.
- Claimed and In progress are separate legend rows with separate colours. A claim
  alone is never painted as progress.
- When a real mapping is uncertain, stop at the nearest known level (subsystem
  room) rather than inventing a finer-grained object.

## State language

The legend defines waiting / claimed / in-progress / stale / blocked / demo. Each
live row now carries its count from the current snapshot and says `feed offline`
when the binding cannot read; demo stays dashed and says `replay only`. Claimed
and In progress remain separate colours and separate derivations.

## Readability decisions worth keeping

- Walkable ground is painted several steps lighter than the surrounding soil, so
  a pawn can be followed at 1:1 zoom without a highlight layer.
- Building tags are measured after layout: if a tag would run past the plate
  edge it hangs from the building's right corner instead. Only the secondary
  line wraps; the building name never wraps or shrinks.
- Both pads are always in one frame at 1440 wide, so a transit can be reviewed
  without panning.
- The inspector sits directly under the live counts, and the world stage is sized
  from the viewport (46:30, capped by height), so a region's ownership, sources
  and caption are readable without scrolling the rail.
- A placed live row's **Show on map** selects its plate, focuses the exact room
  button and scrolls that plate into view. The fixture carries one placed claim in
  the Time zone (`?feed=fixture&claim=game-clock`) so this path is exercised
  without writing a claim, and that row is still labelled ISOLATED FIXTURE.
- Keyboard drill-down is a loop: Enter on a province opens its plates and focuses
  `← World map`; Tab reaches the first room; Enter reads it; Shift+Tab and Enter
  return to the world with focus on the province left. At 720px wide this was
  exercised on Time & World Events.

## Files

- `tools/agora/dashboard/colony.html` — page shell, palette, slim Work rail.
- `tools/agora/dashboard/colony.mjs` — world renderer, region/road/room inspector, view switch, feed wiring.
- `tools/agora/dashboard/colony-data.mjs` — `WORLD` regions/roads/hub/unmapped, five plates, buildings, rooms, links, demo handoffs.
- `tools/agora/dashboard/colony-live.mjs` — read-only derivation: file-to-room mapping, state rules, recorded handoffs.
- `tools/agora/dashboard/colony-fixture.mjs` — the labelled isolated fixture feed used to exercise the live-claim courier without touching Agora.
- `tools/agora/dashboard/colony.test.mjs` — `node --test`: 51 checks covering world regions and their real references, island geometry, road evidence re-read from source with its declared kind, the off-shore hub, four interior plates and their region ownership, Time rooms whose named symbols are in their primary file, the real day-boundary call site, decorative paths that cannot claim evidence, road-chip clearance from province labels, the unmapped ledger's docs, map integrity, replay and live-route walkability/doorways, the mapping and state rules, presence-never-places, attributable-progress rules, fresh-claim gating, route eligibility for both authored routes, the placed fixture claim in the Time zone, host mode and the static copy's daemon probe, recorded-handoff eligibility, the fixture feed's isolation, and that the binding only touches the four read endpoints.
- Packet: `agora-3122.4` (follow-up to `agora-3122.3`, the reviewed M5 zones) in campaign `agora-3122`.

## Known limits

- Greybox art: original flat placeholder tiles, no sprite sheet for the courier
  yet (the pawn is drawn from rects at run time).
- The scripted replay is still a fixture; only the `Recorded` trace is real data.
  The pad pulse and the light column are presentation, not telemetry.
- The live map draws only claims held by an agent still on the roster. Older
  claims by departed agents are counted (81 on 2026-12-07) but not drawn; that
  is a deliberate scope choice, not a claim that they do not exist.
- A live claim with no file that names a room sits at the hub as `unrouted`.
  There is no route inference, and no cross-plate animation for it.
- The static copy cannot show live work even while the daemon is up: the daemon
  sends no CORS header, and adding one would mean editing the daemon. The copy
  says so plainly instead of displaying a snapshot it never had.
- The world map is a domain map, not a file browser: five or six anchor
  references per region, not a complete inventory of the subsystem.
- A road is one recorded source line. It proves direction, not weight, frequency
  or freshness, and the inspector's caveat says so.
- Five of the nine regions have no floor plan by design; the unmapped ledger names
  three more domains outside the nine. Only the courier plates have a pad and an
  authored route, so only a Tactical Combat claim can animate; a claim in a World
  Exploration, Character Creation or Time & World Events room is a marker.
- The zones are domain-grained: six to eight rooms each, not every file in the
  subsystem. A room is an entry point, not a coverage claim.
- At a narrow desktop pane the province signs and road chips shrink; their
  authored chip anchors are checked to stay 3.4 tiles from every label anchor, but
  that is a geometric guard. Rendered checks cover 1600 and 720 wide; widths
  between them are not individually inspected.
- Show on map was exercised with the isolated fixture's placed Time claim, not with
  a real board claim; no claim was written.
- No sound, no history scrubber, no filtering UI. One focus at 1440 wide.
