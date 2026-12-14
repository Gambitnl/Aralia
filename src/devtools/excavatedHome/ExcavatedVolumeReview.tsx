/** Detached cliff example: inspect actual excavation geometry, never a save. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 03:18:48
 * Dependents: devtools/excavatedHome/ExcavatedHomePreview.tsx
 * Imports: 17 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { BufferAttribute, BufferGeometry, Plane, Vector3 } from 'three';
import { buildTerrainVolumeSeam, terrainVolumeBoundaryCovered, terrainOutsideVolume, type TerrainVolumeReplacement } from '../../systems/world3d/terrainFootingDetail';
import type { TerrainMesh } from '../../systems/world3d/types';
import { prepareExcavatedTerrainBoundary } from '../../systems/world3d/excavatedTerrainBoundary';
import { metersFromFeet, feetFromMeters } from '../../systems/worldforge/units';
import { fillBubbleFromGround, groundSource } from '../../systems/worldforge/terrain/groundVolumeFromWorld';
import { Material } from '../../systems/worldforge/terrain/voxelVolume';
import { columnSpans, volumeBed } from '../../systems/worldforge/terrain/volumeSurface';
import { bakeTintField, planSlabs } from '../../systems/worldforge/terrain/volumeBubbleCore';
import VolumeGroundBubble from '../../components/World3D/VolumeGroundBubble';
import type { BubbleVolume } from '../../components/World3D/createVolumeBubbleClient';
import { prepareExcavatedBubble } from '../../components/World3D/preparedExcavatedBubble';
import { proposeInhabitedExcavatedSettlement } from '../../systems/worldforge/town/inhabitedExcavatedSettlement';
import { excavateSettlementVolume } from '../../systems/worldforge/town/excavateSettlementVolume';
import { prepareExcavatedHomeSites } from '../../systems/world3d/excavatedHomeSites';
import { metersToHeight } from '../../systems/world3d/config';
import type { GroundWorld } from '../../systems/worldforge/bridge/groundChunkLoader';
import { doorPartForState, siteOrientationFromQuad, sitePartLocalOffset } from '../../systems/worldforge/bridge/sitePartTransform';

function reviewShell() {
  // Explicit synthetic geology. This is neither a sampled mountain nor a
  // declaration that every household or ancestry belongs in competent rock.
  const fill = fillBubbleFromGround(groundSource((_, z) => metersFromFeet(z < metersFromFeet(10) ? -10 : 8)),
    metersFromFeet(72), metersFromFeet(72), metersFromFeet(176), metersFromFeet(2),
    [{ substance: Material.Granite, depthM: Infinity }]);
  const x = metersFromFeet(70), z = metersFromFeet(6);
  const floor = columnSpans(fill, Math.floor((x - fill.originM[0]) / fill.cellM), Math.floor((z - fill.originM[2]) / fill.cellM))[0].floorY;
  const home = (buildingId: number, farm: boolean) => ({ buildingId, type: farm ? 'farmstead' as const : 'cottage' as const,
    maxWidthFt: 80, maxDepthFt: 150, clearHeightFt: 10, body: { walkingWidthM: 1.2, heightM: 2 }, ageByTag: { 'child:0': 4, 'child:1': 10 },
    household: { homeId: `synthetic-review:${buildingId}`, trade: farm ? 'farmer' : 'labourer', worksAtHome: farm,
      wealth: farm ? 'poor' as const : 'common' as const, slots: [
        { tag: 'head', role: 'head' as const, ageBand: 'adult' as const }, { tag: 'spouse', role: 'spouse' as const, ageBand: 'adult' as const },
        { tag: 'child:0', role: 'child' as const, ageBand: 'child' as const }, { tag: 'child:1', role: 'child' as const, ageBand: 'child' as const },
      ] } });
  const groundVolume = { ...fill, sourceKey: 'cliff-review', revision: 'source:1' };
  const layout = proposeInhabitedExcavatedSettlement({ seedPath: 'wf:42/mountain:1', siteSourceKey: 'cliff-review',
    rockEnvelope: { x: 0, y: 20, width: 140, height: 120, bottomElevationFt: -40, topElevationFt: 20 },
    floorElevationFt: feetFromMeters(floor), passageWidthFt: 10, passageHeightFt: 10, rockMarginFt: 5,
    homes: [home(7, true), home(9, false)], ground: groundVolume, planOriginM: [0, 0, 0], maxVoxelVisits: 1_000_000 });
  if (!layout.ok) throw new Error(layout.reason);
  const result = excavateSettlementVolume({ proposal: layout.proposal.settlement, ground: groundVolume,
    planOriginM: [0, 0, 0], outsideFootM: [x, floor, z], body: { radiusM: 0.6, heightM: 2 },
    maxVoxelVisits: 1_000_000 });
  if (!result.ok) throw new Error(result.reason);
  // A preview's part-only canvas is not a canonical mount receipt. Normal
  // movement must wait for the real source/terrain/renderer admission path.
  const ground = { cols: 1, rows: 1, heights: [metersToHeight(metersFromFeet(8))], buildings: [], props: [] } as unknown as GroundWorld;
  // These receipts belong only to this isolated review. A campaign still
  // needs source admission and local heightfield replacement before movement.
  const runtime = { volume: null as BubbleVolume | null, terrainKey: undefined as string | undefined, homeKey: undefined as string | undefined, landKey: undefined as string | undefined };
  const prepared = prepareExcavatedHomeSites({ proposal: layout.proposal, candidate: result.candidate, ground, planOriginM: [0, 0, 0],
    siteRefs: new Map([[7, { id: 'review-site:7', role: 'house' }], [9, { id: 'review-site:9', role: 'house' }]]), liveSource: () => runtime.volume,
    mountedGeometryKey: () => runtime.terrainKey === result.candidate.candidateKey && runtime.landKey === runtime.homeKey ? runtime.homeKey : undefined });
  // Retain the actual synthetic source's granite and original surface datum.
  // The production worker receives a detached cut snapshot, never a refill
  // from the uncut heightfield. Its returned volume becomes the live owner.
  const base: BubbleVolume = { ...fill, originM: [...fill.originM], originalTopY: volumeBed(fill).bedY,
    slabCount: planSlabs(fill.cellsPerEdge, fill.cellsY).length, stackKey: 'review:granite',
    stack: [{ substance: Material.Granite, depthM: Infinity }],
    stackCounts: { 'review:granite': fill.cellsPerEdge ** 2 }, minorityShare: 0,
    tintField: bakeTintField(() => [1, 1, 1], fill.originM, fill.cellM, fill.cellsPerEdge) };
  const source = prepareExcavatedBubble(result.candidate, base, { sourceKey: groundVolume.sourceKey, revision: groundVolume.revision });
  const boundary = prepareExcavatedTerrainBoundary(result.candidate, prepared.geometryKey);
  if (!boundary.ok) throw new Error(boundary.reason);
  // A narrow review-only extension repeats the retained edge column outside
  // the volume. It shows exact local replacement, not a surveyed world join.
  const padding = 2, size = fill.cellsPerEdge + 1 + padding * 2;
  const positions = new Float32Array(size * size * 3), normals = new Float32Array(positions.length), colors = new Float32Array(positions.length);
  const indices: number[] = [];
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    const n = (j * size + i) * 3, cx = Math.max(0, Math.min(fill.cellsPerEdge - 1, i - padding)), cz = Math.max(0, Math.min(fill.cellsPerEdge - 1, j - padding));
    positions.set([fill.originM[0] + (i - padding) * fill.cellM, base.originalTopY[cz * fill.cellsPerEdge + cx], fill.originM[2] + (j - padding) * fill.cellM], n);
    normals.set([0, 1, 0], n); colors.set([0.28, 0.33, 0.23], n);
    if (i + 1 < size && j + 1 < size) { const a = j * size + i; indices.push(a, a + size, a + 1, a + 1, a + size, a + size + 1); }
  }
  const sourceTerrain: TerrainMesh = { positions, normals, colors, indices: new Uint32Array(indices) };
  return { ground, source, sourceTerrain, boundary: boundary.replacement, prepared, candidate: result.candidate, runtime };
}

/** Clip only this isolated review canvas, including production worker slabs.
 * Restore the renderer's previous planes on remount; this grants no passage. */
function ReviewClipping({ planes }: { planes: Plane[] }) {
  const { gl } = useThree();
  useEffect(() => { const previous = gl.clippingPlanes; gl.clippingPlanes = planes;
    return () => { gl.clippingPlanes = previous; }; }, [gl, planes]);
  return null;
}

/** Show the retained source sheet until volume and homes commit; cut only
 * their matching footprint. Walking waits for this third render receipt too. */
function ReviewHeightfield({ source, replacement, onMounted }: { source: TerrainMesh; replacement?: TerrainVolumeReplacement; onMounted: (key: string | undefined) => void }) {
  const drawing = useMemo(() => {
    const seam = replacement?.boundary ? buildTerrainVolumeSeam(source, { x: 0, z: 0 }, replacement) : undefined;
    const complete = replacement && (!replacement.boundary || (seam && terrainVolumeBoundaryCovered(replacement, [seam])));
    // Keep the original sheet and refuse readiness if actual exterior faces
    // do not cover the complete retained perimeter. This is still no source
    // admission or body-route certificate.
    const mesh = terrainOutsideVolume(source, { x: 0, z: 0 }, complete ? replacement : undefined), g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(mesh.positions, 3));
    g.setAttribute('normal', new BufferAttribute(mesh.normals, 3));
    g.setAttribute('color', new BufferAttribute(mesh.colors, 3));
    g.setIndex(new BufferAttribute(mesh.indices, 1)); return { geometry: g, key: complete ? replacement.key : undefined };
  }, [source, replacement]);
  useEffect(() => () => drawing.geometry.dispose(), [drawing]);
  useLayoutEffect(() => { onMounted(drawing.key); return () => onMounted(undefined); }, [drawing, onMounted]);
  return <mesh geometry={drawing.geometry} dispose={null}><meshStandardMaterial vertexColors roughness={0.95} /></mesh>;
}

/** Receipt for the exact parts committed in this canvas. Door leaves retain
 * their original identities; opening a review leaf never grants access. */
function ReviewHomes({ prepared, openDoors, clipping, onMounted }: {
  prepared: ReturnType<typeof reviewShell>['prepared']; openDoors: boolean; clipping: Plane[];
  onMounted: (key: string | undefined) => void;
}) {
  useLayoutEffect(() => { onMounted(prepared.geometryKey); return () => onMounted(undefined); }, [prepared, onMounted]);
  return <>{prepared.sites.map(site => {
    const b = site.building, orientation = siteOrientationFromQuad(b.cornersM);
    return <group key={b.id} position={[b.xM, site.rootDatumYM, b.zM]} rotation={[0, orientation.rotationY, 0]}>
      {b.parts.map((source, index) => {
        const part = doorPartForState(source, openDoors), at = sitePartLocalOffset(part, orientation.doorZSign);
        return <mesh key={index} position={[at.x, at.y, at.z]}>
          <boxGeometry args={[part.w, part.h, part.d]} />
          <meshStandardMaterial color={part.colorHex} roughness={0.9} clippingPlanes={clipping} />
        </mesh>;
      })}
    </group>;
  })}</>;
}

/** Orbit inspection is a design tool, not the normal gameplay controller. */
export default function ExcavatedVolumeReview({ onBack }: { onBack: () => void }) {
  const shell = useMemo(() => reviewShell(), []);
  const [cutaway, setCutaway] = useState(false);
  const [openDoors, setOpenDoors] = useState(false);
  const [overview, setOverview] = useState(false);
  const [mountedKey, setMountedKey] = useState<string | undefined>();
  const [sourceError, setSourceError] = useState<string | undefined>();
  const [homeMountedKey, setHomeMountedKey] = useState<string | undefined>();
  const [landMountedKey, setLandMountedKey] = useState<string | undefined>();
  const acceptVolume = React.useCallback((volume: BubbleVolume) => { shell.runtime.volume = volume; }, [shell]);
  const acceptTerrain = React.useCallback((key: string | undefined) => { shell.runtime.terrainKey = key; setMountedKey(key); }, [shell]);
  const acceptHomes = React.useCallback((key: string | undefined) => { shell.runtime.homeKey = key; setHomeMountedKey(key); }, [shell]);
  const acceptLand = React.useCallback((key: string | undefined) => { shell.runtime.landKey = key; setLandMountedKey(key); }, [shell]);
  const replacement = useMemo<TerrainVolumeReplacement | undefined>(() => mountedKey === shell.source.candidateKey && homeMountedKey === shell.prepared.geometryKey
    ? shell.boundary : undefined, [shell, mountedKey, homeMountedKey]);
  const sceneOrigin = useMemo(() => ({ x: 0, z: 0 }), []);
  const [x, y, z] = shell.candidate.approach.outsideFootM;
  const clipping = useMemo(() => cutaway ? [new Plane(new Vector3(0, -1, 0), y + 1.4)] : [], [cutaway, y]);
  return <section className="h-full overflow-y-auto p-5 text-slate-100">
    <button className="rounded border border-slate-600 px-3 py-2" onClick={onBack}>Back to household plans</button>
    <h1 className="mt-4 text-3xl font-semibold">Furnished excavation review</h1>
    <p className="mt-2 max-w-4xl text-slate-300">Two synthetic families share a granite gallery: a modest farmer and an ordinary labourer. Drag to orbit; scroll to zoom. The capsule marks a 1.2 m wide, 2 m tall design body at the supported entrance.</p>
    <p role="status" className="my-4">{shell.candidate.changedCells} rock cells removed · {mountedKey === shell.source.candidateKey ? 'worker terrain mounted' : 'waiting for matching worker terrain'} · {shell.prepared.sites.length} furnished homes · {homeMountedKey === shell.prepared.geometryKey && shell.prepared.surfaces.supportReadyAt?.(x, z) ? 'matching walking geometry ready' : 'walking geometry unavailable'} · {landMountedKey === shell.prepared.geometryKey ? 'local ground replaced' : 'original ground retained'}</p>
    {sourceError && <p role="alert" className="text-red-300">Terrain refused: {sourceError}</p>}
    <div className="my-4 flex flex-wrap gap-5">
      <label><input type="checkbox" checked={cutaway} onChange={e => setCutaway(e.target.checked)} /> Cutaway inspection</label>
      <label><input type="checkbox" checked={openDoors} onChange={e => setOpenDoors(e.target.checked)} /> Open review door leaves</label>
      <button className="rounded border border-slate-600 px-3 py-1" onClick={() => setOverview(value => !value)}>{overview ? 'View entrance' : 'Frame homes'}</button>
    </div>
    <div className="h-[480px] min-h-[320px] overflow-hidden rounded border border-slate-700">
      <Canvas key={overview ? 'overview' : 'entrance'} camera={{ position: overview ? [x + 18, y + 34, z + 30] : [x + 2.5, y + 2.8, z - 3], fov: 55 }} dpr={[1, 1.5]} gl={{ localClippingEnabled: true }}>
        <color attach="background" args={['#18232b']} />
        <ambientLight intensity={1.6} />
        <directionalLight position={[x - 8, y + 20, z - 15]} intensity={2} />
        <pointLight position={[x, y + 2, z + 5]} intensity={25} distance={18} />
        <ReviewClipping planes={clipping} />
        <ReviewHeightfield source={shell.sourceTerrain} replacement={replacement} onMounted={acceptLand} />
        <VolumeGroundBubble ground={shell.ground} sceneOrigin={sceneOrigin} playerGroundPos={null}
          preparedSource={shell.source} onVolume={acceptVolume} onMountedSource={acceptTerrain} onSourceError={setSourceError} />
        <ReviewHomes prepared={shell.prepared} openDoors={openDoors} clipping={clipping} onMounted={acceptHomes} />
        <mesh position={[x, y + 1, z]}>
          <capsuleGeometry args={[0.6, 0.8, 8, 16]} /><meshStandardMaterial color="#e6a84e" wireframe />
        </mesh>
        <OrbitControls target={overview ? [x, y + 0.8, z + 12] : [x, y + 1.3, z + 4]} minDistance={1} maxDistance={45} />
      </Canvas>
    </div>
    <p className="mt-4 max-w-4xl text-amber-200">Design review only. The cutaway changes visibility; opening review leaves grants no access. Material finish, structural admission, utilities, actual player/NPC controls, permissions and full save/reload are still required. No campaign position or possession changes.</p>
  </section>;
}
