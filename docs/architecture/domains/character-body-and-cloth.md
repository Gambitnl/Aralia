# Character body proportions and GPU cloth

Verified: 2026-12-14 (Blender 5.2 review of the 212 assembled Wildkin bodies and inspection in Aralia's Character Creator, Wildkin M5 live-game humanoid bridge `wildkinGameBridge.ts` + `wildkinRaceFeatures.ts` + `useWildkinEntityHandle.ts` across `PlayerAvatar`, `Entity3D`, `OccupantFigure`, and `EntityModel`; live equip/unequip 3D gear reactivity across all 13 `wildkinClassKitData.ts` kits + per-race anatomy/stature/bulk fitting + inverse prop scaling; lazy 3D previews in `ClassDetailPane.tsx`, `NameAndReview.tsx`, and `EquipmentMannequin.tsx`; plus earlier 2026-12-04 cloth/hand proofs).

## Purpose

This doc says how a biped body gets its sizes and how a worn garment moves as cloth.
Plan and status: `public/planmap/topics.json`, topic `character-cloth-armor`. Open work:
GG-621 to GG-627 in `docs/projects/GLOBAL_GAPS.md`.

## Engine #6 Character Pipeline & Coordinate Frames

Think of building and moving a character in Engine #6 as a 5-step assembly line:

1. **Blueprint & Skeleton Rules (`anatomicalContract.ts`)** — Takes a race, biological sex, body sliders, and seed, and computes exact joint positions, limb thickness, clothing clearance layers, and safe joint bend limits (`AnatomicalContract`). Every downstream system reads from this contract so body, armor, and cloth stay in sync.
2. **Body Mesh & Skin (`bodyGeometry.ts` or `wildkinMetaHumanAdapter.ts`)** — Either builds a procedural 3D character mesh (`bodyGeometry.ts`: torso, sculpted head/face, 5-digit `REF_HAND` hands, race feet, or centaur legs) or docks an external Wildkin MetaHuman GLB (`wildkinMetaHumanAdapter.ts`) and aligns its 163 Blender bones onto Engine #6 poses.
3. **Motion & Hand Poses (`motionDriver.ts`, `index.ts`)** — Drives all named poses (`idle`, `walk`, `combat_attack`, `hand_articulation`, etc.) or blends in external MotionBricks clips, plus independent left/right 5-digit hand weights (`open`, `relaxed`, `grasp`, `fist`).
4. **Grounding, Weapons, Props & Physics (`footLockIk.ts` + `stageProps.ts` family)** — Keeps feet on `y = 0` without skating (`footLockIk.ts`) and coordinates courtyard props (`StagePropsManager` in `stageProps.ts`), split by concern into `stagePropTypes.ts` (shared data shapes), `stagePropMeshes.ts` (10 3D prop builders), `heldWeapons.ts` (right-hand weapon & left-hand buckler mounts + reach), `propCollisionMath.ts` (solid-box deflection & limb push-out), and `characterGravityFall.ts` (center-of-mass check & backward sit-fall/get-up recovery).
5. **Interactive Studio UI (`CharacterEngine6Studio.tsx` family)** — Runs the 3D WebGL stage, animations, and MotionBricks sidecar stream in `CharacterEngine6Studio.tsx`, backed by `engine6StudioConfig.ts` (presets, URL parsers, shared styles), `Engine6StudioToolbar.tsx` (top ribbons & Motion popover), and `Engine6StudioInspector.tsx` (right-side drawer with Wildkin toggles, sliders, hand pose override, and courtyard triggers).

### 4-Coordinate-Frame Cheat Sheet

Bugs in this subsystem almost always happen when a bone axis from one skeleton convention is applied in another without converting frames:

| System | Key Files | Up / Forward / Left | Bone Rest & Quirks |
|---|---|---|---|
| **Engine #6 Procedural Rig** | `anatomicalContract.ts`, `bodyGeometry.ts`, `motionDriver.ts` | `+Y` up, `+Z` forward, `+X` char-left | Bind rotations are all `(0,0,0)`; arms hang down (`-Y`); palm faces medially (`-sx * X`); non-thumb `finger*2` combines PIP+DIP (`±2.40 rad` Z limit). |
| **Wildkin M5 MetaHuman GLB** | `wildkinMetaHumanAdapter.ts`, `wildkinCloth.ts` | `+Y` up, `+Z` forward | `163` joints with Blender rest quaternions (`+Y` along bone); spine counts top-down (`spine01` neck → `spine05` hips); `metacarpal1` is the **index** base, **not** the thumb (`finger1-1..3` is thumb). |
| **`REF_HAND` Canonical Mesh** | `three/referenceHandMesh.ts`, `bodyGeometry.ts` | Right-hand canonical (`+Y` fingers, `+X` thumb, `+Z` palm out) | Authored at unit `handR` for the right hand and mirrored in X for left; vertices warp smoothly onto each race's `AnatomicalContract` finger pivots at build time. |
| **MotionBricks SOMA Clips** | `motionBricks/somaRetarget.ts`, `footLockIk.ts` | SOMA 30/77-joint humanoid (`1.8 m` nominal height) | Retargeted into Engine #6 bone quats and scaled by `computeSomaPositionScale(contract)`. Tracks body joints only — `motionDriver.ts` overlays 5-digit procedural hands on top. |

## Body sizes

- A `Frame` (`types.ts`) holds the authored knobs: height, bulk, head scale, limb, arm,
  shoulder and stance lengths, and the optional hunch.
- `bipedBodyRadii(frame)` (`three/skeletonBuilder.ts`) is the ONE source of every limb,
  hand and foot radius. `bipedRestPose` (the bind pose of the skinned loft) and
  `BipedDriver.buildBody` (`three/gaits/bipedDriver.ts`) both read it. Before
  2026-11-05 each file kept a mirrored copy of the formulas.
- There is no body style preset. The heroic loft preset (`Frame.style 'heroic'`,
  `heroicFrame`, the forge body A/B `?body=1`) was built on 2026-11-05 and REMOVED on
  2026-11-06: Remy ruled the whole heroic loft route discarded after two reshape rounds
  still read "nothing like" the target lineup. The new character direction is the
  plan-map topic `character-generator-v2`.

## GPU cloth

- Code: `three/cloth/`. A garment is a `ClothGarment` (a world-space mesh plus its pins
  and colliders). One `ClothSystem` per WebGL renderer steps every garment on the GPU,
  from the garment mesh's `onBeforeRender`, so the bones are current.
- Turn it on with `assembleEntity(..., { garments: 'cloth' })` (the `Entity3D` prop
  `garments`). It needs a skinned smooth biped and throws on any other body.
- Colliders (`bodyColliders.ts`): 20 rounded sections fitted to the drawn skin. Each keeps
  the section exponent (2 = ellipse to 4 = rounded box) that floats least over its skin,
  and carries its cloth margin. A point inside two colliders takes the shortest exit that
  is clear of all of them; the body outranks a hand.
- Time: up to 8 substeps per frame; pins and colliders blend across the substeps. A frame
  longer than 0.25 s, or a pin jump over 2 m, restarts the garment from its rest drape.
- Body contact runs LAST in a substep, not inside the constraint solve
  (`clothShaders.ts` CONTACT + CONTACT_PREV). The push-out is applied to the position, then
  the SAME displacement is applied to `prev`, so Verlet carries the point's velocity
  through the contact unchanged: the body pushes cloth, it does not throw it. Restitution
  is 0 — cloth does not bounce off skin. Contact iterations per substep are
  `CONTACT_ITERATIONS` (9) and the prev correction accumulates across them, so the extra
  passes still add no velocity. The count went 8 → 9 on 2026-11-24: the cape's collider
  shell was made complete the same day, so the hand and forearm sections cover the drawn
  hand and elbow for the first time, and the sheet's right edge sat in the wedge between
  them where 8 passes left 1 point 3.8 mm through `armR.fore` with 10 points pressed into
  the margin, the same numbers in two separate processes; 9 clears it in both (0 through
  skin, min clearance −0.2 mm at the same wedge) and the procedural forge capes stay green
  (`clothClearance.mjs --runs 2`: all four races 0 through skin, repeated pages identical),
  so 9 is the lowest count that keeps both rendered checks green. Measured 2026-11-23 at a 6 s walk window: 3 passes left one
  point 5.6 mm through the shin at one phase; with the legs ignored 5 passes read 0, and once
  the whole body was solid to the cape again 5 passes left one point 2.9 mm through
  legL.thigh, so the count is 8 (0 through, min clearance −0.7 mm at legR.thigh). Before this
  (2026-11-23) every contact correction arrived as velocity in the next substep, which is
  what launched the Wildkin cape's hem each stride (GG-684).
- Constraint solve passes per substep are `SOLVE_ITERATIONS` (12) on both solver paths.
  The live-skinned-SDF path (`hasLive && !hasNonLive`) used to run a hard-coded 42 passes,
  which arrived with the live-SDF work with no recorded reason; 42 × 8 substeps was most of
  that surface's frame draws. Measured 2026-11-29 in the in-app browser on the Wildkin cape
  at 8 substeps: 451.7 GL draws per frame before (≈64 per substep once the 5 eye draws are
  removed — 42 solve + 2 × 10 contact + integrate + copy-prev) and 273.4 after (≈34 per
  substep — 12 + 20 + 2), a 39% drop in the observed average and 47% at a fixed 8 substeps;
  the `forge: cloth solve` span fell 9.8 → 6.9 ms. `wildkinClothClearance.mjs` stays green
  at 12 (0 points through skin, 0 of 32,071 drawn body verts outside the collider shell,
  min clearance −7.8 mm into the live mesh SDF, 2 points pressed into the margin). The tab
  was occluded while measuring, so this is a draw-count and step-time result, not an FPS
  claim.
- Clearance is measured against the colliders the solver actually tested (`ClothSystem`
  keeps the last uploaded placement; `measureClearance` and the studio's `pinDrift` read
  it). Re-posing colliders at read time is a frame ahead whenever the studio ticks the pose
  after the cloth frame, and it reported 20-30 mm of cut-through the solver never saw —
  the whole false-positive class behind GG-685.
- Only the cape exists (`garmentPanels.ts`, GG-623). The rendered check is
  `node scripts/verification/clothClearance.mjs` (it needs the dev server). It fails when
  a cloth point goes more than 1 mm through the drawn skin, and it reports the hem's span
  relative to its own clasp so a walk circle cannot be mistaken for cloth motion.
- Rendered checks are DETERMINISTIC (`scripts/verification/fixedClock.mjs`). Playwright
  installs a virtual clock before any page script: `performance.now` is a counter the
  script owns, `requestAnimationFrame` only queues, and `Math.random` is a fixed stream
  (the forge starts each figure at a random angle). Frames run only when the check steps
  them, one 1000/60 s frame at a time = two 1/120 s cloth substeps, so the walk phase and
  the substep count are identical on every run. The wildkin studio additionally anchors
  its motion clock (`setTimeSec(0)`) and restarts the cape from its rest cut
  (`resetWildkinCloth`, a studio debug hook added for this) after load: the anchored phase
  alone still left the sheet carrying whatever state the page reached while loading, and
  two runs differed by 0.24 m until the restart. Samples are spread over `--span-ms` of
  SIMULATED time (`--samples` counts them: 24 x 2.4 s for the forge, 60 x 6 s for the cape,
  about five strides), and `--runs N` repeats the whole page. The forge check fails unless
  every sample matches to 1e-6 m of the first run; the cape check compares its REPORTED
  numbers with millimetre tolerances (same through-skin count, pin drift within 0.1 mm,
  clasp span within 1 mm, each hem span within 2 mm, 2026-12-04) and always prints the raw
  shape deviation. The start line's hooks are tracked in `wildkinClothDebugHooks.ts`
  (GG-687); what used to stop the cape check from matching between processes was not the
  hooks but the pose they anchored (GG-686, next bullet).
- **GG-686 CLOSED (2026-12-04): the cape check is reproducible between processes, and the
  last leak was the ANCHOR POSE, not the cloth.** `setTimeSec(0)` called
  `handle.setTime(0)`, which ran `applyAtTime(0, 0.25)`; `applyAtTime` advances
  `transitionElapsed` by its own `dt`, so the pose it writes depends on how far a previous
  `setMotion` cross-fade had got — state the page's LOAD history chose. The cape is then cut
  from its rest drape on that pose's chest matrix (`ClothSystem.upload` → `initMatrix`), so
  the rebuild faithfully reproduced the wrong start. `CharacterMotionController.snapToTime`
  sets `transitionElapsed = transitionDuration` and applies with `dt = 0` (which also snaps
  the procedural hand weights), and the Wildkin handle's `setTime` uses it: a scrub now
  lands exactly on the time asked for. MEASURED, male_3817/walk, 60 samples over 6 s, wind
  off: six separate processes report hem span y 37.49 cm / z 48.83 cm with the identical
  series, `--runs 2` repeats to 0.0 mm (shape deviation ≤ 5.4e-15 m). A probe that rendered
  0 / 30 / 120 extra frames before the anchor reproduced the series byte for byte; 300 extra
  frames moved the hem span by 1 mm, which is what the check's 2 mm band is for. Before this
  the same check reported 33.9 vs 44.4 cm between processes and could flip the verdict, so a
  before/after hem number from it was good to ±5 cm and a load-order change looked like a
  cloth change. The FORGE check was already exact end to end (four races, 0.0 m).
- **The Wildkin cape's hem pump is the HEM LENGTH, not the fit and not the contact rule**
  (2026-12-04, GG-688/689). All four measurements below are the same anchored walk
  (`wildkinClothClearance.mjs --samples 60`, 6 s, wind off, builds 2, male_3817), and every
  one of them reported 0 points through skin, min clearance −4.6 mm at the same clasp wedge,
  0 mm of shell hole and 0.0 mm pin drift — so the pump is a LOOK problem and the collision
  numbers are not what changes:
  | cut / fit | hem y span | hem z span | lifts | peak step |
  |---|---|---|---|---|
  | calf hem, shipped fit (default) | 37.5 cm | 48.8 cm | 7 (1.19/s), 27-31 cm each | 2.28 m/s |
  | knee hem (`length: 'knee'`) | **5.3 cm** | 6.1 cm | 3 (0.51/s), 5 cm each | 0.53 m/s |
  | calf hem, worn pieces fitted to their own bone only | 35.9 cm | 49.7 cm | 10 (1.69/s) | 2.34 m/s |
  | calf hem, swept lead-in disabled in `contactResolveLiveSdf` | 37.6 cm | 64.6 cm | 11 (1.86/s) | 1.83 m/s |
  The knee cut removes 32 of the 37.5 cm and drops the cadence to one carried lift per two
  foot passes. The FIT lever is nearly exhausted on today's code: the shin section measures
  hz 0.092 m under both fits (`GG-688`'s 0.113 m predates the per-knot interval fit), so
  letting worn pieces own only their own bone buys 1.6 cm of travel and one more lift event,
  and it changes the panel width (1152 → 1128 points). The SWEPT lever is already working and
  is not the cause: the live-SDF contact pass leads the sample by the surface velocity inside
  a 22 mm envelope and carries the sheet tangentially; turning that envelope off made the
  depth travel WORSE (48.8 → 64.6 cm) and the cadence noisier, with the same 0 skin
  penetration either way, so it is not what throws the hem. `buildWildkinCape` now takes
  `{ length, wornFit }` options (defaults reproduce the shipped cape) so both levers stay
  measurable; `bipedClothColliders` gained an optional `wornFromVertex` for the own-bone
  rule. The calf hem is what the figures and owner reference wear today, so the cut stays
  `'calf'` until the owner makes the length call for this cloak.
- **Cloth self-collision and unfurling** (2026-11-26; owner report: "the cloak curls like a
  paper cone, passes through itself and gets stuck"). Two causes, two general fixes:
  (1) two-apart bend springs barely stretch when a 16-column sheet rolls into a 12 cm cone
  (cos(π/15) ≈ 0.98), so `SOLVE_FRAGMENT` adds compression-only pairwise chords at ±4, ±8
  and ±12 columns and ±4 rows (`gatherFlex`). Their rest lengths come from `uRestPos`, the
  unslacked rest cut of every point uploaded once by `ClothSystem.rebuild` (`w` = grid
  spacing). They only push when the sheet is narrower than its cut, so slack and billow stay
  free, and they are F_pq = −F_qp, so no momentum is created. (2) The old self-collision used
  2×2-strided spheres that left 29 mm holes. It is now dense point-vs-triangle
  (`selfCollideGarment`). It skips pairs closer than 2.4 grid spacings on the rest pattern,
  so a pleat never collides with itself. It keeps each point on the side of the opposing
  triangle it came from in `uPrev`, so a crossing cannot lock in, and it runs in 8 of the 10
  contact passes, leaving the last 2 to the body SDF. `CONTACT_PREV` also cancels inward normal
  velocity up to the contact push, so touching layers stop pressing in and stop sticking.
  Measured with `.agent/scratch/inspect_sticking.mjs` (15 s walk, then 5 s idle): self-intersecting
  triangles 247/250 → 0/0, flipped cells in idle 225 → 0. Wildkin walk, bare body,
  wind and all four procedural races: 0 through skin.

## Wildkin M5 cape (first cloth slice, 2026-11-22)

- Code: `character/wildkinCloth.ts` plus the Wildkin branch of
  `CharacterEngine6Studio.tsx`. The GLB takes the same cut, solver and clearance rule as
  the procedural biped; no fit or solve rule is duplicated.
- `wildkinClothColliders` expresses the M5 BIND pose in the `BipedRestPose` shape that
  `bipedClothColliders` already reads (named flesh segments with radii, plus a biped name →
  bone-index map), so the measured fit runs unchanged on a foreign rig. Colliders are
  authored where `boneInverses` maps from, which is the space the GLB's skinned geometry
  is already in.
- The fit is given the body skin PLUS every worn piece (tunic, belt, trousers, boots).
  Fitting to bare skin placed the cape inside the tunic: only the part below the tunic hem
  was visible in the first render.
- `ClothGarment` accepts an optional `boneNameOf` resolver, so a panel's biped pins
  (`chest`, `clavicleL/R`) land on M5 joints. Loaded bones keep mangled glTF names
  (`clavicleR`, `wristL`), so `wildkinBoneResolver` maps through the live bone list.
- Two M5 facts the slice depends on: the bind pose faces +Z (toes forward of the feet), and
  M5 numbers its spine so the HIGHER number is the LOWER joint (spine05 y 0.869, spine04
  0.952, spine03 1.018, spine02 1.075, spine01 1.202, measured 2026-11-24 from the fitted
  male GLB's inverse bind matrices). `COVER_JOINTS` in `wildkinCloth.ts` is the
  authoritative table, in body order with heights and body parts (hips/belt line, waist,
  lower ribs, ribs, upper chest); the chest segment therefore runs spine03 → neck01, while
  an earlier spine02 → spine04 cut pointed downwards and hung the cape from the waist.
  `wildkinClothColliders` checks every row's bind height against the section that is
  supposed to cover it and throws with the body part named, so a rig whose joints move
  fails loudly instead of holing the shell silently.
- Toggle: "Cloth Cape (GPU sim)" in the studio's Wildkin equipment section; `?cloth=1`
  deep-links it on. Its check is
  `node scripts/verification/wildkinClothClearance.mjs` (24 samples over 2.3 s of walk on
  the fixed clock, `--runs N` to repeat; fails on any point through the drawn skin, on a
  cape that does not move, on clasp drift, or on a page error).
- Colliders follow the outfit. They are fitted to the skin PLUS the worn pieces, so every
  tunic/belt/trouser/boot toggle changes the body under the cape; colliders kept from the
  previous fit leave the cape floating off a stripped body or cutting into a newly worn
  piece. The adapter keeps a worn-piece signature (`id:1|id:0|…`, hair and eyebrows
  excluded) and `buildClothCape` rebuilds the whole cut — panel, colliders, props — when
  the signature differs. `--hide tunic,belt` in the check strips those pieces through
  `setWildkinPieceVisibility` and fails unless the build count rises and the signature
  changes (2026-11-22).
- Connection point: the cape is clasped at two points, not sewn across the shoulder line.
  `garmentPanels.ts` takes `neckline: { topWidth, dip, flareRows }` — the top edge starts at
  42% of the shoulder span, at the TOP OF THE SHOULDER (the deltoid's upper end: the
  clavicle's inner end is the top of the trapezius, 5 cm higher, and set the narrow top
  strip standing beside the neck as a fin), flares to full width over three rows and sags
  `dip` between the clasps — and pins only col 0 and col `cols-1`, both to the CHEST: the
  corners sit 20 cm behind the collar, so a clavicle pin levered them with every arm swing.
  A brass boss (a 19 mm disc riding the same skin matrix as its pin) is drawn at each clasp,
  so the props can never drift off the cloth edge. The top rows' forward wrap scales with the
  row's own half width, not the shoulder span, so a 13 cm neckline no longer sweeps its
  corners 6 cm forward past the neck. The 13-pin sewn seam remains the default for panels
  that pass no neckline (the procedural cape is unchanged).
- Hanging free is the design (owner decision, 2026-11-22): the sheet is held by its two
  clasps and nothing else — no band along the shoulders, no pins down the back. Pinning it
  across the shoulder span was tried and rejected: it stopped the sheet swinging, which is
  the cape behaving as cloth, and made it read as a board instead. The neckline is set at the
  shoulder's top edge for the same reason: the 5 cm higher cut stood the narrow top strip
  above the shoulder as a fin. The walk's hem motion is expected (GG-684).
- Cut depth per row, not one plane (`CapeOptions.followBack`). `capePanel` lays every row on
  the rear of the chest's DEEPEST section. On this GLB the spine sits near the back of the
  torso, so that plane runs ~10 cm behind the shoulder blades, and a two-clasp neckline has
  no edge pinned to pull its top back onto the body: the clasps hung 7 cm off the tunic
  behind the collar and the sheet read as a cape standing in the air (browser review,
  2026-11-22). With `followBack`, each row starts just behind the back at ITS height
  (`rearFaceZ`, margin folded in) and joins the old plane over an eighth of a stature below
  the chest. Before/after on the same walk: clasps moved from y 1.44 / z −0.078 to
  y 1.42 / z −0.031, and the gap to the nearest worn vertex fell from 7 cm to 2-3.5 cm at
  the chest and belt. Only this clasped cut passes the flag: the sewn seam keeps the flat
  cut because a per-row cut pulled its outer edge into the swinging deltoid
  (`clothClearance.mjs` human/paladin, 2 points 11.4 mm through skin, 2026-11-22).
- **THE COLLIDER SHELL COVERS THE WHOLE BODY, NOT JUST THE BONES IT KNOWS BY NAME**
  (2026-11-24; the owner's report was "the cloak is still clipping through the model's
  torso/back"). `bipedClothColliders` assigns skin to colliders by the vertex's dominant
  BONE, through the biped name table — so on a rig with joints the vocabulary does not
  name, that skin was handed to no collider and silently dropped from the fit. The cape's
  own clearance check measures against those colliders, so it kept reporting "0 through
  skin" while the sheet hung inside the mesh: measured on the fitted M5 GLB, 5758 of 32071
  drawn vertices stood more than 5 mm outside every collider, worst 124 mm at `spine03`,
  and the collider nearest mid-back was a THIGH. Fix: `bipedClothColliders(..., cover)`
  takes a joint-index → biped-bone map, and `wildkinCloth.ts` declares M5's trunk and twist
  joints on the section that spans them — `spine02`/`spine03` on `torso.chest`,
  `spine04`/`spine05` on `torso.pelvis`, `upperarm02`/`lowerarm02`/`upperleg02`/
  `lowerleg02` on their limb section, and `metacarpal1-5` on the palm. Same 5 s anchored
  walk, still air: body vertices outside the shell **5758 → 0**, through-skin 0, pin drift
  0.0 mm. Fingers stay out by design (they articulate, and every collider costs one test
  per cloth point): 1936 vertices, worst 84 mm at `finger4-3.R` — measured and printed by
  the check, not asserted.
- The shell has its own measure: `wildkinColliderCoverage(body, wornPieces, colliders)` in
  `wildkinCloth.ts` (returned by `buildWildkinCape`, exposed as
  `getClothCapeInfo().coverage`, read by the studio hook `getWildkinClothCapeInfo()`).
  It counts drawn skin — body plus every worn piece, the same merged geometry the fit
  used — farther than 5 mm outside every collider, splits finger joints out, and names the
  worst joint and the collider nearest it. `wildkinClothClearance.mjs` asserts the
  non-finger count (`--coverage-max`, default 0) and fails the run on any hole, because a
  cape cannot be proved clear of a body it is not collided against.
- **The shell is DRAWABLE** (2026-11-24). `three/cloth/colliderShellOverlay.ts` turns a
  fitted `ClothCollider[]` into a line grid: a ring at every profile knot, cap rings and a
  two-point tip fan at each end, and eight meridians. The ring is the same superellipse the
  solver tests (`|x/hx|^n + |z/hz|^n = 1`), so a rounded-box torso section is not drawn as
  a cylinder; each section rides its bone by `rootInverse × bone.matrixWorld ×
  boneInverse`, the transform `poseClothColliders` gives the solver, so the picture is the
  shell being tested, not a stand-in. The near half is depth-tested and the far half is
  drawn depth-free at low opacity, which is what makes it read as a closed shell over the
  model. Studio surface: the Entity Forge inspector's **Show Collision Shell** toggle (URL
  `&shell=1`), wired through `CharacterDebugOverlayOptions.showColliderShell`. It is a
  separate checkbox from **Derived Collision Capsules**, which draws the anatomical
  contract's capsules and does not exist on the M5 GLB; the shell toggle instead builds the
  real cloth colliders even with the cape off (same fitter, same worn skin) and rebuilds
  them when the outfit changes. `getClothCapeInfo().shell` reports `{ visible, sections }`.
  The finger hole is visible in the picture as well as in the count: digits own no collider.
- **A SECTION IS NOT CENTRED ON ITS BONE** (2026-11-24; owner report: "the cape hangs 5-8 cm
  in empty air behind the back and the clasps float off the tunic"). The fit used to measure
  `|ox|` and `|oz|` per knot and write ONE half-extent, which forces every section to be
  symmetric about the bone chord. A torso is not: on this rig the spine sits toward the back,
  so a chest 16 cm forward of the spine also grew 16 cm BEHIND it, and a two-clasp neckline
  has no shoulder edge to pull the sheet back onto the body — the cape rested on that phantom
  rear face. Each knot now keeps an INTERVAL `[lo, hi]` on X and on Z; the centre (`cx`, `cz`)
  and the half-extents are just its midpoint and half-width, and the GPU contact rule
  (`clothShaders.ts` `pushOut`) pushes from that centre line, so the tested surface stays
  `A + Y·s + X·ox + Z·oz` with `ox`/`oz` measured from `cx`/`cz`. Packing is
  `CLOTH_COLLIDER_STRIDE = 16 + 4·PROFILE_KNOTS` floats (64 at 16 texels,
  `CLOTH_COLLIDER_TEXELS`, with `PROFILE_KNOTS = 12`), and `clothShaders.ts` derives every knot's float offsets from
  `PROFILE_KNOTS` (`4`, `4+K/4`, `4+2K/4`, `4+3K/4`) instead of hard-coding them, so changing
  the knot count cannot silently mis-index the GPU side. Three rules keep the interval
  honest and spike-free (2026-11-25): (1) every section keeps a compact `min(0.015, seed)` core
  around the bone chord so limb ends never collapse into razor slabs without protruding past thin
  35–50 mm backs; (2) the corner pass evaluates diagonal deficits ONLY at the vertex's own
  interpolated `l.u` (never against an adjacent knot's narrower slice, which previously hit a
  `0.9` clamp and blew 5–8 cm single-ring spikes out of the chest, pelvis and clavicle) and
  distributes minimum-cost one-sided shifts across only the two bracketing knots `(k0, k1)`,
  preferring modest lateral (`X`) rounding so `-Z` stays flush to the back; and (3) on Wildkin
  M5 (`wildkinCloth.ts`), `torso.pelvis` (`spine05` → `spine04` height) and `torso.chest`
  (`spine03` → `neck01` height) run upright along `+Y` rather than connecting M5's rearward
  `root` (`z = −0.215`, 8.5 cm behind `spine05`), eliminating the 40° lower-back bustle shelf.
  Cloth margins are cloth-thickness sized instead of stand-off sized — `torso: 0.004·h`,
  `limb: 0.0025·h` (6.6 / 4.1 mm on a 1.64 m figure), and `CONTACT_ITERATIONS = 12`. The overlay
  draws the same off-centre ring, and `garmentPanels.rearFaceZ` samples both `torso.chest` and
  `torso.pelvis` rings (`torsoRearZ`). VERIFIED: a synthetic chest whose front alone is pushed
  10 cm forward moves the chest section's REAR face by < 3 mm while its front face follows by
  > 5 cm (`clothColliders.test.ts`, "follows an off-centre chest"); per race, nothing is left
  outside a collider (`worst outside <= 0`) and the float mean stays well under the `0.025·h`
  ceiling across human / dwarf / orc / halfling. `PROFILE_KNOTS = 12` (every 9.1% of section
  length, divisible by 4 for RGBA packing) balances local contour fidelity against smooth
  ring-to-ring transitions (`32` knots sliced mesh loops into 7 mm bands that step-oscillated).
- **Clearance is measured from the section centre, exactly as the GPU pushes from it**
  (2026-11-24). `colliderClearanceOf` builds `ray` from `(ox − cx, oz − cz)`; it had been
  taking the magnitude from the BONE, so every off-centre section reported a contact the
  solver never makes and vice versa. `measureClearance`, `wildkinColliderCoverage` and the
  studio readout all run through it, so the fix moves the numbers the checks assert on:
  through-skin 3.4 mm at `armR.upper` in the walk went to 0.
- **A point trapped inside three or more colliders is resolved one collider at a time**
  (2026-11-25). `clothShaders.contactResolve` pushed a point out of the single deepest
  collider, which cannot converge where sections overlap at the crotch (`torso.pelvis` + both
  thighs). When `inside >= 3` and the averaged step still leaves the point inside a collider,
  the rule falls back to sequential Gauss-Seidel pushes capped at `6 cm` per round
  (`distance(seq, p) < 0.06`) so fast leg sweeps cannot teleport a hem point across two
  overlapping thigh capsules (`fastest step < 3.0 m/s`).
- `COVER_JOINTS` (`wildkinCloth.ts`) also maps `pelvis.L`/`pelvis.R` → `pelvis` and
  `breast.L`/`breast.R` → `chest` (2026-11-24). These are unnamed M5 joints whose skin the
  tighter margin exposed: 6 hip vertices stood 5.1 mm outside, and the breasts 7 mm, which
  `wildkinClothClearance.mjs` reports as shell holes and fails on.
- The brass clasp rides the skin, not the old pin axis. `wildkinMetaHumanAdapter.outwardAt()`
  takes the pin's outward direction from the chest section it sits on (in bind space), each
  `claspAnchor` carries it, and `updateClaspProps` orients the prop with
    `quaternion.setFromUnitVectors(CLASP_AXIS, normal)` under the same
  `rootInverse × skin` matrix the pin uses, so the disc lies flat on the upper back instead of
  standing on a hard-coded `rotation.x`.
- **Both clasps are SEATED on the drawn back** (2026-11-24; owner report: "32 mm in
  mid-air behind the collar"). Two causes, both fixed in `buildWildkinCape`:
  `topY` for a clasped neckline is `shoulderY − 0.018·h` (a `−0.030·h` version was measured
  and was worse, 27–30 mm, so it was reverted), and the neckline is then SEATED rather than
  inherited from the collar section. `rearSurfaceZ(x, y, 0.025)` samples the rear-most
  surface of the body AND every worn piece in bind space (the space `panel.rest` lives in)
  near each clasp, rows 0–5 blend smoothly onto the sampled upper-back surface so the
  neckline drapes across the shoulder shelf instead of creasing at one row, and the collider rule then
  re-clears unpinned rows (`r >= 1`) at resting clearance while pressing row 0's pinned clasps
  forward into the section's own margin (never more than 1.5 mm short of it, never past 1 mm in
  front of the drawn back): a clasp is force-set every substep and does not need the resting
  clearance that stops simulated cloth jittering, so it may use the allowance the fit adds for
  cloth thickness. Measured 2026-11-25 on settled idle `male_3817`, nearest tunic TRIANGLE: 32 mm →
  **7.1 mm and 7.7 mm**, `claspSeat.gapM` 2.5 mm (bind space), through-skin 0, `pressed into
  margin 2`. The pair is symmetric about the SPINE (`spine01` x ≈ +0.006 in world), not about the
  mesh's geometric centre, which is why mid-X reads −7 mm; the 0.6 mm left/right difference is
  the scanned tunic's own asymmetry, not the pins.
- **THE CAPE IS BROOCHED ON THE FRONT OF THE CLAVICLES AND CARRIED OVER THE SHOULDERS,
  and it is a wide cloak instead of a narrow one (2026-11-26)**; owner review on a
  back-view capture, with a reference of a chest-brooched crimson cloak. Three asks, three
  cuts, one cut change:
  (1) **Clasps on the front clavicles.** `WILDKIN_CAPE_NECKLINE.frontClasp` turns the top
  edge into ONE CONTINUOUS U: it starts at the nape, crosses each shoulder and comes down
  the front of the chest to the two clasps (`claspDrop` 0.075 statures below the shoulder
  line, easing in with `shape^2.5` so only the outermost columns drop). The pins still ride
  the `chest` bone (a clavicle pin levers), so the cloak stays on the torso while its ends
  sit where a brooch can be worn. Both corners are seated on the DRAWN FRONT through the new
  `frontSdfSurfaceZ` (the front mirror of the rear sampler, `sdfSurfaceZ` takes a direction)
  at 3.5 mm proud — `claspSeat.gapM` 3.5 mm on both sides, the same number the back-clasped
  cut used to report on the back. A pin is seated on whichever face it is already within
  5 cm of, so the U's intermediate points are left on the shoulder instead of being snapped
  through the torso. `collarCord` follows: with the brooches in front, the old
  back-to-back loop would have had to pass through the neck, so the tie is now a strap
  ACROSS THE CHEST seated on the drawn front (the reference's harness).
  (2) **No hard vertical crease.** The crease was cut in, not solved: the old neckline was
  0.42 of the shoulder half-span (≈0.07 m) and had to fan out to the full 0.167 m in six
  rows, so the sheet gathered into one long vertical fold beside the neck, and the fold
  survived every solver pass because it is where the fabric has nowhere else to go. The
  neckline is now 0.85 of the half-span (the two brooches 26 cm apart), its sag is 0.008
  statures instead of 0.02, and it reaches full width over 2 rows instead of 3. The yoke's
  rows are smoothed (eight passes of a light Laplacian along each one) because the clearance
  march moves each point by whatever it needed on a shoulder with a raised tunic collar,
  which read as a serrated seam. `topY` is read off the shoulder's own top surface
  (`shoulderTopY`/`ringTopY` over both clavicle sections) minus 0.055 statures: level with
  that surface the collar band stood above the shoulder where the body slopes away and read
  as two horns, and 3 cm down it sits in the tunic's collar with the cloak emerging from
  under it.
  (3) **Wider.** `CapeOptions.hemSpread` (1.75 on this cape) and `CapeOptions.wrapAngle`
  (1.2 rad) cut a hem that is 1.75× the shoulder half-width and wraps round the sides:
  each row is an ARC whose arc length is the row's cut width, centred on the rear plane, so
  the edges come forward beside the arms instead of the sheet standing out as a flat board.
  A wide FLAT sheet buckles into hard vertical folds; a wide curved one drapes. `slack` 1.12
  gives the extra cloth somewhere to go. 1128 points (26 × 43) against 752 before.
  MEASURED, rendered, `node scripts/verification/wildkinClothClearance.mjs --base <dev>`:
  `through skin 0`, `shell 0/32071` (worst 0 mm outside the colliders), `pin drift 0.0 mm`,
  clasp span 26 cm, hem span y 12.1 / z 10.8 cm, `pressed into margin 2` with the worst point
  −7.5 mm — a PINNED collar-band point lying inside the tunic's collar at the shoulder
  (pins are exempt from the through-skin count by design; it is hidden by the collar). One
  guard is red: `hem pump 18 lifts in 5.9 s (3.05/s)` against the 2.4/s band, with amplitude
  5-12 cm and fastest step 1.13 m/s (band 3.0). The original cut passes that band with 11
  lifts at a 7-24 cm amplitude and 35 cm of hem travel: the wider sheet is calmer overall but
  crosses the counter's 5 cm prominence more often, and at this clip's ~1.25 strides/s one
  lift per foot pass is already 2.5/s. Recorded as GG-693 with both ways out (derive the band
  from the stride rate, or a knee-length hem, which reads 13 lifts / 2.20 s). The procedural
  cape is untouched: `node scripts/verification/clothClearance.mjs` passes for human, hill
  dwarf, half-orc and lightfoot halfling (`through 0`, min clearance −0.0 mm each) — every
  new option defaults to the old behaviour (flat cut, 1.12 hem, 1.08 slack, no yoke).
- GG-691 — the tunic's raised hem trim still shows through the cape's lower back in two
  slivers of 2–4 mm on the close idle view (2026-11-24). Not a clearance failure: every drawn
  vertex is inside a collider (`coverage.worstShellM` 0, `through skin 0`, `pressed` is only
  the two seated clasps), and raising the torso margin to `0.006·h` moved the slivers not at
  all. The trim is a narrow raised band whose QUAD stands proud between its own covered
  vertices, so no vertex-level fit and no margin can see it. Fixes to weigh: cover triangle
  interiors in the fit, or give the hem trim its own section.
- **Each drawn surface has its OWN collider, and it is exact** (2026-11-24).
  `three/cloth/skinShell.ts` samples the collision surface out of the mesh it describes instead
  of fitting a section over it: for each collider section it casts rays out from that
  section's own axis and keeps the FARTHEST hit on the triangles that section owns, so a ring
  is the body's real cross-section at that height — no taper, no 8-knot envelope, no exponent,
  no cloth margin. Each sample stores the triangle it hit and its barycentric weights, and is
  posed every frame by skinning that triangle's three vertices with their own four weights, so
  the lattice sits on the drawn surface at every frame, inside a bending joint too; the fitted
  sections cannot do that because each one rides a single bone. The drawn position is lifted
  1.5 mm out along the section's posed radial direction (`polygonOffset` does not apply to GL
  lines, so a line exactly on a surface z-fights); the stored sample stays exact. Surfaces are
  layered: the body skin, then the tunic, belt, trousers and each boot as separate layers in
  separate colours, so the gap between two grids IS the outfit's thickness — the owner's
  requirement was "the clothes ontop get their OWN collider properties as well". Studio
  surface: the Entity Forge inspector's **Show Exact Surface Shells** toggle (URL
  `&skinShell=1`), wired through `CharacterDebugOverlayOptions.showSkinShell`;
  `getClothCapeInfo().skinShell` reports `{ visible, samples, layers[] }`.
- **General GPU Live-Skinned Mesh 3D SDF, Triangle Collision & Cloth Self-Collision (`three/cloth/liveSkinnedSdf.ts`, 2026-11-26)** —
  for hero characters (`ClothGarmentOptions.colliderMeshes`, `[bodyMesh, ...wornMeshes]`), runtime collision no longer approximates 4-bone skinned garments (such as a tunic skirt stretching between two striding thighs or a twisting armpit) with rigid single-bone chunks:
  1. **Live 4-Bone Skinned `96×144×96` 3D SDF (`768×1728` tiled float target, ~8–11 mm cells)**: On load or outfit toggle (`buildSkinnedSurfaceSamples`), every triangle of the body and visible garments is subdivided to `<= 5.5 mm` (`<= 3.2 mm` circumradius) keeping exact 4-bone skin indices and weights. Every frame on the GPU (`LiveSkinnedSdfRenderer.update`), all samples are skinned with both current and previous bone matrices (`vSurf`), splatted via depth-tested `gl.POINTS`, propagated by a 6-pass 3D Jump Flooding Algorithm (`48..1`), classified inside vs. outside via 14-ray sphere-traced escape (sealing closed bodies, stretched tunic skirts, and double-walled garments automatically), and propagated inward by a 5-pass outer-boundary JFA (`24..1`) so interior gradients always point monotonically out of the outermost visible garment.
  2. **Triangle & Edge Surface Collision + Interleaved Relaxation (`clothShaders.ts`, `clothSystem.ts`)**: `CONTACT_FRAGMENT` (`triangleAndEdgePush`) tests all 6 incident triangle edge midpoints and 4 incident triangle centroids in addition to grid vertices, interleaved (`SOLVE×7 → CONTACT×4 → SOLVE×7 → CONTACT×6`) with `CONTACT_PREV` velocity cancellation so thin calves, boots, and tunic hems cannot poke through flat triangles without stretching springs.
  3. **3D Intra-Garment Self-Collision (`selfCollideGarment`)**: Alternating-parity strided 3D self-collision (`dc + dr >= 3`) gives folds physical wool thickness so sheets never pass through themselves or collapse into ribbons.
  4. **Finer Hero Cloak (`~15.5 mm` grid) + Collar Band & Front Tie (`WILDKIN_CAPE_NECKLINE`, `collarCord`)**: Wildkin's cape runs at `spacingFactor: 0.0095` (~1,650 points) with `collarBand: true` along `row 0` and a rendered leather collar cord (`TubeGeometry`) connecting the two brass shoulder brooches around the front collar contour (`98.5%` of the cloak below `row 0` flows freely).
- **Tier-0 Baked Bone-Local 3D SDF Bricks (`three/cloth/sdfColliders.ts`, 2026-11-25)** —
  kept for initial standing-pose rest-drape seating, brooch normal orientation (`sdfBakeNormalAt`), and the `&shell=1` marching-squares debug overlay (`createSdfColliderShellOverlay`), while Tier-1 superellipse sections (`bodyColliders.ts`) remain intact for lightweight distant/crowd LOD. At load or outfit toggle,
  `wildkinSdfColliders` (`wildkinMetaHumanAdapter.ts` `withNeutralBakePose`) poses the skeleton
  in neutral upright standing I-pose, evaluates true 4-bone linear-blend skinning across the
  body + visible garments, and bakes **18 cubic `32×32×32` bone-attached Signed Distance Field
  bricks** (`torso.pelvis`, `torso.chest`, `neck`, `head` including full skull/jaw, `clavicleL/R`,
  `armL/R.upper`, `armL/R.fore`, `handL/R.palm` including all 5 fingers, `legL/R.thigh`,
  `legL/R.shin`, and `footL/R` with toes and flat `y = 0` soles — zero underground spherical
  caps). Connected-chain bone filtering keeps adjacent limbs (e.g. a hanging hand beside the
  hip) out of each other's bricks, and dual 3D Euclidean Distance Transforms seeded from the
  3-axis outer silhouette merge double-walled garments (lined tunic over skin) into one solid
  watertight interior. `ClothSystem` uploads the `HalfFloatType` (`R16F`, `LinearFilter`) bricks
  into a shared WebGL2 `Data3DTexture` (`uSdf`) once per build and updates only 8 `vec4`
  transform texels per brick (`uSdfMeta`) per substep; `clothShaders.ts` `pushOutSdf` samples
  trilinear signed distance and a 4-tap tetrahedral outward normal at zero per-frame CPU
  geometry cost. `createSdfColliderShellOverlay` (`colliderShellOverlay.ts`) contours each
  brick's `d = margin` isosurface via marching squares so `&shell=1` draws the exact 3D SDF
  surface tested by the GPU, `sdfBakeNormalAt` seats both brass brooches flat against the upper
  back on both worn tunics and bare skin, and `setWildkinPieceVisibility` / `syncExternalRig`
  sync the M5 rig before rebuilding overlays so clicking **Base Body** while paused never leaves
  a stale sleeve-tilted ghost arm.
- GG-684 — **RESOLVED 2026-11-23** by the contact pass below (a contact is a positional
  correction with restitution 0, applied to `prev` too, so it adds no velocity). The legs are
  SOLID: part of that day was spent switching them off (`freeColliders`, push weight 0) and
  the owner rejected the result — "obviously it's free flowing but of course the model and
  the cloak collide" — because a cape the calf walks through is missing collision, not free
  cloth. Same anchored walk, still air, whole body solid, 8 contact passes: hem span
  y 31.7 / z 28.5 cm, 0 points through the skin, min clearance −0.7 mm at legR.thigh, pin
  drift 0.0 mm (legs ignored: 2.5 / 5.2 cm). The hem rides over the stride instead of being
  launched by it; the amplitude left is the calf-length hem sitting in the leg's own sweep
  (GG-688), not an energy gain. Below is the record of the two causes found on the
  way, which is why the physical fix below stays in. Measured on the anchored
  deterministic walk. BEFORE the contact change (HEAD, cape included, 24 samples over
  2.3 s — HEAD has no rebuild hook, so it is the one window that could be matched):
  41 points 28.1 mm through the drawn skin, hem span y 21.8 / z 38.7 cm, and two identical
  runs of the same walk differed by ~50 m (a point flung by a contact velocity). AFTER
  (contact a final, velocity-neutral pass, 5 passes per substep, 60 samples over 6 s, two
  separate processes): 0 points through the skin, repeats inside a process bit-identical
  (1.3e-15 m), hem span y 33.9-44.4 / z 32.2-42.9 cm. Penetration and the instability were
  fixed and the cloth became frame-exact, but the hem's TRAVEL was not — the wider window
  read MORE of it (the 2.3 s window read y 21.8 → 22.5 cm, i.e. unchanged, and half the
  depth travel). That fit the geometry: the shin section
  (hz 0.113 m, inflated by the tunic-skirt fit, see GG-684's row) sweeps z +0.09 → −0.65 at
  mid-shin height straight through the hem's hang at z ≈ −0.3, so each stride really does
  push the sheet back and up. The legs were necessary AND sufficient (removing them left the
  sheet hanging still; with only the leg colliders left the hem still travelled 0.29 m) —
  which is what made ignoring them the fix: the hem now spans 2.5 / 5.2 cm. A softer sheet does not help (`bend` 0.2 → 0.05 left the span at 0.48 m
  vertical, 0.45 m deep). With `--hide tunic,belt` (cape rebuilt against the stripped body)
  the same walk reads 68 points 26.1 mm through and y 36.4 / z 56.0 cm before, 2 points
  9.5 mm and y 4.4 / z 11.3 cm after — still red, for the same geometric reason, and that
  BEFORE number is itself from an unstable run. Closing the rest needs a shorter cape (above
  the sweep), a leg section fitted to the leg alone, or swept (previous → current) contact
  so a limb that crosses the sheet cannot finish behind it.
- Readback: the studio exposes `window.__engine6Studio.getWildkinClothReadout()` (one entry
  per Wildkin handle: name, points, worn signature, build count, clearance, clasp world
  positions, the hem point whose motion the check measures, and `pinDrift`). No second
  `__engine6` window hook exists; the check drives the studio through that handle alone.
  `pinDrift` is the first pin's cloth point against its own bone target. A pin is SET to its
  target every substep, so comparing that point across samples measures the clavicle's swing
  (1.6 cm in the walk), not drift — the check asserted on that number and failed at 2.9 cm
  while the measured drift was 0.0 mm. `wildkinClothClearance.mjs` now asserts `pinDrift`
  < 5 mm and prints the clasp's own travel separately (2026-11-22).
- Not yet: cloth-to-cloth contact (the cape clears the tunic through the fitted colliders,
  not against a simulated garment), a cut for the tunic/robe/skirt (GG-623), and clasp
  props with a modelled backing plate or strap across the chest.

## Free-flowing cape and wind (2026-11-23)

FREE FLOWING, NOT FREE PASSING. The owner's follow-up on the 100%-free-flowing
request — "obviously it's free flowing but of course the model and the cloak
collide" — settles what that sentence means: the sheet is free to move, it is not
free to leave the body. So every section stays SOLID (`clothSystem.upload` gives
each collider its `pushWeight`; there is no per-garment ignore list), and what makes
the cape free flowing is the CONTACT pass: a positional correction with restitution
0 whose displacement is applied to `prev` as well, so a calf that sweeps through the
hem displaces it by the leg's own geometry and adds no velocity (GG-684's energetic
cause). A first pass had done it the other way — `ClothGarmentOptions.freeColliders`
→ push weight 0 → `contactResolve`, `clearOfAll` and `measureClearance` never saw the
legs — which read a still hem (span 2.5 / 5.2 cm) by letting the leg walk through the
sheet; reverted the same day. Measured still air on the anchored walk, whole body
solid: hem span y 31.7 / z 28.5 cm, 0 points through the skin, min clearance −0.7 mm
at legR.thigh, pin drift 0.0 mm. The CUT still clears the full body
(`buildWildkinCape` marches every rest point out of every fitted collider), so the
sheet starts outside the figure and stays outside it.

WIND. `setClothWind(config)` in `clothSystem.ts` sets the air for every cloth
system on the page; `null` is still air, which is the default, so an unblown
cape is byte-for-byte the old behaviour. It is not a constant push: INTEGRATE
adds `k·dt·(air·dt − v)` — drag toward the air's OWN velocity — so a sheet
already travelling with the wind feels nothing and a steady wind cannot keep
pumping energy in (`k·dt < 1` is clamped in `applyWind`). Config: `speed` (m/s),
`yawDeg` (bearing the air blows TOWARD, 0 = +Z, so 180 blows a cape behind the
figure further out), `pitchDeg` (lift, negative blows the hem down),
`turnDegPerSec` (sweeps the bearing round the figure) and `dragPerSec`. The sweep
is accumulated per SYSTEM, so two canvases each turn their own clock at the
configured rate; switching the air on restarts the sweep from `yawDeg`, which is
what makes a fixed bearing reproducible in a check. The studio panel has the
toggle plus Speed / Turn / Direction / Lift, and `__engine6Studio.setWildkinWind`
drives the same state, so a scripted capture and the UI cannot disagree.

PROOF. `wildkinClothClearance.mjs --wind 8 --wind-yaw 180` requires the hem to
sit at least 3 cm downwind of its clasps and prints the distance, so the air
reaches the sheet and the bearing steers it; the still-air default is unchanged
and still what the other checks measure. Measured 2026-11-23 (whole body solid, 8
contact passes): 115.4 cm downwind of the clasps, 0 points through skin, pin drift
0.0 mm. A TURNING wind carries the hem round the
figure: with `{speed 8, yawDeg 180, pitchDeg −10, turnDegPerSec 90}` the hem's
bearing steps −157° → −103° → −51° → −6° → 31° → 76° → 121° → 165° every half
second (92°/s measured against 90 configured, one full turn in ~4 s) at 100-112 cm
from the clasp, which is the studio's Turn slider.

## Jolt (WASM) cloth cape (`joltClothGarment.ts`, `joltSurfaceCollider.ts`)

- **Solver architecture (2026-11-28)**: Alongside the WebGL GPU cloth solver, Entity Forge's Wildkin M5 inspector offers **Jolt (WASM)** (`?cloth=1&clothEngine=jolt`). `JoltClothGarment` runs a pure 120 Hz (`2 × dt/2`, `mNumIterations = 6`) JoltPhysics WASM XPBD soft-body solver with only a static ground plane — **zero** kinematic rigid hulls (removing the earlier 21 `MoveKinematic` convex hulls eliminated paused kinematic drift, dual-solver fighting, and cut solver time from ~10 ms to ~1.3 ms).
- **Single authoritative live-skinned surface collider (`JoltSurfaceCollider`)**: Combines the baked 18-brick 3D SDF (`built.sdf`) with a zero-allocation 22 mm spatial hash + per-triangle AABB cache of the live 4-bone-skinned exterior triangles of the body AND every worn garment (`Viking_tunic`, `Belt_and_clasp`, `Viking_pants`, `Left_boot`, `Right_boot`, plus visible `Removable_hair` appended in `wildkinMetaHumanAdapter.ts`). Clothing meshes, bare bodies (`!isBodyBase`), and exposed hands/fingers/wrists/neck/head (`boneNeverCull`) are never culled; only body skin buried more than 8 mm under worn clothing is culled at build time.
- **Neutral-pose rest baking & behind-the-legs spawn clearance**: `wildkinMetaHumanAdapter.ts` wraps both `buildWildkinCape` and `new JoltClothGarment` inside `withNeutralBakePose(...)` so toggling **Base Body** or individual garments mid-stride or mid-crouch never bakes a swung arm or bent leg into `cleanRest`. `JoltClothGarment.initPhysics()` builds undistorted neutral XPBD edge/shear/bend/geodesic-LRA constraints (`ELRAType_GeodesicDistance`, `1.04`) and non-buckling horizontal chords (`[4, 0.0028/spreadScale]`, `[8, 0.0062/spreadScale]` below the yoke), then marches spawned lower-cape vertices purely `-Z_chest` clear of the live posed body before the first frame.
- **Zero-clipping & stability guarantees per frame**:
  1. **Zero-skip skeleton sync**: `beginFrame()` inspects live bone matrices first (~0.01 ms) without mutating `boneMatsPrev` on duplicate same-frame shadow/main passes, and `stepFrame()` skips only when `elapsedMs < 11 && !poseMoved` so fast catch-up frames never leave cloth behind a striding leg.
  2. **Continuous collarbone-channel collar clearance**: `row 0` is cleared against both SDF and live-skinned meshes before Substeps 1 & 2 (horizontal collarbone channel clamped to `|lat| >= 6.8 cm`, zero upward hair climbing, inward+forward clasp redirection on raised deltoids) with a fast mid-step SDF support pass between Substeps 1 and 2.
  3. **Aerodynamic no-slip stagnation layer & open-air unfurling**: Inside `sd < 2.6 cm` when wind blows into the body (`wDot < 0`), wind velocity tapers smoothly (`0.22..1.0`) so back-wind (`wind_0`) holds the cape calmly against the back without sideways jet wrapping or wrist hammering, while open-air headwind (`wind_180`) stays at 100% with conservative open-air velocity unfurling (`!nearBodyBuf`) preventing windsock tubing.
  4. **Two-phase vertex projection + border/crease fairing + 40-pass exact triangle-vs-triangle guard**: Pass 9A (`pushOutSdf` + floor) expands `meshGrid` if SDF push-out leaves the pre-step box; Pass 9B enforces exact live-skinned surface clearance; `unfoldShoulderEdges()` + `softenSharpBorders()` + `softenSharpCreases()` (backed by 2-hop/4-hop horizontal XPBD anti-fold chords across the shoulder yoke) remove dark backface shoulder folds and jagged border teeth *before* Pass 9C; Pass 9C (`resolveClothTriangles`) always runs last with Jacobi edge-midpoint clearance plus up to 40 passes of exact `triIntersectsTri` (Pass 0 full O(1) spatial-hash sweep, dirty-quad re-checks, automatic mid-loop hash expansion near boundaries, normal-first passes `0..5`, per-vertex chest-backward rear-plane limb un-straddling on `pass >= 6` with `rearLimbsOnly = hasWind`, and gentle `pass >= 10` rear-ridge escape for wedged raised-shoulder/hair collar quads).
  5. **Calm-air physics sleep, smooth wool shading & live clipping X-ray visualizer**: `flatShading = false` with grid-averaged vertex normals and live `Horiz Spread`, `Bend Softness`, and `Damping` inspector sliders. When paused in still air, natural residual swing settles into `isAsleep` (`0.00 mm` displacement/acceleration, `60+ FPS`) and wakes immediately on any motion or wind. The Wildkin M5 Cloth Cape panel also includes a zero-reload **Highlight Cloth Clipping** toggle (`?clipViz=1`, `0 ms` when off; `JoltSurfaceCollider.collectClippingViz` + `JoltClothGarment.setShowClipViz`) that renders exact triangle-vs-triangle body/clothing clips in bright red/yellow X-ray (`depthTest: false`), tight `< 2 mm` grazes as amber dots, and a live clipped-triangle badge.
- **Verified proof (2026-11-28)**: Exact live-skinned 3D triangle-vs-triangle audit + rendered multi-angle visual inspection across all **22 scenarios** (`11/11` Wildkin Male 3817 — walk, paused `0.00/0.00 mm / 60.0 FPS`, idle, run, torso twist, wind 180°, wind 0°, wind 90° crosswind, bare Base Body walk, arms raised overhead, crouch; `9/9` Wildkin Female 3817; `2/2` partial outfits + live sliders) passed at **`0` clipped cloth triangles**, `0` page/console errors, `0` TS errors (`scripts/typecheck-files.mjs`), and GPU Sim non-regression green (`scripts/verification/wildkinClothClearance.mjs`: `60/60`, `0` through skin, `0.0 mm` pin drift).

## Wildkin M5 hands (verified 2026-11-24)

- **3-axis forearm & wrist alignment**: `wildkinMetaHumanAdapter.ts` (`computeM5ThreeAxisRestQuat`) aligns `lowerarm01.L/R` and `wrist.L/R` across all three palm axes (`palmKnuckleDistM`, `palmWidthM`, `handLenM = palmKnuckleDistM * 1.66`), removing the earlier `~16.5°–20.7°` single-chord twist error.
- **No `metacarpal1` distortion; true `finger1-1..3` thumb opposition**: In M5's skeleton, `metacarpal1` is the **index** metacarpal, not the thumb. Rotating `metacarpal1` twisted the index knuckle while leaving the thumb unopposed. `applyM5HandCurlWeights` now keeps `metacarpal1` and `metacarpal2` rigid (with subtle ulnar palm cupping on `metacarpal3..4`), drives real thumb opposition across `finger1-1..3` (`thumbOpp`, `thumbFlex`, `thumbMid`, `thumbDist`, `thumbRoll`), applies cascading curl weights (`[1.0, 0.92, 1.00, 1.08, 1.16]`), and widens/centers finger splay (`(3 - d) * spread * 0.42`) across `M5_HAND_CURL_PRESETS` (`open`, `relaxed`, `grasp`, `fist`).
- **Live continuous sync & right-hand weapon socket pocket**: During runtime playback (`syncM5ToEngine6Rig`), M5 reads live smoothed per-hand weights from `motionController.getActiveHandWeights()` (supporting smoothstep `hand_articulation`, smooth `open_chest` release, and independent L/R poses such as right-hand 1H weapon grip with relaxed free left hand). Right-hand weapon sockets apply a small palmar pocket offset (`_wOffset`) so `sword`, `axe`, `hammer`, and `staff` hafts nest cleanly inside the curled fingers (`hand_closeup_r` camera frames right-hand grips closely).
- **Automated & visual verification**: Covered by `src/systems/entities3d/__tests__/handArticulation.test.ts` (3-axis `< 0.5°` alignment, un-twisted `metacarpal1`/`metacarpal2`, symmetric thumb opposition, continuous `hand_articulation`, independent L/R poses, and MotionBricks 5-digit pass-through) plus close-up renders across M5 Male, M5 Female, and procedural A01.

## Live-Game Wildkin M5 Integration & 13-Class Starting Kits (verified 2026-12-14)

- **Shared `EntityHandle` live-game bridge (`wildkinGameBridge.ts` + `useWildkinEntityHandle.ts`)**: All humanoid 3D surfaces (`PlayerAvatar`, `PartyGroundActors`, `Entity3D` / `SceneCast`, `OccupantFigure`, and `EntityModel` in BattleMap) synchronously mount their procedural `fallbackHandle` and asynchronously upgrade to a stature-scaled Wildkin M5 MetaHuman (`wildkin_male_3817` or `wildkin_female_3817` via `resolveWildkinId`) whenever `shouldUseWildkinForBlueprint(blueprint)` is true. The bridge requires character metadata and accepts bipeds, the Centaur quad gait and the Plasmoid hopper gait. Creatures without character metadata, instanced `GroundAgents` and the `?wildkin=0` / `?avatar=legacy` opt-outs keep their existing renderers.
- **Cross-renderer bone-skinned cloth & per-clone material isolation**: Live-game Wildkin clones generate hardware-skinned `THREE.SkinnedMesh` cloth panels (`cloak`, `robe`, `hood`, `tabard`, `skirt` built from `garmentPanels.ts` + `wildkinClothColliders`) weighted directly to M5's skeleton using `MeshStandardMaterial`, alongside `buildSkinnedSlungGearMeshes` (`quiver`, `lute`, `back_shield`), working natively on both WebGPU and WebGL at arbitrary world coordinates (while `CharacterEngine6Studio` retains interactive Jolt/NeDO/GPU cloth solvers). Garment/cloth/hair materials are cloned per instance prior to class-palette tinting so simultaneous party members or townsfolk never bleed colors across cached GLTF templates.
- **13-Class 3D + Gameplay Starting Kits (`wildkinClassKitData.ts`, `heldWeapons.ts`, `startingEquipment.ts`, `buildStartingLoadout.ts`)**:
  - Every playable class (`barbarian`, `bard`, `cleric`, `druid`, `fighter`, `monk`, `paladin`, `ranger`, `rogue`, `sorcerer`, `warlock`, `wizard`, `artificer`) maps to distinct M5 garment visibility, class palette colors, cloth showcase (`cloak`, `robe`, `hood`, `tabard`, `skirt`), slung back gear (`quiver`, `lute`, `back_shield`), and independent right/left palm-seated weapon/focus/spellbook meshes (`attachDualHandProps`), dynamically updating when `equippedItems` change and keeping commoners (`isCommoner`) unarmed and uncloaked.
  - Gameplay packages in `CLASS_STARTING_EQUIPMENT` equip class boots (`soft_boots`/`studded_boots`/`steel_boots`), `leather_belt`, and `travelers_cloak` via `equipSlotFor` accessory support (`ItemType.Accessory`) while preserving level-1 AC and starting gold (`getStartingKitSummary` surfaces this card in `NameAndReview.tsx`, and `VisualsSelection.tsx`, `ClassDetailPane.tsx`, `NameAndReview.tsx`, and `EquipmentMannequin.tsx` provide WebGL-guarded lazy `AppearancePreview3D` turntables with live Male/Female and `3D View` toggles).
- **Live Equip/Unequip Reactivity & Per-Race Fitting (`wildkinClassKitData.ts`, `wildkinRaceFeatures.ts`, `useWildkinEntityHandle.ts`)**:
  - `resolveWildkinVisualKit` accepts `isLiveEquipped` (enabled automatically whenever `meta.equippedItems` is passed) so unequipping `MainHand`, `OffHand`, `Torso`, `Head`, `Cloak`, `Belt`, or `Feet` visibly strips held weapons/shields, steel pauldrons, armor tier sheen, heraldic chest surcoats (`paladin`/`cleric`), hoods/helmets/coifs/caps, cloaks, belts, and boots live without flashing the procedural `fallbackHandle` (`currentRetainedRef` retention in `useWildkinEntityHandle.ts`; `AppearancePreview3D.tsx` avoids key teardown on `<Entity3D>`). Female heroes always keep a fitted tunic/bandeau when unarmored (`sex === 'female'` override on `barbarian`).
  - `wildkinRaceFeatures.ts` fits skin, eyes, hair, horns, beards, tusks, tails, crests, halos and pauldrons to each clone. Fitted garment names use the adapter's canonical spelling so glTF underscores resolve consistently.
  - `wildkinSpeciesAnatomy.ts` builds joint-local, vertex-coloured heads and appendages from blueprint parts, race identity and palette. Related lineages share silhouettes. The Tortle shell, folded Thri-kreen secondary arms and wings follow the chest. The secondary arms have no separate grip sockets. Satyr and Minotaur hooves follow the feet and shins.
  - `wildkinBuild` adapts Wildkin's hand-authored Dwarf, Gnome and Goliath proportions to the fitted skeletons. The leg, torso and head ratios inform relative breadth and skull size. Limb lengths stay fixed on each fitted skeleton. Other lineages use the Aralia frame and its seeded variations. Aralia remains the authority for game height and colour.
  - `wildkinLowerBody.ts` removes replaced human skin regions and covered toes from a private indexed geometry. Pointed ears reshape the existing ear rims on this copy, preserving the original UVs and weights. The hood uses the unstretched ear shape. The two fitted rigs share these height bands, so check the landmarks again when replacing either GLB. Centaurs use the equine section of `buildCharacterBody` and a synchronized motion controller. Plasmoids use a pulsing lobed foot. The bridge suppresses incompatible human clothing and back props visually, leaving gameplay equipment intact.
  - The game bridge cuts a short mantle for tails and crops trouser cuffs at the knees for cloven legs. It keeps back accessories proportional around their mounts on broad builds. Two cloak morph targets lift the hem during walks and runs, blended on the same actor that advances the skeleton. These are authored poses with no cloth collision solver. The hood settles on the shoulders and yields to crests and horns.
  - `wildkinRaceCoverage.test.ts` checks both templates against the current `ACTIVE_RACES` catalog, creature exclusions, species shapes, skin isolation, hoof height and lower-body animation. The fitted GLBs still require a rendered check.
  - `wildkinGameBridge.ts` scales `m5Handle.root` by per-race stature (`min 0.75 m`) and clamped lateral bulk (`bulkScaleX`/`bulkScaleZ`) while applying inverse `(1/bulkScaleX, 1, 1/bulkScaleZ)` compensation to `hand.L/R` `engine6:heldProp:*` attachments so weapons never stretch horizontally on stocky/bulky races (`dwarf`, `orc`, `goliath`). Tabard panels push upper torso vertices outward with `polygonOffset` to prevent chest armor Z-fighting, and hood panels snug tightly around M5 skull/neck proportions.
