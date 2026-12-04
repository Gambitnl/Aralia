import { describe, it, expect } from 'vitest';
import { buildGoldenDrillPath } from './fixtures/drillPath';
import { readWorldCell, classifyCellType,worldCellAtPoint } from '../worldCell';

describe('readWorldCell', () => {
  it('uses the same lowest-id boundary tie for full and restricted lookups',()=>{
    const pack={cells:{p:[[0,0],[2,0],[5,5]]}} as Parameters<typeof worldCellAtPoint>[0];
    expect(worldCellAtPoint(pack,1,0)).toBe(0);
    expect(worldCellAtPoint(pack,1,0,[1,0])).toBe(0);
    expect(worldCellAtPoint(pack,5,5)).toBe(2);
    expect(worldCellAtPoint(pack,NaN,0)).toBe(-1);
  });
  it('reads canonical facts for the golden settlement cell', () => {
    const path = buildGoldenDrillPath();
    const facts = readWorldCell(path.pack, path.cellId);
    expect(facts.id).toBe(path.cellId);
    expect(facts.burgId).toBe(path.burgId);
    expect(facts.height).toBeGreaterThanOrEqual(0);
    expect(facts.biomeId).toBeGreaterThanOrEqual(0);
  }, 30_000); // first test pays the full drill-path fixture build

  it('classifies a burg-bearing cell as a settlement', () => {
    const path = buildGoldenDrillPath();
    const facts = readWorldCell(path.pack, path.cellId);
    expect(classifyCellType(facts)).toBe('settlement');
  });
});
