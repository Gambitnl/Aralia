// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Builds all 10 interactive 3D courtyard props (tavern chair, supply crate,
//   palisade wall, overhead archway, combat dummy, treasure chest, anvil & forge,
//   weapon rack, stone well, and hearth campfire) plus shared PBR material and
//   disposal helpers.
//
// WHY IT EXISTS:
//   Separating raw Three.js mesh assembly from collision math and runtime stage
//   logic makes adding or reshaping a prop straightforward without touching any
//   physics code.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `stageProps.ts` (spawns props onto the courtyard stage) and
//              `heldWeapons.ts` (shares `createResourceBucket` & `disposeObjectTree`).
//   Depends on: `three` and `stagePropTypes.ts`.
// ============================================================================

import * as THREE from 'three';
import type {
  AnvilForgePhysics,
  CampfireHearthPhysics,
  TrainingDummyPhysics,
  TreasureChestPhysics,
  WaterWellPhysics,
  WeaponRackPhysics,
} from './stagePropTypes';

// ============================================================================
// SHARED PBR MATERIAL & DISPOSAL FACTORIES
// ============================================================================
// Tracks geometries and materials created for each prop or weapon so cleanup
// disposes GPU buffers cleanly, and builds subtle ground selection rings.
// ============================================================================

interface MaterialBucket {
  materials: THREE.Material[];
  geometries: THREE.BufferGeometry[];
  makeMat(params: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial;
  trackGeom<T extends THREE.BufferGeometry>(g: T): T;
  tagPropHierarchy(root: THREE.Object3D, propId: string): void;
  disposeAll(): void;
}

export function createResourceBucket(): MaterialBucket {
  const materials: THREE.Material[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  return {
    materials,
    geometries,
    makeMat(params) {
      const m = new THREE.MeshStandardMaterial(params);
      materials.push(m);
      return m;
    },
    trackGeom<T extends THREE.BufferGeometry>(g: T): T {
      geometries.push(g);
      return g;
    },
    tagPropHierarchy(root, propId) {
      root.traverse((obj) => {
        obj.userData.interactivePropId = propId;
        if ((obj as THREE.Mesh).isMesh) {
          obj.castShadow = true;
          obj.receiveShadow = true;
        }
      });
    },
    disposeAll() {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      geometries.length = 0;
      materials.length = 0;
    },
  };
}

export function createSelectionRing(
  radius: number,
  colorHex: number,
): { ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const geom = new THREE.RingGeometry(Math.max(0.18, radius - 0.055), radius, 40);
  geom.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.y = 0.006;
  mesh.name = 'prop:selectionRing';
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  return { ringMesh: mesh, ringMat: mat };
}

export function disposeObjectTree(obj: THREE.Object3D): void {
  obj.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) m.dispose();
      } else {
        mesh.material?.dispose();
      }
    }
  });
}

// ============================================================================
// STAGE PROP MESH BUILDERS
// ============================================================================
// Each builder constructs a grounded prop at y = 0 with local +Z = forward.
// Heights and footprints track the supplied Engine #6 scaled `dimensions`.
// ============================================================================

export function buildChairProp(
  id: string,
  dims: [number, number, number],
): { group: THREE.Group; ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const [w, seatTopY, d] = dims;
  const s = seatTopY / 0.4;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:chair:${id}`;

  const oakMat = bucket.makeMat({ color: '#6b472c', roughness: 0.78, metalness: 0.05 });
  const darkWoodMat = bucket.makeMat({ color: '#472d1b', roughness: 0.82, metalness: 0.04 });
  const brassMat = bucket.makeMat({ color: '#c49a45', roughness: 0.36, metalness: 0.78 });

  const seatThick = 0.046 * s;
  const legH = Math.max(0.08, seatTopY - seatThick);
  const legRTop = 0.024 * s;
  const legRBot = 0.018 * s;
  const legGeom = bucket.trackGeom(new THREE.CylinderGeometry(legRTop, legRBot, legH, 10));

  const lx = w * 0.40;
  const lz = d * 0.39;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const leg = new THREE.Mesh(legGeom, darkWoodMat);
      leg.position.set(sx * lx, legH * 0.5, sz * lz);
      group.add(leg);
    }
  }

  // Horizontal side stretchers & seat apron rails give tavern furniture crisp solidity.
  const sideStretcherGeom = bucket.trackGeom(new THREE.BoxGeometry(0.024 * s, 0.026 * s, lz * 2));
  const frontBackStretcherGeom = bucket.trackGeom(new THREE.BoxGeometry(lx * 2, 0.024 * s, 0.024 * s));
  for (const sx of [-1, 1]) {
    const st = new THREE.Mesh(sideStretcherGeom, darkWoodMat);
    st.position.set(sx * lx, legH * 0.32, 0);
    group.add(st);
  }
  const backStr = new THREE.Mesh(frontBackStretcherGeom, darkWoodMat);
  backStr.position.set(0, legH * 0.32, -lz);
  group.add(backStr);

  // Seat plank shifted trivially -Z? Kept centered on local origin so seated hips land cleanly on middle.
  const seat = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w, seatThick, d)),
    oakMat,
  );
  seat.position.set(0, seatTopY - seatThick * 0.5, 0);
  group.add(seat);

  // Front rounded comfort lip + brass studs.
  const lip = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(seatThick * 0.48, seatThick * 0.48, w * 0.99, 10)),
    oakMat,
  );
  lip.rotation.z = Math.PI / 2;
  lip.position.set(0, seatTopY - seatThick * 0.5, d * 0.49);
  group.add(lip);

  // Backrest placed strictly along the -Z back edge and reclined -0.09 rad so
  // the seated character (facing +Z) leans comfortably without clipping.
  const backrest = new THREE.Group();
  backrest.position.set(0, seatTopY, -d * 0.43);
  backrest.rotation.x = -0.09;
  const backH = 0.44 * s;
  const stileGeom = bucket.trackGeom(new THREE.BoxGeometry(0.036 * s, backH, 0.034 * s));
  for (const sx of [-1, 1]) {
    const stile = new THREE.Mesh(stileGeom, darkWoodMat);
    stile.position.set(sx * lx, backH * 0.5, 0);
    backrest.add(stile);

    const finial = new THREE.Mesh(
      bucket.trackGeom(new THREE.SphereGeometry(0.022 * s, 8, 6)),
      brassMat,
    );
    finial.position.set(sx * lx, backH + 0.015 * s, 0);
    backrest.add(finial);
  }
  const railGeom = bucket.trackGeom(new THREE.BoxGeometry(w * 0.94, 0.068 * s, 0.028 * s));
  const topRail = new THREE.Mesh(railGeom, oakMat);
  topRail.position.set(0, backH * 0.86, 0);
  const midRail = new THREE.Mesh(railGeom, oakMat);
  midRail.position.set(0, backH * 0.52, 0);
  const splatGeom = bucket.trackGeom(new THREE.BoxGeometry(0.05 * s, backH * 0.72, 0.02 * s));
  const centerSplat = new THREE.Mesh(splatGeom, oakMat);
  centerSplat.position.set(0, backH * 0.44, 0);
  backrest.add(topRail, midRail, centerSplat);
  group.add(backrest);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.max(w, d) * 0.92, 0x38bdf8);
  group.add(ringMesh);
  return { group, ringMesh, ringMat };
}

export function buildCrateProp(
  id: string,
  dims: [number, number, number],
): { group: THREE.Group; ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const [w, h, d] = dims;
  const s = h / 0.5;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:crate:${id}`;

  const plankMat = bucket.makeMat({ color: '#7d5634', roughness: 0.80, metalness: 0.04 });
  const frameMat = bucket.makeMat({ color: '#5b3c22', roughness: 0.84, metalness: 0.04 });
  const ironMat = bucket.makeMat({ color: '#333b45', roughness: 0.46, metalness: 0.76 });

  const inset = 0.04 * s;
  const core = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w - inset, h - inset, d - inset)),
    plankMat,
  );
  core.position.y = h * 0.5;
  group.add(core);

  // Corner vertical timber posts & top/bottom horizontal rails sitting flush with `h`.
  const postThick = 0.055 * s;
  const vPostGeom = bucket.trackGeom(new THREE.BoxGeometry(postThick, h, postThick));
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const p = new THREE.Mesh(vPostGeom, frameMat);
      p.position.set(sx * (w * 0.5 - postThick * 0.5), h * 0.5, sz * (d * 0.5 - postThick * 0.5));
      group.add(p);
    }
  }

  // Top & bottom border slats along Z and X.
  const barThick = 0.048 * s;
  const zBarGeom = bucket.trackGeom(new THREE.BoxGeometry(w, barThick, barThick));
  const xBarGeom = bucket.trackGeom(new THREE.BoxGeometry(barThick, barThick, d));
  for (const yPos of [barThick * 0.5, h - barThick * 0.5]) {
    for (const sz of [-1, 1]) {
      const bz = new THREE.Mesh(zBarGeom, frameMat);
      bz.position.set(0, yPos, sz * (d * 0.5 - barThick * 0.5));
      group.add(bz);
    }
    for (const sx of [-1, 1]) {
      const bx = new THREE.Mesh(xBarGeom, frameMat);
      bx.position.set(sx * (w * 0.5 - barThick * 0.5), yPos, 0);
      group.add(bx);
    }
  }

  // Diagonal bracing across front/back faces and top lid slats.
  const diagLen = Math.hypot(w * 0.82, h * 0.82);
  const diagAngle = Math.atan2(h * 0.82, w * 0.82);
  const diagGeom = bucket.trackGeom(new THREE.BoxGeometry(diagLen, 0.042 * s, 0.025 * s));
  for (const sz of [-1, 1]) {
    const diag = new THREE.Mesh(diagGeom, frameMat);
    diag.position.set(0, h * 0.5, sz * (d * 0.5 - inset * 0.45));
    diag.rotation.z = sz > 0 ? diagAngle : -diagAngle;
    group.add(diag);
  }

  // Iron reinforcement bands near top/bottom corners.
  const bandGeom = bucket.trackGeom(new THREE.BoxGeometry(w + 0.008 * s, 0.028 * s, d + 0.008 * s));
  for (const yf of [0.16, 0.84]) {
    const band = new THREE.Mesh(bandGeom, ironMat);
    band.position.y = h * yf;
    group.add(band);
  }

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.hypot(w, d) * 0.58, 0x38bdf8);
  group.add(ringMesh);
  return { group, ringMesh, ringMat };
}

export function buildVaultWallProp(
  id: string,
  dims: [number, number, number],
): { group: THREE.Group; ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const [w, h, d] = dims;
  const s = h / 0.81;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:vault_wall:${id}`;

  const stoneMat = bucket.makeMat({ color: '#5c636b', roughness: 0.90, metalness: 0.06 });
  const timberMat = bucket.makeMat({ color: '#6b472b', roughness: 0.78, metalness: 0.05 });
  const railMat = bucket.makeMat({ color: '#8a5d36', roughness: 0.62, metalness: 0.05 });
  const ironMat = bucket.makeMat({ color: '#313942', roughness: 0.44, metalness: 0.80 });

  const railR = Math.max(0.035 * s, d * 0.28);
  const wallH = Math.max(0.2, h - railR * 1.4);

  // Twin stone plinth feet keeping the timber wall grounded convincingly on the stage.
  const plinthGeom = bucket.trackGeom(new THREE.BoxGeometry(0.28 * s, 0.16 * s, d * 1.55));
  for (const sx of [-1, 1]) {
    const pl = new THREE.Mesh(plinthGeom, stoneMat);
    pl.position.set(sx * w * 0.34, 0.08 * s, 0);
    group.add(pl);
  }

  // Plank wall body + vertical seam grooves (multi-plank look).
  const plankCount = 7;
  const plankW = (w * 0.96) / plankCount;
  const plankGeom = bucket.trackGeom(new THREE.BoxGeometry(plankW * 0.92, wallH, d * 0.72));
  for (let i = 0; i < plankCount; i++) {
    const px = -w * 0.48 + plankW * (i + 0.5);
    const plank = new THREE.Mesh(plankGeom, timberMat);
    plank.position.set(px, wallH * 0.5, 0);
    group.add(plank);
  }

  // Smooth rounded top rail whose upper crown sits precisely at y = h.
  const railGeom = bucket.trackGeom(new THREE.CylinderGeometry(railR, railR, w, 14));
  railGeom.rotateZ(Math.PI / 2);
  const topRail = new THREE.Mesh(railGeom, railMat);
  topRail.position.set(0, h - railR, 0);
  group.add(topRail);

  // Forged iron U-straps binding the rail onto the planks.
  const strapGeom = bucket.trackGeom(new THREE.BoxGeometry(0.055 * s, h * 0.92, d * 0.84));
  for (const fx of [-0.36, 0, 0.36]) {
    const strap = new THREE.Mesh(strapGeom, ironMat);
    strap.position.set(w * fx, h * 0.46, 0);
    group.add(strap);
  }

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.max(w * 0.54, 0.95 * s), 0x38bdf8);
  group.add(ringMesh);
  return { group, ringMesh, ringMat };
}

export function buildArchwayBeamProp(
  id: string,
  dims: [number, number, number],
  clearanceY: number,
): { group: THREE.Group; ringMesh: THREE.Mesh; ringMat: THREE.MeshBasicMaterial } {
  const [w, beamH, d] = dims;
  const s = clearanceY / 1.45;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:archway:${id}`;

  const stoneMat = bucket.makeMat({ color: '#586069', roughness: 0.90, metalness: 0.05 });
  const timberMat = bucket.makeMat({ color: '#5e3d23', roughness: 0.80, metalness: 0.05 });
  const ironMat = bucket.makeMat({ color: '#333b45', roughness: 0.46, metalness: 0.78 });
  const lanternMat = bucket.makeMat({
    color: '#fbbf24',
    emissive: '#f59e0b',
    emissiveIntensity: 0.65,
    roughness: 0.25,
    metalness: 0.1,
  });

  const pillarW = 0.19 * s;
  const pillarH = clearanceY + beamH * 1.05;
  const spanX = w * 0.5 + pillarW * 0.5;
  const plinthGeom = bucket.trackGeom(new THREE.BoxGeometry(pillarW * 1.6, 0.22 * s, pillarW * 1.6));
  const pillarGeom = bucket.trackGeom(new THREE.BoxGeometry(pillarW, pillarH, pillarW));

  for (const sx of [-1, 1]) {
    const plinth = new THREE.Mesh(plinthGeom, stoneMat);
    plinth.position.set(sx * spanX, 0.11 * s, 0);
    const pillar = new THREE.Mesh(pillarGeom, timberMat);
    pillar.position.set(sx * spanX, pillarH * 0.5, 0);
    group.add(plinth, pillar);

    // Diagonal corner knee-brace kept near the pillar so central clearance stays unobstructed.
    const braceGeom = bucket.trackGeom(new THREE.BoxGeometry(0.11 * s, 0.42 * s, 0.11 * s));
    const brace = new THREE.Mesh(braceGeom, timberMat);
    brace.position.set(sx * (spanX - 0.17 * s), clearanceY - 0.11 * s, 0);
    brace.rotation.z = sx * (Math.PI / 4);
    group.add(brace);
  }

  // Overhead horizontal timber cross-beam whose bottom face sits precisely at y = clearanceY.
  const totalBeamW = w + pillarW * 2.4;
  const beam = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(totalBeamW, beamH, d)),
    timberMat,
  );
  beam.position.set(0, clearanceY + beamH * 0.5, 0);
  group.add(beam);

  // Iron tie brackets + warning chevron iron bands on the beam face.
  const bracketGeom = bucket.trackGeom(new THREE.BoxGeometry(pillarW * 1.15, beamH * 1.04, d * 1.06));
  for (const sx of [-1, 1]) {
    const br = new THREE.Mesh(bracketGeom, ironMat);
    br.position.set(sx * spanX, clearanceY + beamH * 0.5, 0);
    group.add(br);
  }

  // Warm iron-caged pillar lantern outside the runner lane for medieval character.
  const lantern = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.055 * s, 0.045 * s, 0.13 * s, 8)),
    lanternMat,
  );
  lantern.position.set(spanX + pillarW * 0.65, clearanceY * 0.92, 0);
  group.add(lantern);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(w * 0.62, 0x38bdf8);
  group.add(ringMesh);
  return { group, ringMesh, ringMat };
}

export function buildTrainingDummyProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: TrainingDummyPhysics;
} {
  const [, totalH] = dims;
  const s = totalH / 1.72;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:training_dummy:${id}`;

  const oakMat = bucket.makeMat({ color: '#69462a', roughness: 0.78, metalness: 0.05 });
  const ironMat = bucket.makeMat({ color: '#39424e', roughness: 0.42, metalness: 0.78 });
  const sackMat = bucket.makeMat({ color: '#b89f74', roughness: 0.90, metalness: 0.02 });
  const leatherMat = bucket.makeMat({ color: '#4d301c', roughness: 0.72, metalness: 0.08 });
  const targetMat = bucket.makeMat({ color: '#9e2a2b', roughness: 0.55, metalness: 0.15 });
  const creamMat = bucket.makeMat({ color: '#e6d8be', roughness: 0.65, metalness: 0.05 });

  // Heavy grounded X-base & iron spring socket collar on y = 0.
  const armLen = 0.72 * s;
  const legGeom = bucket.trackGeom(new THREE.BoxGeometry(armLen, 0.075 * s, 0.095 * s));
  for (const rot of [Math.PI / 4, -Math.PI / 4]) {
    const leg = new THREE.Mesh(legGeom, oakMat);
    leg.position.y = 0.0375 * s;
    leg.rotation.y = rot;
    group.add(leg);
  }
  const collarH = 0.12 * s;
  const collar = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.085 * s, 0.105 * s, collarH, 12)),
    ironMat,
  );
  collar.position.y = collarH * 0.5 + 0.02 * s;
  group.add(collar);

  // Spring-pivoted upper quintain assembly.
  const pivotGroup = new THREE.Group();
  pivotGroup.name = `engine6:prop:training_dummy:${id}:pivot`;
  pivotGroup.position.set(0, 0.14 * s, 0);
  group.add(pivotGroup);

  const postH = 1.48 * s;
  const post = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.045 * s, 0.052 * s, postH, 10)),
    oakMat,
  );
  post.position.y = postH * 0.5;
  pivotGroup.add(post);

  // Stuffed canvas torso centered at chest slash height (~1.10 * s in world Y).
  const torso = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.18 * s, 0.155 * s, 0.58 * s, 14)),
    sackMat,
  );
  torso.position.y = 1.0 * s;
  pivotGroup.add(torso);

  // Stitched leather torso belts.
  const beltGeom = bucket.trackGeom(new THREE.CylinderGeometry(0.186 * s, 0.186 * s, 0.045 * s, 14));
  for (const by of [0.80, 1.0, 1.18]) {
    const belt = new THREE.Mesh(beltGeom, leatherMat);
    belt.position.y = by * s;
    pivotGroup.add(belt);
  }

  // Horizontal quintain crossbar arms + training shield block on dummy's left arm.
  const crossArm = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.032 * s, 0.032 * s, 0.88 * s, 8)),
    oakMat,
  );
  crossArm.rotation.z = Math.PI / 2;
  crossArm.position.y = 1.16 * s;
  pivotGroup.add(crossArm);

  const head = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.105 * s, 0.11 * s, 0.22 * s, 12)),
    sackMat,
  );
  head.position.y = 1.42 * s;
  const dome = new THREE.Mesh(
    bucket.trackGeom(new THREE.SphereGeometry(0.105 * s, 12, 8)),
    sackMat,
  );
  dome.position.y = 1.53 * s;
  pivotGroup.add(head, dome);

  // Bullseye buckler target facing -Z toward an attacker standing at origin,
  //Wait: check convention! Dummy placed facing origin (local +Z points TOWARD attacker!).
  const targetPlate = new THREE.Group();
  targetPlate.position.set(0, 1.0 * s, 0.195 * s);
  const outerRim = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.15 * s, 0.15 * s, 0.025 * s, 16)),
    ironMat,
  );
  outerRim.rotation.x = Math.PI / 2;
  const midRing = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.11 * s, 0.11 * s, 0.029 * s, 16)),
    creamMat,
  );
  midRing.rotation.x = Math.PI / 2;
  const bullseye = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.055 * s, 0.055 * s, 0.034 * s, 14)),
    targetMat,
  );
  bullseye.rotation.x = Math.PI / 2;
  targetPlate.add(outerRim, midRing, bullseye);
  pivotGroup.add(targetPlate);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(0.68 * s, 0xf59e0b);
  ringMesh.position.y = 0.008;
  group.add(ringMesh);

  const physics: TrainingDummyPhysics = {
    pivotGroup,
    hitRingMat: ringMat,
    angleX: 0,
    angleZ: 0,
    velX: 0,
    velZ: 0,
    hitFlash: 0,
    cooldownSec: 0,
    torsoCenterLocalY: 1.14 * s,
    hitCount: 0,
  };

  return { group, ringMesh, ringMat, physics };
}

export function buildTreasureChestProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: TreasureChestPhysics;
} {
  const [w, h, d] = dims;
  const s = h / 0.54;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:treasure_chest:${id}`;

  const oakMat = bucket.makeMat({ color: '#694326', roughness: 0.78, metalness: 0.05 });
  const darkOakMat = bucket.makeMat({ color: '#472c18', roughness: 0.84, metalness: 0.04 });
  const ironMat = bucket.makeMat({ color: '#333b45', roughness: 0.44, metalness: 0.80 });
  const brassMat = bucket.makeMat({ color: '#d4a64a', roughness: 0.32, metalness: 0.84 });
  const hoardMat = bucket.makeMat({
    color: '#fbbf24',
    emissive: '#f59e0b',
    emissiveIntensity: 0.25,
    roughness: 0.26,
    metalness: 0.85,
  });

  const bodyH = h * 0.64;
  const body = new THREE.Mesh(bucket.trackGeom(new THREE.BoxGeometry(w, bodyH, d)), oakMat);
  body.position.y = bodyH * 0.5;
  group.add(body);

  // Corner timber skids & iron base straps keeping the chest grounded at y = 0.
  const footGeom = bucket.trackGeom(new THREE.BoxGeometry(w * 0.14, 0.03 * s, d * 1.04));
  for (const sx of [-1, 1]) {
    const f = new THREE.Mesh(footGeom, darkOakMat);
    f.position.set(sx * (w * 0.42), 0.015 * s, 0);
    group.add(f);
  }

  const strapGeom = bucket.trackGeom(new THREE.BoxGeometry(0.05 * s, bodyH * 0.98, d * 1.03));
  for (const sx of [-1, 1]) {
    const st = new THREE.Mesh(strapGeom, ironMat);
    st.position.set(sx * w * 0.34, bodyH * 0.51, 0);
    group.add(st);
  }

  // Brass front clasp & keyhole plate facing +Z toward the looter.
  const lockPlate = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.11 * s, 0.13 * s, 0.03 * s)),
    brassMat,
  );
  lockPlate.position.set(0, bodyH * 0.84, d * 0.5 + 0.01 * s);
  group.add(lockPlate);

  // Gleaming gold coin pile revealed when the hinged lid swings open.
  const hoard = new THREE.Mesh(
    bucket.trackGeom(new THREE.SphereGeometry(Math.min(w, d) * 0.36, 12, 8)),
    hoardMat,
  );
  hoard.scale.set(1.2, 0.35, 0.85);
  hoard.position.set(0, bodyH - 0.01 * s, 0);
  group.add(hoard);

  // Rear-hinged domed chest lid (negative X rotation lifts front edge up and back).
  const lidPivotGroup = new THREE.Group();
  lidPivotGroup.name = `engine6:prop:treasure_chest:${id}:lid`;
  lidPivotGroup.position.set(0, bodyH, -d * 0.45);
  group.add(lidPivotGroup);

  const lidH = h - bodyH;
  const lidMain = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(d * 0.49, d * 0.49, w * 0.99, 12, 1, false, 0, Math.PI)),
    oakMat,
  );
  lidMain.rotation.z = Math.PI / 2;
  lidMain.scale.set(Math.max(0.45, lidH / Math.max(0.08 * s, d * 0.49)), 1, 1);
  lidMain.position.set(0, 0, d * 0.45);
  lidPivotGroup.add(lidMain);

  const lidBandGeom = bucket.trackGeom(new THREE.BoxGeometry(0.052 * s, lidH * 0.96, d * 1.02));
  for (const sx of [-1, 1]) {
    const lb = new THREE.Mesh(lidBandGeom, ironMat);
    lb.position.set(sx * w * 0.34, lidH * 0.48, d * 0.45);
    lidPivotGroup.add(lb);
  }
  const hasp = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.06 * s, 0.07 * s, 0.03 * s)),
    brassMat,
  );
  hasp.position.set(0, 0.02 * s, d * 0.95);
  lidPivotGroup.add(hasp);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.hypot(w, d) * 0.62, 0xfbbf24);
  group.add(ringMesh);

  const physics: TreasureChestPhysics = {
    lidPivotGroup,
    hoardMat,
    lidAngle: 0,
    targetOpenSec: 0,
    cooldownSec: 0,
    openCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

export function buildAnvilForgeProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: AnvilForgePhysics;
} {
  const [w, h, d] = dims;
  const s = h / 0.78;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:anvil_forge:${id}`;

  const stumpMat = bucket.makeMat({ color: '#593b22', roughness: 0.86, metalness: 0.04 });
  const ironMat = bucket.makeMat({ color: '#333942', roughness: 0.42, metalness: 0.84 });
  const steelMat = bucket.makeMat({ color: '#56606d', roughness: 0.34, metalness: 0.88 });
  const billetMat = bucket.makeMat({
    color: '#ea580c',
    emissive: '#f97316',
    emissiveIntensity: 0.75,
    roughness: 0.35,
    metalness: 0.45,
  });

  // Grounded oak smithing block at y = 0.
  const stumpH = h * 0.56;
  const stump = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(Math.min(w, d) * 0.44, Math.min(w, d) * 0.48, stumpH, 12)),
    stumpMat,
  );
  stump.position.y = stumpH * 0.5;
  group.add(stump);

  const hoopGeom = bucket.trackGeom(
    new THREE.CylinderGeometry(Math.min(w, d) * 0.46, Math.min(w, d) * 0.47, 0.032 * s, 12),
  );
  for (const yh of [stumpH * 0.25, stumpH * 0.82]) {
    const hoop = new THREE.Mesh(hoopGeom, ironMat);
    hoop.position.y = yh;
    group.add(hoop);
  }

  // Heavy horned blacksmith anvil crowned flush at y = h.
  const anvilFoot = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w * 0.62, 0.07 * s, d * 0.74)),
    ironMat,
  );
  anvilFoot.position.y = stumpH + 0.035 * s;
  const waist = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w * 0.42, h * 0.19, d * 0.52)),
    ironMat,
  );
  waist.position.y = stumpH + 0.07 * s + h * 0.095;
  const faceH = Math.max(0.08 * s, h - (stumpH + 0.07 * s + h * 0.19));
  const face = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w * 0.68, faceH, d * 0.60)),
    steelMat,
  );
  face.position.y = h - faceH * 0.5;

  const horn = new THREE.Mesh(
    bucket.trackGeom(new THREE.ConeGeometry(faceH * 0.48, w * 0.36, 10)),
    steelMat,
  );
  horn.rotation.z = -Math.PI / 2;
  horn.position.set(w * 0.34 + w * 0.14, h - faceH * 0.45, 0);

  const heel = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(w * 0.20, faceH * 0.68, d * 0.46)),
    steelMat,
  );
  heel.position.set(-w * 0.34 - w * 0.08, h - faceH * 0.34, 0);
  group.add(anvilFoot, waist, face, horn, heel);

  // Glowing forged billet resting on the anvil working face.
  const billet = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.18 * s, 0.032 * s, 0.065 * s)),
    billetMat,
  );
  billet.position.set(0, h + 0.016 * s, 0);
  group.add(billet);

  const sparkGeom = bucket.trackGeom(new THREE.RingGeometry(0.09 * s, 0.16 * s, 16));
  sparkGeom.rotateX(-Math.PI / 2);
  const sparkMat = new THREE.MeshBasicMaterial({
    color: 0xfde047,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  bucket.materials.push(sparkMat);
  const sparkMesh = new THREE.Mesh(sparkGeom, sparkMat);
  sparkMesh.position.set(0, h + 0.035 * s, 0);
  sparkMesh.castShadow = false;
  group.add(sparkMesh);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.hypot(w, d) * 0.64, 0xf97316);
  group.add(ringMesh);

  const physics: AnvilForgePhysics = {
    sparkMesh,
    sparkMat,
    billetMat,
    sparkFlash: 0,
    billetHeat: 0.35,
    cooldownSec: 0,
    hitCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

export function buildWeaponRackProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: WeaponRackPhysics;
} {
  const [w, h, d] = dims;
  const s = h / 1.38;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:weapon_rack:${id}`;

  const rackPivotGroup = new THREE.Group();
  rackPivotGroup.name = `engine6:prop:weapon_rack:${id}:pivot`;
  group.add(rackPivotGroup);

  const oakMat = bucket.makeMat({ color: '#6b472b', roughness: 0.80, metalness: 0.05 });
  const darkWoodMat = bucket.makeMat({ color: '#472d1b', roughness: 0.84, metalness: 0.04 });
  const steelMat = bucket.makeMat({ color: '#c4cdd6', roughness: 0.28, metalness: 0.88 });
  const brassMat = bucket.makeMat({ color: '#d4a64a', roughness: 0.32, metalness: 0.82 });

  const spanX = w * 0.44;
  const footGeom = bucket.trackGeom(new THREE.BoxGeometry(0.09 * s, 0.06 * s, d));
  const postGeom = bucket.trackGeom(new THREE.BoxGeometry(0.075 * s, h * 0.96, 0.08 * s));
  for (const sx of [-1, 1]) {
    const foot = new THREE.Mesh(footGeom, darkWoodMat);
    foot.position.set(sx * spanX, 0.03 * s, 0);
    const post = new THREE.Mesh(postGeom, oakMat);
    post.position.set(sx * spanX, h * 0.50, 0);
    rackPivotGroup.add(foot, post);
  }

  const railGeom = bucket.trackGeom(new THREE.BoxGeometry(w * 0.96, 0.065 * s, 0.07 * s));
  for (const yr of [0.09 * s, h * 0.54, h * 0.88]) {
    const rail = new THREE.Mesh(railGeom, oakMat);
    rail.position.set(0, yr, 0);
    rackPivotGroup.add(rail);
  }

  // Displayed medieval weapons resting along the rack crossbars.
  const swordBlade = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.045 * s, 0.78 * s, 0.014 * s)),
    steelMat,
  );
  swordBlade.position.set(-w * 0.24, 0.12 * s + 0.39 * s, 0.055 * s);
  const swordGuard = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.18 * s, 0.022 * s, 0.032 * s)),
    brassMat,
  );
  swordGuard.position.set(-w * 0.24, 0.91 * s, 0.055 * s);
  const swordGrip = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.015 * s, 0.015 * s, 0.16 * s, 8)),
    darkWoodMat,
  );
  swordGrip.position.set(-w * 0.24, 1.0 * s, 0.055 * s);

  const axeHaft = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.02 * s, 0.92 * s, 8)),
    oakMat,
  );
  axeHaft.position.set(-w * 0.06, 0.58 * s, 0.055 * s);
  const axeHead = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.16 * s, 0.20 * s, 0.03 * s)),
    steelMat,
  );
  axeHead.position.set(-w * 0.06 + 0.05 * s, 0.96 * s, 0.055 * s);

  const staff = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.018 * s, h * 0.92, 8)),
    darkWoodMat,
  );
  staff.position.set(w * 0.12, h * 0.50, 0.055 * s);

  const buckler = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.20 * s, 0.20 * s, 0.03 * s, 18)),
    brassMat,
  );
  buckler.rotation.x = Math.PI / 2;
  buckler.position.set(w * 0.28, h * 0.64, 0.075 * s);

  rackPivotGroup.add(swordBlade, swordGuard, swordGrip, axeHaft, axeHead, staff, buckler);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(Math.max(w * 0.56, 0.78 * s), 0x38bdf8);
  group.add(ringMesh);

  const physics: WeaponRackPhysics = {
    rackPivotGroup,
    drawFlash: 0,
    cooldownSec: 0,
    drawCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

export function buildWaterWellProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: WaterWellPhysics;
} {
  const [w, h, d] = dims;
  const s = h / 1.48;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:water_well:${id}`;

  const stoneMat = bucket.makeMat({ color: '#646d78', roughness: 0.90, metalness: 0.05 });
  const oakMat = bucket.makeMat({ color: '#6b472b', roughness: 0.80, metalness: 0.04 });
  const shingleMat = bucket.makeMat({ color: '#473022', roughness: 0.85, metalness: 0.04 });
  const ironMat = bucket.makeMat({ color: '#333b45', roughness: 0.44, metalness: 0.80 });
  const waterMat = bucket.makeMat({ color: '#0284c7', roughness: 0.14, metalness: 0.25 });

  const curbH = h * 0.43;
  const radius = Math.min(w, d) * 0.44;
  const curb = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(radius, radius * 1.04, curbH, 16)),
    stoneMat,
  );
  curb.position.y = curbH * 0.5;
  const waterDisc = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(radius * 0.82, radius * 0.82, 0.04 * s, 14)),
    waterMat,
  );
  waterDisc.position.y = curbH - 0.10 * s;
  const stoneCap = new THREE.Mesh(
    bucket.trackGeom(new THREE.TorusGeometry(radius * 0.92, 0.065 * s, 8, 18)),
    stoneMat,
  );
  stoneCap.rotation.x = Math.PI / 2;
  stoneCap.position.y = curbH;
  group.add(curb, waterDisc, stoneCap);

  // Twin side uprights & pitched timber roof.
  const postH = h - curbH - 0.18 * s;
  const postGeom = bucket.trackGeom(new THREE.BoxGeometry(0.08 * s, postH, 0.08 * s));
  for (const sx of [-1, 1]) {
    const post = new THREE.Mesh(postGeom, oakMat);
    post.position.set(sx * (radius * 0.88), curbH + postH * 0.5, 0);
    group.add(post);
  }
  const roofL = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(radius * 2.25, 0.05 * s, d * 0.58)),
    shingleMat,
  );
  roofL.position.set(0, h - 0.14 * s, d * 0.22);
  roofL.rotation.x = 0.45;
  const roofR = roofL.clone();
  roofR.position.set(0, h - 0.14 * s, -d * 0.22);
  roofR.rotation.x = -0.45;
  group.add(roofL, roofR);

  // Rotating windlass drum & right-side iron winch handle (+X flank for cranking).
  const winchY = h * 0.65;
  const winchPivotGroup = new THREE.Group();
  winchPivotGroup.name = `engine6:prop:water_well:${id}:winch`;
  winchPivotGroup.position.set(0, winchY, 0);
  group.add(winchPivotGroup);

  const drum = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.065 * s, 0.065 * s, radius * 1.75, 10)),
    oakMat,
  );
  drum.rotation.z = Math.PI / 2;
  const crankArm = new THREE.Mesh(
    bucket.trackGeom(new THREE.BoxGeometry(0.025 * s, 0.18 * s, 0.025 * s)),
    ironMat,
  );
  crankArm.position.set(radius * 0.96, 0.09 * s, 0);
  const crankHandle = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.018 * s, 0.018 * s, 0.14 * s, 8)),
    oakMat,
  );
  crankHandle.rotation.z = Math.PI / 2;
  crankHandle.position.set(radius * 0.96 + 0.07 * s, 0.17 * s, 0);
  winchPivotGroup.add(drum, crankArm, crankHandle);

  // Rope & oak bucket lifting cleanly from curb interior toward the windlass drum.
  const bucketDropY = curbH + 0.02 * s;
  const bucketGroup = new THREE.Group();
  bucketGroup.name = `engine6:prop:water_well:${id}:bucket`;
  bucketGroup.position.set(0, bucketDropY, 0);
  group.add(bucketGroup);

  const pail = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.11 * s, 0.09 * s, 0.18 * s, 10)),
    oakMat,
  );
  pail.position.y = 0.09 * s;
  const rope = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(0.01 * s, 0.01 * s, 0.38 * s, 6)),
    bucket.makeMat({ color: '#9c8359', roughness: 0.92, metalness: 0.02 }),
  );
  rope.position.y = 0.28 * s;
  bucketGroup.add(pail, rope);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(radius * 1.25, 0x38bdf8);
  group.add(ringMesh);

  const physics: WaterWellPhysics = {
    winchPivotGroup,
    bucketGroup,
    crankAngle: 0,
    crankVel: 0,
    bucketLift01: 0,
    bucketDropY,
    cooldownSec: 0,
    crankCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}

export function buildCampfireHearthProp(
  id: string,
  dims: [number, number, number],
): {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  physics: CampfireHearthPhysics;
} {
  const [w, h, d] = dims;
  const s = h / 0.56;
  const bucket = createResourceBucket();
  const group = new THREE.Group();
  group.name = `engine6:prop:campfire_hearth:${id}`;

  const ashMat = bucket.makeMat({ color: '#2b2d30', roughness: 0.95, metalness: 0.02 });
  const stoneMat = bucket.makeMat({ color: '#616870', roughness: 0.90, metalness: 0.05 });
  const logMat = bucket.makeMat({ color: '#472c1a', roughness: 0.88, metalness: 0.02 });
  const emberMat = bucket.makeMat({
    color: '#dc2626',
    emissive: '#f97316',
    emissiveIntensity: 0.95,
    roughness: 0.45,
    metalness: 0.05,
  });
  const flameOuterMat = bucket.makeMat({
    color: '#fb923c',
    emissive: '#f97316',
    emissiveIntensity: 1.35,
    roughness: 0.25,
    metalness: 0.0,
    transparent: true,
    opacity: 0.88,
  });
  const flameCoreMat = bucket.makeMat({
    color: '#fef08a',
    emissive: '#fde047',
    emissiveIntensity: 1.65,
    roughness: 0.20,
    metalness: 0.0,
  });

  const radius = Math.min(w, d) * 0.44;
  const ashBed = new THREE.Mesh(
    bucket.trackGeom(new THREE.CylinderGeometry(radius * 0.85, radius * 0.92, 0.04 * s, 14)),
    ashMat,
  );
  ashBed.position.y = 0.02 * s;
  group.add(ashBed);

  const stoneGeom = bucket.trackGeom(new THREE.DodecahedronGeometry(0.11 * s, 0));
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const st = new THREE.Mesh(stoneGeom, stoneMat);
    st.scale.set(1.15, 0.72, 1.0);
    st.position.set(Math.cos(a) * radius * 0.88, 0.088 * s, Math.sin(a) * radius * 0.88);
    st.rotation.y = a;
    group.add(st);
  }

  const emberMound = new THREE.Mesh(
    bucket.trackGeom(new THREE.SphereGeometry(radius * 0.42, 12, 8)),
    emberMat,
  );
  emberMound.scale.set(1, 0.35, 1);
  emberMound.position.y = 0.075 * s;
  group.add(emberMound);

  const logGeom = bucket.trackGeom(new THREE.CylinderGeometry(0.048 * s, 0.055 * s, radius * 1.10, 8));
  for (let i = 0; i < 4; i++) {
    const log = new THREE.Mesh(logGeom, logMat);
    const a = (i / 4) * Math.PI + 0.3;
    log.position.set(Math.cos(a) * 0.05 * s, 0.16 * s, Math.sin(a) * 0.05 * s);
    log.rotation.set(0.32, a, Math.PI * 0.40);
    group.add(log);
  }

  const flameGroup = new THREE.Group();
  flameGroup.name = `engine6:prop:campfire_hearth:${id}:flames`;
  flameGroup.position.set(0, 0.13 * s, 0);
  group.add(flameGroup);

  const outerH = Math.max(0.24 * s, h - 0.13 * s);
  const outerCone = new THREE.Mesh(
    bucket.trackGeom(new THREE.ConeGeometry(radius * 0.36, outerH, 10)),
    flameOuterMat,
  );
  outerCone.position.y = outerH * 0.5;
  outerCone.castShadow = false;
  const innerCone = new THREE.Mesh(
    bucket.trackGeom(new THREE.ConeGeometry(radius * 0.21, outerH * 0.72, 8)),
    flameCoreMat,
  );
  innerCone.position.y = outerH * 0.36;
  innerCone.castShadow = false;
  flameGroup.add(outerCone, innerCone);

  bucket.tagPropHierarchy(group, id);
  const { ringMesh, ringMat } = createSelectionRing(radius * 1.18, 0xf97316);
  group.add(ringMesh);

  const physics: CampfireHearthPhysics = {
    flameGroup,
    emberMat,
    flameTime: 0,
    stokeBoost: 0,
    cooldownSec: 0,
    stokeCount: 0,
  };
  return { group, ringMesh, ringMat, physics };
}
