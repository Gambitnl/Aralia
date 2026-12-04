// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 17/08/2026, 14:21:41
 * Dependents: components/layout/GameModals.tsx
 * Imports: 9 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React, { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Action } from '../../types';
import { Temple, TempleService } from '../../types/religion';
import { useGameState } from '../../state/GameContext';
import { formatGpAsCoins } from '../../utils/character';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { DEITIES } from '../../data/deities';
import { getDivineStanding } from '../../utils/world';
import { WindowFrame } from '../ui/WindowFrame';
import { WINDOW_KEYS } from '../../styles/uiIds';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';
import { BTN_FOCUS_VISIBLE } from '../../styles/buttonStyles';

// ============================================================================
// Holy Symbol Glyphs
// ============================================================================
// `Deity.symbol` in src/data/deities/index.ts is authored prose ("Hammer and
// anvil"), not a renderable mark. This table is the one place that turns that
// authored prose into a glyph, so the header shows the deity the player is
// actually standing in front of instead of one hardcoded sun.
//
// Every deity id currently in DEITIES has an entry. A deity added later without
// an entry renders its own initial (see `getDeitySymbolGlyph`) — a deterministic
// mark derived from that deity's own data, NOT a stand-in for another god. The
// authored prose always travels with the glyph as its accessible name, so the
// pantheon text stays readable even when a glyph is unfamiliar.
// ============================================================================

export const DEITY_SYMBOL_GLYPHS: Record<string, string> = {
    bahamut: '🐉',      // Platinum dragon head in profile
    moradin: '🔨',      // Hammer and anvil
    pelor: '☀️',        // Sun face
    raven_queen: '🪶',  // Raven head
    lolth: '🕷️',        // Spider
    corellon: '🌙',     // Quarter moon or starburst
    gruumsh: '👁️',      // Unblinking eye
    tiamat: '🐲',       // Five-headed dragon
    asmodeus: '🔻',     // Three inverted triangles
    vecna: '🖐️',        // Hand with eye in palm
    melora: '🌀',       // Spiral pattern
    erathis: '⚙️',      // Upper half of a cog
    ioun: '✴️',         // Eye within a star
    kord: '⚔️',         // Sword with a lightning bolt crossguard
    sehanine: '🌜',     // Crescent moon
    avandra: '🪙',      // Woman's profile, coin
    zehir: '🐍',        // A snake in the shape of a dagger
    torog: '⛓️',        // A T-bar attached to shackles
};

/**
 * Resolves the mark drawn in the temple header for a deity.
 *
 * Returns the authored glyph when one exists. Otherwise it returns the deity's
 * own initial, which is still that deity's data and never another god's symbol.
 */
export function getDeitySymbolGlyph(deityId: string, deityName: string): string {
    return DEITY_SYMBOL_GLYPHS[deityId] ?? deityName.charAt(0).toUpperCase();
}

interface TempleModalProps {
    isOpen: boolean;
    temple: Temple;
    playerGold: number;
    onClose: () => void;
    onAction: (action: Action) => void;
}

const TempleModal: React.FC<TempleModalProps> = ({
    isOpen,
    temple,
    playerGold,
    onClose,
    onAction
}) => {
    const { state, dispatch } = useGameState();
    const [lastActionMessage, setLastActionMessage] = useState<string | null>(null);

    const deity = useMemo(() => DEITIES.find(d => d.id === temple.deityId), [temple.deityId]);
    const divineFavor = state.religion?.divineFavor?.[temple.deityId] || state.divineFavor?.[temple.deityId];
    const favorScore = divineFavor?.score ?? divineFavor?.favor ?? 0;
    const standing = getDivineStanding(favorScore);
    const templeServices = useMemo(
        () => temple.services.filter((s): s is TempleService => typeof s !== 'string'),
        [temple.services]
    );

    const handleService = (service: TempleService) => {
        const cost = service.costGp ?? 0;
        if (playerGold >= cost) {
            const effectDescription = typeof service.effect === 'string'
                ? service.effect
                : (service.effect.description || service.effect.type);

            onAction({
                type: 'USE_TEMPLE_SERVICE',
                label: `Purchase ${service.name}`,
                payload: {
                    templeId: temple.id,
                    deityId: temple.deityId, // Explicitly pass deityId to reducer
                    serviceId: service.id,
                    cost,
                    effect: effectDescription,
                }
            });
            setLastActionMessage(`Purchased ${service.name}`);
            setTimeout(() => setLastActionMessage(null), 3000);
        }
    };

    if (!isOpen || !deity) return null;

    return (
        <div role="dialog" aria-modal="true" aria-label={`Temple of ${temple.name}`}>
            <WindowFrame
                title={temple.name}
                onClose={onClose}
                storageKey={WINDOW_KEYS.TEMPLE_MODAL}
            >
            <div className="flex flex-col h-full bg-gray-900 rounded-b-xl overflow-hidden">
                {/* Header Info - Moved inside content since WindowFrame has its own title bar */}
                <div className="relative p-6 bg-gradient-to-b from-gray-800 to-gray-900 border-b border-amber-800 shrink-0">
                    <div className="flex items-start gap-6">
                        <div className="w-16 h-16 bg-amber-900/30 rounded-full flex items-center justify-center border-2 border-amber-600/50 text-3xl shadow-[0_0_15px_rgba(245,158,11,0.2)]">
                            {/* agora-1b88: the mark now comes from this temple's deity, not a fixed sun. */}
                            <span
                                role="img"
                                aria-label={`Holy symbol of ${deity.name}: ${deity.symbol}`}
                                title={deity.symbol}
                                data-deity-id={deity.id}
                            >
                                {getDeitySymbolGlyph(deity.id, deity.name)}
                            </span>
                        </div>
                        <div>
                            <p className="text-amber-400/80 italic font-serif">{deity.titles[0]}</p>
                            <div className="mt-2 flex items-center gap-3 text-sm flex-wrap">
                                <span className="bg-amber-900/40 px-2 py-0.5 rounded text-amber-200 border border-amber-800/50">
                                    {deity.alignment}
                                </span>
                                <span className="text-gray-400">Domains: {deity.domains.join(', ')}</span>
                                {/* The authored symbol prose stays visible so the pantheon text is
                                    readable even where the glyph is unfamiliar. */}
                                <span className="text-gray-400">Holy symbol: {deity.symbol}</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div className="flex-grow flex overflow-hidden">
                    {/* Left Column: Services */}
                    <div className="w-2/3 p-6 overflow-y-auto border-r border-gray-800 scrollable-content">
                        <h3 className="text-xl font-cinzel text-amber-200 mb-4 flex items-center gap-2">
                            <span>Temple Services</span>
                            <div className="h-px bg-amber-800/50 flex-grow"></div>
                        </h3>

                        {lastActionMessage && (
                            <motion.div
                                initial={{ opacity: 0, y: -10 }}
                                animate={{ opacity: 1, y: 0 }}
                                className="mb-4 p-3 bg-green-900/30 border border-green-700/50 rounded text-green-200 text-center text-sm"
                            >
                                {lastActionMessage}
                            </motion.div>
                        )}

                        <div className="grid grid-cols-1 gap-3">
                            {templeServices.map((service) => {
                                const cost = service.costGp ?? 0;
                                const canAfford = playerGold >= cost;
                                const favorReqMet = (service.minFavor || -100) <= favorScore;
                                const isLocked = !favorReqMet;

                                return (
                                    <div
                                        key={service.id}
                                        className={`
                                            relative p-4 rounded-lg border transition-all duration-200
                                            ${isLocked
                                                ? 'bg-gray-950 border-gray-800 opacity-60'
                                                : 'bg-gray-800/40 border-gray-700 hover:border-amber-600/50 hover:bg-gray-800/60'
                                            }
                                        `}
                                    >
                                        <div className="flex justify-between items-start">
                                            <div>
                                                <h4 className={`font-cinzel text-lg ${isLocked ? 'text-gray-500' : 'text-amber-100'}`}>
                                                    {service.name}
                                                </h4>
                                                <p className="text-sm text-gray-400 mt-1 max-w-md">{service.description}</p>
                                                {isLocked && (
                                                    <p className="text-xs text-red-400 mt-2 flex items-center gap-1">
                                                        <span>🔒 Requires higher standing ({getDivineStanding(service.minFavor || 0)})</span>
                                                    </p>
                                                )}
                                            </div>

                                            <div className="flex flex-col items-end gap-2">
                                                <span className={`font-cinzel font-bold ${canAfford ? 'text-amber-400' : 'text-red-400'}`}>
                                                    {formatGpAsCoins(cost)}
                                                </span>
                                                <Button
                                                    variant="action"
                                                    size="sm"
                                                    onClick={() => handleService(service)}
                                                    disabled={isLocked || !canAfford}
                                                    className="uppercase tracking-wider"
                                                >
                                                    {isLocked ? 'Locked' : 'Partake'}
                                                </Button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Right Column: Information & Favor */}
                    <div className="w-1/3 bg-gray-950/50 p-6 overflow-y-auto">
                        <div className="mb-8">
                            <h3 className="text-sm uppercase tracking-widest text-gray-500 font-bold mb-3">Your Standing</h3>
                            <div className="bg-gray-900 p-4 rounded-lg border border-gray-800 text-center">
                                <div className="text-4xl font-cinzel text-amber-100 mb-1">{favorScore}</div>
                                <div className="text-amber-500 font-serif italic">{standing}</div>
                                <div className="w-full bg-gray-800 h-1.5 rounded-full mt-3 overflow-hidden">
                                    <div
                                        className="bg-amber-600 h-full transition-all duration-500"
                                        style={{ width: `${Math.min(100, Math.max(0, (favorScore + 100) / 2))}%` }}
                                    ></div>
                                </div>
                                {/* Lets the player inspect standing across the full pantheon without leaving the temple */}
                                <button
                                    type="button"
                                    onClick={() => dispatch?.({ type: 'TOGGLE_DIVINE_FAVOR' })}
                                    className={`${BTN_FOCUS_VISIBLE} mt-3 w-full rounded-md border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:border-amber-600/60 hover:bg-gray-700 transition-colors`}
                                >
                                    View All Deities
                                </button>
                            </div>
                        </div>

                        <div className="mb-8">
                            <h3 className="text-sm uppercase tracking-widest text-gray-500 font-bold mb-3">Tenets</h3>
                            <ul className="space-y-3">
                                {deity.commandments.map((c, i) => (


                                    <li key={i} className="text-gray-300 text-sm italic border-l-2 border-amber-800/30 pl-3">
                                        &quot;{c}&quot;
                                    </li>
                                ))}
                            </ul>
                        </div>

                        <div>
                            <h3 className="text-sm uppercase tracking-widest text-gray-500 font-bold mb-3">Divine Will</h3>
                            <div className="space-y-4 text-xs">
                                <div>
                                    <span className="text-green-400 font-bold block mb-1">Approves</span>
                                    <ul className="space-y-1 text-gray-400">
                                        {deity.approves.map((a, i) => (
                                            <li key={i}>• {a.description}</li>
                                        ))}
                                    </ul>
                                </div>
                                <div>
                                    <span className="text-red-400 font-bold block mb-1">Forbids</span>
                                    <ul className="space-y-1 text-gray-400">
                                        {deity.forbids.map((f, i) => (
                                            <li key={i}>• {f.description}</li>
                                        ))}
                                    </ul>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Footer */}
                <div className="p-4 bg-gray-900 border-t border-gray-800 flex justify-between items-center text-xs text-gray-500 shrink-0">
                    <div className="flex items-center gap-2">
                        <span>Your Coin Purse:</span>
                        <span className="text-amber-200 font-bold text-base">{formatGpAsCoins(playerGold)}</span>
                    </div>
                    <div>
                        The gods are watching.
                    </div>
                </div>
            </div>
            </WindowFrame>
        </div>
    );
};

export default TempleModal;
