/**
 * @file hairParts.ts — hair builds for the race appearance customizer
 * (2026-11-05). Five mesh parts on the `head` anchor: a short cap, a long
 * mane, a ponytail, a topknot, and a mohawk. 'bald' is not a part; it is the
 * absence of one, which is today's look for every NPC.
 *
 * Why these exist: the 3D entity had NO hair at all. Hair color only drove
 * the brows and the dwarf beard, so a chosen hair color was invisible on
 * most heads. A look a player picks has to be visible on the body.
 *
 * Convention (headParts.ts): buildMesh returns an object positioned relative
 * to the head anchor, which sits at the skull center. All sizes are
 * fractions of headRadiusM(frame). The humanoid skull (headForms.ts
 * HUMANOID_FACE_SECTIONS) spans about: crown y 0.88, forehead y 0.46 at
 * z 0.54, brow y 0.3 at half-width 0.64, cranium z back 0.74. The cap is
 * lofted ON that surface with a 0.06 r lift, and its hem is lower at the
 * sides and back than at the front so the forehead stays bare.
 *
 * Color: params.colorHex, else palette.hairHex, else a plain brown. The
 * assembler's brow bar uses the same hairHex, so the brows match the hair.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 05/11/2026, 22:57:44
 * Dependents: systems/entities3d/parts/index.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { BufferGeometry, ConeGeometry, Float32BufferAttribute, Group, Mesh, SphereGeometry, TorusGeometry } from 'three';
import type { Frame, PartDef, PartMeshCtx } from '../types';
import { headRadiusM } from '../types';

function hr(frame: Frame): number {
  return headRadiusM(frame);
}

function str(ctx: PartMeshCtx, key: string, fallback: string): string {
  const v = ctx.params[key];
  return typeof v === 'string' ? v : fallback;
}

/** Hair color from params, then the palette, then a plain brown. The brown
 * only serves kits with no hair color at all (the beard uses the same rule). */
function hairHex(ctx: PartMeshCtx): string {
  return str(ctx, 'colorHex', ctx.palette.hairHex ?? '#4a3426');
}

/** Darken or lighten a '#rrggbb' by factor k (same helper as beardMesh). */
function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number): number => Math.max(0, Math.min(255, Math.round(v * k)));
  const rgb = (ch((n >> 16) & 255) << 16) | (ch((n >> 8) & 255) << 8) | ch(n & 255);
  return `#${rgb.toString(16).padStart(6, '0')}`;
}

/**
 * A hair cap: a sphere-like shell from the crown down to a hem whose height
 * depends on the azimuth, so the front hem sits at the hairline and the
 * side and back hems reach the ears and the nape. `hemY(angle)` returns the
 * hem height in skull units for the azimuth (0 = face front, PI = back).
 * The shell is scaled to the skull's ellipsoid (x 0.72, y 0.95, z 0.80) and
 * lifted by `lift` so it lies ON the skull and not inside it.
 */
function hairCapGeometry(r: number, hemY: (angle: number) => number, lift: number): BufferGeometry {
  const AROUND = 28;
  const DOWN = 10;
  const sx = 0.72 + lift;
  const sy = 0.95 + lift;
  const sz = 0.8 + lift;
  const pos: number[] = [];
  const idx: number[] = [];
  for (let j = 0; j <= DOWN; j++) {
    const v = j / DOWN;
    for (let i = 0; i <= AROUND; i++) {
      const a = (i / AROUND) * Math.PI * 2;
      // polar angle from the crown (0) to the hem for this azimuth
      const hem = Math.max(-0.95, Math.min(0.95, hemY(a)));
      const hemPolar = Math.acos(hem);
      const polar = v * hemPolar;
      const x = Math.sin(polar) * Math.sin(a) * sx;
      const y = Math.cos(polar) * sy;
      const z = Math.sin(polar) * Math.cos(a) * sz;
      pos.push(x * r, y * r, (z - 0.06) * r);
    }
  }
  for (let j = 0; j < DOWN; j++) {
    for (let i = 0; i < AROUND; i++) {
      const a = j * (AROUND + 1) + i;
      const b = a + AROUND + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  return geometry;
}

/** Hairline at the forehead (front), down to the ear tops at the sides and
 * the nape at the back. cos() blends front→side→back smoothly. */
function shortHem(a: number): number {
  const front = Math.max(0, Math.cos(a)); // 1 at the face, 0 at the sides and back
  const back = Math.max(0, -Math.cos(a));
  return 0.1 + 0.36 * front - 0.18 * back;
}

function capMesh(ctx: PartMeshCtx, hem: (a: number) => number, hex: string): Mesh {
  const r = hr(ctx.frame);
  return new Mesh(hairCapGeometry(r, hem, 0.07), ctx.material(hex));
}

const hairShort: PartDef = {
  id: 'hairShort',
  anchor: 'head',
  kind: 'mesh',
  buildMesh(ctx) {
    const group = new Group();
    group.add(capMesh(ctx, shortHem, hairHex(ctx)));
    return { object: group };
  },
};

const hairLong: PartDef = {
  id: 'hairLong',
  anchor: 'head',
  kind: 'mesh',
  buildMesh(ctx) {
    const r = hr(ctx.frame);
    const hex = hairHex(ctx);
    const group = new Group();
    // the cap reaches the jaw at the sides and the full nape at the back
    group.add(capMesh(ctx, (a) => 0.12 + 0.34 * Math.max(0, Math.cos(a)) - 0.9 * Math.max(0, -Math.cos(a)) - 0.5 * Math.abs(Math.sin(a)), hex));
    // the mane: a flattened drop behind the neck, down to the shoulder line
    const mane = new Mesh(new SphereGeometry(r, 16, 12), ctx.material(shade(hex, 0.86)));
    mane.scale.set(0.78, 1.05, 0.34);
    mane.position.set(0, -0.72 * r, -0.62 * r);
    group.add(mane);
    return { object: group };
  },
};

const hairPonytail: PartDef = {
  id: 'hairPonytail',
  anchor: 'head',
  kind: 'mesh',
  buildMesh(ctx) {
    const r = hr(ctx.frame);
    const hex = hairHex(ctx);
    const group = new Group();
    group.add(capMesh(ctx, shortHem, hex));
    // a tie at the back of the crown, then a tapered tail down the back
    const tie = new Mesh(new TorusGeometry(r * 0.16, r * 0.06, 6, 12), ctx.material(ctx.palette.accentHex));
    tie.position.set(0, 0.28 * r, -0.86 * r);
    tie.rotation.x = Math.PI / 2 - 0.5;
    group.add(tie);
    const tail = new Mesh(new ConeGeometry(r * 0.2, r * 1.5, 8), ctx.material(shade(hex, 0.88)));
    tail.position.set(0, -0.42 * r, -1.0 * r);
    tail.rotation.x = Math.PI - 0.22; // point down, swept out from the nape
    group.add(tail);
    return { object: group };
  },
};

const hairTopknot: PartDef = {
  id: 'hairTopknot',
  anchor: 'head',
  kind: 'mesh',
  buildMesh(ctx) {
    const r = hr(ctx.frame);
    const hex = hairHex(ctx);
    const group = new Group();
    group.add(capMesh(ctx, shortHem, hex));
    const bun = new Mesh(new SphereGeometry(r * 0.3, 12, 10), ctx.material(shade(hex, 1.08)));
    bun.position.set(0, 1.08 * r, -0.18 * r);
    group.add(bun);
    return { object: group };
  },
};

const hairMohawk: PartDef = {
  id: 'hairMohawk',
  anchor: 'head',
  kind: 'mesh',
  buildMesh(ctx) {
    const r = hr(ctx.frame);
    const hex = hairHex(ctx);
    const group = new Group();
    // a strip of fins from the hairline over the crown to the nape; each fin
    // is flattened so the strip reads as one ridge, and the run follows the
    // skull's ellipse top (y = sqrt(1 - z²) scaled to the skull)
    const COUNT = 7;
    for (let i = 0; i < COUNT; i++) {
      const u = i / (COUNT - 1);
      const z = 0.5 - u * 1.2;
      const y = Math.sqrt(Math.max(0, 1 - (z / 0.8) ** 2)) * 0.95;
      const fin = new Mesh(new ConeGeometry(r * 0.17, r * (0.5 + 0.1 * Math.sin(u * Math.PI)), 4), ctx.material(i % 2 ? shade(hex, 0.9) : hex));
      fin.scale.x = 0.4;
      fin.position.set(0, (y + 0.14) * r, z * r);
      fin.rotation.x = -0.2 + u * 0.9;
      group.add(fin);
    }
    return { object: group };
  },
};

export const HAIR_PARTS: PartDef[] = [hairShort, hairLong, hairPonytail, hairTopknot, hairMohawk];
