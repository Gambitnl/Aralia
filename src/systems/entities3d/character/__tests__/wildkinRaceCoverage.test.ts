import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ACTIVE_RACES } from '../../../../data/races';
import { wildkinBuild } from '../wildkinRaceFeatures';
import { defaultStylesForRace } from '../../appearance';
import { generateEntityBlueprint } from '../../generateEntityBlueprint';
import { resolveWildkinId, shouldUseWildkinForBlueprint } from '../wildkinGameBridge';
import {
  sculptClovenLeg,
  sculptWildkinHead,
  sculptWildkinTail,
  sculptWildkinHorns,
  sculptWildkinTorso,
  sculptWildkinWings,
  wildkinHeadKind,
} from '../wildkinSpeciesAnatomy';
import { fitWildkinLowerBody, fitWildkinSkin } from '../wildkinLowerBody';
import type { WildkinCharacterHandle } from '../wildkinMetaHumanAdapter';

const actor = (raceId: string, sex: 'male' | 'female' = 'male') =>
  generateEntityBlueprint({
    kind: 'humanoid',
    seed: 'wildkin-race-check',
    raceId,
    classId: 'rogue',
    appearance: { ...defaultStylesForRace(raceId), sex },
  });

describe('playable Wildkin bodies', () => {
  it('admits every selectable lineage on both templates without opening creature gaits', () => {
    expect(ACTIVE_RACES.length).toBeGreaterThan(100);
    for (const { id } of ACTIVE_RACES) {
      for (const sex of ['male', 'female'] as const) {
        const bp = actor(id, sex);
        expect(shouldUseWildkinForBlueprint(bp), id).toBe(true);
        expect(resolveWildkinId(bp.characterMeta!), id).toBe('wildkin_' + sex + '_3817');
      }
    }
    expect(shouldUseWildkinForBlueprint({ ...actor('human'), gait: 'quad' })).toBe(false);
    expect(shouldUseWildkinForBlueprint({ ...actor('centaur'), characterMeta: undefined })).toBe(false);
    expect(shouldUseWildkinForBlueprint({ ...actor('human'), gait: 'hopper' })).toBe(false);
  });

  it('attaches the intended skull and additional anatomy, with finite, nonempty surfaces', () => {
    const expected = {
      human: 'human',
      high_elf: 'human',
      harengon: 'hare',
      aarakocra: 'bird',
      kenku: 'bird',
      red_dragonborn: 'reptile',
      lizardfolk: 'reptile',
      kobold: 'reptile',
      giff: 'hippo',
      warforged: 'construct',
      autognome: 'construct',
      tabaxi: 'cat',
      leonin: 'cat',
      tortle: 'turtle',
      thri_kreen: 'insect',
      hadozee: 'simian',
      minotaur: 'bull',
      loxodon: 'elephant',
      longtooth_shifter: 'canine',
      plasmoid: 'slime',
    };
    for (const [race, kind] of Object.entries(expected)) {
      const bp = actor(race);
      expect(wildkinHeadKind(bp), race).toBe(kind);
      const head = sculptWildkinHead(bp, 1);
      expect(head?.name ?? null).toBe(kind === 'human' ? null : 'wildkin:race:' + kind);
      const torso = sculptWildkinTorso(bp, 1);
      expect(Boolean(torso)).toBe(['tortle', 'thri_kreen'].includes(race));
      for (const mesh of [head, torso]) {
        if (!mesh) continue;
        mesh.geometry.computeBoundingSphere();
        expect(mesh.geometry.boundingSphere!.radius).toBeGreaterThan(0.1);
        expect(mesh.geometry.boundingSphere!.radius).toBeLessThan(1);
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    }
    for (const feathered of [true, false]) {
      const wings = sculptWildkinWings(feathered, '#888888', 1);
      wings.geometry.computeBoundingBox();
      expect(wings.geometry.boundingBox!.max.x).toBeGreaterThan(0.5);
      wings.geometry.dispose();
      wings.material.dispose();
    }
  });

  it('keeps the hand-tuned family builds distinct without treating Autognome as a Gnome', () => {
    const human = wildkinBuild(actor('human'));
    expect(wildkinBuild(actor('duergar')).x).toBeGreaterThan(human.x * 1.4);
    expect(wildkinBuild(actor('duergar')).x).toBeLessThan(1.5);
    expect(wildkinBuild(actor('deep_gnome')).head).toBeGreaterThan(human.head * 1.25);
    expect(wildkinBuild(actor('autognome')).head).toBeLessThan(wildkinBuild(actor('deep_gnome')).head);
    expect(wildkinBuild(actor('stone_giant_goliath')).x).toBeGreaterThan(human.x * 1.2);
  });

  it('strips only replaced regions, preserving shared skin and skin weights', () => {
    const template = new THREE.BufferGeometry();
    template.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [0.1, 0.2, 0.6, 0.95].flatMap((y) => [0, y, 0, 0.03, y, 0.1, 0.04, y, 0.2]),
        3,
      ),
    );
    template.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(48).fill(7), 4));
    template.setIndex(Array.from({ length: 12 }, (_, i) => i));
    const bodyMesh = new THREE.Mesh(template);
    const handle = { body: { bodyMesh }, contract: { measurements: { heightM: 1 } } } as WildkinCharacterHandle;
    const owned = new Set<THREE.BufferGeometry>();
    fitWildkinSkin(handle, true, true, owned);
    expect(template.index!.count).toBe(12);
    expect(bodyMesh.geometry.index!.count).toBe(3);
    expect(bodyMesh.geometry.getAttribute('skinIndex').getX(0)).toBe(7);
    expect(owned.has(bodyMesh.geometry)).toBe(true);
    owned.forEach((g) => g.dispose());
    template.dispose();
    (bodyMesh.material as THREE.Material).dispose();
  });

  it('shapes both ear rims on the private skin without stretching the skull or exposing covered toes', () => {
    const source = new THREE.BufferGeometry();
    source.setAttribute('position', new THREE.Float32BufferAttribute([
      -.048, .93, -.05, .048, .93, -.05, 0, .93, .02,
      -.03, .02, .08, .03, .02, .08, 0, .03, 0,
    ], 3));
    source.setIndex([0, 1, 2, 3, 4, 5]);
    const bodyMesh = new THREE.Mesh(source);
    const handle = { body: { bodyMesh }, contract: { measurements: { heightM: 1 } } } as WildkinCharacterHandle;
    const owned = new Set<THREE.BufferGeometry>();
    fitWildkinSkin(handle, false, false, owned, false, { earLength: 1, boots: true });
    const pos = bodyMesh.geometry.getAttribute('position');
    expect(pos.count).toBe(3);
    expect(pos.getX(0)).toBeCloseTo(-.071, 4);
    expect(pos.getX(1)).toBeCloseTo(.071, 4);
    expect(pos.getY(1)).toBeGreaterThan(.94);
    expect(pos.getZ(1)).toBeLessThan(-.06);
    expect(pos.getY(2)).toBeCloseTo(.93, 4);
    expect(source.getAttribute('position').getX(0)).toBeCloseTo(-.048, 4);
    expect(source.index!.count).toBe(6);
    owned.forEach(g => g.dispose());
    source.dispose();
    (bodyMesh.material as THREE.Material).dispose();
  });

  it('closes the swept tips instead of leaving open tube ends', () => {
    for (const part of [
      sculptWildkinTail('#664433', true, 1),
      sculptWildkinTail('#664433', false, 1),
      sculptWildkinHorns('hornsCurved', '#342911', 1, .14),
      sculptWildkinHorns('hornsRam', '#342911', 1, .14),
    ]) {
      const p = part.geometry.getAttribute('position');
      const tip = new THREE.Vector3().fromBufferAttribute(p, p.count - 1);
      const root = new THREE.Vector3().fromBufferAttribute(p, 0);
      expect(tip.distanceTo(root)).toBeGreaterThan(.1);
      for (let i = p.count - 11; i < p.count; i++) {
        expect(new THREE.Vector3().fromBufferAttribute(p, i).distanceTo(tip)).toBeLessThan(.00001);
      }
      part.geometry.dispose();
      part.material.dispose();
    }
  });

  it('keeps split hooves at ground level on either fitted skeleton', () => {
    for (const [height, ankle] of [
      [1.644, 0.078],
      [1.506, 0.07],
    ]) {
      const foot = sculptClovenLeg('#805032', height / 1.75, 'foot');
      foot.geometry.computeBoundingBox();
      const contact = ankle + foot.geometry.boundingBox!.min.y * foot.scale.y;
      expect(Math.abs(contact)).toBeLessThan(0.01);
      foot.geometry.dispose();
      foot.material.dispose();
    }
  });

  it.each(['centaur', 'plasmoid'])('animates and releases the %s lower body', (race) => {
    const root = new THREE.Group();
    const handle = { root, contract: { measurements: { heightM: 1.64 } } } as WildkinCharacterHandle;
    const geo = new Set<THREE.BufferGeometry>();
    const mat = new Set<THREE.Material>();
    const lower = fitWildkinLowerBody(handle, actor(race).characterMeta!, '#889988', geo, mat)!;
    expect(root.children).toHaveLength(1);
    const mesh = root.children[0] as THREE.SkinnedMesh;
    const state = () =>
      mesh.isSkinnedMesh ? mesh.skeleton.bones.flatMap((b) => b.quaternion.toArray()) : mesh.scale.toArray();
    lower.advance('idle', 0, 0, true);
    const before = state();
    lower.advance('walk', 0.45, 0.04, true);
    expect(state().every(Number.isFinite)).toBe(true);
    expect(state()).not.toEqual(before);
    lower.dispose();
    expect(root.children).toHaveLength(0);
    geo.forEach((g) => g.dispose());
    mat.forEach((m) => m.dispose());
  });
});
