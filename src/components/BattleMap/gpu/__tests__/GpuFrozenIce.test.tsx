/**
 * @file GpuFrozenIce.test.tsx
 * Pins that the WebGPU battle scene's Frozen twin mounts a non-empty ice
 * encasement from the shared frame bounds (task agora-f821.4). This is a
 * structural test only — the GPU path is not rendered here.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Frame } from '@/systems/entities3d/types';
import { GpuFrozenIce } from '../GpuFrozenIce';

const frame: Frame = {
  heightFt: 6,
  bulk: 1,
  headScale: 1,
  limbLengthFt: 2.88,
  armLengthFt: 2.52,
  shoulderWidthFt: 1.44,
  stanceWidthFt: 0.84,
};

describe('GpuFrozenIce', () => {
  it('mounts the ice block for a generated body frame', () => {
    render(<GpuFrozenIce frame={frame} />);
    expect(screen.getByTestId('gpu-frozen-ice')).toBeInTheDocument();
  });
});
