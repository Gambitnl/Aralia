# Character Creator

Verified: 2026-11-05 - the Appearance step (race appearance customizer) against the code, 19 creator and state tests, and a rendered check in Design Preview. 2026-10-25 - subclass timing by rules edition (code, tests, and the live 2014 druid step). 2026-09-06 - creator entry points and the isolated Character Atelier preview; historical test claims below were not rerun.

## Purpose

The Character Creator domain covers Aralia's step-by-step player-character creation flow, including race and class selection, age and background choices, visuals, ability scores, skills, class features, weapon masteries, feats, and final review.

## Verified Current Entry Points

High-signal current entry points verified in this pass:
- src/components/CharacterCreator/CharacterCreator.tsx
- src/components/CharacterCreator/state/characterCreatorState.ts
- src/components/CharacterCreator/hooks/useCharacterAssembly.ts
- src/components/CharacterCreator/config/sidebarSteps.ts
- src/components/CharacterCreator/CreationSidebar.tsx
- src/components/CharacterCreator/Race/
- src/components/CharacterCreator/Class/

## Current Domain Shape

The live character-creator flow is broader than the older race-class-review summary implied.
The verified step surface in CharacterCreator.tsx now includes:
- Race
- AgeSelection
- BackgroundSelection
- Visuals
- Class
- AbilityScores
- HumanSkillChoice when needed
- Skills
- ClassFeatures
- WeaponMastery when needed
- FeatSelection when needed
- NameAndReview

The state and assembly split is also more specific now:
- CharacterCreator.tsx owns the step orchestration and reducer-driven UI flow.
- characterCreatorState.ts owns creator state and step transitions.
- src/components/CharacterCreator/hooks/useCharacterAssembly.ts owns the main assembly logic.
- src/components/CharacterCreator/hooks/useCharacterAssembly.ts still exists, but it is no longer the best primary architecture entry point.

## Historical Drift Corrected

The older version of this file drifted in a few concrete ways:
- it pointed to src/components/CharacterCreator/hooks/useCharacterAssembly.ts as the main assembly hook, but the live creator imports ./hooks/useCharacterAssembly from inside the CharacterCreator subtree
- it treated the creator as a simpler wizard than the current gated step flow actually is
- it listed generic utility-test surfaces under src/utils/__tests__, but those files are not present at the claimed paths in the current repo

That older explanation should not be treated as the current implementation guide.

## Boundaries And Constraints

- The creator should stay isolated from live game state until character submission.
- The flow depends on race, class, feat, and spell data, but it should remain the orchestration layer rather than the owner of those upstream datasets.
- The reducer-driven step flow and permissive navigation with locked placeholders are part of the current architecture and should be documented as such rather than collapsed into a simple linear wizard.
- The creator now persists in-progress state locally, so docs should not imply a purely ephemeral modal flow anymore.

## What Is Materially Implemented

This pass verified that the character-creator domain already has:
- a live WindowFrame-based creator surface loaded from App.tsx
- reducer-driven state and step orchestration
- dedicated race and class subtree components
- age, background, visuals, skills, class-feature, weapon-mastery, feat, and review steps
- creator-local config, utility, and hook lanes
- persisted in-progress creator state
- portrait-generation handling inside the creator flow

## Subclass Timing By Rules Edition

The campaign's rules edition decides when a class picks its subclass. `getSubclassLevel(classId, edition)` in `src/config/rulesEdition.ts` is the only judge. Under the 2024 PHB every class picks at level 3. Under the 2014 PHB the levels are:

- level 1: cleric (Divine Domain), sorcerer (Sorcerous Origin), warlock (Patron)
- level 2: druid (Druid Circle), wizard (Arcane Tradition)
- level 3: every other class

The creator always builds a level 1 character. `choosesSubclassInCreator` is true when the subclass level is 2 or lower, so the creator asks for these 2014 picks in the class-feature step. Level 1 picks have their own section in each class step. The druid and wizard steps show a "Level 2 Step" section (`Class/SubclassChoiceSection.tsx`), from Remy's ruling in Agora 8335, which answered question 8009 (tasks agora-f821.58 and agora-f821.59).

Every pick lands on `selectedSubclassId`, then `character.subclassId`. The review screen names it, with "(level 2)" for the druid and wizard. Auto-Fill (Random) makes the same picks through `randomCreatorSubclassId`.

`LevelUpModal` offers the subclass at `getSubclassLevel` when the character has none. This catches an older save, or a campaign switched to 2014 after creation.

Known gap GG-440: subclass features still start at level 3 in both editions (`subclasses.ts` default `levelAvailable = 3`). A 2014 subclass picked at level 1 or 2 grants nothing until level 3. The 2024-only Druid Primal Order also still shows under 2014.

## Verified Test Surface

Subclass timing (2026-10-25): `__tests__/levelTwoSubclass.test.tsx`, `__tests__/levelOneSubclass.test.tsx`, `Class/__tests__/DruidFeatureSelection.test.tsx`, `Class/__tests__/WizardFeatureSelection.test.tsx`, and `__tests__/NameAndReview.test.tsx`. The 2014 druid step was also checked by eye in the live creator.

Verified tests in this pass:
- src/components/CharacterCreator/__tests__/CharacterCreator.test.tsx
- src/components/CharacterCreator/__tests__/CreationSidebar.test.tsx
- src/components/CharacterCreator/AbilityScoreAllocation.test.tsx
- src/components/CharacterCreator/SkillSelection.test.tsx
- src/components/CharacterCreator/state/__tests__/characterCreatorReducer.test.ts
- src/components/CharacterCreator/utils/__tests__/skillSelectionUtils.test.ts
- src/components/CharacterCreator/Class/__tests__/FeatureSelectionCheckboxes.test.tsx

The older claims about src/utils/character/__tests__/characterUtils.test.ts, characterValidation.test.ts, and statUtils.test.ts were not accurate in the current repo.

## Appearance Step (Race Appearance Customizer)

Built 2026-11-05. The Appearance step (CreationStep.Visuals, VisualsSelection.tsx) shapes the same 3D body the game renders. The player picks skin, eye and hair colors, a hair build, a beard, horns, height and build. A live turntable shows the body (AppearancePreview3D.tsx, loaded with React.lazy so the creator bundle stays free of three.js).

What the step offers comes from the race, not from the component:

- appearanceOptionsForRace(raceId) in src/systems/entities3d/appearance.ts reads the species profile.
- Skin, eye and hair swatches are the species tone lists. A species without hairTones offers no hair color, hair build or beard.
- Height and build are 0..1 positions inside the species band, so a saved look stays valid on any race.
- The horn row shows only for a species with a horn feature (tiefling, feyfolk, minotaur).
- Every race id in ALL_RACES_DATA resolves (src/systems/entities3d/__tests__/appearance.test.ts).

State and flow:

- CharacterCreationState.appearance (EntityAppearance) with the SET_APPEARANCE action; reset with the other choices on a race change.
- On the first visit for a race the step fills every offered field from the seeded species pick, so the preview and the in-game body agree.
- characterAssembly copies a non-empty look to PlayerCharacter.appearance; recipeFromCharacter carries it into every 3D body.
- randomizeCreation rolls a full look inside the race options.
- The preview body is bare before the class step (no kit to wear); the class kit dresses it on a later visit.

The sprite-era preview (race sprite PNGs, hair and outfit cyclers) is gone from this screen. CharacterAssetService and RaceSpriteConfig stay in the repo (GG-673). The gender toggle stays; the sprite skin index follows the chosen skin color.

Open: GG-674 (age band not mapped to the body), GG-675 (hair under head gear), GG-676 (NPCs stay bald).

## Open Follow-Through Questions

### Character Atelier reference recreation

`misc/character-atelier.html` mounts `src/devtools/characterAtelier/main.tsx` as an isolated reference-inspired creator. Run `npx vite --config scripts/character-atelier/vite.config.ts`, then open `/Aralia/misc/character-atelier.html` on port 4178. This lightweight server avoids launching unrelated operator services.

The preview includes eight creation panels, twelve class choices using `CLASSES_DATA`, background and cantrip selection, bounded 27-point ability allocation, appearance colors and body width, orbit/portrait camera controls, and a JSON character-sheet export. Choices belong to this preview and do not submit a production character or change game saves. Preview ancestry traits and subclass text are illustrative, not a replacement for Aralia's canonical character rules.

Fourteen independently exported, skinned Blender models live under `public/assets/character-atelier/`: high elf, wood elf, human, half-elf, drow, dwarf, halfling, gnome, tiefling, half-orc, githyanki, dragonborn, aasimar, and goliath. `src/devtools/characterAtelier/races.json` shares model recipes, default colors, heights and portrait framing with the picker; `render_portraits.py` renders its thumbnails from the exported models. Short-race mesh and rest-bone deformation preserves garment fit and animation. Subrace selection stays within the selected ancestry. They use CC0 MakeHuman anatomy, fitted eyes/hair/shoes, and script-authored garments. `scripts/character-atelier/build_characters.py` retains editable MakeHuman sources in ignored scratch and bakes the current shape into GLB exports. The export must preserve shape-key values and opaque skin materials; otherwise the neutral face or inner mouth surfaces appear in the web renderer. The builder reimports its GLB before rendering its final proof image.

The clearing is generated reference-inspired artwork. Asset provenance and rebuilding instructions live in `scripts/character-atelier/README.md`. Remaining model likeness, roster, wardrobe, and production-integration work is tracked in `docs/projects/character-atelier/GAPS.md`. This is an approximate recreation and does not contain the original game's models.

- Which creator docs should explain the resolved permissive navigation with locked placeholders more explicitly?
- How should the repo document the relationship between the live creator subtree and the older bridge-style helper files that still exist outside it?
- Which portrait-generation and preview-character details belong in creator docs versus broader character-system references?
