/** Check migration of existing settings and saved ambient volume bounds. */
import { describe, expect, it } from 'vitest';
import { audioSettingsSchema } from '../audioSettings';

describe('audio settings compatibility', () => {
  it('keeps old speech volume and mute while adding ambient volume', () => {
    expect(audioSettingsSchema.parse({ volume: 0.7, isMuted: true })).toEqual({
      volume: 0.7, isMuted: true, ambientVolume: 0.35,
    });
  });
  it('retains silent ambient volume through a JSON save and reload', () => {
    const saved = { volume: 0.8, isMuted: false, ambientVolume: 0 };
    expect(audioSettingsSchema.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });
  it('rejects invalid volume levels instead of silently increasing them', () => {
    for (const ambientVolume of [-0.1, 1.1, Number.NaN, '0.5']) {
      expect(audioSettingsSchema.safeParse({ volume: 1, ambientVolume }).success).toBe(false);
    }
  });
});
