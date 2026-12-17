/**
 * Shapes that the two human Wildkin templates cannot supply. Reuse Aralia's
 * generated features and palettes. Every rigid cluster is one vertex-coloured
 * mesh in its joint's local frame, so animation costs no per-frame rebuilding.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 14/12/2026, 14:29:21
 * Dependents: systems/entities3d/character/wildkinGameBridge.ts, systems/entities3d/character/wildkinRaceFeatures.ts
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import * as THREE from 'three';
import type { EntityBlueprint } from '../types';

type Point = [number, number, number];
type Tone = THREE.ColorRepresentation;
const ivory = '#f2dfb6',
  ink = '#201c20';
const shade = (color: Tone, brightness: number) => new THREE.Color(color).multiplyScalar(brightness);

// Fold small pieces into the same indexed geometry. The surface changes
// colour across plates and feathers without a material per detail.
class Sculpture {
  private positions: number[] = [];
  private colors: number[] = [];
  private indices: number[] = [];

  private add(geometry: THREE.BufferGeometry, tone: Tone) {
    const color = new THREE.Color(tone);
    const offset = this.positions.length / 3;
    const points = geometry.getAttribute('position');
    for (let i = 0; i < points.count; i++) {
      this.positions.push(points.getX(i), points.getY(i), points.getZ(i));
      this.colors.push(color.r, color.g, color.b);
    }
    const idx = geometry.index!;
    for (let i = 0; i < idx.count; i++) this.indices.push(offset + idx.getX(i));
    geometry.dispose();
  }

  oval(tone: Tone, centre: Point, radii: Point, roll = 0, tilt = 0) {
    const shape = new THREE.SphereGeometry(1, 14, 10);
    this.add(
      shape
        .scale(...radii)
        .rotateX(tilt)
        .rotateZ(roll)
        .translate(...centre),
      tone,
    );
  }

  // A tapered sweep follows the bend of a beak, antenna or trunk. Cross
  // sections keep their width and depth independently along the curve.
  sweep(tone: Tone, points: Point[], radius: number[], flat = 1) {
    const path = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)));
    const n = (points.length - 1) * 4;
    const section = new THREE.TubeGeometry(path, n, 1, 10);
    const pos = section.getAttribute('position');
    for (let row = 0; row <= n; row++) {
      const along = row / 4,
        i = Math.min(Math.floor(along), radius.length - 2);
      const r = THREE.MathUtils.lerp(radius[i], radius[i + 1], along - i);
      const c = path.getPointAt(row / n);
      for (let j = 0; j <= 10; j++) {
        const k = row * 11 + j;
        pos.setXYZ(
          k,
          c.x + (pos.getX(k) - c.x) * r,
          c.y + (pos.getY(k) - c.y) * r * flat,
          c.z + (pos.getZ(k) - c.z) * r,
        );
      }
    }
    this.add(section, tone);
  }

  finish(name: string, scale: number, metalness = 0, gloss = false) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        metalness,
        roughness: gloss ? 0.2 : metalness ? 0.4 : 0.7,
      }),
    );
    mesh.name = 'wildkin:race:' + name;
    mesh.scale.setScalar(scale);
    return mesh;
  }
}

const sides = [-1, 1] as const;
export function wildkinHeadKind(bp: EntityBlueprint) {
  const race = bp.characterMeta?.raceId;
  const has = (id: string) => bp.parts.some((p) => p.partId === id);
  if (race === 'warforged' || race === 'autognome') return 'construct';
  if (race === 'plasmoid') return 'slime';
  if (race === 'loxodon') return 'elephant';
  if (has('antennae')) return 'insect';
  if (has('beak')) return 'bird';
  if (has('snout')) return 'reptile';
  if (has('muzzleShort')) {
    if (race === 'tortle') return 'turtle';
    if (race === 'minotaur') return 'bull';
    if (race === 'giff') return 'hippo';
    if (race === 'harengon') return 'hare';
    if (race === 'hadozee' || race === 'bugbear') return 'simian';
    if (race?.endsWith('_shifter')) return 'canine';
    return 'cat';
  }
  return 'human';
}

// The skull seats over the retained neck. Eyes and jaws move with the head
// joint, including on the smaller template. Coordinates are in metres for
// a 1.75 m body, before the existing race and player height adjustment.
export function sculptWildkinHead(bp: EntityBlueprint, scale: number) {
  const kind = wildkinHeadKind(bp);
  if (kind === 'human') return null;
  const race = bp.characterMeta?.raceId ?? '';
  const { skinHex: skin, eyeHex: iris } = bp.palette;
  const s = new Sculpture();
  const dark = shade(skin, 0.48),
    pale = new THREE.Color(skin).lerp(new THREE.Color(ivory), 0.36);
  const metal = kind === 'construct',
    slime = kind === 'slime',
    bird = kind === 'bird';
  const face = metal ? '#626971' : skin;
  const broad = kind === 'hippo' || kind === 'elephant' || kind === 'bull';
  s.oval(face, [0, 0.025, 0.048], [broad ? 0.117 : 0.098, 0.13, 0.115]);
  s.oval(face, [0, -0.07, 0.02], [0.069, 0.085, 0.078], 0, 0.22);
  for (const a of sides) {
    const x = a * (broad ? 0.067 : 0.047);
    if (kind === 'insect') {
      s.oval('#2c3024', [a * 0.067, 0.043, 0.125], [0.047, 0.062, 0.047], -a * 0.32);
      for (let k = 0; k < 3; k++)
        s.oval('#879857', [a * (0.056 + k * 0.009), 0.063 - k * 0.015, 0.17], [0.005, 0.007, 0.004]);
    } else {
      s.oval(slime ? dark : ink, [x, 0.04, 0.135], [0.028, 0.021, 0.019], a * 0.14);
      s.oval(metal || slime ? '#89ffef' : iris, [x, 0.041, 0.143], [0.019, 0.015, 0.017]);
      if (!metal && !slime) s.oval(ink, [x, 0.041, 0.158], [0.007, 0.012, 0.005]);
      s.oval('#fff8d5', [x + 0.004, 0.047, 0.16], [0.0035, 0.0035, 0.0035]);
      if (!slime) s.oval(metal ? '#c29c61' : dark, [x, 0.069, 0.132], [0.048, 0.013, 0.024], a * 0.25);
    }
  }
  if (bird) {
    const raven = race === 'kenku',
      bill = raven ? '#252532' : '#dda33b';
    s.sweep(
      bill,
      [
        [0, 0.013, 0.11],
        [0, 0.02, 0.192],
        [0, 0.004, 0.254],
        [0, -0.037, 0.277],
      ],
      [0.053, 0.043, 0.022, 0],
      0.77,
    );
    s.sweep(
      shade(bill, 0.58),
      [
        [0, -0.038, 0.12],
        [0, -0.031, 0.207],
        [0, -0.022, 0.266],
      ],
      [0.044, 0.032, 0],
      0.56,
    );
    for (const a of sides) {
      s.oval(ink, [a * 0.032, 0.035, 0.206], [0.006, 0.004, 0.008]);
      for (let k = 0; k < 4; k++)
        s.oval(
          k % 2 ? dark : skin,
          [a * (0.065 + k * 0.008), -0.011 + k * 0.021, 0.003],
          [0.022, 0.034, 0.096],
          a * 0.2,
          -0.52,
        );
    }
  } else if (kind === 'elephant') {
    for (const a of sides) {
      s.oval(dark, [a * 0.128, 0.015, 0.015], [0.09, 0.145, 0.033], -a * 0.36);
      s.oval(pale, [a * 0.144, 0.018, 0.036], [0.061, 0.11, 0.015], -a * 0.36);
      s.sweep(
        ivory,
        [
          [a * 0.05, -0.036, 0.12],
          [a * 0.063, -0.102, 0.182],
          [a * 0.079, -0.106, 0.266],
          [a * 0.08, -0.075, 0.305],
        ],
        [0.022, 0.018, 0.009, 0],
      );
    }
    s.sweep(
      skin,
      [
        [0, 0.028, 0.131],
        [0, -0.036, 0.197],
        [0, -0.176, 0.226],
        [0, -0.275, 0.256],
        [0, -0.28, 0.327],
        [0, -0.23, 0.339],
      ],
      [0.052, 0.049, 0.036, 0.027, 0.022, 0.021],
    );
    s.oval(dark, [0, -0.231, 0.34], [0.02, 0.005, 0.021]);
  } else if (kind === 'reptile' || kind === 'turtle') {
    const turtle = kind === 'turtle',
      dragon = race.includes('dragonborn');
    const end = turtle ? 0.187 : race === 'kobold' ? 0.222 : 0.254;
    s.sweep(
      skin,
      [
        [0, 0.009, 0.088],
        [0, -0.005, end - 0.036],
        [0, -0.018, end],
        [0, -0.029, end + 0.009],
      ],
      [0.081, 0.067, 0.048, 0],
      0.64,
    );
    // The swept muzzle narrows sharply at its tip. Seat both nostrils
    // on a rounded nose pad across the different snout lengths.
    s.oval(skin, [0, -.013, end - .04], [.062, .036, .053]);
    s.oval(dark, [0, -0.05, (end + 0.073) / 2], [0.061, 0.023, (end - 0.059) / 2]);
    for (const a of sides) {
      s.oval(ink, [a * .029, .013, end - .016], [.008, .006, .012], a * 0.4);
      if (dragon)
        s.sweep(
          '#b49671',
          [
            [a * 0.064, 0.09, 0.06],
            [a * 0.104, 0.136, -0.017],
            [a * 0.119, 0.17, -0.137],
          ],
          [0.034, 0.022, 0],
        );
      if (!turtle)
        for (let k = 0; k < 3; k++) {
          s.sweep(
            k % 2 ? skin : dark,
            [
              [a * 0.071, 0.036 - k * 0.028, 0.064],
              [a * 0.118, 0.054 - k * 0.035, -0.054],
            ],
            [0.025, 0],
          );
        }
    }
  } else if (kind === 'insect') {
    for (const a of sides) {
      s.sweep(
        dark,
        [
          [a * 0.04, 0.113, 0.054],
          [a * 0.071, 0.219, 0.119],
          [a * 0.128, 0.255, 0.204],
        ],
        [0.01, 0.006, 0.003],
      );
      s.oval(pale, [a * 0.128, 0.255, 0.204], [0.007, 0.01, 0.008]);
      s.sweep(
        dark,
        [
          [a * 0.054, -0.02, 0.131],
          [a * 0.046, -0.074, 0.186],
          [a * 0.011, -0.044, 0.212],
        ],
        [0.027, 0.017, 0],
      );
    }
  } else if (metal) {
    s.oval('#34353d', [0, -0.03, 0.129], [0.075, 0.06, 0.053]);
    for (const a of sides) {
      s.oval('#ae824a', [a * 0.091, 0.025, 0.039], [0.021, 0.052, 0.049]);
      s.oval('#c7a674', [a * 0.042, -0.028, 0.155], [0.028, 0.05, 0.016], -a * 0.3);
    }
    s.oval('#d5b478', [0, 0.101, 0.117], [0.016, 0.047, 0.02]);
    for (let i = -2; i <= 2; i++) s.oval('#928772', [i * 0.012, -0.04, 0.18], [0.003, 0.022, 0.005]);
  } else if (slime) {
    s.oval(pale, [-0.021, 0.123, 0.054], [0.053, 0.051, 0.056]);
    s.oval(pale, [0.04, 0.179, 0.006], [0.019, 0.019, 0.019]);
  } else {
    const hare = kind === 'hare',
      bull = kind === 'bull',
      hippo = kind === 'hippo',
      simian = kind === 'simian';
    const canine = kind === 'canine',
      snout = bull || hippo || canine;
    const z = snout ? 0.222 : 0.173;
    if (bull)
      for (const a of sides) {
        s.sweep(
          ivory,
          [
            [a * 0.073, 0.082, 0.038],
            [a * 0.147, 0.087, 0.015],
            [a * 0.215, 0.136, 0.045],
            [a * 0.24, 0.221, 0.112],
          ],
          [0.045, 0.032, 0.018, 0],
        );
      }
    s.oval(hippo ? dark : pale, [0, -0.025, z - 0.042], [hippo ? 0.106 : 0.069, 0.054, 0.064]);
    for (const a of sides) {
      if (hare) {
        s.oval(skin, [a * 0.061, 0.205, 0.013], [0.04, 0.148, 0.029], -a * 0.21, -0.19);
        s.oval(pale, [a * 0.061, 0.21, 0.035], [0.026, 0.117, 0.013], -a * 0.21, -0.19);
      } else if (bull || hippo || simian) {
        s.oval(dark, [a * 0.11, simian ? 0.015 : 0.072, 0.032], [0.052, 0.032, 0.024], a * 0.48);
      } else {
        s.sweep(
          skin,
          [
            [a * 0.067, 0.086, 0.055],
            [a * 0.091, 0.15, 0.035],
            [a * 0.114, 0.215, 0.015],
          ],
          [0.055, 0.031, 0],
        );
        s.oval(pale, [a * 0.087, 0.14, 0.069], [0.018, 0.039, 0.008], -a * 0.35);
      }
      if (bull || hippo) s.oval(ink, [a * 0.032, -0.01, z + 0.014], [0.014, 0.011, 0.009]);
      if (kind === 'cat' || hare || canine) {
        s.oval(pale, [a * 0.024, -0.023, z], [0.033, 0.025, 0.032]);
        for (let i = 0; i < 3; i++)
          s.oval(
            dark,
            [a * (0.024 + i * 0.008), -0.02 - i * 0.005, z + 0.031 - i * 0.002],
            [0.0025, 0.0025, 0.0025],
          );
      }
      if (race === 'leonin' || race === 'bugbear')
        for (let k = 0; k < 6; k++) {
          const angle = .21 + k * .43;
          const dx = a * Math.sin(angle), dy = Math.cos(angle);
          const length = race === 'leonin' ? .178 : .142;
          s.sweep(shade(skin, k % 2 ? .4 : .59), [
            [dx * .07, .034 + dy * .084, .046],
            [dx * .109, .025 + dy * .129, .01],
            [dx * length, -.027 + dy * length, -.04],
          ], [.049, .053, 0]);
        }
      if (race === 'longtooth_shifter')
        s.sweep(
          ivory,
          [
            [a * 0.037, -0.024, z + 0.018],
            [a * 0.039, -0.085, z + 0.03],
          ],
          [0.009, 0],
        );
    }
    if (!bull && !hippo) s.oval(ink, [0, -0.002, z + 0.024], [0.021, 0.013, 0.013]);
  }
  return s.finish(kind, scale, metal ? 0.65 : 0, slime);
}

// Taper along one continuous centreline so bends never expose a hollow
// tube or leave a separate tip behind when the head turns.
export function sculptWildkinHorns(style: 'hornsCurved' | 'hornsStraight' | 'hornsRam', tone: string, scale: number, crown: number) {
  const s = new Sculpture();
  const y = crown / scale;
  for (const a of sides) {
    const root: Point = [a * .039, y - .042, .047];
    if (style === 'hornsRam') {
      s.sweep('#4a3c31', [root, [a*.085,y+.024,.022], [a*.118,y-.018,-.042],
        [a*.121,y-.087,.003], [a*.106,y-.072,.08]], [.03,.026,.021,.014,0]);
    } else if (style === 'hornsStraight') {
      s.sweep(tone, [root, [a*.056,y+.025,.024], [a*.08,y+.105,-.006]], [.024,.015,0]);
    } else {
      s.sweep(tone, [root, [a*.068,y+.034,.061], [a*.088,y+.09,.017],
        [a*.094,y+.119,-.047]], [.026,.02,.012,0]);
    }
  }
  return s.finish(style, scale, .14);
}

export function sculptWildkinTail(skin: string, thick: boolean, scale: number) {
  const s = new Sculpture();
  const roots: Point[] = [[0,.008,-.03],[0,-.065,-.19],[.018,-.22,-.31],
    [.075,-.345,-.45],[.153,-.375,-.61],[.206,-.316,-.75]];
  s.sweep(skin, roots, thick ? [.072,.068,.054,.038,.019,0] : [.024,.021,.017,.015,.013,0]);
  return s.finish(thick ? 'tailThick' : 'tailThin', scale);
}

// The long shin and the split hoof follow separate joints, so toes can
// roll off the ground in a stride without dragging the entire leg.
export function sculptClovenLeg(skin: string, scale: number, section: 'foot' | 'shin') {
  const s = new Sculpture();
  const fur = shade(skin, 0.48);
  if (section === 'shin') {
    // The fur covers the cropped trouser cuff while the knee bends.
    s.oval(fur, [0, -.053, 0], [.068, .081, .070]);
    s.sweep(
      fur,
      [
        [0, -0.032, 0],
        [0, -0.16, -0.02],
        [0, -0.304, -0.06],
        [0, -0.425, 0.012],
      ],
      [0.064, 0.075, 0.045, 0.049],
    );
    s.oval(fur, [0, -0.313, -0.06], [0.047, 0.063, 0.05]);
  } else {
    s.oval(fur, [0, 0.022, 0.023], [0.064, 0.074, 0.07]);
    for (const a of sides) s.oval('#382823', [a * 0.034, -0.035, 0.059], [0.039, 0.05, 0.106], a * 0.14, 0.08);
  }
  return s.finish(section === 'foot' ? 'hoof' : 'hock', scale);
}

export function sculptBeard(hair: string, scale: number, chin: number, front: number) {
  const s = new Sculpture();
  for (let k = -3; k <= 3; k++) {
    const x = k * 0.017,
      r = Math.abs(k) / 3;
    s.sweep(
      shade(hair, 0.8 + 0.15 * (k % 2)),
      [
        [x, chin + 0.023 + r * 0.02, front - 0.022 * r],
        [x, chin - 0.026, front + 0.004 - 0.022 * r],
        [x * 0.65, chin - 0.137 + r * 0.067, front + 0.015 - 0.02 * r],
      ],
      [0.018, 0.021, 0.004],
    );
  }
  for (const a of sides) {
    s.sweep(
      hair,
      [
        [0, chin + 0.041, front + 0.007],
        [a * 0.032, chin + 0.037, front + 0.003],
        [a * 0.056, chin + 0.004, front - 0.022],
      ],
      [0.009, 0.013, 0.004],
    );
    s.oval('#b79252', [a * 0.033, chin - 0.049, front + 0.003], [0.015, 0.007, 0.015]);
  }
  return s.finish('beard', scale);
}

export function sculptWildkinTorso(bp: EntityBlueprint, scale: number) {
  const race = bp.characterMeta?.raceId;
  const skin = bp.palette.skinHex;
  const s = new Sculpture();
  if (race === 'tortle') {
    s.oval('#62482b', [0, -0.056, -0.174], [0.32, 0.414, 0.208]);
    for (let k = 0; k < 8; k++) {
      const t = (k * Math.PI) / 4;
      s.oval(
        k % 2 ? '#937240' : '#826036',
        [0.177 * Math.cos(t), -0.056 + 0.24 * Math.sin(t), -0.277],
        [0.106, 0.147, 0.076],
        t,
      );
    }
    s.oval('#a2814a', [0, -0.056, -0.35], [0.132, 0.17, 0.047]);
    // Keep the plastron outside the jacket, with a bound edge at the waist.
    s.oval('#694c31', [0, -0.06, 0.143], [0.194, 0.265, 0.112]);
    s.oval('#b28e58', [0, -0.06, 0.182], [0.177, 0.241, 0.093]);
    for (let k = -1; k <= 1; k++) {
      s.oval(
        '#d4b377',
        [0, -0.06 + 0.129 * k, 0.25 - 0.02 * Math.abs(k)],
        [0.144 - 0.024 * Math.abs(k), 0.065, 0.039],
      );
    }
    return s.finish('shell', scale);
  }
  if (race === 'thri_kreen') {
    // Folded secondary arms follow the thorax. Only the primary pair has grip sockets.
    for (const a of sides) {
      s.sweep(
        skin,
        [
          [a * 0.103, 0.015, 0],
          [a * 0.23, -0.183, 0.017],
          [a * 0.196, -0.225, 0.105],
        ],
        [0.05, 0.036, 0.027],
      );
      s.oval(shade(skin, 0.62), [a * 0.205, -0.213, 0.085], [0.042, 0.042, 0.044]);
      s.sweep(
        skin,
        [
          [a * 0.196, -0.225, 0.105],
          [a * 0.142, -0.175, 0.191],
          [a * 0.082, -0.134, 0.222],
        ],
        [0.036, 0.042, 0.021],
      );
      for (const d of sides)
        s.sweep(
          shade(skin, 0.43),
          [
            [a * 0.091, -0.14, 0.22],
            [a * 0.063, -0.11 + 0.024 * d, 0.23],
            [a * 0.038, -0.092, 0.228],
          ],
          [0.015, 0.009, 0],
        );
    }
    return s.finish('secondaryArms', scale);
  }
  return null;
}

export function sculptWildkinWings(feathered: boolean, skin: string, scale: number) {
  const s = new Sculpture();
  for (const a of sides) {
    if (feathered) {
      s.sweep(
        skin,
        [
          [a * 0.064, 0.04, -0.075],
          [a * 0.22, 0.25, -0.172],
          [a * 0.44, 0.34, -0.222],
        ],
        [0.057, 0.092, 0.03],
      );
      for (let k = 0; k < 10; k++) {
        const f = k / 9;
        s.sweep(
          k % 2 ? '#d3bea1' : '#fff1d2',
          [
            [a * (0.128 + 0.285 * f), 0.185 + 0.16 * f, -0.203],
            [a * (0.2 + 0.276 * f), -0.027 + 0.206 * f, -0.28],
            [a * (0.246 + 0.431 * f * f), -0.52 + 0.494 * f, -0.4],
          ],
          [0.045, 0.057, 0],
        );
        s.oval(
          shade(skin, 0.62 + f * 0.42),
          [a * (0.147 + 0.327 * f), 0.114 + 0.13 * f, -0.246],
          [0.057, 0.174, 0.059],
          a * 0.32,
          0.4,
        );
      }
    } else {
      for (const d of sides) {
        const r = d === 1 ? 0.4 : 0.265;
        const x = d === 1 ? 0.32 : 0.26;
        s.oval('#374061', [a * x, 0.06 + d * 0.193, -0.188], [0.154, r, 0.029], -a * d * 0.8);
        // Both faces of the membrane are visible when following the player.
        for (const face of sides) {
          s.oval(
            d === 1 ? '#77dacf' : '#8692db',
            [a * x, .06 + d * .193, -.188 + face * .01],
            [.127, r * .94, .028],
            -a * d * .8,
          );
          s.oval('#ffe599', [a * (x + .085), .06 + d * .246, -.188 + face * .035], [.046, .058, .008], -a * d * .8);
        }
        s.sweep(
          skin,
          [
            [a * 0.06, 0.047, -0.072],
            [a * x, 0.06 + d * 0.2, -0.142],
            [a * (x + r * 0.64), 0.06 + d * (0.19 + r * 0.7), -0.178],
          ],
          [0.028, 0.009, 0],
        );
      }
    }
  }
  return s.finish(feathered ? 'wingsFeathered' : 'wingsMembrane', scale);
}
