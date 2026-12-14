/**
 * Lazy-side bridge from plain generator geometry to three.js.
 *
 * Lives with the renderer on purpose: importing this file pulls in three.js,
 * so only lazy-loaded 3D components may import it. Eager town-generation
 * code uses the plain generators directly (see
 * systems/worldforge/props/generators/plainGeometry) and never touches this.
 */
import * as THREE from 'three';
import type { PlainGeometry } from '@/systems/worldforge/props/generators/plainGeometry';

export function toThreeGeometry(plain: PlainGeometry): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(plain.positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(plain.normals, 3));
  if (plain.colors) geo.setAttribute('color', new THREE.Float32BufferAttribute(plain.colors, 3));
  return geo;
}
