/**
 * Times named object submissions inside the renderer, without changing what it draws.
 * A million instanced tree triangles and hundreds of building draws have different
 * CPU costs. These elapsed timings identify those costs instead of guessing from
 * triangle share. GPU execution and scene traversal outside these methods remain separate.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 00:05:15
 * Dependents: devtools/perf/perfSession.ts, devtools/perf/rendererProbe.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export interface RenderWorkReading { name: string; ms: number; calls: number }
type SceneObject = {
  name?: string; userData?: Record<string, unknown>; parent?: SceneObject | null;
  type?: string; isQuadMesh?: boolean; geometry?: { type?: string }; material?: { type?: string; name?: string } | unknown[];
};
type DrawMethod = (this: unknown, ...args: unknown[]) => unknown;

function groupName(object: SceneObject | undefined): string {
  let named = '';
  for (let node = object, depth = 0; node && depth < 24; node = node.parent ?? undefined, depth++) {
    const tag = node.userData?.perfGroup;
    if (typeof tag === 'string' && tag) return tag;
    if (!named && node.name) named = node.name;
  }
  if (named) return named;
  // Previously nine expensive native submissions collapsed into "unnamed object".
  // Show only observed class metadata: it identifies the draw without guessing its
  // game role. No geometry inspection, stack capture or dynamic per-instance keys.
  const metadata = (read: () => unknown): string => {
    try { const value = read(); return typeof value === 'string' ? value.slice(0, 80) : ''; }
    catch { return ''; } // A diagnostic getter must never hide the submission.
  };
  // Three's full-screen QuadMesh retains type="Mesh"; its explicit flag is the
  // observed distinction. Class names would be brittle under bundler minification.
  const type = metadata(() => object?.isQuadMesh === true ? 'QuadMesh' : object?.type) || 'object';
  const geometry = metadata(() => object?.geometry?.type);
  const materialType = metadata(() => {
    const value = object?.material;
    return Array.isArray(value) ? 'material array' : value?.type;
  });
  // Three gives its full-screen materials explicit effect names (GTAO, SMAA
  // edges/weights/blend, PostProcessing). Read those existing names instead of
  // merging every NodeMaterial into one anonymous cost or inferring its effect.
  const materialName = metadata(() => {
    const value = object?.material;
    return Array.isArray(value) ? '' : value?.name;
  });
  const material = materialName ? `${materialType || 'material'} (${materialName})` : materialType;
  return `unnamed ${[type, geometry, material].filter(Boolean).join(' / ')}`;
}

/** Preserve receiver, arguments, return values and thrown errors; timing cannot break a draw. */
export function installRenderWorkProbe(renderer: object, enabled: () => boolean, clock = () => performance.now(), enclosingRender?: () => string | null) {
  const target = renderer as Record<string, unknown>;
  // WebGPU exposes renderObject; WebGL exposes renderBufferDirect with object at index 4.
  const method = typeof target.renderObject === 'function' ? 'renderObject' : 'renderBufferDirect';
  const original = target[method] as DrawMethod | undefined;
  let rows = new Map<string, RenderWorkReading>();
  let childMs = 0;
  let depth = 0;
  let overheadMs = 0;
  const supported = typeof original === 'function';
  const wrapped: DrawMethod = function (...args) {
    if (!enabled()) return original!.apply(this, args);
    const started = clock(), parentChildren = childMs;
    childMs = 0; depth++;
    try { return original!.apply(this, args); }
    finally {
      const elapsed = Math.max(0, clock() - started), own = Math.max(0, elapsed - childMs);
      depth--; childMs = parentChildren + (depth ? elapsed : 0);
      try {
        const object = args[method === 'renderObject' ? 0 : 4] as SceneObject | undefined;
        const scene = args[1] as { overrideMaterial?: { isShadowNodeMaterial?: boolean } } | undefined;
        let name = groupName(object);
        // Only owned post helpers need this extra lookup. The enclosing render
        // is an observed synchronous context, not proof of dependency or waste.
        // Missing/failed context must retain the measured owner cost unchanged.
        if (name.startsWith('world3d:post:') && enclosingRender) {
          try {
            const context = enclosingRender();
            if (typeof context === 'string' && context) name += ` [within ${context.slice(0,160)}]`;
          } catch { /* Diagnostic context cannot hide a submission or native error. */ }
        }
        name += scene?.overrideMaterial?.isShadowNodeMaterial ? ' [shadow]' : '';
        // An unnamed explosion cannot make the diagnostics grow without bound, but
        // keep enough slots (256) so per-species vegetation groups don't spill.
        const key = rows.has(name) || rows.size < 256 ? name : 'other object submissions';
        const row = rows.get(key) ?? { name: key, ms: 0, calls: 0 };
        row.ms += own; row.calls++; rows.set(key, row);
      } catch { /* Optional telemetry never changes a successful or failed draw. */ }
      overheadMs += Math.max(0, clock() - started - elapsed);
    }
  };
  if (supported) target[method] = wrapped;
  return {
    supported,
    take(): RenderWorkReading[] { const result = [...rows.values()]; rows = new Map(); return result; },
    takeOverhead(): number { const result = overheadMs; overheadMs = 0; return result; },
    release() { if (target[method] === wrapped) target[method] = original; rows.clear(); },
  };
}
