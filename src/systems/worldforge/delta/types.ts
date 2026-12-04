/**
 * @file types.ts - Worldforge delta-layer persistence contracts.
 *
 * The generated artifact is the deterministic base; this file describes the
 * small saved records that replay player/world mutations on top of that base.
 * Each delta targets one seed-addressed artifact and one stable entity inside
 * it, so future generators can rebuild the same base and then apply only the
 * recorded changes.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 08/11/2026, 11:43:07
 * Dependents: components/Combat/useSpellGroundEdits.ts, components/World3D/World3DWrapper.tsx, components/World3D/worldGenCore.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/bridge/groundDeltas.ts, systems/worldforge/bridge/groundRecord.ts, systems/worldforge/delta/applyDeltas.ts, systems/worldforge/delta/serialize.ts, systems/worldforge/world/worldStore.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import type { LocalFeature } from '../artifacts';
import type { SeedPath } from '../seedPath';
import type { Feet } from '../units';
import type { GroundShape } from '../terrain/groundShapeProfile';

// ---------------------------------------------------------------------------
// Version constants
// ---------------------------------------------------------------------------
// The save envelope and the operation union are versioned separately. A future
// save-file packaging change can bump the schema version, while a new mutation
// shape can bump the operation version without changing the outer file shape.
// ---------------------------------------------------------------------------

export const WORLD_DELTA_SCHEMA_VERSION = 1;
export const WORLD_DELTA_OPERATION_VERSION = 1;
/** Explicit opt-in for source-owned feature edits. Old readers skip version2
 * rather than applying its numeric id to an unrelated legacy feature. The
 * existing version1 writers and all legacy save records remain unchanged. */
export const OWNED_FEATURE_DELTA_OPERATION_VERSION = 2;

// ---------------------------------------------------------------------------
// JSON-safe values
// ---------------------------------------------------------------------------
// Feature state is persisted as JSON so it can move through save files,
// workers, and future remote sync without losing meaning.
// ---------------------------------------------------------------------------

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

// ---------------------------------------------------------------------------
// Operation union
// ---------------------------------------------------------------------------
// Extension rule: add a new operation kind instead of changing the meaning of
// an existing one. If an existing operation needs incompatible behavior, bump
// WORLD_DELTA_OPERATION_VERSION so older readers skip it with a warning.
// B7 amends the very young, unshipped B6 `add-building` shape in place: it now
// carries the same role/storeys/footprint facts the L4 interior generator needs
// instead of an opaque params bag. No shipped saves exist yet, so version 1 can
// remain the pre-release contract without stranding any player data.
// ---------------------------------------------------------------------------

export type WorldDeltaOperation =
  | {
      kind: 'remove-feature';
      featureId: number;
    }
  | {
      kind: 'set-feature-state';
      featureId: number;
      key: string;
      value: JsonValue;
    }
  | {
      kind: 'add-feature';
      feature: LocalFeature;
    }
  | {
      kind: 'modify-plot';
      plotId: number;
      role?: string;
      storeys?: number;
    }
  | {
      kind: 'remove-plot';
      plotId: number;
    }
  | {
      kind: 'add-building';
      plotId: number;
      buildingId: number;
      role: string;
      storeys: number;
      /**
       * Optional world-feet quad. If absent, replay reuses an existing plot's
       * footprint or creates a rectangle from x/y/widthFt/depthFt below.
       */
      footprint?: Array<[Feet, Feet]>;
      /** Center point for a default rectangle when no plot footprint exists. */
      x?: Feet;
      y?: Feet;
      /** Default rectangle size when footprint is omitted; 40x40 ft fallback. */
      widthFt?: Feet;
      depthFt?: Feet;
      /** Extra marker data for render/UI systems; interiors use the plot fields. */
      featureData?: JsonObject;
    }
  | {
      /**
       * A change to the SHAPE of the ground (agora-257c, 2026-10-29, GG-533):
       * a hole, a trench or a wall, cut by a spell or a tool. The ground world
       * replays it onto its height grid after generation (`groundRecord.ts`),
       * so every reader of the ground (the drawn terrain, the volume ground,
       * the river's bed) sees the same land. Coordinates are the ground
       * world's meters (x east, z south from the window's corner), not feet:
       * the edit lives on the ground grid, which is metric.
       * The artifact replay (`applyDeltas`) leaves it alone: it changes no
       * feature and no plot.
       */
      kind: 'shape-ground';
      shape: GroundShape;
    };

// ---------------------------------------------------------------------------
// Delta envelope
// ---------------------------------------------------------------------------
// `artifactSeedPath` names the regenerated base artifact. `entityKey` names a
// stable entity within that artifact, such as `feature:17`. `sequence` is the
// writer's causal order for one entity, and `id` breaks ties deterministically.
// ---------------------------------------------------------------------------

export interface WorldDelta {
  id: string;
  schemaVersion: number;
  opVersion: number;
  artifactSeedPath: SeedPath;
  /** Version2 feature operations target this declared owner across view paths.
   * The path above remains original authoring evidence, not a guessed crop. */
  featureOwnerKey?: string;
  entityKey: string;
  sequence: number;
  operation: WorldDeltaOperation;
}

export interface DeltaWarning {
  deltaId: string;
  message: string;
}
