import {describe,expect,it} from 'vitest';
import {planRoutesFrom,type TravelGraph,type RoutePlan} from '../routePlanning';
import {rollTravelEncounter,rollSeaEncounter} from '../travelEncounter';
import {rootSeedPath} from '../../worldforge/seedPath';
import {burnWeightedDayField} from '../provisionReach';

// These are choice and conservation regressions, not favorable-roll fixtures.
// Evaluate probabilities through the real consequence owners; never choose a
// route by whether the seeded encounter happened to succeed on this run.
const options={milesPerUnit:1,speedMph:3,preference:'cautious' as const};
const seed=rootSeedPath(1794151977236);
function graphOf(edges:number[][],danger:Record<number,number>,minutes:(from:number,to:number)=>number=()=>1):TravelGraph {
  return {neighbors:c=>edges[c]??[],position:c=>[c,0],terrain:()=> 'open',passable:()=>true,
    danger:c=>danger[c]??0,edgeMinutes:minutes};
}
function chance(route:RoutePlan,graph:TravelGraph & {seaDanger?:(cell:number)=>number|null}) {
  const seas=route.cells.filter(c=>graph.seaDanger?.(c)!=null);
  return seas.length ? rollSeaEncounter(route,c=>graph.seaDanger?.(c)!=null,
    Math.max(...seas.map(c=>graph.seaDanger!(c)!)),seed).chance : rollTravelEncounter(route,seed).chance;
}
const prefixGraph=()=>graphOf([[1,2],[4],[3],[4],[5],[]],{1:0.8,2:0.1,3:0.1,4:0.1,5:0.9},()=>1440);

describe('cautious routes use the actual encounter model',()=>{
  it.each([-1,Infinity,NaN])('refuses malformed edge time %s without entering a loop',invalid=>{
    const graph=graphOf([[1,2],[0,3],[3],[]],{},(from,to)=>from===1||to===1?invalid:1);
    const route=planRoutesFrom(graph,0,options).to(3)!;
    expect(route.cells).toEqual([0,2,3]);
    expect(route.minutes).toBe(2);
  });
  it('rejects the played kind of longer detour with the same peak and more exposure',()=>{
    const graph=graphOf([[1,2],[4],[3],[4],[]],{0:0.2,1:0.35,4:0.35},(from,to)=>from===1||to===1?5:4);
    const fastest=planRoutesFrom(graph,0,{...options,preference:'fastest'}).to(4)!;
    const cautious=planRoutesFrom(graph,0,options).to(4)!;
    expect(fastest.cells).toEqual([0,1,4]);
    expect(cautious.cells).toEqual(fastest.cells);
    expect(chance(cautious,graph)).toBeLessThanOrEqual(chance(fastest,graph));
    expect(cautious.minutes).toBe(10);
  });

  it('retains a different prefix when an unavoidable dangerous destination changes the best complete path',()=>{
    const graph=prefixGraph(),field=planRoutesFrom(graph,0,options);
    expect(field.to(4)!.cells).toEqual([0,2,3,4]);
    expect(field.to(5)!.cells).toEqual([0,1,4,5]);
    expect(field.to(5)!.cumulativeMinutes).toEqual([0,1440,2880,4320]);
    expect(field.dist.get(5)).toBe(4320);
    // Supply reach follows the reviewed path, never a spliced predecessor tree.
    const burn=burnWeightedDayField({origin:0,...field,terrainOf:()=> 'open',resource:'food'});
    expect(burn.get(4)).toBe(3);
    expect(burn.get(5)).toBe(3);
  });

  it('breaks equal zero-risk routes by actual travel time rather than cell count',()=>{
    const graph=graphOf([[1,2],[5],[3],[4],[5],[]],{},(from,to)=>from===1||to===1?50:1);
    expect(planRoutesFrom(graph,0,options).to(5)!.cells).toEqual([0,2,3,4,5]);
  });

  it('retains the existing mixed-trip route policy and sea consequence owner',()=>{
    const graph=graphOf([[1,2],[4],[3],[4],[]],{0:0.9,1:0.9,2:0.1,3:0.1,4:0.9}) as TravelGraph & {seaDanger:(cell:number)=>number|null};
    graph.seaDanger=c=>c===2||c===3?0.1:null;
    graph.encounterMedium='mixed';
    const route=planRoutesFrom(graph,0,options).to(4)!;
    expect(route.cells).toEqual([0,2,3,4]);
    expect(chance(route,graph)).toBeLessThan(chance({cells:[0,1,4],points:[],miles:2,minutes:2,danger:0.9},graph));
    const fromSea=planRoutesFrom(graph,3,options).to(4)!;
    expect(chance(fromSea,graph)).toBe(0);
  });

  it('matches exhaustive simple land-path probabilities and real time across a branching graph',()=>{
    const graph=graphOf([[1,2],[2,3,5],[1,3,4],[4,5],[1,5],[]],{0:0.2,1:0.8,2:0.05,3:0.35,4:0.1,5:0.9},(a,b)=>1+(a*7+b*3)%9);
      const field=planRoutesFrom(graph,0,options);
      for(const goal of [1,2,3,4,5]) {
        const candidates:RoutePlan[]=[];
        const walk=(cells:number[],minutes:number)=>{
          const last=cells.at(-1)!;
          if(last===goal){candidates.push({cells,minutes,miles:0,points:[],danger:Math.max(...cells.map(c=>graph.danger!(c)))});return;}
          for(const next of graph.neighbors(last))if(!cells.includes(next))walk([...cells,next],minutes+graph.edgeMinutes!(last,next));
        };
        walk([0],0);
        candidates.sort((a,b)=>chance(a,graph)-chance(b,graph)||a.minutes-b.minutes);
        const actual=field.to(goal)!;
        expect(chance(actual,graph)).toBe(chance(candidates[0],graph));
        expect(actual.minutes).toBe(candidates[0].minutes);
        expect(actual.cumulativeMinutes?.at(-1)).toBe(actual.minutes);
      }
  });

  it('breaks equal capped encounter probabilities by real time',()=>{
    const edges:number[][]=Array.from({length:150},()=>[]);
    const danger:Record<number,number>={};
    for(let i=0;i<100;i++){edges[i].push(i+1);danger[i]=1;}
    edges[0].push(101);
    for(let i=101;i<149;i++){edges[i].push(i+1);danger[i]=1;}
    edges[149].push(100);danger[100]=danger[149]=1;
    const graph=graphOf(edges,danger,(a,b)=>a>=101||b>=101?3:1);
    const route=planRoutesFrom(graph,0,options).to(100)!;
    expect(chance(route,graph)).toBe(0.95);
    expect(route.minutes).toBe(100);
    expect(route.cells).toHaveLength(101);
  });
});
