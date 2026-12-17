/**
 * Renders the Thieves Guild Safehouse ("The Undercroft") modal, providing rank-gated
 * guild services and a live Safehouse Fence powered by FenceSystem so players can
 * appraise and offload stolen or illicit goods via SELL_FENCED_ITEM.
 *
 * Called by: src/components/layout/GameModals.tsx
 * Depends on: ThievesGuildSystem, FenceSystem, WindowFrame
 */
import React, { useMemo, useState } from 'react';
import { Fence, GuildMembership, StolenItem } from '../../../types/crime';
import { Item, PlayerCharacter } from '../../../types';
import { WindowFrame } from '../../ui/WindowFrame';
import { ThievesGuildSystem } from '../../../systems/crime/ThievesGuildSystem';
import { FenceSystem } from '../../../systems/crime/fencing/FenceSystem';
// GG-378: shared button style and control roles.
import { BTN_ROW } from '../../../styles/buttonStyles';

interface ThievesGuildSafehouseProps {
    membership: GuildMembership;
    onUseService: (serviceId: string, cost: number, description: string) => void;
    onClose: () => void;
    inventory?: Item[];
    player?: PlayerCharacter;
    locationId?: string;
    fence?: Fence;
    onSellFencedItem?: (payload: {
        itemId: string;
        value: number;
        locationId: string;
        heatGenerated: number;
    }) => void;
}

/** Converts a standard inventory Item into the StolenItem shape FenceSystem evaluates. */
function toFenceCandidate(item: Item): StolenItem & { tags: string[] } {
    const parsedValue = typeof item.costInGp === 'number'
        ? item.costInGp
        : Number.parseFloat(String(item.cost ?? '0').replace(/[^0-9.]/g, '')) || 0;
    const rawTags = [
        item.type?.toLowerCase(),
        item.category?.toLowerCase(),
        'valuable',
    ].filter((tag): tag is string => Boolean(tag));

    return {
        ...item,
        originalOwnerId: 'unknown',
        stolenAt: 0,
        value: Math.max(1, Math.round(parsedValue)),
        tags: rawTags,
    };
}

export const ThievesGuildSafehouse: React.FC<ThievesGuildSafehouseProps> = ({
    membership,
    onUseService,
    onClose,
    inventory = [],
    player,
    locationId = 'safehouse',
    fence,
    onSellFencedItem,
}) => {
    const availableServices = ThievesGuildSystem.getAvailableServices(membership.rank);
    const [fenceNotice, setFenceNotice] = useState<string | null>(null);

    // Use the town's persisted fence when present, or generate a stable Undercroft fence for this visit.
    const activeFence = useMemo(
        () => fence ?? FenceSystem.generateFence(locationId, 'The Undercroft'),
        [fence, locationId],
    );

    const fenceableItems = useMemo(() => {
        if (!player || !onSellFencedItem) return [];
        return inventory
            .filter(item => item.type !== 'service' && item.id !== 'gold_piece' && item.id !== 'currency_gp')
            .map(item => {
                const candidate = toFenceCandidate(item);
                const offer = FenceSystem.evaluateItem(candidate, activeFence, player);
                return { item, candidate, offer };
            })
            .filter((entry): entry is { item: Item; candidate: StolenItem & { tags: string[] }; offer: number } =>
                entry.offer !== null && entry.offer > 0
            );
    }, [inventory, player, onSellFencedItem, locationId, activeFence]);

    const handleFenceSale = (entry: { item: Item; candidate: StolenItem & { tags: string[] } }) => {
        if (!player || !onSellFencedItem) return;
        const result = FenceSystem.sellItem(entry.candidate, activeFence, player);
        setFenceNotice(result.message);
        if (result.success && result.goldEarned > 0) {
            onSellFencedItem({
                itemId: entry.item.id,
                value: result.goldEarned,
                locationId,
                heatGenerated: result.heatGenerated,
            });
        }
    };

    return (
        <WindowFrame title="Shadow Hands Safehouse" onClose={onClose}>
            <div className="p-6 bg-gray-900 text-gray-200">
                <div className="flex justify-between items-center mb-6 border-b border-gray-700 pb-4">
                    <div>
                        <h2 className="text-2xl font-bold text-purple-400">The Undercroft</h2>
                        <p className="text-gray-400 text-sm">Sanctuary for the initiated.</p>
                    </div>
                    <div className="text-right">
                        <div className="text-xs uppercase text-gray-400">Rank</div>
                        <div className="text-xl font-bold text-white">Rank {membership.rank}</div>
                    </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {availableServices.map(service => {
                        const isLocked = membership.rank < service.requiredRank;
                        return (
                            <button
                                key={service.id}
                                disabled={isLocked}
                                onClick={() => onUseService(service.id, service.costGold, service.name)}
                                className={`${BTN_ROW} p-4 rounded border ${
                                    isLocked 
                                        ? 'bg-gray-800 border-gray-700 opacity-50 cursor-not-allowed'
                                        : 'bg-gray-800 border-gray-600 hover:bg-gray-700 hover:border-purple-500'
                                }`}
                            >
                                <div className="flex justify-between">
                                    <span className="font-bold text-purple-300">{service.name}</span>
                                    <span className="text-amber-400 text-sm">{service.costGold > 0 ? `${service.costGold}gp` : 'Free'}</span>
                                </div>
                                <p className="text-sm text-gray-400 mt-1">{service.description}</p>
                                {isLocked && (
                                    <div className="text-xs text-red-400 mt-2 flex items-center gap-1">
                                        🔒 Requires Rank {service.requiredRank}
                                    </div>
                                )}
                            </button>
                        );
                    })}
                </div>

                {/* Safehouse Fence: appraise and offload stolen or illicit goods through FenceSystem */}
                {player && onSellFencedItem && (
                    <section aria-label="Safehouse Fence" className="mt-6 border-t border-gray-700 pt-5">
                        <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                            <h3 className="text-lg font-bold text-amber-300">Safehouse Fence</h3>
                            <span className="text-xs text-gray-400">
                                Cut: {Math.round(activeFence.cut * 100)}% • Reserve: {activeFence.gold} gp
                            </span>
                        </div>
                        {fenceNotice && (
                            <p className="mb-3 rounded border border-purple-700/60 bg-purple-950/40 px-3 py-2 text-xs text-purple-200">
                                {fenceNotice}
                            </p>
                        )}
                        {fenceableItems.length === 0 ? (
                            <p className="text-sm italic text-gray-500">
                                No appraiseable goods in your pack for this fence.
                            </p>
                        ) : (
                            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                                {fenceableItems.map(entry => (
                                    <div
                                        key={entry.item.id}
                                        className="flex items-center justify-between gap-3 rounded border border-gray-700 bg-gray-800/70 px-3 py-2 text-sm"
                                    >
                                        <span className="truncate text-gray-200">{entry.item.name}</span>
                                        <button
                                            type="button"
                                            onClick={() => handleFenceSale(entry)}
                                            className="shrink-0 rounded border border-amber-600/60 bg-amber-900/40 px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-800/60"
                                        >
                                            Fence ({entry.offer} gp)
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>
                )}
            </div>
        </WindowFrame>
    );
};
