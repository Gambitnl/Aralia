# Character body proportions and GPU cloth

Verified: 2026-11-22 (cape toggle, collider rebuild, two-clasp hanging neckline, per-row back-following cut, pin-drift readback, M5 hand presets and thumb opposition) for every section below, against `src/systems/entities3d/`.

## Purpose

This doc says how a biped body gets its sizes and how a worn garment moves as cloth.
Plan and status: `public/planmap/topics.json`, topic `character-cloth-armor`. Open work:
GG-621 to GG-627 in `docs/projects/GLOBAL_GAPS.md`.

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
- Only the cape exists (`garmentPanels.ts`, GG-623). The rendered check is
  `node scripts/verification/clothClearance.mjs` (it needs the dev server). It fails when
  a cloth point goes more than 1 mm through the drawn skin.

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
  `node scripts/verification/wildkinClothClearance.mjs` (12 samples over a walk, fails on
  any point through the drawn skin, on a cape that does not move, or on a page error).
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
- The fuller shell moved the cape's right edge into the wedge between the new hand and
  forearm sections: with 8 contact passes per substep 1 point sat 3.8 mm through
  `armR.fore` (10 points pressed into the margin), the same numbers in two separate
  processes. 9 passes clear it in both (0 through skin, min clearance -0.2 mm at the same
  wedge) and keep the procedural forge capes green (`clothClearance.mjs --runs 2`: all four
  races 0 through skin, repeated pages identical), so 9 is the lowest count that keeps both
  rendered checks green. The count lives in `CONTACT_ITERATIONS` (`clothSystem.ts`), which
  lands with the body-contact pass it counts.
- Open defect (GG-684): in the walk cycle the hem is carried by the striding legs — y 0.26 →
  0.60 and z −0.38 → −0.71 in one cycle, which reads as a whip behind the figure rather than
  a cape trailing. The legs are necessary AND sufficient: remove them and the sheet hangs still
  (hem y span 4 cm), and with only the leg colliders left in the hem still travels 0.29 m
  vertically. Two causes measured: the calf's collider shell (hz 0.113 m) sweeps from z +0.09
  to z −0.65 at mid-shin height, straight through the hem's hang, and every contact correction
  becomes Verlet velocity, so each stride launches it. A softer sheet does not help (`bend`
  0.2 → 0.05 left the span at 0.48 m vertical, 0.45 m deep).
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

## Wildkin M5 hands (2026-11-22)

- The M5 bind hand is splayed, and the retarget never touched the fan. The finger loop in
  `wildkinMetaHumanAdapter.ts` writes `finger{1..5}-{1..3}.<side>` only; `metacarpal1..4`
  were left at bind for every pose, so the thumb stayed 47° off the index at `open` and
  35° at `relaxed`, and the walk read as a fanned starfish with a stuck-out thumb.
- `HAND_CURL_PRESETS` now carries the whole shape per pose: `finger` (proximal/MCP curl),
  `midMul` and `distMul` (PIP and DIP as multiples of `finger`), `thumb`, `spread`
  (negative converges the four fingers) and `oppose`. Measured index MCP/PIP on the live
  rig at 2026-11-22: open 15°/12°, relaxed 27°/28°, grasp 43°/44°, fist 63°/61°; thumb fan
  against the index 31° open, 9° relaxed, 21° grasp. (The fan reads higher in a closed fist
  because the folded index chord is no longer a palm-plane reference.)
- Thumb opposition is a rotation of `metacarpal1.<side>` about local X by `sx * oppose` —
  the axis was found by measurement, not guessed: +0.6 rad closes the left hand 35° → 7°,
  the right hand mirrors at −0.6 rad (28° → 13°). Both sides measure identically after the
  change, so the side sign is correct.
- Over-driving it is the failure mode to avoid: at `oppose` 0.6 with the first fist curl
  (1.15 / 1.2 / 0.75 per segment) the fist collapsed into a mitten — the thumb fused into
  the palm and the fingertips pushed through it. Current values keep total finger wrap
  near 120° and `oppose` at or below 0.32.
- Not yet: per-digit adduction beyond the shared `spread` knob (the bind finger fan of
  ~7-9° survives), thumb-to-finger contact, and an automated check for the hand poses —
  they are verified by `hand_closeup` renders only.
