/**
 * @file EntityForgePerfView.tsx — the R3F mount for the forge perf module.
 *
 * Draws nothing. Creates one framework-free runtime (see `entityForgePerf.ts`)
 * for this canvas and feeds it the frame:
 *
 * - `Entity3D` children report their update cost into the shared collector.
 * - This trailing component flushes the sum once per frame, so the panel's
 *   `forge: figure update` row is the whole cast.
 * - The cast census refreshes about once a second.
 *
 * Mount it LAST inside the forge `<Canvas>`, after the figures: R3F runs
 * same-priority frame subscribers in registration order, so the figures have
 * already updated when the sum is flushed.
 *
 * The Engine #6 studio does not use this file; its raw loop calls
 * `createForgePerfRuntime` directly.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 26/11/2026, 12:17:23
 * Dependents: components/DesignPreview/steps/EntityForgeScene.tsx
 * Imports: 1 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import { useEffect, useRef, type RefObject } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import type { Object3D } from 'three';
import { createForgePerfRuntime, type ForgeFrameCollector, type ForgePerfRuntime } from './entityForgePerf';

export interface EntityForgePerfViewProps {
  /** The group that holds only the forge's figures. */
  root: RefObject<Object3D | null>;
  collector: ForgeFrameCollector;
}

export function EntityForgePerfView({ root, collector }: EntityForgePerfViewProps): null {
  const gl = useThree((state) => state.gl);
  const runtimeRef = useRef<ForgePerfRuntime | null>(null);

  // The runtime is created here, after the figures have rendered, so it cannot
  // be handed down as a prop. `collector` is the stable seam the figures write
  // into; this frame callback moves its sum into the runtime once per frame.
  useEffect(() => {
    const runtime = createForgePerfRuntime(gl);
    runtimeRef.current = runtime;
    return () => {
      runtime.dispose();
      runtimeRef.current = null;
    };
  }, [gl]);

  useFrame(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    runtime.noteFigureUpdate(collector.take());
    runtime.flushFrame();
    runtime.publishCensus(root.current);
  });

  return null;
}

export default EntityForgePerfView;
