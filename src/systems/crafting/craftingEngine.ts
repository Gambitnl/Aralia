// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 04/08/2026, 01:59:56
 * Dependents: components/Crafting/AlchemyBenchPanel.tsx, components/Crafting/alchemyBenchSelectors.ts, systems/crafting/batchCrafting.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * @file src/systems/crafting/craftingEngine.ts
 * Core engine for checking recipe requirements and executing crafting.
 * Enhanced with quality tiers, time advancement, and recipe discovery.
 */
import { Item, PlayerCharacter } from '../../types';
import { ALL_ITEMS } from '../../data/items';
import { CraftingRecipe, CraftingTool, ALL_RECIPES } from './alchemyRecipes';
import { rollDice } from '../dice/rollers';
import type { CraftingBenchAction } from '../../state/actionTypes';
import { rollAbilityCheck } from '../../utils/character/checkUtils';
import {
    determineCraftingQuality,
    CraftingQuality,
    QualityResult,
    CrafterProgression,
    XP_REWARDS,
    addCraftingXP
} from './crafterProgression';

export interface IngredientStatus {
    itemId: string;
    name: string;
    required: number;
    available: number;
    isSatisfied: boolean;
}

export interface RecipeCraftability {
    recipe: CraftingRecipe;
    canCraft: boolean;
    hasAllIngredients: boolean;
    hasEnoughGold: boolean;
    hasTool: boolean;
    isKnown: boolean;
    ingredientStatuses: IngredientStatus[];
    missingGold: number;
}

export interface CraftingResult {
    success: boolean;
    roll: number;
    rawRoll: number; // The d20 roll before modifiers
    dc: number;
    message: string;
    outputItem?: { itemId: string; quantity: number };
    materialsConsumed: boolean;
    goldSpent: number;
    quality: CraftingQuality;
    qualityResult: QualityResult;
    xpGained: number;
    timeSpentMinutes: number;
    isNat20: boolean;
    isNat1: boolean;
    modifiersApplied?: { source: string; value: number }[];
}

// Crafting time in minutes per workday
const MINUTES_PER_WORKDAY = 480; // 8 hours

/**
 * Resolves a crafted output id the same way ADD_ITEM does in characterReducer.
 * A successful craft must resolve to a grantable catalog item before any
 * material, gold or time cost is charged.
 */
export function resolveCraftingOutputItem(itemId: string): Item | undefined {
    return ALL_ITEMS[itemId] ?? Object.values(ALL_ITEMS).find(item => item.id === itemId);
}

/**
 * Returns why a recipe output cannot be granted, or null when it is grantable.
 */
export function getCraftingOutputUnavailableMessage(recipe: CraftingRecipe): string | null {
    if (resolveCraftingOutputItem(recipe.outputItemId)) {
        return null;
    }
    return `Cannot craft: output item "${recipe.outputItemId}" is not in the item catalog.`;
}

/**
 * Counts matching inventory rows for older callers that still want entry count.
 */
export function countItemInInventory(inventory: Item[], itemId: string): number {
    return inventory.filter(item => item.id === itemId).length;
}

/**
 * Counts the full stack quantity for a specific item.
 * Craftability needs this version so a single stacked row can satisfy the full recipe demand.
 */
function countItemQuantityInInventory(inventory: Item[], itemId: string): number {
    return inventory.reduce((total, item) => {
        if (item.id !== itemId) {
            return total;
        }

        return total + (item.quantity ?? 1);
    }, 0);
}

/**
 * Checks if a specific recipe can be crafted with the current resources.
 */
export function checkRecipeCraftability(
    recipe: CraftingRecipe,
    inventory: Item[],
    gold: number,
    toolProficiencies: string[] = [],
    knownRecipes?: Set<string>
): RecipeCraftability {
    // RALPH: Validates all constraints: Tools, Knowledge, Money, Materials.
    // This is a "dry run" used by UI to enable/disable buttons.

    // Check tool proficiency
    // RALPH: Fuzzy string matching for tools is brittle but flexible for now.
    const toolMap: Record<CraftingTool, string> = {
        'alchemist_supplies': "Alchemist's Supplies",
        'herbalism_kit': 'Herbalism Kit',
        'poisoners_kit': "Poisoner's Kit"
    };
    const requiredTool = toolMap[recipe.toolRequired];
    const hasTool = toolProficiencies.some(
        t => t.toLowerCase().includes(recipe.toolRequired.replace('_', ' ')) ||
            t.toLowerCase().includes(requiredTool.toLowerCase())
    );

    // Check if recipe is known (if discovery system is active)
    const isKnown = knownRecipes ? knownRecipes.has(recipe.id) : true;

    // Check gold
    const hasEnoughGold = gold >= recipe.goldCost;
    const missingGold = hasEnoughGold ? 0 : recipe.goldCost - gold;

    // Check ingredients
    const ingredientStatuses: IngredientStatus[] = recipe.ingredients.map(req => {
        const available = countItemQuantityInInventory(inventory, req.itemId);
        return {
            itemId: req.itemId,
            name: req.name || req.itemId,
            required: req.quantity,
            available,
            isSatisfied: available >= req.quantity
        };
    });

    const hasAllIngredients = ingredientStatuses.every(s => s.isSatisfied);
    const canCraft = hasAllIngredients && hasEnoughGold && isKnown;

    return {
        recipe,
        canCraft,
        hasAllIngredients,
        hasEnoughGold,
        hasTool,
        isKnown,
        ingredientStatuses,
        missingGold
    };
}

/**
 * Gets all recipes and their craftability status.
 */
export function getAllRecipeCraftability(
    inventory: Item[],
    gold: number,
    toolProficiencies: string[] = [],
    filterTool?: CraftingTool,
    knownRecipes?: Set<string>,
    showUnknown: boolean = true
): RecipeCraftability[] {
    let recipes = filterTool
        ? ALL_RECIPES.filter(r => r.toolRequired === filterTool)
        : ALL_RECIPES;

    // Optionally filter to only known recipes
    if (!showUnknown && knownRecipes) {
        recipes = recipes.filter(r => knownRecipes.has(r.id));
    }

    return recipes.map(recipe =>
        checkRecipeCraftability(recipe, inventory, gold, toolProficiencies, knownRecipes)
    );
}

/**
 * Calculates crafting time in minutes.
 */
export function calculateCraftingTime(recipe: CraftingRecipe): number {
    return recipe.craftingDays * MINUTES_PER_WORKDAY;
}

/**
 * Attempts to craft a recipe with the enhanced quality system.
 * Returns the result including quality tier and XP gained.
 */
export function attemptCrafting(
    recipe: CraftingRecipe,
    crafterModifier: number,
    inventory: Item[],
    gold: number,
    progression?: CrafterProgression,
    crafter?: PlayerCharacter
): CraftingResult {
    // First, verify we can craft
    const craftability = checkRecipeCraftability(
        recipe,
        inventory,
        gold,
        [],
        progression?.knownRecipes
    );

    const timeSpentMinutes = calculateCraftingTime(recipe);

    if (!craftability.canCraft) {
        let failMessage = 'Cannot craft: ';
        if (!craftability.isKnown) failMessage += 'Recipe not yet discovered. ';
        else if (!craftability.hasEnoughGold) failMessage += `Need ${recipe.goldCost} GP. `;
        else if (!craftability.hasAllIngredients) failMessage += 'Missing ingredients. ';

        return {
            success: false,
            roll: 0,
            rawRoll: 0,
            dc: recipe.craftingDC,
            message: failMessage,
            materialsConsumed: false,
            goldSpent: 0,
            quality: 'ruined',
            qualityResult: determineCraftingQuality(0, recipe.craftingDC, false, false),
            xpGained: 0,
            timeSpentMinutes: 0,
            isNat20: false,
            isNat1: false
        };
    }

    const outputUnavailableMessage = getCraftingOutputUnavailableMessage(recipe);
    if (outputUnavailableMessage) {
        return {
            success: false,
            roll: 0,
            rawRoll: 0,
            dc: recipe.craftingDC,
            message: outputUnavailableMessage,
            materialsConsumed: false,
            goldSpent: 0,
            quality: 'ruined',
            qualityResult: determineCraftingQuality(0, recipe.craftingDC, false, false),
            xpGained: 0,
            timeSpentMinutes: 0,
            isNat20: false,
            isNat1: false
        };
    }

    // Roll the crafting check: d20 + modifier + progression bonus
    // RALPH: Core mechanics loop.
    // Roll = d20 + Stat + Progression Bonus.
    let totalRoll: number;
    let rawRoll: number;
    let modifiersApplied: { source: string; value: number }[] | undefined;

    const progressionBonus = progression?.bonusModifier || 0;

    if (crafter) {
        // Use unified rollAbilityCheck to capture racial intuition (e.g. Mark of Making)
        // We pass the externalModifier to account for location bonuses and progression bonuses
        // that aren't part of the base character stats.
        const checkResult = rollAbilityCheck(crafter, 'Intelligence', 'Arcana', {
            externalModifier: progressionBonus + (crafterModifier - Math.floor(((crafter.abilityScores?.Intelligence || 10) - 10) / 2) - (crafter.proficiencyBonus || 2))
        });
        totalRoll = checkResult.total;
        rawRoll = checkResult.roll;
        modifiersApplied = checkResult.modifiersApplied;
    } else {
        rawRoll = rollDice('1d20');
        totalRoll = rawRoll + crafterModifier + progressionBonus;
    }

    const isNat20 = rawRoll === 20;
    const isNat1 = rawRoll === 1;

    // Determine quality based on roll
    // RALPH: Success isn't binary. Quality tiers (flawed, standard, masterwork) affect yield/xp.
    const qualityResult = determineCraftingQuality(totalRoll, recipe.craftingDC, isNat20, isNat1);
    const quality = qualityResult.quality;

    // Materials are consumed regardless (unless crafting wasn't attempted)
    // RALPH: "Risk" factor - failure still costs mats/gold.
    const materialsConsumed = true;
    const goldSpent = recipe.goldCost;

    // Calculate output quantity with quality multiplier
    const baseQuantity = recipe.outputQuantity;
    const finalQuantity = Math.floor(baseQuantity * qualityResult.quantityMultiplier);

    // Calculate XP reward
    let xpGained = XP_REWARDS.failure;
    if (quality !== 'ruined') {
        const rarityXp = XP_REWARDS[`${recipe.rarity}_success` as keyof typeof XP_REWARDS] || 10;
        xpGained = typeof rarityXp === 'number' ? rarityXp : 10;

        if (quality === 'masterwork') xpGained += XP_REWARDS.masterwork_bonus;
        if (quality === 'legendary') xpGained += XP_REWARDS.legendary_bonus;
    }

    // Build result message
    let message = '';
    if (isNat20) {
        message = `🎲 NATURAL 20! `;
    } else if (isNat1) {
        message = `💀 CRITICAL FAILURE! `;
    }

    message += `Roll: ${totalRoll} (${rawRoll}+${totalRoll - rawRoll}) vs DC ${recipe.craftingDC}. `;
    message += qualityResult.description;

    if (quality !== 'ruined') {
        message += ` Created ${finalQuantity}x ${recipe.name}.`;
        if (quality === 'flawed') {
            message += ' (50% effectiveness)';
        }
    }

    const success = quality !== 'ruined';

    return {
        success,
        roll: totalRoll,
        rawRoll,
        dc: recipe.craftingDC,
        message,
        outputItem: success ? {
            itemId: recipe.outputItemId,
            quantity: finalQuantity
        } : undefined,
        materialsConsumed,
        goldSpent,
        quality,
        qualityResult,
        xpGained,
        timeSpentMinutes,
        isNat20,
        isNat1,
        modifiersApplied
    };
}

/**
 * Generates the dispatch actions needed to consume ingredients, gold, and advance time.
 */
export function generateCraftingActions(
    recipe: CraftingRecipe,
    result: CraftingResult
): CraftingBenchAction[] {
    const actions: CraftingBenchAction[] = [];

    // Fail-safe: never charge materials, gold or time for a successful craft
    // whose output cannot be resolved to a grantable catalog item.
    if (result.success) {
        if (getCraftingOutputUnavailableMessage(recipe)) return actions;
        if (!result.outputItem || !resolveCraftingOutputItem(result.outputItem.itemId)) {
            return actions;
        }
    }

    // Consume ingredients
    if (result.materialsConsumed) {
        for (const ingredient of recipe.ingredients) {
            actions.push({
                type: 'REMOVE_ITEM',
                payload: { itemId: ingredient.itemId, count: ingredient.quantity }
            });
        }
    }

    // Deduct gold
    if (result.goldSpent > 0) {
        actions.push({
            type: 'MODIFY_GOLD',
            payload: { amount: -result.goldSpent }
        });
    }

    // Advance time (crafting takes time!)
    if (result.timeSpentMinutes > 0) {
        actions.push({
            type: 'ADVANCE_TIME',
            payload: { seconds: result.timeSpentMinutes * 60 }
        });
    }

    // Add output item on success (flawed items still produce output)
    if (result.success && result.outputItem) {
        actions.push({
            type: 'ADD_ITEM',
            payload: { itemId: result.outputItem.itemId, count: result.outputItem.quantity }
        });
    }

    return actions;
}

/**
 * Updates crafter progression after a crafting attempt.
 */
export function updateProgressionAfterCraft(
    progression: CrafterProgression,
    result: CraftingResult
): CrafterProgression {
    // Update stats
    const newStats = { ...progression.stats };
    newStats.totalCrafted++;

    if (result.success) {
        newStats.successfulCrafts++;
        if (result.quality === 'masterwork') newStats.masterworkCrafts++;
        if (result.quality === 'legendary') newStats.legendaryRolls++;
    } else {
        newStats.failedCrafts++;
        if (result.quality === 'ruined') newStats.ruinedMaterials++;
    }

    // Add XP
    let updatedProgression = {
        ...progression,
        stats: newStats
    };

    if (result.xpGained > 0) {
        updatedProgression = addCraftingXP(updatedProgression, result.xpGained);
    }

    return updatedProgression;
}

/**
 * Gets a summary of craftable vs non-craftable recipes for UI display.
 */
export function getCraftingSummary(
    inventory: Item[],
    gold: number,
    toolProficiencies: string[] = [],
    knownRecipes?: Set<string>
): {
    craftable: number;
    total: number;
    known: number;
    byRarity: Record<string, { craftable: number; total: number }>
} {
    const all = getAllRecipeCraftability(inventory, gold, toolProficiencies, undefined, knownRecipes);

    const byRarity: Record<string, { craftable: number; total: number }> = {
        common: { craftable: 0, total: 0 },
        uncommon: { craftable: 0, total: 0 },
        rare: { craftable: 0, total: 0 },
        very_rare: { craftable: 0, total: 0 }
    };

    let craftable = 0;
    let known = 0;

    for (const status of all) {
        byRarity[status.recipe.rarity].total++;
        if (status.isKnown) known++;
        if (status.canCraft) {
            craftable++;
            byRarity[status.recipe.rarity].craftable++;
        }
    }

    return {
        craftable,
        total: all.length,
        known,
        byRarity
    };
}

/**
 * Gets the quality color for UI display.
 */
export function getQualityColor(quality: CraftingQuality): string {
    switch (quality) {
        case 'ruined': return '#ff4444';
        case 'flawed': return '#ff9944';
        case 'standard': return '#aaaaaa';
        case 'masterwork': return '#44aaff';
        case 'legendary': return '#ffaa00';
        default: return '#ffffff';
    }
}

/**
 * Gets the quality icon for UI display.
 */
export function getQualityIcon(quality: CraftingQuality): string {
    switch (quality) {
        case 'ruined': return '💔';
        case 'flawed': return '⚠️';
        case 'standard': return '✓';
        case 'masterwork': return '⭐';
        case 'legendary': return '🌟';
        default: return '?';
    }
}
