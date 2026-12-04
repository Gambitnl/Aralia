/**
 * @file MerchantModal.tsx
 * A modal interface for trading items with a merchant.
 * Supports buying items with gold and selling items for half value (or dynamic value).
 * Now includes Tavern Gossip support!
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 07/11/2026, 09:41:58
 * Dependents: components/DesignPreview/steps/PreviewTrade.tsx, components/Trade/index.ts, components/layout/GameModals.tsx
 * Imports: 22 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useMemo, useState } from 'react';
import { getPartyFundsGp } from '../../systems/economy/partyFunds';
import { currentBusinessTradeAccount } from '../../systems/economy/businessTradeAccounts';
import { marketStockAcceptanceError } from '../../systems/economy/businessMarketVisit';
import { isCurrencyItemId } from '../../utils/character/coinPurseUtils';
import { Item, Action, EconomyState, MarketEvent } from '../../types';
import Tooltip from '../Tooltip';
import { useGameState } from '../../state/GameContext';
import { calculatePrice } from '../../utils/economy/economyUtils';
import { formatGpAsCoins } from '../../utils/character';
import CoinPurseDisplay from '../ui/CoinPurseDisplay';
import { WindowFrame } from '../ui/WindowFrame';
import { RumorMill } from '../Town/Intrigue/RumorMill';
import { WINDOW_KEYS } from '../../styles/uiIds';
import { resolveItemVisual } from '../../utils/visuals/visualUtils';
import { assetUrl } from '../../config/env';
import { ALL_ITEMS } from '../../data/items';
import { priceStockItem } from '../../data/economy/businessStock';
import { BUSINESS_TEMPLATES } from '../../data/economy/businessTemplates';
import { useBusinessAttendance } from '../../hooks/useBusinessAttendance';
import { activeHagglePriceMultiplier, findActiveHaggleFact, roundToCopper } from '../../utils/economy/haggleFact';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';
import { BTN_FOCUS_VISIBLE } from '../../styles/buttonStyles';

/**
 * Renders an item's glyph: an <img> when the item has a real icon asset
 * (persisted business stock stores paths like "/assets/icons/items/dagger.svg"),
 * otherwise the emoji/text glyph older items used. Never renders a raw path string.
 */
const ItemGlyph: React.FC<{ item: Item }> = ({ item }) => {
    const visual = resolveItemVisual(item);
    const [broken, setBroken] = React.useState(false);
    if (visual.src && !broken) {
        return (
            <img
                src={assetUrl(visual.src)}
                alt=""
                className="w-8 h-8 object-contain flex-shrink-0"
                loading="lazy"
                aria-hidden="true"
                onError={() => setBroken(true)}
            />
        );
    }
    // Emoji/text fallback — guard against a path string leaking into fallbackContent
    const glyph = visual.fallbackContent && !visual.fallbackContent.startsWith('/')
        ? visual.fallbackContent
        : '📦';
    return <span className="text-2xl" aria-hidden="true">{glyph}</span>;
};

/** Human-readable list: ['food','ingredients'] → "food and ingredients". */
const listTags = (tags: string[]): string => {
    const pretty = tags.map(t => (t === 'all' ? 'goods of all kinds' : t.replace(/_/g, ' ')));
    if (pretty.length <= 1) return pretty[0] ?? '';
    return `${pretty.slice(0, -1).join(', ')} and ${pretty[pretty.length - 1]}`;
};

/** One short flavor line for market conditions, or null when the market is calm. */
const marketFlavorLine = (surplus: string[], scarcity: string[]): string | null => {
    const parts: string[] = [];
    if (surplus.length > 0) parts.push(`Plenty of ${listTags(surplus)} this season — prices are down.`);
    if (scarcity.length > 0) parts.push(`${listTags(scarcity).replace(/^./, c => c.toUpperCase())} ${scarcity.length > 1 ? 'are' : 'is'} scarce — prices are up.`);
    return parts.length > 0 ? parts.join(' ') : null;
};

/** Social approaches the HAGGLE_ITEM handler understands (see handleMerchantAction). */
type HaggleStrategy = 'persuade' | 'intimidate' | 'insight';

/**
 * Haggle approaches surfaced as controls. Each maps to a `strategy` the
 * HAGGLE_ITEM handler already resolves: it rolls the matching social skill
 * against a merchant DC and, on success, discounts purchases. `intimidate`
 * carries a real downside (it raises local heat and counts as a crime), which
 * the hint calls out so the choice is informed.
 */
const HAGGLE_STRATEGIES: { strategy: HaggleStrategy; label: string; hint: string }[] = [
    { strategy: 'persuade', label: 'Persuade', hint: 'Talk the merchant down with Charisma (Persuasion). Success earns a 10% discount.' },
    { strategy: 'insight', label: 'Insight', hint: 'Read the merchant with Wisdom (Insight) to spot a weak pitch. Success earns a 10% discount.' },
    { strategy: 'intimidate', label: 'Intimidate', hint: 'Threaten the merchant with Charisma (Intimidation) for a 20% discount — but it draws heat and counts as a crime.' },
];

interface MerchantModalProps {
    isOpen: boolean;
    merchantName: string;
    merchantInventory: Item[];
    playerInventory: Item[];
    playerGold: number;
    onClose: () => void;
    onAction: (action: Action) => void;
    economy?: EconomyState; // Keep prop for backward compatibility or testing overrides
    regionId?: string; // Optional region to apply import/export modifiers
}

type Tab = 'trade' | 'gossip';

const MerchantModal: React.FC<MerchantModalProps> = ({
    isOpen,
    merchantName,
    merchantInventory,
    playerInventory,
    playerGold,
    onClose,
    onAction,
    economy: propEconomy,
    regionId,
}) => {
    const { state } = useGameState();
    // Use prop economy if provided (for tests), otherwise fall back to global state economy
    const economy = propEconomy || state.economy;
    // The sheet and checkout share the face value of liquid and carried coins.
    const availableFunds = getPartyFundsGp({ gold: playerGold, inventory: playerInventory });

    // The merchant NPC behind this shop. OPEN_MERCHANT now carries the id so the
    // UI can address the same NPC the merchant action handlers do. Without it
    // (ad-hoc merchants, and every shop before 2026-09-09) a haggle could not be
    // recorded, no cooldown applied, and no negotiated price reached the buy.
    const merchantId = state.merchantModal?.merchantId;

    /**
     * Multiplier from an active `recent_haggle` fact on this merchant, or 1.
     *
     * This is the SAME helper `handleMerchantAction` uses to price a purchase,
     * so what the button shows is what the purchase charges. When the save has
     * no game clock (lean test fixtures), expiry is unanswerable, so we fall
     * back to full price rather than guessing a discount into existence.
     */
    const haggleMultiplier = useMemo(() => {
        if (!merchantId) return 1;
        const nowMs = state.gameTime instanceof Date ? state.gameTime.getTime() : undefined;
        if (nowMs === undefined) return 1;
        return activeHagglePriceMultiplier(state.npcMemory?.[merchantId], nowMs);
    }, [merchantId, state.gameTime, state.npcMemory]);

    // A failed negotiation also spends the keeper's daily willingness. Show
    // the saved source fact so an unchanged price does not look like a no-op.
    const activeHaggleFact = useMemo(() => merchantId && state.gameTime instanceof Date
        ? findActiveHaggleFact(state.npcMemory?.[merchantId], state.gameTime.getTime()) : undefined,
    [merchantId, state.gameTime, state.npcMemory]);
    const haggleHoursRemaining = activeHaggleFact && state.gameTime instanceof Date
        ? Math.max(1, Math.ceil((activeHaggleFact.timestamp + (activeHaggleFact.lifespan ?? 0) - state.gameTime.getTime()) / 3_600_000)) : 0;
    const haggleResultText = haggleMultiplier < 1
        ? 'Negotiated discount: ' + Math.round((1 - haggleMultiplier) * 100) + '%.'
        : haggleMultiplier > 1 ? 'The keeper raised prices by ' + Math.round((haggleMultiplier - 1) * 100) + '%.'
            : 'The keeper is holding to their current prices.';

    /** Base price after economy/faction modifiers, then the negotiated multiplier. */
    const hagglePrice = (basePrice: number): number => roundToCopper(basePrice * haggleMultiplier);

    // Faction context for trade bonuses — player standing affects prices
    const priceContext = useMemo(() => ({
        factions: state.factions,
        standings: state.playerFactionStandings
    }), [state.factions, state.playerFactionStandings]);

    // The registered business owns its services: a tavern need not say "inn"
    // in its name. Older ad-hoc merchants retain their name-based entry only
    // when no canonical business can settle the question.
    const businessId = merchantId ? state.generatedNpcs?.[merchantId]?.businessId : undefined;
    const business = (businessId ? state.worldBusinesses?.[businessId] : undefined)
        ?? (merchantId ? Object.values(state.worldBusinesses ?? {}).find(b => b.ownerId === merchantId) : undefined);
    const tradeAccount = business ? currentBusinessTradeAccount(business, state.generatedNpcs?.[business.ownerId]) : undefined;
    const displayedBusinesses = useMemo(() => business ? [business] : [], [business]);
    const attendance = useBusinessAttendance(state, displayedBusinesses,state.merchantModal);
    const shopAttendance = business ? attendance[business.id] : undefined;
    const isTavern = business ? business.businessType === 'tavern'
        : /tavern|inn/i.test(merchantName);
    // Only a real tavern can honor the conversation's information inquiry.
    // Ordinary shop openings continue to start with their actual goods.
    const [activeTab, setActiveTab] = useState<Tab>(() =>
        isTavern && state.merchantModal?.initialTab === 'gossip' ? 'gossip' : 'trade');

    // Registered shelves already include the shop's markup and local market.
    // Quote from their catalog line once; applying market modifiers to the
    // stamped shelf price again would make displayed and charged prices drift.
    const buyQuote = (item: Item) => {
        const line = business?.stock?.find(stock => stock.itemId === item.id);
        if (!line || !ALL_ITEMS[item.id]) return calculatePrice(item, economy, 'buy', regionId, priceContext);
        const finalPrice = priceStockItem(ALL_ITEMS[item.id], business!.priceMultiplier, economy, regionId, line.priceOverride, priceContext);
        return { finalPrice, isModified: false, multiplier: 1 };
    };

    const purchasableItems = merchantInventory.filter(item => !isCurrencyItemId(item.id));
    const sellableItems = useMemo(() => {
        // Allow selling anything that can be priced.
        // We prefer `costInGp` because it is already normalized (and avoids parsing),
        // but we also accept `cost` strings for legacy items and AI-generated loot.
        return playerInventory.filter(i => !isCurrencyItemId(i.id) && !(i.type === 'service' && i.id.startsWith('rumor_'))
            && ((typeof i.costInGp === 'number' && i.costInGp > 0) || Boolean(i.cost)));
    }, [playerInventory]);

    const junkItems = useMemo(() => {
        return sellableItems.filter(item => item.isJunk === true);
    }, [sellableItems]);

    const junkValue = useMemo(() => {
        return junkItems.reduce((total, item) => {
            const { finalPrice } = calculatePrice(item, economy, 'sell', regionId, priceContext);
            return total + finalPrice;
        }, 0);
    }, [junkItems, economy, regionId, priceContext]);

    const handleBuy = (item: Item) => {
        if (shopAttendance && !shopAttendance.open) return;
        const { finalPrice } = buyQuote(item);
        // Affordability is judged against the price the player actually pays.
        // `cost` stays the pre-haggle price: the handler re-reads the merchant's
        // memory and applies the multiplier itself, so a stale client-side number
        // can never become the charged number.
        if (finalPrice > 0 && availableFunds >= hagglePrice(finalPrice)) {
            // handleMerchantAction expects the transaction-wrapped shape; a flat
            // { item, cost } was silently ignored (payload.transaction was undefined),
            // which is why every Buy click did nothing.
            onAction({ type: 'BUY_ITEM', label: `Buy ${item.name}`, payload: { merchantId, transaction: { buy: { item, cost: finalPrice } } } });
        }
    };

    // The portable stall must carry bought-back goods home. Use the same
    // eligibility owner as settlement, so an offered price is not a false
    // promise to buy an unsupported or oversized item. Shop sales stay as-is.
    const marketSaleRefusal = (itemId: string): string | null => {
        if (!business || !state.merchantModal?.stockLocationId) return null;
        const now = state.gameTime instanceof Date ? state.gameTime.getTime() : NaN;
        return Number.isFinite(now)
            ? marketStockAcceptanceError(business, state.merchantModal, itemId, state.worldSeed, now)
            : 'This stall is not currently trading.';
    };
    const handleSell = (item: Item) => {
        if (shopAttendance && !shopAttendance.open || marketSaleRefusal(item.id)) return;
        const { finalPrice } = calculatePrice(item, economy, 'sell', regionId, priceContext);
        if (finalPrice > 0) {
            onAction({ type: 'SELL_ITEM', label: `Sell ${item.name}`, payload: { merchantId, transaction: { sell: { itemId: item.id, value: finalPrice, inventoryIndex: playerInventory.indexOf(item), inventoryItem: item } } } });
        }
    };

    // Haggle over the merchant's prices. The chosen approach routes to the
    // existing HAGGLE_ITEM handler, which rolls the appropriate social skill for
    // the party's spokesperson (the leader) against the merchant's DC. We pass
    // the leader as interactorId; the handler falls back to party[0] anyway.
    const handleHaggle = (strategy: HaggleStrategy) => {
        if (activeHaggleFact || state.isLoading) return;
        if (shopAttendance && !shopAttendance.open) return;
        onAction({
            type: 'HAGGLE_ITEM',
            label: `Haggle (${strategy})`,
            // merchantId is what lets the handler apply the cooldown, record the
            // `recent_haggle` fact, and nudge this merchant's disposition. Omitting
            // it made every UI haggle a no-op roll with no lasting effect.
            payload: { merchantId, strategy, interactorId: state.party?.[0]?.id },
        });
    };

    if (!isOpen) return null;

    const marketFlavor = economy ? marketFlavorLine(economy.marketFactors.surplus, economy.marketFactors.scarcity) : null;
    const marketEvents: MarketEvent[] = economy?.activeEvents ?? [];

    // Tavern trade/rumors tabs ride in the WindowFrame title bar.
    const headerTabs = isTavern ? (
        <div className="flex bg-gray-900 rounded p-1 gap-1">
            <button
                onClick={() => setActiveTab('trade')}
                className={`${BTN_FOCUS_VISIBLE} px-4 py-1.5 rounded text-sm font-bold uppercase tracking-wider transition-colors
                    ${activeTab === 'trade' ? 'bg-amber-600 text-white' : 'text-gray-400 hover:text-white hover:bg-gray-800'}`}
            >
                Trade
            </button>
            <button
                onClick={() => setActiveTab('gossip')}
                className={`${BTN_FOCUS_VISIBLE} px-4 py-1.5 rounded text-sm font-bold uppercase tracking-wider transition-colors
                    ${activeTab === 'gossip' ? 'bg-amber-600 text-white' : 'text-gray-400 hover:text-white hover:bg-gray-800'}`}
            >
                Rumors
            </button>
        </div>
    ) : undefined;

    return (
        <WindowFrame
            title={merchantName}
            onClose={onClose}
            storageKey={WINDOW_KEYS.MERCHANT}
            initialMaximized={false}
            headerActions={headerTabs}
        >
            <div className="flex flex-col h-full">
                {business && <p className="shrink-0 border-b border-gray-700 px-4 py-2 text-sm text-sky-200">{BUSINESS_TEMPLATES[business.businessType].name}{shopAttendance && ` · ${shopAttendance.open ? 'Open' : 'Closed'} · ${shopAttendance.hours}`}</p>}
                {/* Actual receipts stay distinct from unseen customers and profit.
                    A new owner or an older save starts without invented totals. */}
                {tradeAccount && <p aria-label="Recorded shop trades" className="shrink-0 border-b border-gray-700 px-4 py-2 text-sm text-gray-300">
                    Recorded trades with your party: received {formatGpAsCoins(tradeAccount.receivedCopper / 100)}, paid {formatGpAsCoins(tradeAccount.paidCopper / 100)}.
                </p>}
                {shopAttendance && !shopAttendance.open && <p role="status" className="px-4 py-2 text-amber-200">{shopAttendance.reason}</p>}
                {/* Market conditions banner (was a header subtitle). */}
                {(marketEvents.length > 0 || marketFlavor) && (
                    <details className="shrink-0 border-b border-gray-700 bg-gray-900/40 px-4 py-2 text-sm text-gray-400">
                        <summary className="min-h-11 cursor-pointer py-2 text-amber-200">Market conditions ({marketEvents.length} updates)</summary>
                        {/* Long route reports must not displace the goods or paid note. */}
                        <div className="max-h-32 overflow-y-auto scrollable-content space-y-1">
                        {marketEvents.map((marketEvent) => (
                            <div key={marketEvent.id} className="text-amber-200">📢 {marketEvent.name}: {marketEvent.description}</div>
                        ))}
                        {marketFlavor && <span className="italic text-gray-300">{marketFlavor}</span>}
                        </div>
                    </details>
                )}

                {/* Main Content */}
                {/* Narrow WindowFrames do not have enough room for buy and sell
                    panes side by side. The trade body becomes one scrollable
                    stack there, while desktop windows keep the familiar
                    two-column shop counter with independent list scrolling. */}
                <div className="flex-grow min-h-0 overflow-y-auto scrollable-content md:flex md:overflow-hidden">
                    {activeTab === 'gossip' ? (
                        // Gossip View
                        <div className="w-full p-6">
                           <RumorMill
                                merchantName={merchantName}
                                playerGold={availableFunds}
                                playerInventory={playerInventory}
                                onAction={onAction}
                           />
                        </div>
                    ) : (
                        // Trade View (Standard)
                        <>
                            {/* Merchant Column */}
                            <div className="w-full p-4 border-b border-gray-700 flex flex-col bg-gray-800/30 md:w-1/2 md:border-b-0 md:border-r">
                                <h3 className="text-lg font-bold text-sky-300 mb-3 sticky top-0">For Sale</h3>
                                {/* Haggle controls — negotiate a better price before buying. Each
                                    button dispatches the already-handled HAGGLE_ITEM action with a
                                    social strategy; a successful roll discounts subsequent purchases. */}
                                <div className="mb-3 flex flex-col gap-1.5 rounded-lg border border-gray-600/50 bg-gray-900/30 p-2">
                                    <span className="text-xs font-semibold uppercase tracking-wider text-gray-400">Haggle</span>
                                    <p className="text-xs text-gray-300">Negotiating affects the keeper's opinion of you, even if prices stay unchanged.</p>
                                    {activeHaggleFact && <p role="status" className="text-sm text-amber-200">
                                        {haggleResultText} Another negotiation in about {haggleHoursRemaining} {haggleHoursRemaining === 1 ? 'hour' : 'hours'}.
                                    </p>}
                                    <div className="flex flex-wrap gap-1.5">
                                        {HAGGLE_STRATEGIES.map(({ strategy, label, hint }) => (
                                            <Tooltip key={strategy} content={hint}>
                                                <Button
                                                    variant="primary"
                                                    size="sm"
                                                    onClick={() => handleHaggle(strategy)}
                                                    disabled={Boolean(activeHaggleFact || state.isLoading || (shopAttendance && !shopAttendance.open))}
                                                    aria-label={`Haggle using ${label}`}
                                                    className="min-h-11 flex-1"
                                                >
                                                    {label}
                                                </Button>
                                            </Tooltip>
                                        ))}
                                    </div>
                                </div>
                                <div className="space-y-2 pr-1 md:flex-grow md:overflow-y-auto md:scrollable-content md:pr-2">
                                    {purchasableItems.map((item, idx) => {
                                        const { finalPrice: basePrice, isModified, multiplier } = buyQuote(item);
                                        // Shown price includes the negotiated haggle multiplier, so the
                                        // button and the charge agree.
                                        const finalPrice = hagglePrice(basePrice);
                                        const canAfford = availableFunds >= finalPrice && (!shopAttendance || shopAttendance.open);
                                        // Explain the blocked choice using the same purse and quote as Buy.
                                        const needsMoreFunds = availableFunds < finalPrice;
                                        return (
                                            <div key={`${item.id}-${idx}`} className="bg-gray-700 p-3 rounded-lg flex flex-col items-stretch gap-3 shadow-sm sm:flex-row sm:justify-between sm:items-center">
                                                <div className="flex items-center gap-3">
                                                    <ItemGlyph item={item} />
                                                    <Tooltip content={`${item.description}\nType: ${item.type}`}>
                                                        <div>
                                                            <p className="font-semibold text-gray-200">{item.name}</p>
                                                            <p className="text-xs text-gray-400">{item.type.replaceAll('_', ' ')} • {item.weight} lbs each</p>
                                                            <p className="text-xs text-sky-200">{item.quantity ?? 1} in stock • Buy one</p>
                                                        </div>
                                                    </Tooltip>
                                                </div>
                                                <div className="flex flex-col items-stretch gap-1 sm:items-end">
                                                    <Button
                                                        variant="success"
                                                        size="sm"
                                                        onClick={() => handleBuy(item)}
                                                        disabled={!canAfford}
                                                        aria-label={`Buy ${item.name} for ${formatGpAsCoins(finalPrice)}`}
                                                        aria-describedby={needsMoreFunds ? `merchant-funds-shortfall-${idx}` : undefined}
                                                        className="min-h-11"
                                                    >
                                                        <span>{formatGpAsCoins(finalPrice)}</span>
                                                    </Button>
                                                    {needsMoreFunds && (
                                                        <p id={`merchant-funds-shortfall-${idx}`} className="text-xs text-amber-200">
                                                            Need {formatGpAsCoins(finalPrice - availableFunds)} more
                                                        </p>
                                                    )}
                                                    {isModified && (
                                                        <span className={`text-[10px] font-bold ${multiplier > 1 ? 'text-red-400' : 'text-green-400'}`}>
                                                            {multiplier > 1 ? '▲ High Demand' : '▼ Low Price'}
                                                        </span>
                                                    )}
                                                    {haggleMultiplier !== 1 && (
                                                        <span className={`text-[10px] font-bold ${haggleMultiplier > 1 ? 'text-red-400' : 'text-green-400'}`}>
                                                            {haggleMultiplier > 1 ? '▲ Haggled Up' : '▼ Haggled Down'}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                    {purchasableItems.length === 0 && <p className="text-gray-400 italic text-center mt-10">Sold out.</p>}
                                </div>
                            </div>

                            {/* Player Column */}
                            <div className="w-full p-4 flex flex-col bg-gray-900/30 md:w-1/2">
                                <div className="flex flex-col items-stretch gap-2 mb-3 sticky top-0 bg-gray-900/10 py-1 sm:flex-row sm:justify-between sm:items-center">
                                    <h3 className="text-lg font-bold text-amber-300">Your Inventory</h3>
                                    {junkItems.length > 0 && (
                                        <Button
                                            variant="action"
                                            size="sm"
                                            onClick={() => {
                                                if (shopAttendance && !shopAttendance.open) return;
                                                const itemsPayload = junkItems.map(item => {
                                                    const { finalPrice } = calculatePrice(item, economy, 'sell', regionId, priceContext);
                                                    return { itemId: item.id, value: finalPrice };
                                                });
                                                onAction({
                                                    type: 'SELL_ALL_JUNK',
                                                    label: `Sell All Junk (${junkItems.length} items)`,
                                                    payload: { items: itemsPayload }
                                                });
                                            }}
                                            className="min-h-11"
                                        >
                                            Sell All Junk ({formatGpAsCoins(junkValue)})
                                        </Button>
                                    )}
                                </div>
                                <div className="space-y-2 pr-1 md:flex-grow md:overflow-y-auto md:scrollable-content md:pr-2">
                                    {sellableItems.map((item, idx) => {
                                        const { finalPrice, isModified, multiplier } = calculatePrice(item, economy, 'sell', regionId, priceContext);
                                        const refusal = marketSaleRefusal(item.id);
                                        const canSell = finalPrice > 0 && (!shopAttendance || shopAttendance.open) && !refusal;
                                        return (
                                            <div key={`${item.id}-${idx}`} className="bg-gray-700/50 p-3 rounded-lg flex flex-col items-stretch gap-3 border border-gray-600/50 sm:flex-row sm:justify-between sm:items-center">
                                                <div className="flex items-center gap-3">
                                                    <ItemGlyph item={item} />
                                                    <div>
                                                        <p className="font-semibold text-gray-300">{item.name}</p>
                                                        <p className="text-xs text-gray-400">{item.quantity ?? 1} owned • Sell one for {formatGpAsCoins(finalPrice)}</p>
                                                        {refusal && <p id={`merchant-sale-refusal-${idx}`} className="mt-1 text-xs text-amber-200">{refusal}</p>}
                                                    </div>
                                                </div>
                                                <div className="flex flex-col items-stretch gap-1 sm:items-end">
                                                    <Button
                                                        variant="action"
                                                        size="sm"
                                                        onClick={() => handleSell(item)}
                                                        disabled={!canSell}
                                                        aria-label={`Sell ${item.name} for ${formatGpAsCoins(finalPrice)}`}
                                                        aria-describedby={refusal ? `merchant-sale-refusal-${idx}` : undefined}
                                                        className="min-h-11"
                                                    >
                                                        <span>{formatGpAsCoins(finalPrice)}</span>
                                                    </Button>
                                                    {isModified && (
                                                        <span className={`text-[10px] font-bold ${multiplier > 0.5 ? 'text-green-400' : 'text-red-400'}`}>
                                                            {multiplier > 0.5 ? '▲ High Demand' : '▼ Low Demand'}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                    {sellableItems.length === 0 && <p className="text-gray-400 italic text-center mt-10">Nothing to sell.</p>}
                                </div>
                            </div>
                        </>
                    )}
                </div>

                {/* Keep the phone exit above the frame’s 44 px bottom resize target. */}
                <div className="shrink-0 p-4 pb-12 border-t border-gray-700 bg-gray-900 flex flex-col gap-3 sm:pb-4 sm:flex-row sm:justify-between sm:items-center">
                    <div className="flex items-center gap-2">
                        <span className="text-sm text-gray-400 mr-1">Your Coin Purse:</span>
                        <CoinPurseDisplay goldValue={availableFunds} />
                    </div>
                    <Button
                        variant="secondary"
                        onClick={onClose}
                        className="min-h-11 w-full sm:w-auto"
                    >
                        Leave {activeTab === 'gossip' ? 'Tavern' : 'Shop'}
                    </Button>
                </div>
            </div>
        </WindowFrame>
    );
};

export default MerchantModal;
