// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/06/2026, 14:31:44
 * Dependents: components/Crafting/index.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * @file src/components/Crafting/GatheringPanel.tsx
 * UI component for the herbalism gathering system.
 * Allows players to identify and harvest ingredients from the current biome.
 */
import React, { useState, useMemo } from 'react';
import { useGameState } from '../../state/GameContext';
import { attemptIdentification, attemptHarvest, IdentificationResult, HarvestingResult } from '../../systems/crafting/gatheringSystem';
import { GatherableResource, Biome } from '../../systems/crafting/gatheringData';
import { BIOMES } from '../../data/biomes';
import { LOCATIONS } from '../../data/world/locations';
import { resolveBiomeId } from '../../state/reducers/worldReducer';
import type { GameState } from '../../types/state';
import { GATHERABLE_ITEMS } from '../../data/gatherableItems';
import { resolveCraftingCrafter, NO_CRAFTER_MESSAGE } from './crafterAdapter';
// GG-378: shared button style and control roles.
import { Button } from '../ui/Button';
import { BTN_FOCUS_VISIBLE } from '../../styles/buttonStyles';
import './GatheringPanel.css';

// Map location types to biomes (simplified)
function getBiomeFromLocation(locationId: string): Biome {
    if (locationId.includes('forest') || locationId.includes('wood')) return 'Forest';
    if (locationId.includes('swamp') || locationId.includes('marsh')) return 'Swamp';
    if (locationId.includes('mountain') || locationId.includes('peak')) return 'Mountain';
    if (locationId.includes('coast') || locationId.includes('beach')) return 'Coast';
    if (locationId.includes('desert') || locationId.includes('sand')) return 'Desert';
    if (locationId.includes('arctic') || locationId.includes('snow') || locationId.includes('frozen')) return 'Arctic';
    if (locationId.includes('underdark') || locationId.includes('cave')) return 'Underdark';
    if (locationId.includes('urban') || locationId.includes('city') || locationId.includes('town')) return 'Urban';
    return 'Grassland'; // Default
}

// Canonical world-biome id (BIOMES / resolveBiomeId vocabulary) -> the
// gathering Biome vocabulary. It reads existing BIOMES family/variant data
// instead of inventing a second biome table; unknown ids stay unmapped so the
// caller can keep the legacy location-id fallback.
const GATHER_BIOME_BY_WORLD_FAMILY: Record<string, Biome> = {
    forest: 'Forest',
    plains: 'Grassland',
    wetland: 'Swamp',
    jungle: 'Forest',
    coastal: 'Coast',
    desert: 'Desert',
    mountain: 'Mountain',
    tundra: 'Arctic',
    volcanic: 'Volcano',
    blight: 'Blightshore',
};

const GATHER_BIOME_BY_SPECIAL_WORLD_ID: Record<string, Biome> = {
    cave: 'Underground',
    dungeon: 'Underground',
    ocean: 'Underwater',
};

function getGatherBiomeFromWorldBiomeId(worldBiomeId: string | undefined): Biome | undefined {
    if (!worldBiomeId) return undefined;
    const worldBiome = BIOMES[worldBiomeId];
    if (!worldBiome) return undefined;
    if (worldBiome.variant === 'fey') return 'Feywild';
    if (worldBiome.variant === 'savanna') return 'Savannah';
    if (worldBiome.variant === 'glacier') return 'Arctic';
    if (worldBiome.variant === 'plateau' || worldBiome.variant === 'vale') return 'Hill';
    if (worldBiome.family && GATHER_BIOME_BY_WORLD_FAMILY[worldBiome.family]) {
        return GATHER_BIOME_BY_WORLD_FAMILY[worldBiome.family];
    }
    return GATHER_BIOME_BY_SPECIAL_WORLD_ID[worldBiome.id];
}

function getBiomeForState(state: GameState): Biome {
    const currentLocationId = state.currentLocationId;
    const authoredLocation =
        LOCATIONS[currentLocationId] ?? state.dynamicLocations?.[currentLocationId];
    // Authored locations carry their real biomeId; cell-native wilderness gets
    // its biome from the canonical resolveBiomeId lookup. The legacy id-text
    // parser remains only for unknown/synthetic ids with no canonical biome.
    const hasCanonicalBiome =
        Boolean(authoredLocation?.biomeId) || state.playerCell?.cellId != null;
    if (hasCanonicalBiome) {
        const worldBiomeId = authoredLocation?.biomeId ?? resolveBiomeId(state);
        const gatherBiome = getGatherBiomeFromWorldBiomeId(worldBiomeId);
        if (gatherBiome) return gatherBiome;
    }
    return getBiomeFromLocation(currentLocationId);
}

interface GatheringPanelProps {
    onClose?: () => void;
}

export const GatheringPanel: React.FC<GatheringPanelProps> = ({ onClose }) => {
    const { state, dispatch } = useGameState();

    const [identificationResult, setIdentificationResult] = useState<IdentificationResult | null>(null);
    const [harvestResults, setHarvestResults] = useState<HarvestingResult[]>([]);
    const [selectedResource, setSelectedResource] = useState<GatherableResource | null>(null);
    const [isIdentifying, setIsIdentifying] = useState(false);
    const [isHarvesting, setIsHarvesting] = useState(false);
    const [timeMultiplier, setTimeMultiplier] = useState(1);

    const currentBiome = useMemo(
        () => getBiomeForState(state),
        [state.currentLocationId, state.dynamicLocations, state.playerCell?.cellId, state.worldSeed]
    );
    const crafterResolution = useMemo(
        () => resolveCraftingCrafter(state, {
            selectedCharacter: state.characterSheetModal.character,
            allowCharacterSheetSelection: true,
        }),
        [state.party, state.characterSheetModal.character, state.characterSheetModal.isOpen]
    );

    // No fallbacks: without a party member there is nobody to make the skill
    // check, so the panel refuses the work instead of faking a flat roll.
    if (crafterResolution.status === 'no_crafter') {
        return (
            <div className="gathering-panel">
                <div className="gathering-header">
                    <h2>🌿 Herbalism &amp; Gathering</h2>
                    {onClose && <button className={`${BTN_FOCUS_VISIBLE} close-btn`} onClick={onClose}>×</button>}
                </div>
                <p className="gathering-empty">{NO_CRAFTER_MESSAGE}</p>
            </div>
        );
    }

    const crafter = crafterResolution.crafter;
    const selectedCatalogItem = selectedResource ? GATHERABLE_ITEMS[selectedResource.id] : undefined;

    const handleIdentify = () => {
        setIsIdentifying(true);
        setTimeout(() => {
            const result = attemptIdentification(crafter, currentBiome, timeMultiplier);
            setIdentificationResult(result);
            setIsIdentifying(false);
            setHarvestResults([]);
            setSelectedResource(null);
        }, 500); // Brief delay for UX
    };

    const handleHarvest = () => {
        if (!selectedResource || !selectedCatalogItem) return;

        const resource = selectedResource;
        const catalogItem = selectedCatalogItem;
        setIsHarvesting(true);
        setTimeout(() => {
            const result = attemptHarvest(crafter, resource, timeMultiplier);
            setHarvestResults(prev => [...prev, result]);

            // Add to inventory on success. GIVE_ITEM preserves the catalog
            // reagent identity and stack quantity. Generic ADD_ITEM assigns
            // fresh instance UUIDs, which the Alchemy Bench cannot count or
            // consume as recipe ingredients (same pattern as SalvageModal).
            if (result.success && result.yield > 0) {
                dispatch({
                    type: 'GIVE_ITEM',
                    payload: {
                        item: { ...catalogItem, id: resource.id, quantity: result.yield }
                    }
                });
            }

            setIsHarvesting(false);
        }, 500);
    };

    const getRarityColor = (rarity: string) => {
        switch (rarity) {
            case 'common': return 'var(--color-common, #aaa)';
            case 'uncommon': return 'var(--color-uncommon, #1eff00)';
            case 'rare': return 'var(--color-rare, #0070dd)';
            case 'very_rare': return 'var(--color-epic, #a335ee)';
            default: return '#fff';
        }
    };

    return (
        <div className="gathering-panel">
            <div className="gathering-header">
                <h2>🌿 Herbalism & Gathering</h2>
                {onClose && <button className={`${BTN_FOCUS_VISIBLE} close-btn`} onClick={onClose}>×</button>}
            </div>

            <div className="gathering-info">
                <div className="biome-indicator">
                    <span className="label">Current Biome:</span>
                    <span className="value">{currentBiome}</span>
                </div>

                <div className="time-selector">
                    <span className="label">Time Spent:</span>
                    <select value={timeMultiplier} onChange={(e) => setTimeMultiplier(Number(e.target.value))}>
                        <option value={1}>30 minutes (+0)</option>
                        <option value={2}>60 minutes (+3)</option>
                        <option value={3}>90 minutes (+6)</option>
                    </select>
                </div>
            </div>

            <div className="gathering-actions">
                <Button
                    variant="success"
                    className="w-full"
                    onClick={handleIdentify}
                    disabled={isIdentifying}
                >
                    {isIdentifying ? '🔍 Searching...' : '🔍 Search for Flora (Nature Check)'}
                </Button>
            </div>

            {identificationResult && (
                <div className={`identification-result ${identificationResult.success ? 'success' : 'failure'}`}>
                    <p className="result-message">{identificationResult.message}</p>

                    {identificationResult.success && (
                        <div className="identified-resources">
                            <h3>Identified Flora:</h3>
                            <div className="resource-list">
                                {identificationResult.identifiedResources.map(resource => (
                                    <button
                                        key={resource.id}
                                        className={`${BTN_FOCUS_VISIBLE} resource-item ${selectedResource?.id === resource.id ? 'selected' : ''}`}
                                        onClick={() => setSelectedResource(resource)}
                                        style={{ borderColor: getRarityColor(resource.rarity) }}
                                        title={resource.properties ? `Properties: ${resource.properties.join(', ')}` : ''}
                                    >
                                        <span className="resource-name">{resource.name}</span>
                                        <span className="resource-rarity" style={{ color: getRarityColor(resource.rarity) }}>
                                            {resource.rarity}
                                        </span>
                                        <span className="resource-dc">DC {resource.harvestDC}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            )}

            {selectedResource && (
                <div className="harvest-section">
                    <div className="selected-resource-info">
                        <h3>Selected: {selectedResource.name}</h3>
                        <p>Harvest DC: {selectedResource.harvestDC}</p>
                        <p>Expected Yield: {selectedResource.baseYield}</p>
                        {!selectedCatalogItem && (
                            <p className="harvest-unavailable" role="alert">
                                {selectedResource.name} has no item definition in the catalog and cannot be harvested.
                            </p>
                        )}
                    </div>

                    <Button
                        variant="action"
                        className="w-full mt-3"
                        onClick={handleHarvest}
                        disabled={isHarvesting || !selectedCatalogItem}
                    >
                        {isHarvesting ? '🌱 Harvesting...' : '🌱 Harvest (Herbalism Kit Check)'}
                    </Button>
                </div>
            )}

            {harvestResults.length > 0 && (
                <div className="harvest-results">
                    <h3>Harvest Log:</h3>
                    <ul>
                        {harvestResults.map((result, index) => (
                            <li key={index} className={result.success ? 'success' : 'failure'}>
                                {result.yieldMessage}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
};

export default GatheringPanel;
