import { describe, expect, it } from 'vitest';
import type { Object3D } from 'three';
import {
  createForgeFrameSink,
  forgeCaptureContextLine,
  readForgeCaptureContext,
  readForgeCensus,
} from '../entityForgePerf';

type FakeNode = {
  name?: string;
  visible?: boolean;
  isMesh?: boolean;
  isSkinnedMesh?: boolean;
  castShadow?: boolean;
  count?: number;
  children?: FakeNode[];
  userData?: Record<string, unknown>;
  skeleton?: { bones?: unknown[] };
  geometry?: {
    index?: { count: number } | null;
    attributes?: { position?: { count: number } };
  };
};

const mesh = (over: FakeNode = {}): FakeNode => ({ isMesh: true, ...over });
const root = (children: FakeNode[]): Object3D => ({ children }) as unknown as Object3D;

describe('readForgeCensus', () => {
  it('counts figures, body tech, bones and cloth from the entity group only', () => {
    const shared = { bones: [{}, {}, {}] };
    // The forge passes its figure group, so ground and lights are not here.
    const scene = root([
      {
        name: 'entity:human',
        children: [
          mesh({ geometry: { index: { count: 30 } }, castShadow: true }),
          mesh({
            isSkinnedMesh: true,
            skeleton: shared,
            geometry: { index: { count: 60 } },
          }),
          // A second skinned mesh on the same skeleton must not double the bones.
          mesh({
            isSkinnedMesh: true,
            skeleton: shared,
            geometry: { index: { count: 30 } },
          }),
          mesh({
            name: 'cloth:cape',
            userData: { clothGarment: {} },
            geometry: { index: { count: 6 }, attributes: { position: { count: 64 } } },
          }),
          // Hidden ink shell: mounted, but not part of the frame.
          mesh({ visible: false, geometry: { index: { count: 999 } } }),
        ],
      },
      {
        name: 'entity:wolf',
        children: [mesh({ geometry: { attributes: { position: { count: 9 } } }, castShadow: true })],
      },
    ]);

    const census = readForgeCensus(scene);
    expect(census).toMatchObject({
      figures: 2,
      skinnedBodies: 1,
      segmentBodies: 1,
      bones: 3,
      clothGarments: 1,
      clothPoints: 64,
      // Figure meshes only: 10 + 20 + 10 + 2 tris, plus the wolf's 3.
      triangles: 45,
      // The human's segment mesh, its cloth? no — cloth is not a caster — and the wolf's mesh.
      shadowCasters: 2,
    });
  });

  it('counts explicit figure roots, for the Engine #6 studio', () => {
    const segment = { isMesh: true, geometry: { index: { count: 12 } } };
    const skinned = {
      isMesh: true,
      isSkinnedMesh: true,
      skeleton: { bones: [{}, {}] },
      geometry: { index: { count: 6 } },
    };
    const census = readForgeCensus(root([]), [
      segment as unknown as Object3D,
      skinned as unknown as Object3D,
    ]);
    expect(census).toMatchObject({
      figures: 2,
      skinnedBodies: 1,
      segmentBodies: 1,
      bones: 2,
      triangles: 6,
    });
  });

  it('reports no figures for a scene without entity groups', () => {
    const census = readForgeCensus(root([mesh({ name: 'ground' })]));
    expect(census.figures).toBe(0);
    expect(census.triangles).toBe(0);
  });
});

describe('readForgeCaptureContext', () => {
  it('says which performance display is actually showing', () => {
    const panel = document.createElement('div');
    panel.dataset.testid = 'perf-panel';
    document.body.append(panel);
    expect(readForgeCaptureContext().hud).toBe('panel');

    panel.remove();
    const pill = document.createElement('button');
    pill.title = 'Performance (Alt+P)';
    document.body.append(pill);
    expect(readForgeCaptureContext().hud).toBe('pill');

    pill.remove();
    expect(readForgeCaptureContext().hud).toBe('none');
  });

  it('reports the document state the reading was taken in', () => {
    const context = readForgeCaptureContext();
    expect(context.visibility).toBe(document.visibilityState);
    expect(typeof context.focused).toBe('boolean');
  });

  it('writes one compact panel line', () => {
    expect(forgeCaptureContextLine({ visibility: 'hidden', focused: false, hud: 'pill' }))
      .toBe('hidden · unfocused · HUD pill');
    expect(forgeCaptureContextLine({ visibility: 'visible', focused: true, hud: 'none' }))
      .toBe('visible · focused · HUD off');
  });
});

describe('createForgeFrameSink', () => {
  it('sums every figure in a frame, then resets for the next one', () => {
    const sink = createForgeFrameSink();
    sink.noteFigureUpdate(0.4);
    sink.noteFigureUpdate(1.1);
    sink.noteFigureUpdate(Number.NaN);
    expect(sink.take()).toBeCloseTo(1.5);
    expect(sink.take()).toBe(0);
    sink.noteFigureUpdate(2);
    expect(sink.take()).toBe(2);
  });
});
