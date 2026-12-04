/**
 * Propose an inhabited excavated gallery with branching chambers, without
 * subdividing its underground volume into surface Voronoi plots.
 *
 * Callers supply stable building identities and required envelopes after their
 * household/work/furnishing program has been measured. This module reserves
 * space; it never generates substitute households or shrinks a request to fit.
 * It shares Worldforge seed paths and feet with the existing town pipeline.
 *
 * TODO(next-agent): connect authoritative rock/terrain admission, inhabited
 * chamber interiors, ventilation/utilities and a real surface approach before
 * rendering or activating this proposal in canonicalTown. The bounds below
 * are a caller's candidate excavation envelope, not proof of competent rock.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 06/11/2026, 23:24:22
 * Dependents: systems/worldforge/town/excavatedSettlementGround.ts
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { childSeedPath, rngFromPath, streamPath, type SeedPath } from '../seedPath';
import { CELL_FT, type BoundsFt, type Feet } from '../units';
import type { SettlementConnection, SettlementSpace } from './settlementTopology';

export interface ExcavatedBuildingRequest {
  buildingId: number;
  /** References the existing home/workplace identity; creates no household. */
  identityKey: string;
  widthFt: Feet;
  depthFt: Feet;
  clearHeightFt: Feet;
}

export interface ExcavatedSettlementInput {
  seedPath: SeedPath;
  /** Candidate source identity for later admission and drift checks. */
  siteSourceKey: string;
  rockEnvelope: BoundsFt & { bottomElevationFt: Feet; topElevationFt: Feet };
  floorElevationFt: Feet;
  passageWidthFt: Feet;
  passageHeightFt: Feet;
  /** Unexcavated separation between adjacent chambers and above/below them. */
  rockMarginFt: Feet;
  buildings: readonly ExcavatedBuildingRequest[];
}

export interface ExcavatedSettlementProposal {
  recipe: 'excavated-gallery-v1';
  status: 'proposal';
  siteSourceKey: string;
  seedPath: SeedPath;
  /** Retained unexcavated shell requested around each proposed space. */
  rockMarginFt: Feet;
  entranceSpaceId: string;
  /** Surface approach and its support still need separate admission. */
  entrance: { x: Feet; y: Feet; elevationFt: Feet };
  spaces: SettlementSpace[];
  connections: SettlementConnection[];
  buildings: Array<{
    buildingId: number;
    identityKey: string;
    seedPath: SeedPath;
    spaceId: string;
  }>;
}

export type ExcavatedSettlementResult =
  | { ok: true; proposal: ExcavatedSettlementProposal }
  | { ok: false; reason: 'invalid-input' | 'insufficient-rock-envelope' };

const positive = (value: number): boolean => Number.isFinite(value) && value > 0;
const roundUp = (value: number): number => Math.ceil(value / CELL_FT) * CELL_FT;

/** All-or-nothing: a failed fit retains every requested building at the caller. */
export function proposeExcavatedSettlement(input: ExcavatedSettlementInput): ExcavatedSettlementResult {
  const rock = input.rockEnvelope;
  const requests = input.buildings;
  if (!input.seedPath || !input.siteSourceKey || !requests.length ||
      ![rock.x, rock.y, rock.bottomElevationFt, rock.topElevationFt, input.floorElevationFt].every(Number.isFinite) ||
      ![rock.width, rock.height, input.passageWidthFt, input.passageHeightFt, input.rockMarginFt].every(positive) ||
      new Set(requests.map(request => request.buildingId)).size !== requests.length ||
      new Set(requests.map(request => request.identityKey)).size !== requests.length ||
      requests.some(request => !Number.isSafeInteger(request.buildingId) || request.buildingId < 0 ||
        !request.identityKey || ![request.widthFt, request.depthFt, request.clearHeightFt].every(positive))) {
    return { ok: false, reason: 'invalid-input' };
  }

  // Named substreams vary arrangement without inventing a race-based house size.
  // Sorting first makes caller enumeration order irrelevant to the same request.
  const rng = rngFromPath(streamPath(input.seedPath, 'excavated-gallery-v1'));
  const ordered = [...requests].sort((a, b) => a.buildingId - b.buildingId);
  for (let i = ordered.length - 1; i > 0; i--) {
    const j = rng.nextInt(0, i + 1);
    [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
  }
  const width = roundUp(input.passageWidthFt);
  const height = input.passageHeightFt;
  const margin = roundUp(input.rockMarginFt);
  const rows: Array<{ sites: ExcavatedBuildingRequest[]; depth: number }> = [];
  for (let i = 0; i < ordered.length; i += 2) {
    const sites = ordered.slice(i, i + 2);
    rows.push({ sites, depth: Math.max(width, ...sites.map(site => roundUp(site.depthFt))) });
  }
  const length = margin + rows.reduce((sum, row) => sum + row.depth + margin, 0);
  const centerX = rock.x + rock.width / 2;
  const maxWidth = Math.max(...requests.map(site => roundUp(site.widthFt)));
  const maxHeight = Math.max(height, ...requests.map(site => site.clearHeightFt));
  if (!Number.isFinite(length) || maxWidth * 2 + width + margin * 4 > rock.width || length > rock.height ||
      input.floorElevationFt - margin < rock.bottomElevationFt ||
      input.floorElevationFt + maxHeight + margin > rock.topElevationFt) {
    return { ok: false, reason: 'insufficient-rock-envelope' };
  }

  const spineId = 'passage:main';
  const floorElevationFt = input.floorElevationFt;
  const spaces: SettlementSpace[] = [{
    id: spineId, kind: 'passage', floorElevationFt, clearHeightFt: height,
    bounds: { x: centerX - width / 2, y: rock.y, width, height: length },
  }];
  const connections: SettlementConnection[] = [];
  const buildings: ExcavatedSettlementProposal['buildings'] = [];
  let cursor = rock.y + margin;
  for (const row of rows) {
    for (let side = 0; side < row.sites.length; side++) {
      const request = row.sites[side];
      const chamberWidth = roundUp(request.widthFt);
      // Even a shallow store needs a complete opening and turning strip. Never
      // let a wide gallery portal cut beyond the end of its destination chamber.
      const chamberDepth = Math.max(width, roundUp(request.depthFt));
      const chamberId = `chamber:${request.buildingId}`;
      const branchId = `passage:${request.buildingId}`;
      const chamberX = side === 0 ? centerX - width / 2 - margin - chamberWidth : centerX + width / 2 + margin;
      const centerY = cursor + row.depth / 2;
      spaces.push({
        id: chamberId, kind: 'chamber', floorElevationFt, clearHeightFt: request.clearHeightFt,
        bounds: { x: chamberX, y: centerY - chamberDepth / 2, width: chamberWidth, height: chamberDepth },
      }, {
        id: branchId, kind: 'passage', floorElevationFt, clearHeightFt: height,
        bounds: { x: side === 0 ? centerX - width / 2 - margin : centerX + width / 2,
          y: centerY - width / 2, width: margin, height: width },
      });
      for (const [suffix, from, to, x] of [
        ['main', spineId, branchId, side === 0 ? centerX - width / 2 : centerX + width / 2],
        ['chamber', branchId, chamberId, side === 0 ? chamberX + chamberWidth : chamberX],
      ] as const) {
        connections.push({
          id: `opening:${request.buildingId}:${suffix}`, from, to, traversal: 'walk',
          opening: { x, y: centerY, elevationFt: floorElevationFt, widthFt: width,
            heightFt: Math.min(height, request.clearHeightFt) },
        });
      }
      buildings.push({ buildingId: request.buildingId, identityKey: request.identityKey,
        seedPath: childSeedPath(input.seedPath, `building:${request.buildingId}`), spaceId: chamberId });
    }
    cursor += row.depth + margin;
  }
  return { ok: true, proposal: {
    recipe: 'excavated-gallery-v1', status: 'proposal', siteSourceKey: input.siteSourceKey,
    seedPath: input.seedPath, rockMarginFt: margin, entranceSpaceId: spineId,
    entrance: { x: centerX, y: rock.y, elevationFt: floorElevationFt },
    spaces, connections, buildings,
  } };
}
