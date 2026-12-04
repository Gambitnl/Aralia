/**
 * @file types.ts
 * @description Shared types for the 3D world streaming system.
 *
 * Why this is built this way:
 * - ChunkCoord simplifies coordinate math.
 * - ChunkGeometryArrays uses typed arrays (Float32Array and Uint32Array) to allow transferability,
 *   enabling zero-copy message transfers from Web Workers to the main thread.
 * - ChunkLoader provides an abstract producer interface so streaming can run in-worker or in-process (tests).
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 08/11/2026, 14:18:51
 * Dependents: components/Combat/InPlaceCombatScene.tsx, components/World3D/GroundAgents.tsx, components/World3D/InteriorLights.tsx, components/World3D/InteriorOccupants.tsx, components/World3D/NearbyBuildingDoor.tsx, components/World3D/NearbyFurnishing.tsx, components/World3D/WebGPUProbeScene.tsx, components/World3D/World3DDemo.tsx, components/World3D/World3DNameplates.tsx, components/World3D/World3DScene.tsx, components/World3D/buildingExteriorGeometry.ts, components/World3D/createGroundWorkerChunkLoader.ts, components/World3D/createWorkerChunkLoader.ts, components/World3D/createWorldGenClient.ts, components/World3D/libraryReadingAccess.ts, components/World3D/residentDoorUse.ts, components/World3D/useChunkStreaming.ts, components/World3D/useFootingMeshes.ts, components/World3D/vegetation/GrassLayer.tsx, components/World3D/vegetationInstanceMatrices.ts, devtools/excavatedHome/ExcavatedVolumeReview.tsx, systems/world3d/bridgeApproachProfile.ts, systems/world3d/bridgePublicConnections.ts, systems/world3d/buildingModels.ts, systems/world3d/chunkBundle.ts, systems/world3d/chunkGeometry.ts, systems/world3d/chunkManager.ts, systems/world3d/chunkSampler.ts, systems/world3d/chunkStreamer.ts, systems/world3d/chunkWorkerCore.ts, systems/world3d/config.ts, systems/world3d/coords.ts, systems/world3d/deckGeometry.ts, systems/world3d/footingMeshJob.ts, systems/world3d/gateGeometry.ts, systems/world3d/groundBuildingMotion.ts, systems/world3d/groundEditRoadCut.ts, systems/world3d/lod.ts, systems/world3d/polylineClip.ts, systems/world3d/roadGeometry.ts, systems/world3d/siteBoxBatches.ts, systems/world3d/siteGeometry.ts, systems/world3d/terrainFootingDetail.ts, systems/world3d/vegetationScatter.ts, systems/world3d/wallGeometry.ts, systems/world3d/waterGeometry.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/bridge/groundChunkMesh.ts, systems/worldforge/bridge/groundChunkWorkerCore.ts, systems/worldforge/bridge/groundRibbonBed.ts, systems/worldforge/town/canopyTreeSurvey.ts, systems/worldforge/vegetation/treeBatching.ts
 * Imports: 4 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

// Living-interiors live clock: the baked occupant render packet references the
// occupancy resolver's plan-feet station point and the interior body shape.
// Type-only imports — erased at compile, so they add no runtime dependency.
import type { StationFeetPoint, ResidentPrivateDoorAccess } from "../worldforge/bridge/buildingOccupancy";
import type { WallMaterial, RoofCovering } from '../worldforge/interior/blueprintTypes';
import type { OccupantBody } from "../worldforge/bridge/interiorParts";
import type { SiteRoofPolicy } from './siteRoofPolicy';

/**
 * A household member baked as a live-render packet (living-interiors slice).
 * The renderer resolves the member's position each integer game hour from
 * `stationsByHour` (plan feet, blueprint frame; null = OUT that hour) and draws
 * the parametric `body`. Present only on populated building sites — it replaces
 * the old static occupant boxes that were baked into `parts`.
 */
export interface BuildingOccupantRender {
  /**
   * Settlement owner for this body. Numeric roster ids restart in every burg,
   * so the render handoff needs the burg beside the landed household member key
   * before it can prove that an indoor body and a street instance are one person.
   * Older serialized/test packets may omit it and remain interior-only.
   */
  burgId?: number;
  /**
   * Stable render id. Named roster-backed members reuse the roster id so their
   * live body and marker nameplate refer to the same person.
   */
  id: number;
  /** Full display name carried with the body instead of inferred by the renderer. */
  name: string;
  /** Stable named-household identity shared with the roster when available. */
  householdMemberId?: string;
  /** Age band ('child' | 'adult' | 'elder'). */
  ageBand: string;
  /** Ancestry (a `raceGroups` name, e.g. "Elf", "Greenskins") — shapes the
   * rendered body. Absent on packets from before this field existed. */
  race?: string;
  /** Parametric body (per-person proportions + palette). */
  body: OccupantBody;
  /** stationsByHour[h] = the member's station at hour h (plan feet), or null when OUT. */
  stationsByHour: (StationFeetPoint | null)[];
  /** Source-backed resident claim; never a player or visitor permission. */
  privateDoorAccess?:ResidentPrivateDoorAccess;
  /**
   * Whether this building has a real destination for the resident this hour.
   * The separate arrival delay keeps the street body until its route arrives.
   * Older packets retain station-nullability ownership.
   */
  interiorOwnedByHour?: boolean[];
  /** Keep the street body until its measured door-to-door commute arrives. */
  interiorArrivalDelayByHour?: number[];
}

/** Integer chunk coordinate on the chunk grid. */
export interface ChunkCoord {
  cx: number;
  cy: number;
}

/**
 * The slice of WorldData needed to build one chunk's geometry.
 * Plan 3 extends this with intersecting rivers/roads/lakes and contained sites.
 */
export interface ChunkData {
  /** Ground ribbons use a copied source-bed window for stable wet coverage at
   * every display LOD. Absent means the existing continent/legacy producer.
   * Missing data on an explicitly native packet is unavailable, never dry. */
  groundRibbonMode?: 'native-source-bed-v1' | 'legacy-continent';
  groundRibbonBed?: import('../worldforge/bridge/groundRibbonBed').RibbonBedPatch;
  groundRibbonSource?: import('../worldforge/bridge/groundRibbonBed').RibbonBedPatch['source'];
  /** Explicit paired native polygon-water policy. Old/continent packets keep
   * their existing displayed-bed clipping. Plain tile IDs survive workers. */
  groundLakeTerrainTiles?: import('../worldforge/bridge/groundRibbonBed').GroundLakeTerrainTile[];
  cx: number;
  cy: number;
  /** Vertices per edge (square grid). */
  resolution: number;
  /** Sampled heights (0..100), length resolution*resolution, row-major. */
  heights: Float32Array;
  /** Per-vertex biome id, length resolution*resolution, nearest-neighbor sampled. */
  biomeIds: string[];
  /**
   * Optional per-vertex RGB biome tint (0..1), precomputed as blended samples.
   * Existing callers that only need nearest biome IDs can keep using `biomeIds`.
   */
  biomeColors?: Float32Array;
  /** River polylines clipped to this chunk (grid space). */
  rivers: ClippedPolyline[];
  /** Road polylines clipped to this chunk (grid space). */
  roads: ClippedPolyline[];
  /**
   * Market-square polygons clipped to this chunk (grid space). buildRoadMesh
   * paves each in flagstones (2026-10-28). Moved here from the separate
   * `ChunkPlazas` type in roadGeometry.ts on 2026-11-01 (GG-532).
   */
  plazas?: { points: { x: number; y: number }[] }[];
  /** Town wall rings clipped to this chunk (grid space), rendered as extruded barriers. */
  walls?: ClippedPolyline[];
  /**
   * Town dock/bridge deck quads clipped to this chunk (grid-space corners) with a
   * flat top in world-meters Y, rendered as low timber slabs over town water.
   * `kind` carries the civic role end-to-end (TG5) so the renderer can tint a
   * weathered-timber quay distinctly from a lighter bridge span — a dock and a
   * bridge must not look identical.
   */
  decks?: {
    points: { x: number; y: number }[];
    /** Original bridge corners in grid space. Shape and dressing use this span
     * before triangle clipping, so a chunk edge cannot rotate or restart an arch.
     * Optional for legacy packets and non-bridge decks; never a saved position. */
    sourcePoints?: { x: number; y: number }[];
    /** Explicit construction proposal; absence preserves established bridge geometry. */
    approachProfile?: import('./bridgeApproachProfile').BridgeApproachProfile;
    topY: number;
    kind: "dock" | "bridge" | "ford" | "fordStone";
    /**
     * Style-family deck detailing (styled-architecture slice): support-piling
     * spacing, edge railings, and parabolic bridge-arch rise. Absent decks
     * keep the plain flat slab.
     */
    detail?: { pilingSpacingM: number; railing: boolean; archRiseM: number };
    /** Optional per-deck tint (0..1 RGB) overriding the kind color. */
    color?: [number, number, number];
  }[];
  /**
   * Lake polygons clipped to this chunk (grid space) with a shared flat water surface.
   * Lakes are filled meshes, not ribbons, so the builder can triangulate them directly.
   */
  lakes?: {
    points: { x: number; y: number }[];
    /** Flat surface height for sea/lake; a river's LOWEST point (see centerline). */
    surfaceY: number;
    /**
     * What this body is. The three cannot share a height rule: the sea is flat
     * at zero, a lake is flat at its own elevation, and a river descends along
     * its course. Absent means a legacy continent lake (flat, as before).
     */
    kind?: "sea" | "lake" | "river";
    /**
     * Rivers only: ordered centerline (grid space) with a surface height per
     * point. Chunk clipping invents polygon vertices, so the renderer projects
     * each vertex onto this line and interpolates rather than carrying a
     * per-vertex height array that clipping would invalidate.
     */
    centerline?: { x: number; y: number; surfaceY: number }[];
    /**
     * Optional bed height under each point, world meters, read from the full
     * ground grid. The chunk's own heights are coarser (a point every 4 m), so
     * a lake laid in 1.5 m cells needs these for its depth shading.
     */
    bedY?: number[];
    /**
     * Optional points INSIDE the outline (grid space), with `interiorBedY` the
     * fine bed under each (2026-10-30). A large body (a town river channel)
     * filled from its outline alone has every vertex on the shore, where the
     * depth is about zero, so the whole sheet took the shore's pale, see-through
     * look. With these the sheet is filled with a mesh that samples the bed
     * inside the body too (waterGeometry `emitFilledBody`).
     */
    interior?: { x: number; y: number }[];
    interiorBedY?: number[];
  }[];
  /** Town road-gate gatehouse placements in this chunk (grid space), meshed by gateGeometry. */
  gatehouses?: Array<{
    x: number;
    y: number;
    angleRad: number;
    gapHalfM: number;
    form: "twinTowers" | "tunnelBlock" | "singleTower" | "waterGate";
    colorHex: string;
  }>;
  /** Sites whose center falls within this chunk (grid space). */
  sites: {
    id: string;
    /**
     * The type of site. Extended to include 'monster' to support rendering
     * hostile creatures as site-like markers in 3D ground mode.
     */
    kind: "town" | "dungeon" | "ruin" | "landmark" | "monster";
    position: { x: number; y: number };
    footprint: { x: number; y: number }[];
    walled: boolean;
    /**
     * Optional display text for HUD labels. When absent, World3D keeps the
     * older "Kind - id" fallback so existing towns and ruins read the same.
     */
    name?: string;
    /**
     * Optional per-site label distance in world meters. Roster occupants use
     * this to appear only at walking range without shrinking town labels.
     */
    labelRangeM?: number;
    population?: number;
    surfaceY: number;
    /**
     * Optional explicit building height in METERS (e.g. town-plan plots:
     * storeys Ã— 3 m). Without it the renderer keeps the kind-radius cube
     * (legacy). Added 2026-06-11 for Worldforge ground mode.
     */
    heightM?: number;
    /** Optional explicit render color (e.g. role tints from town plans). */
    colorHex?: string;
    /** Explicit role for texture/label semantics (replaces colorHex sniffing). */
    role?: string;
    /** Styled-architecture roof (absent = legacy hip + default brown). */
    roofForm?: "gable" | "hip" | "steep" | "flat";
    roofColorHex?: string;
    /** Family builds chimneys (solid-shell, non-flat roofs only). */
    chimney?: boolean;
    /**
     * Suppress the HUD nameplate for this site. Town-plan building plots
     * arrive as dozens of 'ruin' sites per settlement — labeling each one
     * buries the scene in chips, so only the town marker keeps its label.
     */
    unlabeled?: boolean;
    /**
     * Render no mesh for this site — nameplate only. At walking scale the
     * settlement's plot buildings ARE the town; the population-scaled
     * marker cube would dwarf them.
     */
    markerOnly?: boolean;
    /**
     * Seamless-interior parts (Worldforge L4): site-local boxes in METERS
     * (x along the footprint frontage, z inward from the street, y on the
     * ground). When present the renderer draws these walls/furnishings
     * instead of the solid footprint box — the building is enterable.
     */
    parts?: Array<{
      x: number;
      z: number;
      w: number;
      d: number;
      h: number;
      colorHex: string;
      baseY?: number;
      emissiveHex?: string;
      tag?: string;
      furnishing?: import('../worldforge/bridge/interiorParts').SitePart['furnishing'];
      door?: import('../worldforge/bridge/interiorParts').SitePart['door'];
      walkSurface?: import('../worldforge/bridge/interiorParts').SitePart['walkSurface'];
      stairSolid?: boolean;
      beam?: import('../worldforge/bridge/interiorParts').SitePart['beam'];
      wallMaterial?: WallMaterial;
      lightRole?: "window" | "hearth";
      /** Present in collision data but intentionally omitted from rendering. */
      renderRole?: "tactical-only";
    }>;
    /**
     * Interior wall envelope in meters (≤ plot footprint). Roofs and floor
     * slabs must size to THIS, not the footprint box — the plot is up to
     * 5 ft larger per axis (construction v2, 2026-06-12 visual review).
     */
    wallWidthM?: number;
    wallDepthM?: number;
    /**
     * Living-interiors live clock (baked once at world-gen). Length-24 schedules
     * the renderer re-resolves against the live game hour: `litHours[h]` = the
     * windows glow at hour h; `hearthHours[h]` = the hearth is lit. Present only
     * for populated plots (a resolved household); absent otherwise.
     */
    litHours?: boolean[];
    hearthHours?: boolean[];
    /** Baked occupant render packets — the family, resolved live per hour.
     *  Present only for populated plots. */
    occupants?: BuildingOccupantRender[];
    /** Interior envelope in PLAN FEET — the frame occupant stations resolve in
     *  (blueprint frame; matches litHours/occupants). Present only when occupants are. */
    interiorWidthFt?: number;
    interiorDepthFt?: number;
    /** Optional stable plan origin for one-sided structural extensions. */
    interiorOriginXFt?: number;
    interiorOriginYFt?: number;
    /**
     * Canonical router door relative to the building center in scene-axis
     * meters. The interior resident layer uses this exact endpoint for ownership
     * transfer; absent legacy packets retain the wall-center fallback.
     */
    frontDoorOffsetX?: number;
    frontDoorOffsetZ?: number;
    /** Explicit new-site exception; absent preserves the established roof. */
    roofPolicy?: SiteRoofPolicy;
    /**
     * Solved roof (BGv2 Task 5): the triangulated roof planes + tower caps as
     * ONE geometry group in site-local METERS (Y up). Present only for
     * blueprint-driven buildings whose plan carried a resolved style. When set,
     * the renderer draws this mesh AND skips the legacy whole-rect roof prism.
     */
    solvedRoof?: {
      roofCovering?: RoofCovering;
      positions: Float32Array;
      indices: Uint32Array;
      normals: Float32Array;
      colorHex: string;
    };
  }[];
}

/** Transferable geometry buffers for a chunk mesh, local to the chunk origin. */
export interface ChunkGeometryArrays {
  /** 3 floats (x,y,z) per vertex, local-space (chunk origin at 0,0). */
  positions: Float32Array;
  /** Triangle indices into positions. */
  indices: Uint32Array;
  /** 3 floats per vertex. */
  normals: Float32Array;
}

/** LOD tier for a loaded chunk, by chunk-distance from the camera. */
export type LodTier = "full" | "mid" | "low" | "culled";

/** Terrain mesh: heightfield geometry plus per-vertex RGB for biome tinting. */
export interface TerrainMesh extends ChunkGeometryArrays {
  /** 3 floats (r,g,b) per vertex, parallel to positions. */
  colors: Float32Array;
  /**
   * Per-edge skirt strips (stitched grids only). Interior seams are
   * bit-identical watertight, so a wall there can only ever rasterize as an
   * MSAA dotted-hairline artifact — the scene draws each strip ONLY while
   * that edge has no loaded neighbour (the streaming-window frontier).
   */
  skirts?: TerrainSkirts;
}

/** One skirt wall strip hanging from a chunk edge's anchor vertices. */
export interface TerrainEdgeSkirt extends ChunkGeometryArrays {
  colors: Float32Array;
}

/** The four per-edge skirt strips of a stitched terrain chunk. */
export interface TerrainSkirts {
  north: TerrainEdgeSkirt;
  east: TerrainEdgeSkirt;
  south: TerrainEdgeSkirt;
  west: TerrainEdgeSkirt;
}

/** A polyline (grid-space) clipped to a chunk, carrying per-point width in grid units. */
export interface ClippedPolyline {
  points: { x: number; y: number }[];
  /** Width in grid units, one per point (length === points.length). */
  width: number[];
  /**
   * Optional world-meter surface height at each point. Ground-mode rivers
   * carry this shared waterline so the mesh does not have to guess from the
   * already-carved terrain; roads and legacy continent rivers leave it absent.
   */
  waterlineY?: number[];
  /**
   * Optional render tint. Town wall-ring runs carry their style family's
   * wallTint (styled-architecture slice) so wallGeometry can vertex-color them.
   */
  colorHex?: string;
  /**
   * Optional distance of each point from the START of the whole source line,
   * meters. Road surfaces lay their stones and ruts along it, so the pattern
   * runs on across chunk seams instead of restarting at each one.
   */
  alongM?: number[];
  /**
   * GG-613: a retaining wall's own world-meter top and base at each point
   * (length === points.length). Absent on town walls, which stand a fixed
   * height on the ground.
   */
  wallTopY?: number[];
  wallBaseY?: number[];
}

/** A site contained in a chunk, with chunk-local placement for geometry. */
export interface ChunkSite {
  id: string;
  /**
   * The type of site. Extended to include 'monster' to support rendering
   * hostile creatures as site-like markers in 3D ground mode.
   */
  kind: "town" | "dungeon" | "ruin" | "landmark" | "monster";
  localX: number;
  localZ: number;
  /** Surface Y in world-space meters (heightToMeters applied), matching terrain exaggeration. */
  surfaceY: number;
  population?: number;
  radius: number;
  walled: boolean;
  /**
   * Optional HUD label text carried through from ChunkData. This lets ground
   * mode show a villager's roster name while older sites keep their fallback.
   */
  name?: string;
  /**
   * Optional per-site label range in world meters. It overrides only the
   * nameplate distance gate for this site, not geometry or streaming.
   */
  labelRangeM?: number;
  /**
   * Oriented-box footprint (2026-06-11, Worldforge ground mode): present
   * when the site arrived with a 4-corner footprint â€” the renderer then
   * draws a rotated boxWidth Ã— boxHeight Ã— boxDepth building instead of
   * the kind-radius cube. All meters; rotationY in radians.
   */
  colorHex?: string;
  /** Explicit role for texture/label semantics (replaces colorHex sniffing). */
  role?: string;
  /** Styled-architecture roof (absent = legacy hip + default brown). */
  roofForm?: "gable" | "hip" | "steep" | "flat";
  roofColorHex?: string;
  /** Family builds chimneys (solid-shell, non-flat roofs only). */
  chimney?: boolean;
  /** Suppress the HUD nameplate (see ChunkData.sites.unlabeled). */
  unlabeled?: boolean;
  /** Render no mesh — nameplate only (see ChunkData.sites.markerOnly). */
  markerOnly?: boolean;
  /** Seamless-interior boxes, site-local meters (see ChunkData.sites.parts). */
  parts?: Array<{
    x: number;
    z: number;
    w: number;
    d: number;
    h: number;
    colorHex: string;
    baseY?: number;
    emissiveHex?: string;
    tag?: string;
    furnishing?: import('../worldforge/bridge/interiorParts').SitePart['furnishing'];
    door?: import('../worldforge/bridge/interiorParts').SitePart['door'];
    walkSurface?: import('../worldforge/bridge/interiorParts').SitePart['walkSurface'];
    stairSolid?: boolean;
    beam?: import('../worldforge/bridge/interiorParts').SitePart['beam'];
    wallMaterial?: WallMaterial;
    lightRole?: "window" | "hearth";
    /** Present in collision data but intentionally omitted from rendering. */
    renderRole?: "tactical-only";
  }>;
  /** Interior wall envelope, meters (see ChunkData.sites.wallWidthM). */
  wallWidthM?: number;
  wallDepthM?: number;
  /** Living-interiors live clock: length-24 window-lit / hearth-lit schedules
   *  the renderer re-resolves against the live hour (see ChunkData.sites). */
  litHours?: boolean[];
  hearthHours?: boolean[];
  /** Baked occupant render packets — resolved live per hour (populated plots only). */
  occupants?: BuildingOccupantRender[];
  /** Interior envelope in PLAN FEET (blueprint frame) — occupant station frame. */
  interiorWidthFt?: number;
  interiorDepthFt?: number;
  /** Optional stable plan origin for one-sided structural extensions. */
  interiorOriginXFt?: number;
  interiorOriginYFt?: number;
  /** Canonical street-router door offset from this site center, scene meters. */
  frontDoorOffsetX?: number;
  frontDoorOffsetZ?: number;
  /** Exact source roof policy carried from the ground building packet. */
  roofPolicy?: SiteRoofPolicy;
  /** Solved roof group, site-local meters (see ChunkData.sites.solvedRoof).
   *  When set, the renderer draws it and skips the legacy roof prism. */
  solvedRoof?: {
    roofCovering?: RoofCovering;
    positions: Float32Array;
    indices: Uint32Array;
    normals: Float32Array;
    colorHex: string;
  };
  boxWidth?: number;
  boxDepth?: number;
  boxHeight?: number;
  rotationY?: number;
  /**
   * Which local-Z face of the oriented box fronts the street (+1 or −1).
   * Town-plan footprints wind oppositely on the two sides of a street, so
   * the renderer can't assume a fixed face for the door.
   */
  doorZSign?: number;
}

/** Exact artifact reference; neither numeric IDs nor ownership are invented here. */
export interface VegetationSourceRef { sourceKey: string; featureKey: string }

/** Instanced vegetation transforms for a chunk. */
export interface VegetationScatter {
  /** Opt-in references aligned with surviving transforms. Absence means unknown,
   * never permission to identify a tree by its changing batch index. */
  sourceRefs?: VegetationSourceRef[];
  positions: Float32Array;
  scales: Float32Array;
  rotations: Float32Array;
  /** Optional per-instance RGB (3 floats per instance) for color variety. */
  colors?: Float32Array;
  /**
   * Per-instance BIOME, as an index into `biomeTable` (grown-tree wave).
   *
   * The grown-tree path grows geometry from the biome's environment, so it
   * needs the biome itself. It used to be inferred from `colors`, which in
   * ground mode is a three-entry green table hashed off the feature id and
   * carries no biome at all. Codes rather than strings so the channel crosses
   * a worker boundary as one typed array instead of one string per tree.
   *
   * Absent on payloads built before this channel existed; the grown path then
   * FAILS LOUDLY rather than guessing a biome.
   */
  biomeCodes?: Uint8Array;
  /** The distinct biome keys `biomeCodes` indexes (`treeEnvironment` names). */
  biomeTable?: string[];
  /**
   * Lean toward the ground normal, radians, one per instance (surface-gate
   * wave). Baked at scatter time from a `SurfaceProbe`; the renderer applies it
   * as a tilt about `tiltAxes`. Absent = every instance stands upright.
   */
  tilts?: Float32Array;
  /** Horizontal tilt axis (x, z) per instance — 2 floats each, unit length. */
  tiltAxes?: Float32Array;
  /** Surface-gate rejection tally for this build. Instrumentation only. */
  gateStats?: import('../worldforge/terrain/surfaceProbe').SurfaceGateStats;
  /**
   * Stable payload fingerprint for the chunk that produced these buffers.
   * The renderer uses this to skip rewriting instance matrices when a worker
   * hands back a fresh wrapper for the same vegetation scatter payload.
   */
  cacheKey: string;
}

/** The full set of meshes for one chunk. terrain is always present; the rest optional. */
export interface ChunkMeshBundle {
  cx: number;
  cy: number;
  terrain: TerrainMesh;
  water?: ChunkGeometryArrays;
  /**
   * Roads/streets carry per-vertex `colors` so RoadPiece renders with
   * `vertexColors`: town streets tier their tint (avenue/street/lane) while
   * inherited regional roads fall back to packed dirt — one shared material.
   */
  roads?: ChunkGeometryArrays & { colors?: Float32Array };
  /**
   * Road verges (roadGeometry.buildRoadVergeMesh, 2026-10-28): a strip each
   * side of every road that fades into the ground. Carries the same `road`
   * road-space attribute as `roads`; drawn by the WebGPU road material only.
   */
  roadVerges?: ChunkGeometryArrays & { colors?: Float32Array };
  /**
   * Extruded town wall-ring barriers (Worldforge Option B). Carries optional
   * per-vertex `colors` (styled-architecture slice) so each town's ramparts
   * take their style family's wall tint under one vertex-colored material.
   */
  walls?: ChunkGeometryArrays & { colors?: Float32Array };
  /**
   * Gatehouse models at town road-gate openings (styled-architecture slice),
   * vertex-tinted with the burg's wall color like `walls`.
   */
  gates?: ChunkGeometryArrays & { colors?: Float32Array };
  /**
   * Town dock/bridge deck slabs over water (Worldforge Option B). Carries
   * per-vertex `colors` (TG5) so docks and bridges read distinctly under one
   * vertex-colored material.
   */
  decks?: ChunkGeometryArrays & {
    colors?: Float32Array;
    /** Triangle vertex indices for authored slab tops. Physical clearance uses
     * their 0.45 m underside; optional for older worker mesh packets. */
    slabTopIndices?: Uint32Array;
  };
  sites: ChunkSite[];
  vegetation?: VegetationScatter;
  /** Second vegetation layer (ground mode): bushes, rendered as their own
   * instanced mesh so trees and bushes can differ in geometry/palette. */
  bushes?: VegetationScatter;
  /**
   * Third vegetation layer (ground mode): the understory — ferns, fallen logs
   * and saplings. Its own type rather than a VegetationScatter because every
   * instance carries which species it is; the three share one placement pass
   * but not a mesh.
   */
  understory?: {
    positions: Float32Array;
    scales: Float32Array;
    rotations: Float32Array;
    colors: Float32Array;
    species: Array<'fern' | 'log' | 'sapling'>;
    count: number;
  };
}

/**
 * Async producer of a chunk's full mesh bundle. Worker-backed in production,
 * inline in tests. The optional `lod` carries the requested LOD tier so the
 * loader can sample/build the chunk at the matching mesh resolution
 * (W3D-G10 / T7); loaders fall back to full resolution when it is omitted.
 */
export type ChunkLoader = (
  cx: number,
  cy: number,
  lod?: LodTier,
) => Promise<ChunkMeshBundle>;

/** A chunk currently held in memory by the streamer. */
export interface LoadedChunk {
  cx: number;
  cy: number;
  bundle: ChunkMeshBundle;
  lod: LodTier;
}
