import {describe, expect, it, vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {buildingPlanSignature, captureObservedBuildingSource} from '../buildingSource';
import {generateBuilding} from '../generateBuilding';
import {generateHousehold} from '../../town/household';
import {rootSeedPath} from '../../seedPath';
import {proposeResidentAppearanceReconciliation, previewResidentAppearanceReconciliation,
  type ResidentAppearanceContext} from '../residentAppearanceReconciliation';

vi.stubGlobal('crypto', webcrypto);

function fixture() {
  const seed=rootSeedPath(17), plan=structuredClone(generateBuilding({buildingId:31,type:'shop',seedPath:seed}));
  const household=generateHousehold(seed,'b50',3,'townhouse');
  const head={...household.members[0],name:'Aldric Thornwick',race:'Aasimar',role:'head' as const};
  const child={...head,name:'Wren Thornwick',role:'child' as const,ageBand:'child' as const,age:8,occupation:'',memberId:'b50:child:2'};
  household.members=[head,child];household.ancestry='Aasimar';
  const source=captureObservedBuildingSource({worldSeed:17,burgId:511,plotId:31,cellId:1378,
    observedAt:'0351-01-01T13:45:37.000Z',position:{tileX:1378,tileY:0,xM:427,zM:480,yM:3.2},
    site:{xM:426,zM:482,surfaceY:3.2,rotationY:0,doorZSign:-1},historySignature:'null',
    plan,household,workplaceOnly:true,manifests:[]},buildingPlanSignature(plan));
  const context={worldSeed:17,burgId:511,source};
  const current:ResidentAppearanceContext={worldSeed:17,burgId:511,day:1,life:{canonicalPopulation:true,villagers:{
    113:{occupantId:113,householdMemberId:'b50:head',name:head.name,race:'Goliath',homePlotId:50,bornDay:-12409},
    115:{occupantId:115,householdMemberId:'b50:child:2',name:child.name,race:'Goliath',homePlotId:50,bornDay:-3000},
  }}};
  return {context,current};
}

describe('explicit retained resident appearance proposal',()=>{
  it('previews only nominated appearance facts and leaves both complete records unchanged',async()=>{
    const {context,current}=fixture(),before=JSON.stringify({context,current});
    const proposal=await proposeResidentAppearanceReconciliation(context,current,['b50:head'],'canonical-town-resident');
    expect(proposal.changes).toEqual([{memberId:'b50:head',occupantId:113,name:'Aldric Thornwick',homePlotId:50,
      bornDay:-12409,beforeRace:'Aasimar',afterRace:'Goliath'}]);
    const preview=await previewResidentAppearanceReconciliation(context,current,JSON.parse(JSON.stringify(proposal)));
    const expected=structuredClone(context.source.household!);expected.members[0].race='Goliath';expected.ancestry='Goliath';
    expect(preview).toEqual(expected);
    expect(preview.members[1].race).toBe('Aasimar'); // no inferred family-wide replacement
    preview.members[0].name='Edited preview';
    expect(JSON.stringify({context,current})).toBe(before);
    expect(Object.keys(context.source)).not.toContain('residentAppearanceReconciliation');
  });

  it('retains sparse child identities rather than granting another source slot',async()=>{
    const {context,current}=fixture();
    const proposal=await proposeResidentAppearanceReconciliation(context,current,['b50:child:2'],'canonical-town-resident');
    expect(proposal.changes[0]).toMatchObject({memberId:'b50:child:2',occupantId:115});
    const preview=await previewResidentAppearanceReconciliation(context,current,proposal);
    expect(preview.members[1]).toMatchObject({memberId:'b50:child:2',name:'Wren Thornwick',race:'Goliath'});
    expect(preview.members[0].race).toBe('Aasimar');
  });

  it('refuses wrong full world, burg, incomplete population, absent or repeated nominations',async()=>{
    const {context,current}=fixture();
    for(const changed of [{...current,worldSeed:17+2**32},{...current,burgId:512},
      {...current,life:{...current.life,canonicalPopulation:undefined}},{...current,day:NaN}]){
      await expect(proposeResidentAppearanceReconciliation(context,changed,['b50:head'],'canonical-town-resident')).rejects.toThrow('exact source');
    }
    for(const keys of [[],['b50:head','b50:head'],['b50:child:0']])
      await expect(proposeResidentAppearanceReconciliation(context,current,keys,'canonical-town-resident')).rejects.toThrow('exact source');
  });

  it('refuses ambiguous, renamed, moved, unborn, deceased, unkeyed and unchanged people',async()=>{
    for(const patch of [{name:'Another resident'},{homePlotId:51},{bornDay:2},{diedDay:1},
      {householdMemberId:undefined},{race:'Aasimar'},{race:undefined}]){
      const {context,current}=fixture();Object.assign(current.life.villagers[113],patch);
      await expect(proposeResidentAppearanceReconciliation(context,current,['b50:head'],'canonical-town-resident')).rejects.toThrow('exact source');
    }
    const {context,current}=fixture();
    current.life.villagers={...current.life.villagers,999:{...current.life.villagers[113],occupantId:999}};
    await expect(proposeResidentAppearanceReconciliation(context,current,['b50:head'],'canonical-town-resident')).rejects.toThrow('exact source');
  });

  it('binds the entire observed source, including goods and accepted observation feet',async()=>{
    for(const change of [(source:ReturnType<typeof fixture>['context']['source'])=>{source.position.xM+=1;},
      (source:ReturnType<typeof fixture>['context']['source'])=>{source.household!.summary+=' changed';},
      (source:ReturnType<typeof fixture>['context']['source'])=>{
        const floor=source.plan.floors.find(floor=>floor.furnishings.length)!;
        source.manifests.push({level:floor.level,furnishingIndex:0,kind:floor.furnishings[0].kind,
          ownerHomeId:source.plan.household?.homeId??'b50',entries:[{itemId:'silver_piece',qty:3}]});
      }]){
      const {context,current}=fixture();
      const proposal=await proposeResidentAppearanceReconciliation(context,current,['b50:head'],'canonical-town-resident');
      change(context.source);
      await expect(previewResidentAppearanceReconciliation(context,current,proposal)).rejects.toThrow('exact source');
    }
  });

  it('refuses stale or forged identity facts without editing the live person',async()=>{
    for(const field of ['occupantId','name','homePlotId','bornDay','beforeRace','afterRace'] as const){
      const {context,current}=fixture();
      const proposal=await proposeResidentAppearanceReconciliation(context,current,['b50:head'],'canonical-town-resident');
      (proposal.changes[0] as unknown as Record<string,unknown>)[field]='forged';
      await expect(previewResidentAppearanceReconciliation(context,current,proposal)).rejects.toThrow('exact source');
      expect(current.life.villagers[113].race).toBe('Goliath');
    }
    const {context,current}=fixture();
    const proposal=await proposeResidentAppearanceReconciliation(context,current,['b50:head'],'canonical-town-resident');
    current.life={...current.life,villagers:{...current.life.villagers,113:{...current.life.villagers[113],race:'Elf'}}};
    await expect(previewResidentAppearanceReconciliation(context,current,proposal)).rejects.toThrow('exact source');
  });
});
