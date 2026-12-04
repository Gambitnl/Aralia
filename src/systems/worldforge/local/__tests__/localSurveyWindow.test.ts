import {describe, expect, it} from 'vitest';
import {localSurveyRefusal, localSurveyWindow} from '../localSurveyWindow';

describe('Local inspection belongs to its surveyed parent', () => {
  const parent = {x: 10000, y: 20000, width: 25000, height: 25000};
  it('preserves the exact clicked center and 3,000-foot footprint', () => {
    expect(localSurveyWindow(22000.125, 33000.875)).toEqual({x:20500.125,y:31500.875,width:3000,height:3000});
    expect(localSurveyRefusal(parent,22000.125,33000.875)).toBeNull();
  });
  it.each([[10001,30000],[34999,30000],[20000,20001],[20000,44999]])('refuses a partly unsurveyed window at %s/%s instead of clamping it', (x,y) => {
    expect(localSurveyRefusal(parent,x,y)).toContain('extends beyond this Region survey');
  });
  it('permits a boundary-touching window and rejects a foreign center without changing the inputs', () => {
    expect(localSurveyRefusal(parent,11500,21500)).toBeNull();
    const boundary: [number,number][] = [[10000,20000],[23000,20000],[23000,45000],[10000,45000]];
    const before = JSON.stringify({parent,boundary});
    expect(localSurveyRefusal(parent,24000,30000,boundary)).toContain('another world cell');
    // A window may display context over a cell edge while its selected center
    // remains owned. Requiring all four corners would hide coastal towns.
    expect(localSurveyRefusal(parent,22500,30000,boundary)).toBeNull();
    expect(JSON.stringify({parent,boundary})).toBe(before);
    expect(localSurveyRefusal(parent,NaN,30000)).toContain('inside this survey');
  });
});
