# Character body proportions and GPU cloth

Verified: 2026-11-06 for every section below, against `src/systems/entities3d/`.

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
