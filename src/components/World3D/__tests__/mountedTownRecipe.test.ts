import { expect, it } from 'vitest';
import { rememberMountedTownObservation, selectMountedTownRecipe, type MountedTownRecipe } from '../mountedTownRecipe';
import type { TownLifeRegistry } from '@/systems/worldforge/roster/agentLife';
import type { ObservedTownSource } from '@/systems/worldforge/town/observedTownSource';

const initial = {9:{canonicalPopulation:true,villagers:{}}} as TownLifeRegistry;
const source = {burgId:9,normalizedSignature:'norm',adaptedSignature:'adapt',site:{burgId:9},
  physicalSource:{signature:'physical'},signature:'complete'} as ObservedTownSource;
const capture = (sources = [source]) => ({worldSeed:17,leaderId:'owned',batches:[],townSources:sources});
const sealed = (value=source):TownLifeRegistry => ({9:{...initial[9],observedTownSource:value}});
const project = JSON.stringify;
const mounted = ():MountedTownRecipe => ({key:project(initial),recipe:project(initial)});

it('preserves the mounted key only after the exact owned first seal appears in reducer state', () => {
  const active = mounted();
  const next = sealed();
  expect(selectMountedTownRecipe(project(next),next,active).key).toBe(project(next));
  rememberMountedTownObservation(active,capture());
  expect(selectMountedTownRecipe(project(initial),initial,active)).toEqual({key:project(initial)});
  expect(selectMountedTownRecipe(project(next),next,active)).toEqual({key:project(initial),reused:active});
});

it('rebuilds for mismatched normalized/adapted/site/physical proof, any other recipe field, or second town / seal', () => {
  const active = mounted();
  rememberMountedTownObservation(active,capture());
  const cases = [
    sealed({...source,normalizedSignature:'another'}),
    sealed({...source,adaptedSignature:'another'}),
    sealed({...source,site:{...source.site,envelope:{x:1,y:2,width:3,height:4}}}),
    sealed({...source,physicalSource:{...source.physicalSource,signature:'another'}}),
    {9:{...sealed()[9],staffOccupancyRevision:1}},
    {...sealed(),14:initial[9]},
  ] as TownLifeRegistry[];
  for(const next of cases) expect(selectMountedTownRecipe(project(next),next,active)).toEqual({key:project(next)});
  const multi=mounted();
  rememberMountedTownObservation(multi,capture([source,{...source,burgId:14}]));
  expect(selectMountedTownRecipe(project(sealed()),sealed(),multi).key).toBe(project(sealed()));
});

it('allows a genuine generation to take the full committed recipe without an extra recipe restart', () => {
  const active=mounted(), next=sealed(), full=project(next);
  rememberMountedTownObservation(active,capture());
  const selected=selectMountedTownRecipe(full,next,active);
  const onGenuineEffect:MountedTownRecipe={key:selected.key,recipe:full};
  expect(onGenuineEffect.recipe).toBe(full);
  expect(selectMountedTownRecipe(full,next,onGenuineEffect)).toEqual({key:active.key});
  expect(selectMountedTownRecipe(full,next,null)).toEqual({key:full});
  const changed:TownLifeRegistry={9:{...next[9],residentAgePolicyRevision:1}};
  expect(selectMountedTownRecipe(project(changed),changed,onGenuineEffect).key).toBe(project(changed));
});
