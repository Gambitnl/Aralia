/**
 * @file AppearancePreview3D.tsx — the live 3D body in the creator's
 * Appearance step (race appearance customizer, 2026-11-05).
 *
 * One entity on a toon ground, lit like the Entity Forge, on a slow
 * turntable. The camera frames the whole body from the blueprint's height,
 * so a halfling and a goliath both fill the frame.
 *
 * This file imports three.js and R3F, so VisualsSelection loads it with
 * React.lazy: the creator's eager bundle must stay free of the 3D chunk
 * (vite eager-3D-leak trap). Default export for lazy().
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 05/11/2026, 22:57:44
 * Dependents: components/CharacterCreator/VisualsSelection.tsx
 * Imports: 3 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useEffect, useMemo, useState } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { Color } from 'three';
import type { EntityBlueprint } from '@/systems/entities3d/types';
import { heightM } from '@/systems/entities3d/types';
import { Entity3D } from '@/systems/entities3d/three/Entity3D';
import { registerAllParts } from '@/systems/entities3d/parts';
import { toonMaterial } from '@/systems/entities3d/three/toon';

// Ensure procedural fallback parts (`brow`, etc.) are registered before the
// lazy Character Creator 3D preview mounts without requiring World3D first.
registerAllParts();

function Ground(): React.ReactElement {
  const material = useMemo(() => toonMaterial('#8fce6e'), []);
  return (
    <mesh rotation-x={-Math.PI / 2} material={material} position={[0, -0.001, 0]}>
      <circleGeometry args={[6, 40]} />
    </mesh>
  );
}

function Backdrop(): null {
  const { scene } = useThree();
  useEffect(() => {
    scene.background = new Color('#1d2430');
    return () => {
      scene.background = null;
    };
  }, [scene]);
  return null;
}

export interface AppearancePreview3DProps {
  blueprint: EntityBlueprint;
}

/** The whole-body turntable. Preserves the active Canvas and entity handle across
 * equip/unequip/class/sex changes instead of tearing down WebGL on every tweak. */
export default function AppearancePreview3D({ blueprint }: AppearancePreview3DProps): React.ReactElement {
  const [isLoadingModel, setIsLoadingModel] = useState(false);
  const h = heightM(blueprint.frame);
  // fov 32 on a portrait box: the whole body with head and foot room sits
  // at about 2.7 heights (1.9 cut the crown and the feet in a 600 px pane)
  const dist = Math.max(1.4, h * 2.7);
  const target: [number, number, number] = [0, h * 0.5, 0];
  return (
    <div className="relative h-full w-full">
      <Canvas
        camera={{ position: [dist * 0.3, h * 0.58, dist], fov: 32, near: 0.05, far: 100 }}
        style={{ width: '100%', height: '100%' }}
        data-testid="appearance-preview-3d"
      >
        <Backdrop />
        <ambientLight intensity={0.4} />
        <hemisphereLight args={['#ffffff', '#7fa06a', 1.15]} />
        <directionalLight position={[3, 6, 4]} intensity={1.6} color="#fff2d9" />
        <directionalLight position={[-2.5, 3, -3]} intensity={0.75} color="#dbeafe" />
        <Ground />
        {/* Hide the procedural body until the initial Wildkin GLB resolves so the preview doesn't flash the old model first. */}
        <Entity3D
          blueprint={blueprint}
          position={[0, 0, 0]}
          yaw={0}
          fieldUpdateHz={12}
          hideFallbackWhileWildkinLoads
          onWildkinLoadingChange={setIsLoadingModel}
        />
        <OrbitControls
          makeDefault
          target={target}
          autoRotate
          autoRotateSpeed={1.1}
          enablePan={false}
          minDistance={dist * 0.4}
          maxDistance={dist * 2.5}
          maxPolarAngle={Math.PI * 0.49}
        />
      </Canvas>
      {isLoadingModel && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex items-center gap-2 rounded-full border border-slate-600/70 bg-slate-900/80 px-3.5 py-1.5 text-xs font-medium text-slate-200 shadow-lg backdrop-blur-sm">
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-amber-300 border-t-transparent" aria-hidden="true" />
            <span>Loading 3D model…</span>
          </div>
        </div>
      )}
    </div>
  );
}
