/**
 * This file renders an exact-shape 3D collision-shell overlay directly around a
 * character's live-animated clothes and body meshes, inflated outward by the
 * current `shellThicknessMm` property.
 *
 * Why it exists: In Entity Forge's `Exact Clothes (ST-kNN)` mode, cloth collides
 * against the character's actual moving clothes + body triangles instead of a
 * blurry voxel bubble. This overlay lets the user toggle shell visibility on/off
 * right next to the Shell Thickness slider and visually inspect the exact
 * millimeter clearance shell around every garment and limb (with zero armpit or
 * between-the-legs webbing).
 *
 * Called by: `CharacterEngine6Studio.tsx`
 * Depends on: `three`
 */

import * as THREE from 'three';

// ============================================================================
// Constants & Types
// ============================================================================

const OVERLAY_USER_DATA_KEY = '__araliaExactShellOverlay';

interface ShellCloneEntry {
  readonly source: THREE.Mesh;
  readonly fillMesh: THREE.Mesh;
  readonly wireMesh: THREE.Mesh;
  readonly fillMat: THREE.MeshLambertMaterial;
  readonly wireMat: THREE.MeshLambertMaterial;
  readonly uniformThickness: { value: number };
  readonly scaleFactor: number;
}

// ============================================================================
// Shader Material Factory
// ============================================================================

/**
 * Builds a translucent unlit-looking `MeshLambertMaterial` (using `emissive` so
 * Three.js still compiles `#include <skinnormal_vertex>` and provides live-skinned
 * `objectNormal`) whose vertices inflate outward by `uniformThickness.value`.
 */
function createInflatedShellMaterial(
  color: number,
  opacity: number,
  wireframe: boolean,
  uniformThickness: { value: number },
  cacheKey: string,
): THREE.MeshLambertMaterial {
  const mat = new THREE.MeshLambertMaterial({
    color: 0x000000,
    emissive: color,
    emissiveIntensity: 1.0,
    transparent: true,
    opacity,
    wireframe,
    depthWrite: false,
    side: THREE.FrontSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uExactShellThickness = uniformThickness;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uExactShellThickness;`,
      )
      .replace(
        '#include <project_vertex>',
        `vec3 _shellN = length(objectNormal) > 1e-5 ? normalize(objectNormal) : vec3(0.0, 1.0, 0.0);
transformed += _shellN * uExactShellThickness;
#include <project_vertex>`,
      );
  };
  return mat;
}

/**
 * Returns true if a mesh belongs to the character's body or fitted clothes
 * (both `SkinnedMesh` and live-deforming fitted-garment `Mesh`es, while skipping
 * free-hanging capes/cloaks, debug overlays, and helpers).
 */
function isEligibleSurfaceMesh(obj: THREE.Object3D): obj is THREE.Mesh {
  if (!(obj instanceof THREE.Mesh)) return false;
  if (!obj.geometry || !obj.geometry.attributes.position) return false;
  if (obj.userData?.[OVERLAY_USER_DATA_KEY]) return false;
  if (obj instanceof THREE.SkinnedMesh && !obj.skeleton) return false;
  const n = (obj.name || '').toLowerCase();
  if (
    n.includes('debug') ||
    n.includes('collider') ||
    n.includes('shell') ||
    n.includes('helper') ||
    n.includes('gizmo') ||
    n.includes('xray') ||
    n.includes('cloth_clip') ||
    n.includes('cape') ||
    n.includes('cloak') ||
    n.includes('clasp') ||
    n.includes('cord') ||
    n.includes('hood') ||
    n.includes('tabard') ||
    n.includes('shadow') ||
    n.includes('floor') ||
    n.includes('ground')
  ) {
    return false;
  }
  // Skip free-hanging NeDO/Jolt cloth panels (which have no name or are DoubleSide cloth sheets)
  // while keeping named fitted clothes (`Viking tunic`, `Viking pants`, etc.) and all SkinnedMeshes.
  if (!(obj instanceof THREE.SkinnedMesh) && !n) {
    return false;
  }
  return true;
}

// ============================================================================
// ExactShellOverlay Controller
// ============================================================================

export class ExactShellOverlay {
  private entries: ShellCloneEntry[] = [];
  private visible = false;
  private thicknessM = 0.0035;

  /**
   * Rebuilds the exact-shape shell clones for all body/clothes `SkinnedMesh`es
   * under `root`. Safe to call whenever the active character or outfit changes.
   */
  attachTo(root: THREE.Object3D | null): void {
    this.dispose();
    if (!root) return;

    root.updateMatrixWorld(true);
    const sources: THREE.Mesh[] = [];
    root.traverse((obj) => {
      if (isEligibleSurfaceMesh(obj)) {
        sources.push(obj);
      }
    });

    const tmpScale = new THREE.Vector3();
    for (const src of sources) {
      if (!src.parent) continue;
      // Convert world-space meters (`shellThicknessM`) into this mesh's local units
      // (handles both meter-authored meshes and centimeter-authored GLBs cleanly).
      src.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), tmpScale);
      const avgScale = (Math.abs(tmpScale.x) + Math.abs(tmpScale.y) + Math.abs(tmpScale.z)) / 3;
      const scaleFactor = avgScale > 1e-4 ? 1 / avgScale : 1;

      const uniformThickness = { value: this.thicknessM * scaleFactor };
      const fillMat = createInflatedShellMaterial(
        0x10b981,
        0.18,
        false,
        uniformThickness,
        'aralia-exact-shell-fill-v1',
      );
      const wireMat = createInflatedShellMaterial(
        0x34d399,
        0.34,
        true,
        uniformThickness,
        'aralia-exact-shell-wire-v1',
      );

      const makeClone = (mat: THREE.MeshLambertMaterial, suffix: string, renderOrder: number): THREE.Mesh => {
        const clone =
          src instanceof THREE.SkinnedMesh
            ? new THREE.SkinnedMesh(src.geometry, mat)
            : new THREE.Mesh(src.geometry, mat);
        clone.name = `${src.name || 'surface'}_${suffix}`;
        clone.userData[OVERLAY_USER_DATA_KEY] = true;
        clone.position.copy(src.position);
        clone.quaternion.copy(src.quaternion);
        clone.scale.copy(src.scale);
        if (src instanceof THREE.SkinnedMesh && clone instanceof THREE.SkinnedMesh) {
          clone.bind(src.skeleton, src.bindMatrix);
          clone.bindMode = src.bindMode;
        }
        clone.frustumCulled = false;
        clone.castShadow = false;
        clone.receiveShadow = false;
        clone.renderOrder = renderOrder;
        clone.visible = this.visible && src.visible;
        src.parent!.add(clone);
        return clone;
      };

      const fillMesh = makeClone(fillMat, 'exact_shell_fill', 20);
      const wireMesh = makeClone(wireMat, 'exact_shell_wire', 21);

      this.entries.push({
        source: src,
        fillMesh,
        wireMesh,
        fillMat,
        wireMat,
        uniformThickness,
        scaleFactor,
      });
    }
  }

  /** Toggles shell visibility on/off, respecting each source garment's own visibility. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    this.syncVisibility();
  }

  /** Syncs each clone's visibility to match its source garment (e.g. when toggling tunic on/off). */
  syncVisibility(): void {
    for (const e of this.entries) {
      const show = this.visible && e.source.visible;
      e.fillMesh.visible = show;
      e.wireMesh.visible = show;
    }
  }

  /** Updates the outward shell thickness in meters (instant uniform update, zero rebuild). */
  setThicknessMeters(thicknessM: number): void {
    this.thicknessM = Math.max(0.0005, Math.min(0.025, thicknessM));
    for (const e of this.entries) {
      e.uniformThickness.value = this.thicknessM * e.scaleFactor;
    }
  }

  /** Removes all overlay clones from the scene and frees their materials. */
  dispose(): void {
    for (const e of this.entries) {
      e.fillMesh.parent?.remove(e.fillMesh);
      e.wireMesh.parent?.remove(e.wireMesh);
      e.fillMat.dispose();
      e.wireMat.dispose();
    }
    this.entries = [];
  }
}
