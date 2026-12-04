
import { describe, it, expect, vi } from 'vitest';
import {
  validateMerchantTransaction,
  isTavernOrInnMerchant,
  offerTavernHire,
  handleMerchantAction,
  ensureBusinessStock,
} from '../handleMerchantInteraction';
import { GameState } from '../../../types';
import { companionReducer } from '../../../state/reducers/companionReducer';
import type { KnownFact, RichNPC } from '../../../types/world';
import {
  HAGGLE_COOLDOWN_MS,
  buildHaggleFactText,
  getPriceMultiplierFromHaggleFactText,
  isHaggleFactText,
} from '../../../utils/economy/haggleFact';
import { generateNPC } from '../../../services/npcGenerator';

describe('validateMerchantTransaction', () => {
  const mockGameState = {
    gold: 100,
    inventory: [
      { id: 'item_1', name: 'Sword' },
      { id: 'item_2', name: 'Shield' }
    ]
  } as unknown as GameState;

  it('admits the same combined funds as checkout and rejects currency merchandise', () => {
    const state = {...mockGameState, gold:0.77, inventory:[{id:'gold_piece',quantity:8}]} as GameState;
    expect(validateMerchantTransaction('buy',{item:{id:'torch'},cost:8.77},state).valid).toBe(true);
    expect(validateMerchantTransaction('buy',{item:{id:'torch'},cost:8.78},state).valid).toBe(false);
    expect(validateMerchantTransaction('sell',{itemId:'gold_piece',value:0.1},state).valid).toBe(false);
    expect(validateMerchantTransaction('buy',{item:{id:'gold_piece'},cost:0.1},state).valid).toBe(false);
  });

  describe('buy', () => {
    it('should return valid for sufficient gold', () => {
      const payload = { item: { id: 'new_item' }, cost: 50 };
      const result = validateMerchantTransaction('buy', payload, mockGameState);
      expect(result.valid).toBe(true);
    });

    it('should return invalid for insufficient gold', () => {
      const payload = { item: { id: 'expensive_item' }, cost: 150 };
      const result = validateMerchantTransaction('buy', payload, mockGameState);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('Insufficient gold');
    });

    it('should return invalid for missing item', () => {
      const payload = { cost: 50 };
      const result = validateMerchantTransaction('buy', payload, mockGameState);
      expect(result.valid).toBe(false);
      expect(result.error).toBe('No item specified for purchase.');
    });

    it('should return invalid for invalid cost', () => {
      const payload = { item: { id: 'item' }, cost: -10 };
      const result = validateMerchantTransaction('buy', payload, mockGameState);
      expect(result.valid).toBe(false);
      expect(result.error).toBe('Invalid purchase cost.');
    });
  });

  describe('sell', () => {
    it('should return valid if item exists in inventory', () => {
      const payload = { itemId: 'item_1', value: 25 };
      const result = validateMerchantTransaction('sell', payload, mockGameState);
      expect(result.valid).toBe(true);
    });

    it('should return invalid if item does not exist in inventory', () => {
      const payload = { itemId: 'non_existent', value: 25 };
      const result = validateMerchantTransaction('sell', payload, mockGameState);
      expect(result.valid).toBe(false);
      expect(result.error).toBe('Item not found in inventory.');
    });

    it('should return invalid for missing itemId', () => {
      const payload = { value: 25 };
      const result = validateMerchantTransaction('sell', payload, mockGameState);
      expect(result.valid).toBe(false);
      expect(result.error).toBe('No item specified for sale.');
    });

    it('should return invalid for invalid value', () => {
      const payload = { itemId: 'item_1', value: -5 };
      const result = validateMerchantTransaction('sell', payload, mockGameState);
      expect(result.valid).toBe(false);
      expect(result.error).toBe('Invalid sale value.');
    });
  });
});

describe('handleMerchantAction buy', () => {
  const baseState = () => ({
    gold: 100,
    inventory: [] as unknown[],
    gameTime: new Date('2026-07-04T09:00:00Z'),
    npcMemory: {},
    party: [],
    currentLocationId: 'loc-1',
  }) as unknown as GameState;

  it('refuses repurchase of information already retained on its receipt', async () => {
    const item={id:'rumor_paid',sourceId:'gossip_paid',type:'service',name:'Rumor'};
    const state={...baseState(),inventory:[item]};const dispatch=vi.fn(),addMessage=vi.fn();
    await handleMerchantAction({gameState:state,dispatch,addMessage,
      action:{type:'BUY_ITEM',payload:{transaction:{buy:{item,cost:6}}}}} as never);
    expect(dispatch).not.toHaveBeenCalled();
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('already own'),'system');
  });
  it('refuses resale of the paid account instead of erasing learned information', async () => {
    const item={id:'rumor_paid',sourceId:'gossip_paid',type:'service',name:'Rumor'};
    const state={...baseState(),inventory:[item]};const dispatch=vi.fn(),addMessage=vi.fn();
    await handleMerchantAction({gameState:state,dispatch,addMessage,
      action:{type:'SELL_ITEM',payload:{transaction:{sell:{itemId:item.id,value:0.01,inventoryIndex:0}}}}} as never);
    expect(dispatch).not.toHaveBeenCalled();
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('cannot be sold'),'system');
  });
  it('dispatches BUY_ITEM for a SINGLE unit even when the shelf item is a stack', async () => {
    const dispatch = vi.fn();
    const addMessage = vi.fn();
    const action = {
      type: 'BUY_ITEM',
      payload: { transaction: { buy: { item: { id: 'rations', name: 'Rations', quantity: 30 }, cost: 1 } } },
    } as never;

    await handleMerchantAction({ action, gameState: baseState(), dispatch, addMessage } as never);

    const buyCall = dispatch.mock.calls.find(c => c[0].type === 'BUY_ITEM');
    expect(buyCall, 'BUY_ITEM should be dispatched (the no-op bug is fixed)').toBeTruthy();
    expect(buyCall![0].payload.item.quantity).toBe(1); // not the whole stack of 30
    expect(buyCall![0].payload.cost).toBe(1);
  });

  it('does not dispatch BUY_ITEM when the player cannot afford it', async () => {
    const dispatch = vi.fn();
    const addMessage = vi.fn();
    const action = {
      type: 'BUY_ITEM',
      payload: { transaction: { buy: { item: { id: 'plate', name: 'Plate' }, cost: 5000 } } },
    } as never;

    await handleMerchantAction({ action, gameState: baseState(), dispatch, addMessage } as never);

    expect(dispatch.mock.calls.some(c => c[0].type === 'BUY_ITEM')).toBe(false);
    expect(addMessage).toHaveBeenCalled();
  });

  it('preserves an explicitly depleted business instead of refilling it', () => {
    const business = { id: 'shop', businessType: 'tavern', stock: [] } as never;
    const dispatch = vi.fn();
    expect(ensureBusinessStock(business, 42, dispatch)).toBe(business);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(['buy','sell'] as const)('reports a refused %s account without announcing successful settlement', async direction => {
    const state={...baseState(),worldBusinesses:{shop:{id:'shop',ownerId:'keeper',priceMultiplier:1,stock:[{itemId:'rations',quantity:1}],
      tradeAccounts:{'npc:keeper':{ownerId:'keeper',receivedCopper:NaN,paidCopper:0,unitsSold:0,unitsBought:0}}}},
      inventory:[{id:'rations',name:'Rations',type:'food_drink',quantity:1}]} as unknown as GameState;
    const dispatch=vi.fn(),addMessage=vi.fn();
    const transaction=direction==='buy'?{buy:{item:state.inventory[0],cost:.5}}:{sell:{itemId:'rations',value:.25,inventoryIndex:0}};
    await handleMerchantAction({gameState:state,dispatch,addMessage,action:{type:direction==='buy'?'BUY_ITEM':'SELL_ITEM',payload:{merchantId:'keeper',transaction}}} as never);
    expect(dispatch.mock.calls.some(([action])=>action.type==='BUY_ITEM'||action.type==='SELL_ITEM')).toBe(false);
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('cannot settle this trade account'),'system');
    expect(addMessage.mock.calls.some(([message])=>/You purchased|You sold/.test(message))).toBe(false);
  });
  it('rejects a stale shelf request without charging or delivering an item', async () => {
    const state = { ...baseState(), worldBusinesses: { shop: {
      id: 'shop', ownerId: 'keeper', priceMultiplier: 1, stock: [{ itemId: 'rations', quantity: 0 }],
    } } } as unknown as GameState;
    const dispatch = vi.fn(); const addMessage = vi.fn();
    await handleMerchantAction({ gameState: state, dispatch, addMessage, action: {
      type: 'BUY_ITEM', payload: { merchantId: 'keeper', transaction: { buy: {
        item: { id: 'rations', name: 'Rations', type: 'food_drink', quantity: 9 }, cost: 0.5,
      } } },
    } } as never);
    expect(dispatch).not.toHaveBeenCalled();
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('no longer in stock'), 'system');
  });

  it('retains a friendly faction price in the authoritative business charge', async () => {
    const state = { ...baseState(), currentRegionId: 'region',
      economy: { buyMultiplier: 1, sellMultiplier: 0.5, globalInflation: 0, regionalWealth: {}, activeEvents: [], marketFactors: { scarcity: [], surplus: [] } },
      factions: { guild: { id: 'guild', controlledRegionIds: ['region'] } },
      playerFactionStandings: { guild: { publicStanding: 100 } },
      worldBusinesses: { shop: { id: 'shop', ownerId: 'keeper', priceMultiplier: 1.2, stock: [{ itemId: 'longsword', quantity: 1 }] } },
    } as unknown as GameState;
    const dispatch = vi.fn();
    await handleMerchantAction({ gameState: state, dispatch, addMessage: vi.fn(), action: {
      type: 'BUY_ITEM', payload: { merchantId: 'keeper', transaction: { buy: {
        item: { id: 'longsword', type: 'weapon', quantity: 1 }, cost: 18,
      } } },
    } } as never);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'BUY_ITEM', payload: expect.objectContaining({ cost: 15.3 }) }));
  });

  it('uses the business quote and retains catalog value and identity on a purchased unit', async () => {
    const state = { ...baseState(), worldBusinesses: { shop: {
      id: 'shop', ownerId: 'keeper', priceMultiplier: 0.96, stock: [{ itemId: 'rations', quantity: 9 }],
    } } } as unknown as GameState;
    const dispatch = vi.fn();
    await handleMerchantAction({ gameState: state, dispatch, addMessage: vi.fn(), action: {
      type: 'BUY_ITEM', payload: { merchantId: 'keeper', transaction: { buy: {
        item: { id: 'rations', name: 'Wrong label', type: 'food_drink', quantity: 9, costInGp: 0.01 }, cost: 0.01,
      } } },
    } } as never);
    expect(dispatch).toHaveBeenCalledWith({ type: 'BUY_ITEM', payload: {
      item: expect.objectContaining({ id: 'rations', name: 'Rations (1 day)', quantity: 1, costInGp: 0.5 }), cost: 0.48,
    } });
  });
});

it.each([NaN, Infinity, -Infinity])('rejects non-finite currency %s', value => {
  const state = { gold: 100, inventory: [{ id: 'rations' }] } as unknown as GameState;
  expect(validateMerchantTransaction('buy', { item: { id: 'rations' }, cost: value }, state).valid).toBe(false);
  expect(validateMerchantTransaction('sell', { itemId: 'rations', value }, state).valid).toBe(false);
});

// ============================================================================
// Tavern / inn "Hire <name>" affordance (P9-trigger-tavern)
// ============================================================================
// The innkeeper-type merchant exposes a hire path: take the generated building
// NPC, run the disposition-gated consent gate, and on a yes convert + dispatch
// RECRUIT_COMPANION with source:'tavern'; on a no decline in the merchant voice.
// ============================================================================

/** Build a deterministic RichNPC at a chosen disposition via the real generator. */
function makeKeeper(disposition: number): RichNPC {
  return generateNPC({
    id: 'tavern-keeper-1',
    name: 'Brena Caskwright',
    role: 'merchant',
    classId: 'fighter',
    level: 2,
    backgroundId: 'guild artisan',
    initialDisposition: disposition,
  });
}

/** Minimal read-only GameState for the consent gate (companions + npcMemory + gold). */
function makeStateWithDisposition(npcId: string, disposition: number, gold = 1000): GameState {
  return {
    companions: {},
    gold,
    npcMemory: {
      [npcId]: { disposition },
    },
  } as unknown as GameState;
}

describe('isTavernOrInnMerchant', () => {
  it('matches tavern-flavoured merchant types case-insensitively', () => {
    expect(isTavernOrInnMerchant('shop_tavern')).toBe(true);
    expect(isTavernOrInnMerchant('Tavern')).toBe(true);
    expect(isTavernOrInnMerchant('tavern')).toBe(true);
  });

  it('matches inn-flavoured merchant types case-insensitively', () => {
    expect(isTavernOrInnMerchant('inn')).toBe(true);
    expect(isTavernOrInnMerchant('Inn')).toBe(true);
    expect(isTavernOrInnMerchant('The Prancing Inn')).toBe(true);
  });

  it('does not match unrelated merchant types', () => {
    expect(isTavernOrInnMerchant('shop_blacksmith')).toBe(false);
    expect(isTavernOrInnMerchant('General Store')).toBe(false);
    expect(isTavernOrInnMerchant('Temple')).toBe(false);
  });
});

describe('offerTavernHire', () => {
  it('carries real paid NPC conversion into the atomic membership owner', () => {
    const keeper=makeKeeper(80);
    let state={...makeStateWithDisposition(keeper.id,80,0.77),party:[],messages:[],
      gameTime:new Date('0351-01-01T08:00:00Z'),
      inventory:[{id:'gold_piece',name:'Gold Piece',type:'treasure',quantity:35,sourceId:'earned-cache',containerId:'pouch'}],
    } as unknown as GameState;
    const originalCoin=state.inventory[0];
    const dispatch=vi.fn(action=>{state={...state,...companionReducer(state,action)};});
    offerTavernHire(keeper,state,dispatch,vi.fn());
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(state.gold).toBe(0.77);
    expect(state.inventory).toEqual([{...originalCoin,quantity:5}]);
    expect(state.party[0].id).toBe(keeper.id);
    expect(state.companions[keeper.id].inParty).toBe(true);
    expect(state.messages.some(m=>m.text.includes('pay 30 gold')&&m.text.includes(keeper.name))).toBe(true);
  });
  it('recruits the keeper when consent passes (warm disposition)', () => {
    const keeper = makeKeeper(80);
    const state = makeStateWithDisposition(keeper.id, 80);
    const dispatch = vi.fn();
    const addMessage = vi.fn();

    offerTavernHire(keeper, state, dispatch, addMessage);

    const recruit = dispatch.mock.calls.find(c => c[0].type === 'RECRUIT_COMPANION')?.[0];
    expect(recruit).toBeTruthy();
    // Pipeline wiring: source is the tavern surface and the paired halves share id.
    expect(recruit.payload.source).toBe('tavern');
    expect(recruit.payload.character.id).toBe(keeper.id);
    expect(recruit.payload.companion.id).toBe(keeper.id);
    expect(recruit.payload.character.id).toBe(recruit.payload.companion.id);
    // The level-2 keeper's30GP payment travels with membership, not a second debit.
    expect(recruit.payload.hireCostGp).toBe(30);
    expect(dispatch.mock.calls.some(c => c[0].type === 'MODIFY_GOLD')).toBe(false);
  });

  it('announces the paid offer without claiming the reducer has already accepted it', () => {
    const keeper = makeKeeper(80);
    const state = makeStateWithDisposition(keeper.id, 80);
    const captured: string[] = [];

    offerTavernHire(keeper, state, vi.fn(), (m: string) => captured.push(m));

    expect(captured.some(m => m.includes(keeper.name) && m.includes('offer 30 gold'))).toBe(true);
  });

  it('declines a willing hire the player cannot afford, without recruiting', () => {
    const keeper = makeKeeper(80); // consent passes...
    const state = makeStateWithDisposition(keeper.id, 80, 5); // ...but only 5 gold (cost is 30)
    const dispatch = vi.fn();
    const captured: string[] = [];

    offerTavernHire(keeper, state, dispatch, (m: string) => captured.push(m));

    expect(dispatch).not.toHaveBeenCalled(); // no recruit, no gold change
    expect(captured.some(m => /gold/i.test(m))).toBe(true);
  });

  it('declines without recruiting when consent fails (cold disposition)', () => {
    const keeper = makeKeeper(10);
    const state = makeStateWithDisposition(keeper.id, 10);
    const dispatch = vi.fn();
    const captured: string[] = [];

    offerTavernHire(keeper, state, dispatch, (m: string) => captured.push(m));

    // No RECRUIT_COMPANION on a decline.
    expect(dispatch).not.toHaveBeenCalled();
    // In-fiction merchant-voice refusal is surfaced.
    expect(captured.some(m => m.includes("not for hire"))).toBe(true);
  });
});
/**
 * UI-3 haggle flow consistency (agora-a95f.3).
 *
 * These cover the end-to-end contract the merchant UI now relies on: a haggle
 * writes a parseable `recent_haggle` fact, the cooldown reads that same fact
 * back, and a later purchase is charged the multiplier the fact carries.
 */
describe('haggle flow', () => {
  const NOW = 1_000_000;

  const makeHaggleState = (knownFacts: KnownFact[] = [], gold = 100): GameState => ({
    gameTime: new Date(NOW),
    gold,
    inventory: [],
    currentLocationId: 'loc_town',
    party: [{
      id: 'pc1',
      name: 'Ferth',
      finalAbilityScores: { Strength: 10, Dexterity: 10, Constitution: 10, Intelligence: 10, Wisdom: 10, Charisma: 16 },
      proficiencyBonus: 2,
      skills: [{ id: 'Persuasion', name: 'Persuasion' }],
    }],
    npcMemory: { merchant_1: { disposition: 0, goals: [], knownFacts } },
    generatedNpcs: { merchant_1: { id: 'merchant_1', biography: { level: 1 } } },
    notoriety: { localHeat: {} },
    thievesGuild: { reputation: 0 },
    worldBusinesses: {},
  } as unknown as GameState);

  const haggle = async (state: GameState, dispatch: ReturnType<typeof vi.fn>, messages: string[]) =>
    handleMerchantAction({
      action: { type: 'HAGGLE_ITEM', label: 'Haggle', payload: { merchantId: 'merchant_1', strategy: 'persuade', interactorId: 'pc1' } },
      gameState: state,
      dispatch,
      addMessage: (m: string) => { messages.push(m); },
      addGeminiLog: vi.fn(),
      generalActionContext: '',
    } as unknown as Parameters<typeof handleMerchantAction>[0]);

  it('records a recent_haggle fact whose text the price reader can parse', async () => {
    const roll = vi.spyOn(Math, 'random').mockReturnValue(0.99); // natural 20 → success
    try {
      const dispatch = vi.fn();
      await haggle(makeHaggleState(), dispatch, []);

      const factCall = dispatch.mock.calls.find(c => c[0].type === 'ADD_NPC_KNOWN_FACT')?.[0];
      expect(factCall).toBeDefined();
      expect(factCall.payload.npcId).toBe('merchant_1');
      expect(isHaggleFactText(factCall.payload.fact.text)).toBe(true);
      expect(getPriceMultiplierFromHaggleFactText(factCall.payload.fact.text)).toBe(0.9);
      // Cooldown and price effect expire together.
      expect(factCall.payload.fact.lifespan).toBe(HAGGLE_COOLDOWN_MS);
      expect(factCall.payload.fact.timestamp).toBe(NOW);
    } finally {
      roll.mockRestore();
    }
  });

  it('dispatches ADD_NPC_KNOWN_FACT and UPDATE_NPC_DISPOSITION even when merchant has no prior npcMemory entry (GG-165)', async () => {
    const roll = vi.spyOn(Math, 'random').mockReturnValue(0.99); // Nat 20 -> success
    try {
      const stateWithoutMemory = makeHaggleState();
      delete (stateWithoutMemory.npcMemory as Record<string, unknown>).merchant_1;

      const dispatch = vi.fn();
      await haggle(stateWithoutMemory, dispatch, []);

      const factCall = dispatch.mock.calls.find(c => c[0].type === 'ADD_NPC_KNOWN_FACT')?.[0];
      expect(factCall).toBeDefined();
      expect(factCall.payload.npcId).toBe('merchant_1');
      expect(isHaggleFactText(factCall.payload.fact.text)).toBe(true);

      const dispCall = dispatch.mock.calls.find(c => c[0].type === 'UPDATE_NPC_DISPOSITION')?.[0];
      expect(dispCall).toBeDefined();
      expect(dispCall.payload.npcId).toBe('merchant_1');
    } finally {
      roll.mockRestore();
    }
  });

  it('blocks a second haggle while the fact is still active', async () => {
    const dispatch = vi.fn();
    const messages: string[] = [];
    const active: KnownFact = {
      id: 'recent_haggle',
      text: buildHaggleFactText(0.9, NOW - 1000),
      source: 'direct',
      isPublic: false,
      timestamp: NOW - 1000,
      strength: 1,
      lifespan: HAGGLE_COOLDOWN_MS,
    };

    await haggle(makeHaggleState([active]), dispatch, messages);

    expect(dispatch).not.toHaveBeenCalled();
    expect(messages.some(m => m.includes('already haggled'))).toBe(true);
  });

  it('allows a fresh haggle once the previous fact has expired', async () => {
    const roll = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    try {
      const dispatch = vi.fn();
      const expired: KnownFact = {
        id: 'recent_haggle',
        text: buildHaggleFactText(0.9, NOW - HAGGLE_COOLDOWN_MS - 1),
        source: 'direct',
        isPublic: false,
        timestamp: NOW - HAGGLE_COOLDOWN_MS - 1,
        strength: 1,
        lifespan: HAGGLE_COOLDOWN_MS,
      };

      await haggle(makeHaggleState([expired]), dispatch, []);

      const factCall = dispatch.mock.calls.find(c => c[0].type === 'ADD_NPC_KNOWN_FACT')?.[0];
      expect(factCall).toBeDefined();
      // The new text differs from the expired one, so the reducer's text-based
      // dedupe (GG-136) cannot silently swallow the second discount.
      expect(factCall.payload.fact.text).not.toBe(expired.text);
    } finally {
      roll.mockRestore();
    }
  });

  it('charges a buy at the multiplier stored on the active fact', async () => {
    const dispatch = vi.fn();
    const active: KnownFact = {
      id: 'recent_haggle',
      text: buildHaggleFactText(0.8, NOW - 1000),
      source: 'direct',
      isPublic: false,
      timestamp: NOW - 1000,
      strength: 1,
      lifespan: HAGGLE_COOLDOWN_MS,
    };
    const messages: string[] = [];

    await handleMerchantAction({
      action: {
        type: 'BUY_ITEM',
        label: 'Buy',
        payload: {
          merchantId: 'merchant_1',
          transaction: { buy: { item: { id: 'sword', name: 'Sword' }, cost: 10 } },
        },
      },
      gameState: makeHaggleState([active]),
      dispatch,
      addMessage: (m: string) => { messages.push(m); },
      addGeminiLog: vi.fn(),
      generalActionContext: '',
    } as unknown as Parameters<typeof handleMerchantAction>[0]);

    const buy = dispatch.mock.calls.find(c => c[0].type === 'BUY_ITEM')?.[0];
    expect(buy?.payload.cost).toBe(8); // 10 * 0.8
    expect(messages.some(m => m.includes('8 gold') && m.includes('discounted'))).toBe(true);
  });

  it('charges full price when no merchantId reaches the handler', async () => {
    const dispatch = vi.fn();

    await handleMerchantAction({
      action: {
        type: 'BUY_ITEM',
        label: 'Buy',
        payload: { transaction: { buy: { item: { id: 'sword', name: 'Sword' }, cost: 10 } } },
      },
      gameState: makeHaggleState(),
      dispatch,
      addMessage: vi.fn(),
      addGeminiLog: vi.fn(),
      generalActionContext: '',
    } as unknown as Parameters<typeof handleMerchantAction>[0]);

    expect(dispatch.mock.calls.find(c => c[0].type === 'BUY_ITEM')?.[0].payload.cost).toBe(10);
  });
});
