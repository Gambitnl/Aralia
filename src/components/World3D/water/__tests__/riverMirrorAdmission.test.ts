/** Regression for incomplete character outlines leaking into the river mirror. */
import { describe, expect, it } from 'vitest';
import { BackSide, DirectionalLight, Group, Mesh, MeshBasicMaterial, ShaderMaterial } from 'three';
import { joinsRiverMirror, RIVER_MIRROR_LAYER, RIVER_MIRROR_SKY_NAME, updateRiverMirrorLayer } from '../riverMirrorAdmission';

describe('environment-only river mirror admission', () => {
  it.each(['headOutline', 'skinnedOutline', 'partOutline', ''])('excludes BackSide actor mesh %s', name => {
    const actor = new Group();
    actor.name = 'residentInterior:42';
    const outline = new Mesh(undefined, new MeshBasicMaterial({ side: BackSide }));
    outline.name = name;
    actor.add(outline);
    expect(joinsRiverMirror(outline)).toBe(false);
  });

  it.each([new ShaderMaterial({ side: BackSide }), new MeshBasicMaterial({ side: BackSide })])('admits the explicitly identified sky across material paths', material => {
    const sky = new Mesh(undefined, material);
    sky.name = RIVER_MIRROR_SKY_NAME;
    expect(joinsRiverMirror(sky)).toBe(true);
    sky.name = '';
    expect(joinsRiverMirror(sky)).toBe(false);
  });

  it.each(['world3d:terrain', 'world3d:trees', 'world3d:site-building', 'world3d:walls', 'world3d:gates', 'world3d:far-shell', 'world3d:roads', 'world3d:decks', 'river-site-bed'])('preserves %s reflection and shadow-copy exclusion', name => {
    const environment = new Group();
    environment.name = name;
    const mesh = new Mesh();
    environment.add(mesh);
    expect(joinsRiverMirror(mesh)).toBe(true);
    mesh.name = `${name}:shadow`;
    expect(joinsRiverMirror(mesh)).toBe(false);
  });

  it('keeps lighting and revokes stale outline membership without hiding the actor', () => {
    expect(joinsRiverMirror(new DirectionalLight())).toBe(true);
    const mesh = new Mesh();
    mesh.name = 'world3d:decks';
    mesh.layers.enable(3);
    expect(updateRiverMirrorLayer(mesh)).toBe(true);
    expect(mesh.layers.isEnabled(RIVER_MIRROR_LAYER)).toBe(true);
    mesh.name = 'partOutline';
    expect(updateRiverMirrorLayer(mesh)).toBe(false);
    expect(mesh.layers.isEnabled(RIVER_MIRROR_LAYER)).toBe(false);
    expect(mesh.layers.isEnabled(0)).toBe(true);
    expect(mesh.layers.isEnabled(3)).toBe(true);
    expect(mesh.visible).toBe(true);
  });
});
