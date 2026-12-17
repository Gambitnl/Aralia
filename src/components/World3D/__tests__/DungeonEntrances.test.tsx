import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { GroundDungeonEntrance, GroundWorld } from '@/systems/worldforge/bridge/groundChunkLoader';
import DungeonEntrances from '../DungeonEntrances';

const { surfaceY } = vi.hoisted(() => ({ surfaceY: vi.fn(() => 4.5) }));
vi.mock('@/systems/worldforge/bridge/groundChunkLoader', () => ({ groundSurfaceY: surfaceY }));

describe('ground dungeon entrance geometry', () => {
  it('surrounds the dark ruin opening with pale stone without changing the anchored marker or other kinds', () => {
    const kinds = ['ruin-door', 'cave-mouth', 'temple-stair', 'sewer-grate'] as const;
    const dungeonEntrances: GroundDungeonEntrance[] = kinds.map((entranceKind, i) => ({
      id: 'existing-site-' + i, sitePath: 'canonical-path-' + i, cellId: 7,
      entranceKind, xM: 23 + i, zM: 35, discoveryRadiusM: 12,
    }));
    const ground = { dungeonEntrances } as GroundWorld;
    const view = render(<DungeonEntrances ground={ground} sceneOrigin={{ x: 20, z: 30 }} />);
    const markers = kinds.map(kind => view.getByTestId('dungeon-entrance-' + kind));
    const colors = (group: Element) => Array.from(group.querySelectorAll('meshstandardmaterial'), node => node.getAttribute('color'));
    const [ruin, cave, stairs, grate] = markers;
    expect(ruin.getAttribute('position')).toBe('3,4.5,5');
    expect(surfaceY).toHaveBeenCalledWith(ground, 23, 35);
    expect(Array.from(ruin.querySelectorAll('mesh'), node => node.getAttribute('position')))
      .toEqual(['0,1.1,-0.05', '-0.85,1.2,0', '0.85,1.2,0', '0,2.5,0']);
    expect(Array.from(ruin.querySelectorAll('boxgeometry'), node => node.getAttribute('args')))
      .toEqual(['1.3,2.2,0.2', '0.4,2.4,0.5', '0.4,2.4,0.5', '2.3,0.45,0.55']);
    expect(colors(cave)).toEqual(['#7d7a72', '#7d7a72', '#7d7a72', '#14110f', '#14110f']);
    expect(colors(stairs)).toEqual(['#8d8d86', '#8d8d86', '#6f6f69', '#14110f', '#8d8d86', '#8d8d86', '#8d8d86']);
    expect(colors(grate)).toEqual(['#14110f', '#8d8d86', ...Array(6).fill('#4a4a4a')]);
    expect(view.container.querySelector('[emissive], [emissiveintensity], ambientlight, directionallight, pointlight, spotlight, hemispherelight')).toBeNull();
    expect(colors(ruin)).toEqual(['#14110f', '#aaa89b', '#aaa89b', '#9a9688']);
  });
});
