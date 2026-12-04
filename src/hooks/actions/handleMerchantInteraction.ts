
/**
 * @file src/hooks/actions/handleMerchantInteraction.ts
 * Handles interactions with dynamic merchants and shops.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 04:54:01
 * Dependents: hooks/actions/actionHandlers.ts
 * Imports: 27 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React from 'react';
import { getPartyFundsGp, payPartyFunds } from '../../systems/economy/partyFunds';
import { isCurrencyItemId } from '../../utils/character/coinPurseUtils';
import { businessAttendance } from '../../systems/economy/businessAttendance';
import {businessTradingStock,marketStockAcceptanceError} from '../../systems/economy/businessMarketVisit';
import { physicalMerchantContactError } from '../../systems/economy/physicalMerchantContact';
import { settleBusinessTrade } from '../../systems/economy/businessTradeAccounts';
import { GameState, Action, VillageActionContext, PlayerCharacter, Skill } from '../../types';
import { AppAction } from '../../state/actionTypes';
import * as GeminiService from '../../services/geminiService';
import { AddMessageFn, AddGeminiLogFn } from './actionHandlerTypes';
import { calculatePrice } from '../../utils/economy/economyUtils';
import { generateNPC, NPCGenerationConfig, TownProfile } from '../../services/npcGenerator';
import { resolveTownForLocation } from '../../systems/worldforge/townsim/chronicleForLocation';
import { generateNpcBusiness, businessTypeForMerchantType } from '../../systems/economy/NpcBusinessManager';
import { SeededRandom } from '@/utils/random';
import { getGameDay } from '../../utils/core';
import type { RichNPC } from '../../types/world';
import { evaluateRecruitOffer } from '../../systems/party/recruitConsent';
import { npcToPartyMember } from '../../systems/party/npcToPartyMember';
import { priceStockItem, backfillBusinessStock } from '../../data/economy/businessStock';
import { ALL_ITEMS } from '../../data/items';
import type { Item } from '../../types';
import type { WorldBusiness } from '../../types/business';
import type { EconomyState } from '../../types/economy';
import { CrimeType } from '../../types/crime';
import {
  HAGGLE_COOLDOWN_MS,
  activeHagglePriceMultiplier,
  buildHaggleFactText,
  findActiveHaggleFact,
  roundToCopper,
} from '../../utils/economy/haggleFact';
import { createEmptyMemory } from '../../utils/world/memoryUtils';
import { buildActionMemoryDispatches, hasDirectPlayerMeeting } from '../../systems/memory/actionMemoryMatrix';

/**
 * Typed stand-in used when a game state reaches the merchant flow without an
 * economy slice (older saves and lean test fixtures). Previously this was an
 * inline `{ activeEvents: [] }` widened with a cast, which hid the fact that the inventory
 * generator expects a complete EconomyState. The shape mirrors the economy
 * block in `initialState.ts` minus the seeded trade routes, so the fallback
 * stays neutral rather than inventing world data.
 */
const FALLBACK_ECONOMY_STATE: EconomyState = {
  marketEvents: [],
  tradeRoutes: [],
  globalInflation: 0,
  regionalWealth: {},
  marketFactors: { scarcity: [], surplus: [] },
  buyMultiplier: 1.0,
  sellMultiplier: 0.5,
  activeEvents: [],
};

/**
 * Resolve the WorldBusiness backing a merchant NPC, if any. The merchant NPC's
 * `businessId` links to a registered WorldBusiness which may carry persisted,
 * owned `stock`.
 */
function resolveMerchantBusiness(
  gameState: GameState,
  npcId: string | undefined,
): WorldBusiness | undefined {
  if (!npcId) return undefined;
  const businessId = gameState.generatedNpcs?.[npcId]?.businessId;
  if (businessId && gameState.worldBusinesses?.[businessId]) {
    return gameState.worldBusinesses[businessId];
  }
  // Fallback for saves where the NPC record predates the businessId link:
  // find the registered business this NPC owns.
  return Object.values(gameState.worldBusinesses ?? {}).find(b => b.ownerId === npcId);
}

/**
 * Ensure a resolved business has owned stock, lazily backfilling it for
 * businesses persisted in saves that predate the stock field. The backfill is
 * deterministic per (worldSeed, business.id) — see stockSeedForBusiness — so
 * every browse/save/reload of the same shop reproduces the same shelves. When a
 * backfill happens, the updated business is persisted via REGISTER_WORLD_BUSINESS
 * (a full-record upsert, reusing the existing action) and the patched copy is
 * returned for immediate use in this browse.
 */
export function ensureBusinessStock(
  business: WorldBusiness,
  worldSeed: number,
  dispatch: React.Dispatch<AppAction>,
): WorldBusiness {
  // An empty shelf is a real saved outcome, not a legacy record to refill.
  if (Array.isArray(business.stock)) return business;
  const stock = backfillBusinessStock(business.businessType, worldSeed, business.id);
  if (!stock) return business; // storefront-less type — nothing to backfill
  const patched: WorldBusiness = { ...business, stock };
  dispatch({ type: 'REGISTER_WORLD_BUSINESS', payload: { business: patched } });
  return patched;
}

/**
 * Build a merchant inventory from a business's persisted, owned stock.
 *
 * Each stock line becomes a catalog Item priced through the shared economy
 * engine (calculatePrice) × the business's own priceMultiplier — see
 * priceStockItem. The per-unit price is stamped onto `costInGp`/`cost` so the
 * downstream MerchantModal and calculatePrice display it consistently, and the
 * on-shelf quantity is carried on `quantity`. Lines whose item id is unknown or
 * whose quantity is zero are dropped.
 */
export function buildInventoryFromStock(
  business: WorldBusiness,
  economy: GameState['economy'] | undefined,
  regionId?: string,
): Item[] {
  if (!business.stock || business.stock.length === 0) return [];
  const out: Item[] = [];
  for (const line of business.stock) {
    if (line.quantity <= 0 || isCurrencyItemId(line.itemId)) continue;
    const base = ALL_ITEMS[line.itemId];
    if (!base) continue;
    const price = priceStockItem(base, business.priceMultiplier, economy, regionId, line.priceOverride);
    out.push({
      ...base,
      cost: `${price} GP`,
      costInGp: price,
      quantity: line.quantity,
    });
  }
  return out;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Tavern/inn merchant types are the surface where a patron can be hired into the
 * party. Merchant types arrive in several shapes — `shop_tavern`, which
 * `merchantTypeForBusiness` (components/ActionPane/useActionGeneration.ts) emits
 * for a worldforge `tavern` business — the display name `Tavern`, or a raw
 * worldforge building type (`tavern`, `inn`).
 * We match case-insensitively on the substring so all of those route to the hire
 * affordance without enumerating every producer's naming convention.
 */
export function isTavernOrInnMerchant(merchantType: string): boolean {
  const normalized = merchantType.toLowerCase();
  return normalized.includes('tavern') || normalized.includes('inn');
}

/**
 * Offer to hire the tavern/innkeeper-generated NPC into the party.
 *
 * Reuses the shared recruitment pipeline built for every join surface:
 *   1. {@link evaluateRecruitOffer} (P5) — disposition-gated consent verdict.
 *   2. On a yes, {@link npcToPartyMember} (P4) converts the world NPC into the
 *      paired `{ character, companion }` and we dispatch `RECRUIT_COMPANION`
 *      (P3) with `source: 'tavern'` so both stores are written under one id.
 *   3. On a no, we surface the in-fiction decline in the merchant's voice,
 *      matching the existing "I don't haggle" decline style.
 *
 * This is additive: it never blocks or alters the browse/barter flow that runs
 * after it.
 */
export function offerTavernHire(
  npc: RichNPC,
  gameState: GameState,
  dispatch: React.Dispatch<AppAction>,
  addMessage: AddMessageFn,
): void {
  // `hire: true` — this is the paid tavern-hire surface, so consent clears at
  // neutral disposition (DISPOSITION_HIRE_THRESHOLD) rather than the stricter
  // free-join bar.
  const verdict = evaluateRecruitOffer(npc, gameState, { hire: true });

  if (!verdict.willJoin) {
    // Decline in-fiction, matching the merchant-voice style used elsewhere in
    // this handler (e.g. the barter refusal). The consent reason is the
    // out-of-character explanation shown alongside it.
    addMessage(`"I'll pour your drink, friend, but I'm not for hire."`, 'system');
    addMessage(verdict.reason, 'system');
    return;
  }

  // Paid hire costs coin up front, scaled by the keeper's experience (they were
  // running a business, after all). Before this, "hire" recruited for free.
  const hireCost = 15 * Math.max(1, npc.biography?.level ?? 1);
  if (!payPartyFunds(gameState, hireCost)) {
    addMessage(`"I'd take up the sword again — for ${hireCost} gold. Come back when your purse is heavier."`, 'system');
    return;
  }

  const payload = npcToPartyMember(npc, 'tavern');
  // The membership owner pays once from current funds before recording a join.
  dispatch({ type: 'RECRUIT_COMPANION', payload: { ...payload, hireCostGp: hireCost } });
  addMessage(`You offer ${hireCost} gold for ${npc.name}'s company.`, 'system');
  addMessage(verdict.reason, 'system');
}

function getMerchantLevel(gameState: GameState, merchantId: string | undefined): number {
  if (!merchantId) return 1;
  const generatedNpc = gameState.generatedNpcs?.[merchantId];
  const level = generatedNpc?.biography?.level;
  return typeof level === 'number' && level > 0 ? level : 1;
}

function getLocalHeatPenalty(gameState: GameState): number {
  const heat = gameState.notoriety?.localHeat?.[gameState.currentLocationId] || 0;
  return Math.floor(heat / 20);
}

function getReputationBonus(gameState: GameState): number {
  const rep = gameState.thievesGuild?.reputation ?? 0;
  return Math.floor(rep / 50);
}

/**
 * Validates a merchant transaction (buy/sell) before dispatching to the reducer.
 * Ensures the player has enough gold for purchases and the item exists for sales.
 * 
 * @param type 'buy' or 'sell'
 * @param payload The transaction payload containing item and cost/value
 * @param gameState Current game state for gold and inventory checks
 * @returns { valid: boolean; error?: string }
 */
export function validateMerchantTransaction(
  type: 'buy' | 'sell',
  payload: { item?: any; cost?: number; itemId?: string; value?: number },
  gameState: GameState
): { valid: boolean; error?: string } {
  if (type === 'buy') {
    const { item, cost } = payload;
    if (!item) return { valid: false, error: "No item specified for purchase." };
    if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) return { valid: false, error: "Invalid purchase cost." };
    if (isCurrencyItemId(item.id)) return { valid: false, error: 'Currency is used at face value, not bought as merchandise.' };
    if (!payPartyFunds(gameState, cost)) {
      return { valid: false, error: `Insufficient gold. Need ${cost} GP, but you only have ${getPartyFundsGp(gameState)} GP.` };
    }
  } else if (type === 'sell') {
    const { itemId, value } = payload;
    if (!itemId) return { valid: false, error: "No item specified for sale." };
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return { valid: false, error: "Invalid sale value." };

    if (isCurrencyItemId(itemId)) return { valid: false, error: 'Currency is used at face value, not sold as merchandise.' };
    const hasItem = gameState.inventory.some(i => i.id === itemId);
    if (!hasItem) {
      return { valid: false, error: "Item not found in inventory." };
    }
  }
  return { valid: true };
}

/**
 * The town facts merchant generation reads, taken from the living-world sim
 * state for the town the player is standing in: `wealth` is the town's
 * prosperity meter, `raceWeights` the head count per race among its LIVING
 * villagers (the dead are retained for genealogy and must not vote on who keeps
 * the shop). Returns undefined outside a tracked town.
 */
export function merchantTownProfile(gameState: GameState): TownProfile | undefined {
  const town = resolveTownForLocation({
    ground: gameState,
    currentLocationId: gameState.currentLocationId,
    worldSeed: gameState.worldSeed,
    cellId: gameState.playerCell?.cellId,
    townSim: gameState.townSim ?? {},
    gameTime: gameState.gameTime,
  });
  if (!town) return undefined;

  const raceWeights: Record<string, number> = {};
  for (const villager of Object.values(town.villagers)) {
    if (villager.diedDay !== undefined) continue;
    raceWeights[villager.race] = (raceWeights[villager.race] ?? 0) + 1;
  }

  return { wealth: town.prosperity ?? 50, raceWeights, burgId: town.burgId };
}

interface HandleMerchantInteractionProps {
  action: Action;
  gameState: GameState;
  dispatch: React.Dispatch<AppAction>;
  addMessage: AddMessageFn;
  addGeminiLog: AddGeminiLogFn;
  generalActionContext: string;
}

export async function handleOpenDynamicMerchant({
  action,
  gameState,
  dispatch,
  addMessage,
  addGeminiLog,
  generalActionContext,
}: HandleMerchantInteractionProps): Promise<void> {
  const payload = action.payload as Extract<Action, {type: 'OPEN_DYNAMIC_MERCHANT'}>['payload'];
  const { merchantType, villageContext, buildingId, seedKey, hire } = payload || {};
  if (!merchantType) {
    addMessage("Invalid merchant data.", "system");
    return;
  }

  dispatch({ type: 'SET_LOADING', payload: { isLoading: true, message: `Entering ${merchantType}...` } });

  // The 3D contact supplies a transient reader, not a saved permission. Check
  // it before registry/meeting/stock side effects, and again after attendance's
  // async source read. Existing map and authored merchants omit this reader.
  const refuseLostContact = () => {
    let reason: string | null;
    try { reason = payload.physicalContactId
      ? physicalMerchantContactError(payload.physicalContactId, payload.buildingId)
      : payload.checkPhysicalAccess?.() ?? null; }
    catch { reason = 'The keeper’s physical location could not be verified.'; }
    if (!reason) return false;
    addMessage(reason, 'system');
    dispatch({type: 'ADD_NOTIFICATION', payload: {type: 'warning', message: reason}});
    dispatch({type: 'SET_LOADING', payload: {isLoading: false}});
    return true;
  };
  if (refuseLostContact()) return;

  // --- NPC Population Logic ---
  // If we have a stable buildingId, we check if an NPC lives here.
  // If not, we generate one and persist them.
  let merchantName = merchantType; // Default fallback
  const resolvedBuildingId = (typeof buildingId === 'string' && buildingId) ||
    (typeof (villageContext as VillageActionContext)?.buildingId === 'string' ? (villageContext as VillageActionContext).buildingId : undefined);

  const sourceBusiness = resolveMerchantBusiness(gameState, resolvedBuildingId);
  if((payload.stockLocationId||payload.marketVisitId)&&(!sourceBusiness||!payload.physicalContactId)){
    addMessage('Approach the keeper at the stall before browsing its goods.','system');
    dispatch({type:'SET_LOADING',payload:{isLoading:false}});return;
  }
  const availability = sourceBusiness ? await businessAttendance(gameState, sourceBusiness,payload) : undefined;
  if (refuseLostContact()) return;
  if (availability && !availability.open) {
    const reason = availability.reason ?? 'This business cannot serve you right now.';
    addMessage(reason, 'system');
    // The 3D town hides the ordinary system log. Keep the keeper's actual
    // refusal visible instead of closing the plan with no explanation.
    dispatch({ type: 'ADD_NOTIFICATION', payload: { type: 'warning', message: reason } });
    dispatch({ type: 'SET_LOADING', payload: { isLoading: false } });
    return;
  }

  if (resolvedBuildingId) {
    // Check registry
    let npc = gameState.generatedNpcs?.[resolvedBuildingId];

    if (!npc) {
      // Generate new Merchant NPC
      // The merchant is a person from THIS town, not a generic level-1 human:
      // race is drawn from the town roster's race mix and level from the town's
      // prosperity meter (see npcGenerator.townRaceId / levelForTownWealth).
      // `town` is undefined outside a tracked town, and the generator then keeps
      // its own defaults — a real "no town data here" case, not a swallowed one.
      const town = merchantTownProfile(gameState);
      const config: NPCGenerationConfig = {
        id: resolvedBuildingId, // Use building ID as NPC ID for simple 1-to-1 mapping
        role: 'merchant',
        occupation: merchantType.replace('shop_', '').replace('_', ' '), // e.g. shop_blacksmith -> blacksmith
        town,
        biomeId: villageContext?.biomeId,
        cultureId: villageContext?.culturalSignature,
        worldSeed: gameState.worldSeed,
      };

      npc = generateNPC(config);

      // Persist to state
      dispatch({ type: 'REGISTER_GENERATED_NPC', payload: { npc } });

      // Generate NPC's business and link it. The business TYPE now derives from
      // the building/merchant type (a blacksmith sells weapons & armor, not a
      // random grab-bag). The RNG (for stock rolls + shop name) is seeded from a
      // hash of the FULL building id — the old `+ id.length` seed gave every
      // building whose id had the same length an identical shop.
      const idHash = [...resolvedBuildingId].reduce((h, c) => ((h * 31 + c.charCodeAt(0)) >>> 0), 7);
      const bizRng = new SeededRandom((gameState.worldSeed || 42) + idHash);
      const bizType = businessTypeForMerchantType(merchantType);
      const locationId = gameState.currentLocationId || 'unknown';
      const gameDay = getGameDay(gameState.gameTime);
      const npcBusiness = generateNpcBusiness(npc, locationId, bizType, gameDay, bizRng);
      npc = { ...npc, businessId: npcBusiness.id };
      dispatch({ type: 'REGISTER_GENERATED_NPC', payload: { npc } }); // re-register with businessId
      dispatch({ type: 'REGISTER_WORLD_BUSINESS', payload: { business: npcBusiness } });

      addMessage(`A new face greets you: ${npc.name}, the ${npc.biography.age}-year-old ${npc.biography.classId}.`, 'system');
    } else if (gameState.metNpcIds?.includes(npc.id)) {
      addMessage(`You recognize ${npc.name}.`, 'system');
    } else {
      addMessage(`You meet ${npc.name}.`, 'system');
    }

    // Town registration establishes a person, not a meeting with the player.
    // A successful staffed visit uses the same first-contact memory owner as
    // direct dialogue. Repeat visits keep that fact and refresh only recency.
    if (!hasDirectPlayerMeeting(gameState.npcMemory?.[npc.id]?.knownFacts)) {
      buildActionMemoryDispatches({
        actionType: 'met', observerNpcId: npc.id,
        gameDay: getGameDay(gameState.gameTime), timestamp: gameState.gameTime.getTime(),
        detail: gameState.party?.[0]?.name?.trim() || 'the adventurer',
      }).forEach(memoryAction => dispatch(memoryAction));
    }
    if (!gameState.metNpcIds?.includes(npc.id)) dispatch({ type: 'ADD_MET_NPC', payload: { npcId: npc.id } });
    dispatch({ type: 'UPDATE_NPC_INTERACTION_TIMESTAMP', payload: { npcId: npc.id, timestamp: gameState.gameTime.getTime() } });

    // Use the generated name for the UI. When the merchant has a linked
    // WorldBusiness with a proper shop name (e.g. "The Gilded Blade"), lead with
    // that rather than the raw building type ("shop_blacksmith") — a linked shop
    // is a named place, not a debug token.
    const linkedForName = resolveMerchantBusiness(gameState, resolvedBuildingId);
    merchantName = linkedForName?.name
      ? `${linkedForName.name} — ${npc.name}`
      : `${npc.name} (${merchantType})`;

    // Tavern/inn hire affordance: the keeper of a drinking house can be invited
    // to join the party. An explicit `hire` intent (a "Hire <name>" affordance)
    // routes through the shared recruit pipeline (consent → convert → dispatch)
    // and short-circuits the browse flow — the player chose to recruit, not shop.
    if (npc && hire === true && isTavernOrInnMerchant(merchantType)) {
      offerTavernHire(npc, gameState, dispatch, addMessage);
      dispatch({ type: 'SET_LOADING', payload: { isLoading: false } });
      return;
    }
  }

  const contextForPrompt = villageContext as VillageActionContext | undefined;
  if (contextForPrompt) {
    addMessage(
      contextForPrompt.integrationTagline || 'The shop reflects the settlement around it.',
      'system'
    );
  }

  // 0. Prefer the merchant's persisted, owned stock when it exists. A registered
  //    WorldBusiness carries a deterministic, type-appropriate inventory priced
  //    through the shared economy engine — no LLM call, stable across visits, and
  //    decremented on purchase. Falls through to Gemini generation only when the
  //    merchant has no linked business stock (e.g. ad-hoc merchants).
  const resolvedBusiness = resolveMerchantBusiness(gameState, resolvedBuildingId);
  // Saves that predate the stock field carry businesses without stock; backfill
  // deterministically and persist so the shop behaves like a fresh registration.
  const linkedBusiness = resolvedBusiness
    ? ensureBusinessStock(resolvedBusiness, gameState.worldSeed || 42, dispatch)
    : undefined;
  if (linkedBusiness && Array.isArray(linkedBusiness.stock)) {
    const regionId = (gameState as { currentRegionId?: string }).currentRegionId;
    const stock=businessTradingStock(linkedBusiness,payload,gameState.worldSeed,gameState.gameTime.getTime());
    if(!stock){addMessage('These goods are not available at this counter.','system');dispatch({type:'SET_LOADING',payload:{isLoading:false}});return;}
    const stockInventory = buildInventoryFromStock({...linkedBusiness,stock}, gameState.economy, regionId);
    {
      dispatch({
        type: 'OPEN_MERCHANT',
        payload: {
          // The generated merchant NPC uses the building id as its id, and the
          // haggle/price handlers key npcMemory off that same id. Passing it to
          // the modal is what makes the UI's Haggle buttons and price display
          // address a real merchant instead of an anonymous shop.
          merchantId: resolvedBuildingId,
          stockLocationId:payload.stockLocationId,
          marketVisitId:payload.marketVisitId,
          ...(payload.physicalContactId ? {physicalContactId: payload.physicalContactId} : {}),
          merchantName,
          inventory: stockInventory,
          // The owned business still passes ordinary attendance and stock checks.
          // This selects a tab only; information keeps its posted purchase price.
          ...(linkedBusiness.businessType === 'tavern' && payload.initialTab === 'gossip'
            ? {initialTab: 'gossip' as const} : {}),
          economy: gameState.economy,
        },
      });
      addMessage(`You browse the wares at ${linkedBusiness.name}.`, 'system');
      dispatch({ type: 'SET_LOADING', payload: { isLoading: false } });
      return;
    }
  }

  // 1. Generate inventory using Gemini (no owned stock on this merchant)

  // TownCanvas interactions often provide `buildingId` but not a full VillageActionContext.
  // We still want deterministic fallback inventories per-building (when AI is off / fails),
  // so we pass a stable seed hint through to the generator.
  const resolvedSeedKey = (typeof seedKey === 'string' && seedKey) || resolvedBuildingId;

  const inventoryResult = await GeminiService.generateMerchantInventory(
    merchantType,
    contextForPrompt?.integrationTagline || generalActionContext,
    gameState.economy || FALLBACK_ECONOMY_STATE,
    gameState.devModelOverride ?? null,
    resolvedSeedKey
  );

  if (refuseLostContact()) return;

  addGeminiLog('generateMerchantInventory', inventoryResult.data?.promptSent || inventoryResult.metadata?.promptSent || "", inventoryResult.data?.rawResponse || inventoryResult.metadata?.rawResponse || inventoryResult.error || "");

  if (inventoryResult.data?.rateLimitHit || inventoryResult.metadata?.rateLimitHit) {
    dispatch({ type: 'SET_RATE_LIMIT_ERROR_FLAG' });
  }

  if (inventoryResult.data) {
    const { inventory, economy: _economy } = inventoryResult.data;

    // Use global economy logic instead of generating local events
    // We pass the global economy state if available, or the one returned by Gemini
    // But actually, we should prioritize the global state since that's where the persistent events live.
    // However, if Gemini returned specific economy tweaks for this specific merchant, maybe we should merge them?
    // For now, let's trust the global state managed by WorldEventManager.

    // Employ economyUtils: Check if the global economy has active modifiers
    const activeEvents = gameState.economy?.activeEvents || [];
    if (activeEvents.length > 0) {
      addMessage(`Market Alert: ${activeEvents.length} active events are influencing prices.`, "system");

      // Example check: Price of a generic item to see multiplier
      if (inventory.length > 0) {
        const samplePrice = calculatePrice(inventory[0], gameState.economy, 'buy');
        if (samplePrice.isModified) {
          addMessage(`(Prices are currently ${samplePrice.multiplier > 1 ? 'high' : 'low'})`, "system");
        }
      }
    }

    dispatch({
      type: 'OPEN_MERCHANT',
      payload: {
        merchantId: resolvedBuildingId, // see the stock path above
        ...(payload.physicalContactId ? {physicalContactId: payload.physicalContactId} : {}),
        merchantName: merchantName,
        inventory: inventory,
        economy: gameState.economy // Prioritize global world state
      }
    });
    addMessage(`You browse the wares at the ${merchantType}.`, "system");
  } else {
    addMessage("The shop seems closed or empty right now.", "system");
    console.error("Failed to generate inventory:", inventoryResult.error);
  }

  dispatch({ type: 'SET_LOADING', payload: { isLoading: false } });
}

/**
 * Helper to calculate a character's skill modifier.
 */
function calculateSkillModifier(character: PlayerCharacter, skillId: string): number {
  const abilities = character.finalAbilityScores;
  const abilityName = skillId === 'Intimidation' ? 'Charisma' :
    skillId === 'Persuasion' ? 'Charisma' :
      skillId === 'Insight' ? 'Wisdom' :
        skillId === 'Investigation' ? 'Intelligence' : 'Charisma';

  const score = abilities[abilityName as keyof typeof abilities] || 10;
  const modifier = Math.floor((score - 10) / 2);
  const proficiency = character.proficiencyBonus || 2;

  // Basic check: is the skill in the character's skill list?
  const isProficient = character.skills.some((s: Skill) => s.name === skillId || s.id === skillId);

  return modifier + (isProficient ? proficiency : 0);
}

export async function handleMerchantAction({
  action,
  gameState,
  dispatch,
  addMessage,
}: HandleMerchantInteractionProps): Promise<void> {
  const payload = action.payload as import('../../types').MerchantActionPayload;
  const { strategy, transaction, merchantId, priceMultiplier } = payload;
  // A physical window keeps a reference, never permission to keep serving an
  // absent keeper. Re-read before and after the awaited attendance source.
  // Legacy map/authored windows have no physical reference and keep their path.
  const refuseLostContact = () => {
    const contactId = gameState.merchantModal?.physicalContactId;
    if (!contactId) return false;
    const reason = !gameState.merchantModal.isOpen || gameState.merchantModal.merchantId !== merchantId
      ? 'This trade does not match the reached keeper. Approach the keeper again.'
      : physicalMerchantContactError(contactId, merchantId);
    if (!reason) return false;
    addMessage(reason, 'system');
    dispatch({type: 'ADD_NOTIFICATION', payload: {type: 'warning', message: reason}});
    return true;
  };
  if (refuseLostContact()) return;
  // An already-open window cannot keep an absent keeper serving after a shift.
  const sourceBusiness = resolveMerchantBusiness(gameState, merchantId);
  const availability = sourceBusiness ? await businessAttendance(gameState, sourceBusiness,gameState.merchantModal) : undefined;
  if (refuseLostContact()) return;
  if (availability && !availability.open) {
    const reason = availability.reason ?? 'This business cannot serve you right now.';
    addMessage(reason, 'system');
    // The 3D town hides the ordinary system log. Keep the keeper's actual
    // refusal visible instead of closing the plan with no explanation.
    dispatch({ type: 'ADD_NOTIFICATION', payload: { type: 'warning', message: reason } });
    return;
  }

  if (action.type === 'HAGGLE_ITEM') {
    const nowMs = gameState.gameTime.getTime();
    const merchantId = payload.merchantId;
    // GG-165: fall back to a blank memory object if this merchant has no saved record yet
    const merchantMemory = merchantId ? (gameState.npcMemory?.[merchantId] ?? createEmptyMemory()) : undefined;

    if (merchantId && merchantMemory) {
      const recentHaggle = findActiveHaggleFact(merchantMemory, nowMs);
      if (recentHaggle) {
        addMessage("You've already haggled with this merchant recently. Give it some time.", 'system');
        return;
      }
    }

    const interactor = gameState.party.find(p => p.id === payload.interactorId) || gameState.party[0];
    const skillName = strategy === 'intimidate' ? 'Intimidation' :
      strategy === 'insight' ? 'Insight' :
        strategy === 'appraise' ? 'Investigation' : 'Persuasion';

    const modifier = calculateSkillModifier(interactor, skillName);
    const roll = Math.floor(Math.random() * 20) + 1;
    const total = roll + modifier;

    const merchantLevel = getMerchantLevel(gameState, merchantId);
    const localHeatPenalty = getLocalHeatPenalty(gameState);
    const reputationBonus = getReputationBonus(gameState);
    const dc = 10 + (merchantLevel * 2) + localHeatPenalty - reputationBonus;

    const success = total >= dc;
    const margin = total - dc;

    if (strategy === 'intimidate') {
      dispatch({
        type: 'INCREMENT_LOCAL_HEAT',
        payload: { locationId: gameState.currentLocationId, amount: 5 },
      });
      // Also commit crime for intimidation
      dispatch({
        type: 'COMMIT_CRIME',
        payload: {
          // CrimeType.Intimidation was added alongside this change; the string
          // literal previously had to be cast because the enum had no member
          // for merchant coercion. Behavior is preserved: the recorded crime
          // value changes from 'intimidation' to 'Intimidation'.
          type: CrimeType.Intimidation,
          locationId: gameState.currentLocationId,
          severity: 20,
          witnessed: true,
        },
      });
    }

    const dispositionNudge = success
      ? Math.min(10, Math.max(2, margin))
      : Math.max(-10, Math.min(-2, margin));

    if (merchantId && dispositionNudge !== 0) {
      dispatch({ type: 'UPDATE_NPC_DISPOSITION', payload: { npcId: merchantId, amount: dispositionNudge } });
    }

    const calculatedPriceMultiplier = success
      ? (strategy === 'intimidate' ? 0.8 : 0.9)
      : (strategy === 'intimidate' ? 1.1 : 1.0);

    if (merchantId) {
      dispatch({
        type: 'ADD_NPC_KNOWN_FACT',
        payload: {
          npcId: merchantId,
          fact: {
            id: 'recent_haggle', // Keep it stable for easy lookup or use UUID if multiple allowed
            // Text format is owned by utils/economy/haggleFact so the merchant UI
            // can read back the same multiplier it will actually be charged.
            text: buildHaggleFactText(calculatedPriceMultiplier, nowMs),
            source: 'direct',
            isPublic: false,
            timestamp: nowMs,
            strength: 1,
            // Cooldown and price effect share one lifespan — see HAGGLE_COOLDOWN_MS.
            lifespan: HAGGLE_COOLDOWN_MS, // 24 game hours
          },
        },
      });
    }

    if (success) {
      let benefit = '';
      if (strategy === 'intimidate') {
        benefit = 'You cow the merchant into a significant 20% discount!';
      } else if (strategy === 'insight') {
        benefit = 'You spot a flaw in the merchant\'s pitch and secure a 10% discount.';
      } else {
        benefit = 'Your smooth talking earns you a 10% discount.';
      }
      addMessage(
        `${interactor.name} rolled ${total} (DC ${dc}). Success! ${benefit}`,
        'system'
      );
    } else {
      let penalty = '';
      if (strategy === 'intimidate') {
        penalty = 'The merchant is offended by your threats and raises prices by 10%!';
      } else {
        penalty = 'The merchant remains unmoved by your efforts.';
      }
      addMessage(
        `${interactor.name} rolled ${total} (DC ${dc}). Failure. ${penalty}`,
        'system'
      );
    }

    return;
  }

  if (transaction?.buy) {
    const { item, cost } = transaction.buy;
    const merchantId = payload.merchantId;
    const merchantBusiness = resolveMerchantBusiness(gameState, merchantId);
    // Rumors use the same payment path but are delivered by their service owner.
    // Physical goods must still exist on this business's actual shelves.
    const isService = item.type === 'service';
    if (isService && item.id.startsWith('rumor_') && item.sourceId
      && gameState.inventory.some(owned => owned.type === 'service' && owned.sourceId === item.sourceId)) {
      addMessage('You already own this information. Read the note you purchased.', 'system');
      return;
    }
    const stockLine = merchantBusiness&&businessTradingStock(merchantBusiness,gameState.merchantModal,gameState.worldSeed,gameState.gameTime.getTime())?.find(line => line.itemId === item.id);
    if (merchantBusiness && !isService && (!stockLine || stockLine.quantity < 1 || !ALL_ITEMS[item.id])) {
      addMessage('That item is no longer in stock. Please browse the shop again.', 'system');
      return;
    }
    const regionId = (gameState as { currentRegionId?: string }).currentRegionId;
    const unitCost = merchantBusiness && stockLine && !isService
      ? priceStockItem(ALL_ITEMS[item.id], merchantBusiness.priceMultiplier, gameState.economy, regionId, stockLine.priceOverride, { factions: gameState.factions, standings: gameState.playerFactionStandings })
      : cost;
    const nowMs = gameState.gameTime.getTime();
    const merchantMemory = merchantId ? (gameState.npcMemory?.[merchantId] ?? createEmptyMemory()) : undefined;
    // Same helper the merchant UI uses to render the price, so the number on
    // the button and the number charged here cannot drift apart.
    const haggleMultiplier = activeHagglePriceMultiplier(merchantMemory, nowMs);

    const activePriceMultiplier = isService && typeof payload.priceMultiplier === 'number'
      ? payload.priceMultiplier
      : haggleMultiplier;
    const finalCost = roundToCopper(unitCost * activePriceMultiplier);
    // Refusal must reach the player before a success message is announced.
    // The reducer repeats this proposal against its latest state and commits
    // the account with goods/coin; this preflight grants no trade permission.
    if (!isService && merchantBusiness && !settleBusinessTrade(merchantBusiness,
      gameState.generatedNpcs?.[merchantBusiness.ownerId], merchantId, item.id, finalCost, 'sale', gameState.gameTime)) {
      const reason = 'The shop cannot settle this trade account. No goods or coin have changed hands.';
      addMessage(reason, 'system');
      dispatch({type:'ADD_NOTIFICATION',payload:{type:'warning',message:reason}});
      return;
    }
    const validation = validateMerchantTransaction('buy', { item, cost: finalCost }, gameState);
    if (validation.valid) {
      // Buy ONE unit for the single-unit price. Stocked items carry a stack
      // quantity (e.g. 30 rations); inserting the whole stack for one unit's
      // cost was a duplication/infinite-money exploit once buying worked.
      // Shelf prices belong to the shop. Keep the catalog identity, value and
      // equipment rules on the acquired unit so another shop can value it fairly.
      const acquiredItem = merchantBusiness && !isService ? ALL_ITEMS[item.id] : item;
      dispatch({ type: 'BUY_ITEM', payload: { item: { ...acquiredItem, quantity: 1 }, cost: finalCost } });
      // BUY_ITEM settles owned stock and the wallet in one reducer step.
      // A separate debit could consume stock after a stale purchase was refused.
      addMessage(
        `You purchased ${item.name} for ${finalCost} gold${activePriceMultiplier < 1 ? ' (discounted)' : activePriceMultiplier > 1 ? ' (increased)' : ''}.`,
        'system'
      );
    } else {
      addMessage(validation.error || 'Purchase failed.', 'system');
    }
  }

  if (transaction?.sell) {
    const { itemId, value, inventoryIndex, inventoryItem } = transaction.sell;
    const selected = inventoryIndex === undefined ? gameState.inventory.find(item => item.id === itemId) : gameState.inventory[inventoryIndex];
    if (!selected || selected.id !== itemId || (inventoryItem && inventoryItem !== selected)) {
      addMessage('That inventory entry has changed. Please select the item again.', 'system');
      return;
    }
    if (selected.type === 'service' && selected.id.startsWith('rumor_')) {
      addMessage('Purchased information is yours to keep; its note cannot be sold back.', 'system');
      return;
    }
    const business = resolveMerchantBusiness(gameState, merchantId);
    const loadError=business&&marketStockAcceptanceError(business,gameState.merchantModal,itemId,gameState.worldSeed,gameState.gameTime.getTime());
    if(loadError){addMessage(loadError,'system');dispatch({type:'ADD_NOTIFICATION',payload:{type:'warning',message:loadError}});return;}
    const retainedGoods = business && (business.stock?.some(line => line.itemId === itemId) || (ALL_ITEMS[itemId] && selected.type !== 'service'));
    if (business && retainedGoods && !settleBusinessTrade(business, gameState.generatedNpcs?.[business.ownerId],
      merchantId, itemId, value, 'purchase', gameState.gameTime)) {
      const reason = 'The shop cannot settle this trade account. No goods or coin have changed hands.';
      addMessage(reason, 'system');
      dispatch({type:'ADD_NOTIFICATION',payload:{type:'warning',message:reason}});
      return;
    }
    const validation = validateMerchantTransaction('sell', { itemId, value }, gameState);
    if (validation.valid) {
      dispatch({ type: 'SELL_ITEM', payload: { itemId, value, inventoryIndex, inventoryItem } });
      addMessage(`You sold one ${selected.name} for ${value} gold.`, 'system');
    } else {
      addMessage(validation.error || 'Sale failed.', 'system');
    }
  }

  if (transaction?.barter) {
    addMessage('The merchant considers your items...', 'system');
    addMessage('"My prices are fixed, friend — I don\'t haggle."', 'system');
  }
}
