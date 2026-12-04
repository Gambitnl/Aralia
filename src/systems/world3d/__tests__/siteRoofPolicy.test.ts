import { describe, expect, it } from 'vitest';
import { siteHasSurfaceRoof, type SiteRoofPolicy } from '../siteRoofPolicy';

const parts = [{ x: 0, z: 0, w: 2, d: 2, h: 0.1, colorHex: '#777777' }];
describe('explicit excavated roof policy', () => {
  it('preserves legacy, unsolved and solved surface roofs when no policy is supplied', () => {
    expect(siteHasSurfaceRoof({})).toBe(true);
    expect(siteHasSurfaceRoof({ parts })).toBe(true);
    expect(siteHasSurfaceRoof({ parts, solvedRoof: { positions: [] } })).toBe(true);
  });
  it('omits only the explicit valid parts-only roof and refuses contradictory or incomplete packets', () => {
    expect(siteHasSurfaceRoof({ roofPolicy: 'excavated-parts-only-v1', parts })).toBe(false);
    expect(() => siteHasSurfaceRoof({ roofPolicy: 'excavated-parts-only-v1' })).toThrow();
    expect(() => siteHasSurfaceRoof({ roofPolicy: 'excavated-parts-only-v1', parts: [] })).toThrow();
    expect(() => siteHasSurfaceRoof({ roofPolicy: 'excavated-parts-only-v1', parts, solvedRoof: {} })).toThrow();
    expect(() => siteHasSurfaceRoof({ roofPolicy: 'unknown' as SiteRoofPolicy, parts })).toThrow();
  });
});
