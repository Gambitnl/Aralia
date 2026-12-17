/**
 * @file EquipmentMannequin.tsx
 * This component displays a visual representation of character equipment slots.
 * It uses a "Paper Doll" layout with a background silhouette to provide context to the slots.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 31/10/2026, 12:14:17
 * Dependents: components/CharacterSheet/Overview/InventoryList.tsx, components/CharacterSheet/Overview/index.ts
 * Imports: 18 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * This file displays a visual paper-doll grid representing equipped item slots.
 *
 * It renders the center column of the character sheet overview, featuring:
 * - A background body silhouette behind 13 slots (Head, Neck, Torso, Ring1, Ring2, etc.).
 * - Colored borders and warnings to highlight proficiency mismatches (e.g. non-proficient armor/weapons).
 * - Stat indicators showing calculated weapon damage bonuses on slot hover.
 * - An active "Heritage Features" panel listing filtered unique, mechanically interesting traits for the character's race.
 *
 * Called by: CharacterSheetModal.tsx (Overview tab, column 2)
 * Depends on: custom SVG icons, dynamic slot wrappers, and character validation utilities.
 */

// ============================================================================
// Imports & Data Primitives
// ============================================================================
// Brings in React, standard icons, character validation logic, and defines the
// details of the 13 slots mapped to the paper doll silhouette grid.
// ============================================================================
import React, { Suspense, lazy, useMemo, useState } from 'react';
import { getDuelingDamageBonus } from '../../../utils/combat/fightingStyleDamage';
import { AlertTriangle, Box } from 'lucide-react';
import { PlayerCharacter, EquipmentSlotType, Item, ArmorCategory } from '../../../types';
import Tooltip from '../../ui/Tooltip';
import { recipeFromCharacter } from '../../../systems/entities3d/recipeFromCharacter';
import { generateEntityBlueprint } from '../../../systems/entities3d/generateEntityBlueprint';

const AppearancePreview3D = lazy(() => import('../../CharacterCreator/AppearancePreview3D'));

function canUseWebGl(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

class MannequinPreviewErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  state = { hasError: false };
  static getDerivedStateFromError(): { hasError: boolean } {
    return { hasError: true };
  }
  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center h-full text-xs text-gray-500 italic px-3 text-center">
          3D view unavailable on this renderer.
        </div>
      );
    }
    return this.props.children;
  }
}

// Import default icon components
import HeadIcon from '../../../assets/icons/HeadIcon';
import NeckIcon from '../../../assets/icons/NeckIcon';
import TorsoIcon from '../../../assets/icons/TorsoIcon';
import CloakIcon from '../../../assets/icons/CloakIcon';
import BeltIcon from '../../../assets/icons/BeltIcon';
import MainHandIcon from '../../../assets/icons/MainHandIcon';
import OffHandIcon from '../../../assets/icons/OffHandIcon';
import WristsIcon from '../../../assets/icons/WristsIcon';
import RingIcon from '../../../assets/icons/RingIcon';
import FeetIcon from '../../../assets/icons/FeetIcon';
import LegsIcon from '../../../assets/icons/LegsIcon';
import HandsIcon from '../../../assets/icons/HandsIcon';

// Import the new dynamic icon component
import DynamicMannequinSlotIcon from './DynamicMannequinSlotIcon';
import { isWeaponProficient, isWeaponMartial, isTwoHandedWeapon } from '../../../utils/character';
import { getCharacterMaxArmorProficiency, getArmorCategoryHierarchy, getAbilityModifierValue } from '../../../utils/character';
import { resolveItemAssetSrc, resolveItemVisual } from '../../../utils/visuals';

interface EquipmentMannequinProps {
  character: PlayerCharacter;
  onSlotClick?: (slot: EquipmentSlotType, item?: Item) => void;
  activeFilterSlot?: EquipmentSlotType | null;
  onAutoEquip?: () => void;
}

interface SlotDisplayInfo {
  id: EquipmentSlotType;
  label: string;
  defaultIcon: React.ReactElement<{ className?: string }>;
  gridArea: string;
  isArmorSlot?: boolean;
  isShieldSlot?: boolean;
  /**
   * Slots that hold a wielded weapon. Added alongside the existing armor/shield
   * flags so the paper doll stays the single source of truth for which item
   * kinds a slot accepts (see `slotAcceptsItem` below).
   */
  isWeaponSlot?: boolean;
}

const equipmentSlots: SlotDisplayInfo[] = [
  { id: 'Head', label: 'Head', defaultIcon: <HeadIcon />, gridArea: 'head', isArmorSlot: true },
  { id: 'Neck', label: 'Neck', defaultIcon: <NeckIcon />, gridArea: 'neck' },
  { id: 'Torso', label: 'Torso', defaultIcon: <TorsoIcon />, gridArea: 'torso', isArmorSlot: true },
  { id: 'Cloak', label: 'Cloak', defaultIcon: <CloakIcon />, gridArea: 'cloak' },
  { id: 'Belt', label: 'Belt', defaultIcon: <BeltIcon />, gridArea: 'belt' },
  { id: 'MainHand', label: 'Main Hand', defaultIcon: <MainHandIcon />, gridArea: 'mainhand', isWeaponSlot: true },
  { id: 'OffHand', label: 'Off Hand', defaultIcon: <OffHandIcon />, gridArea: 'offhand', isShieldSlot: true, isWeaponSlot: true },
  { id: 'Wrists', label: 'Wrists', defaultIcon: <WristsIcon />, gridArea: 'wrists', isArmorSlot: true },
  { id: 'Legs', label: 'Legs', defaultIcon: <LegsIcon />, gridArea: 'legs', isArmorSlot: true },
  { id: 'Hands', label: 'Hands', defaultIcon: <HandsIcon />, gridArea: 'hands', isArmorSlot: true },
  { id: 'Ring1', label: 'Ring 1', defaultIcon: <RingIcon />, gridArea: 'ring1' },
  { id: 'Ring2', label: 'Ring 2', defaultIcon: <RingIcon />, gridArea: 'ring2' },
  { id: 'Feet', label: 'Feet', defaultIcon: <FeetIcon />, gridArea: 'feet', isArmorSlot: true },
];

// ============================================================================
// Slot Compatibility Rules (weapon vs armor)
// ============================================================================
// Re-exported from `src/utils/character/slotCompatibility.ts` (GG-167) so that
// existing UI callers (`InventoryList.tsx`, tests) and the non-UI `EQUIP_ITEM`
// reducer share one pure, React-free definition of which item kinds a slot accepts.
// ============================================================================
export {
  WEAPON_SLOTS,
  ARMOR_SLOTS,
  SHIELD_SLOTS,
  slotAcceptsItem,
  slotRejectionReason,
} from '../../../utils/character/slotCompatibility';
// GG-378: shared button style and control roles.
import { Button } from '../../ui/Button';

/**
 * A subtle SVG silhouette to go behind the slots, giving context to the "empty" spaces.
 */
const MannequinSilhouette = () => (
  <svg
    viewBox="0 0 200 300"
    className="absolute inset-0 w-full h-full text-gray-800 opacity-50 pointer-events-none"
    preserveAspectRatio="xMidYMid meet"
  >
    <path
      fill="currentColor"
      d="M100,20 C115,20 125,35 125,50 C125,65 115,75 100,75 C85,75 75,65 75,50 C75,35 85,20 100,20 Z 
           M100,80 C130,80 150,90 160,110 L150,160 C145,170 135,170 130,160 L125,130 L125,200 C125,210 130,220 130,250 L125,290 L105,290 L105,220 L95,220 L95,290 L75,290 L70,250 C70,220 75,210 75,200 L75,130 L70,160 C65,170 55,170 50,160 L40,110 C50,90 70,80 100,80 Z"
    />
  </svg>
);

// ============================================================================
// Equipped Item Renderer Component
// ============================================================================
// Resolves and displays the correct icon, SVG, or custom image for an equipped item,
// failing gracefully with textual emojis if assets are missing.
// ============================================================================

const EquippedItemVisual: React.FC<{ item: Item }> = ({ item }) => {
  const [imgError, setImgError] = React.useState(false);
  const imgRef = React.useRef<HTMLImageElement>(null);
  const visual = resolveItemVisual(item);
  // Catalog paths are portable and relative. Resolve them against the same app
  // base used by InventoryList so nested Character Sheet routes request the
  // exact SVG that the backpack displayed before the item was equipped.
  const itemAssetSrc = resolveItemAssetSrc(visual.src);

  React.useEffect(() => {
    // A slot keeps this component mounted when one item replaces another. Let
    // the replacement asset try to load even if the prior image had failed.
    setImgError(false);
  }, [itemAssetSrc]);

  React.useEffect(() => {
    const img = imgRef.current;
    if (!img || !itemAssetSrc || imgError) return;
    const handleError = () => setImgError(true);
    img.addEventListener('error', handleError);
    return () => img.removeEventListener('error', handleError);
  }, [itemAssetSrc, imgError]);

  if (itemAssetSrc && !imgError) {
    return (
      <img
        ref={imgRef}
        src={itemAssetSrc}
        alt={visual.label}
        className="w-10 h-10 object-contain drop-shadow-md"
      />
    );
  }

  return (
    <span className="text-3xl filter drop-shadow-lg">
      {visual.fallbackContent}
    </span>
  );
};

// ============================================================================
// Main Equipment Mannequin Component
// ============================================================================
// Combines the background silhouette path, grid overlay of slot buttons, and
// displays character heritage traits in a bottom card.
// ============================================================================

const EquipmentMannequin: React.FC<EquipmentMannequinProps> = ({ character, onSlotClick, activeFilterSlot, onAutoEquip }) => {
  const [show3d, setShow3d] = useState(false);
  const webGlAvailable = useMemo(() => canUseWebGl(), []);
  const previewBlueprint = useMemo(
    () => (show3d ? generateEntityBlueprint(recipeFromCharacter(character)) : null),
    [show3d, character],
  );
  const characterMaxProficiencyLevel = getCharacterMaxArmorProficiency(character);
  const charMaxProficiencyValue = getArmorCategoryHierarchy(characterMaxProficiencyLevel.charAt(0).toUpperCase() + characterMaxProficiencyLevel.slice(1) as ArmorCategory);

  return (
    <div className="flex w-full max-w-full flex-col items-center font-quattrocento">
      <div className="flex flex-wrap items-center justify-center gap-3 mb-2">
        <h3 className="text-xl font-semibold text-amber-400 font-cinzel">Equipment</h3>
        <Button
          onClick={() => setShow3d((prev) => !prev)}
          type="button"
          variant={show3d ? 'primary' : 'secondary'}
          size="sm"
          className="min-h-11 gap-1.5"
          data-testid="equipment-3d-toggle"
          aria-pressed={show3d}
          aria-label={show3d ? 'Switch to Paper Doll equipment grid' : 'Switch to 3D character equipment preview'}
        >
          <Box size={14} />
          {show3d ? 'Paper Doll' : '3D View'}
        </Button>
        {onAutoEquip && (
          <Tooltip content="Automatically equips the best available gear from your inventory based on your proficiencies. Only items you are proficient with will be equipped.">
            <Button
              onClick={onAutoEquip}
              type="button" variant="success" size="sm" className="min-h-11"
              aria-label="Auto-equip best gear based on proficiencies"
            >
              ⚡ Auto-Equip
            </Button>
          </Tooltip>
        )}
      </div>

      {/* Mannequin Container */}
      {/* The paper-doll keeps its authored height while shrinking horizontally to fit narrow Character Sheet columns. */}
      <div
        data-testid="equipment-mannequin-frame"
        className="relative w-full max-w-[340px] h-[480px] bg-gray-900/50 rounded-xl border border-gray-700 shadow-2xl overflow-hidden"
      >
        {show3d && previewBlueprint ? (
          <div className="flex flex-col h-full w-full" data-testid="equipment-3d-viewer">
            <div className="relative flex-1 bg-gradient-to-b from-slate-900/80 to-gray-950">
              {webGlAvailable ? (
                <MannequinPreviewErrorBoundary>
                  <Suspense
                    fallback={
                      <div className="flex items-center justify-center h-full text-xs text-gray-500">
                        Loading 3D preview...
                      </div>
                    }
                  >
                    <AppearancePreview3D blueprint={previewBlueprint} />
                  </Suspense>
                </MannequinPreviewErrorBoundary>
              ) : (
                <div className="flex items-center justify-center h-full text-xs text-gray-400 px-3 text-center">
                  3D equipment preview requires WebGL.
                </div>
              )}
            </div>
            <div className="p-2 bg-gray-950/90 border-t border-gray-800 flex flex-wrap gap-1 justify-center max-h-24 overflow-y-auto">
              {equipmentSlots.map((slotInfo) => {
                const equippedItem = character.equippedItems[slotInfo.id];
                if (!equippedItem) return null;
                return (
                  <button
                    key={slotInfo.id}
                    type="button"
                    onClick={() => onSlotClick?.(slotInfo.id, equippedItem)}
                    title={`Click to unequip ${equippedItem.name} (${slotInfo.label})`}
                    className="text-[10px] px-2 py-0.5 rounded bg-amber-950/50 text-amber-200 border border-amber-700/50 hover:bg-red-950/60 hover:border-red-600/60 transition-colors"
                  >
                    {slotInfo.label}: {equippedItem.name}
                  </button>
                );
              })}
              {Object.keys(character.equippedItems).length === 0 && (
                <span className="text-[11px] text-gray-500 italic py-1">No gear currently equipped</span>
              )}
            </div>
          </div>
        ) : (
        <>

        {/* Background Silhouette */}
        <div className="absolute inset-0 flex items-center justify-center top-4">
          <MannequinSilhouette />
        </div>

        {/* Grid Overlay */}
        <div
          className="relative z-[var(--z-index-content-overlay-low)] grid gap-3 p-4 h-full place-items-center"
          style={{
            gridTemplateAreas: `
              ". head ."
              "cloak torso neck"
              "mainhand belt offhand"
              "wrists legs hands"
              "ring1 feet ring2"
            `,
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gridTemplateRows: 'auto auto auto auto auto',
          }}
        >
          {equipmentSlots.map(slotInfo => {
            const equippedItem = character.equippedItems?.[slotInfo.id];
            const isActiveFilter = activeFilterSlot === slotInfo.id || (activeFilterSlot && ['Ring1', 'Ring2'].includes(activeFilterSlot) && ['Ring1', 'Ring2'].includes(slotInfo.id));
            let slotStyle = "bg-black/60 border-gray-700 shadow-inner"; // Default empty slot style
            let iconColor = "text-gray-600";
            let proficiencyMismatch = false;
            let mismatchReason = '';
            let damageDisplay: string | null = null;

            // Logic for checking item status
            if (equippedItem) {
              slotStyle = "bg-gray-800 border-amber-600/70 shadow-md"; // Equipped style
              iconColor = "text-gray-300";

              if (equippedItem.type === 'armor') {
                if (slotInfo.isShieldSlot && equippedItem.armorCategory === 'Shield') {
                  if (!character.class.armorProficiencies.map(p => p.toLowerCase()).includes('shields')) {
                    proficiencyMismatch = true;
                    mismatchReason = 'Not proficient with shields.';
                  }
                } else if (slotInfo.isArmorSlot && equippedItem.armorCategory) {
                  const itemProficiencyValue = getArmorCategoryHierarchy(equippedItem.armorCategory);
                  if (itemProficiencyValue > charMaxProficiencyValue) {
                    proficiencyMismatch = true;
                    mismatchReason = `Character max proficiency is ${characterMaxProficiencyLevel}, item requires ${equippedItem.armorCategory}.`;
                  }
                }
              } else if (equippedItem.type === 'weapon') {
                if (equippedItem.damageDice) {
                  const { finalAbilityScores } = character;
                  const strMod = getAbilityModifierValue(finalAbilityScores.Strength);
                  const dexMod = getAbilityModifierValue(finalAbilityScores.Dexterity);

                  const isRanged = equippedItem.properties?.includes('Ammunition');
                  const hasFinesse = equippedItem.properties?.includes('Finesse');

                  let abilityMod = strMod;
                  if (isRanged && !hasFinesse) {
                    abilityMod = dexMod;
                  } else if (hasFinesse) {
                    abilityMod = Math.max(strMod, dexMod);
                  }

                  // Match the same owned-style and held-weapon rule as combat.
                  abilityMod += getDuelingDamageBonus(character, equippedItem);
                  const bonusString = abilityMod !== 0 ? ` ${abilityMod > 0 ? '+' : '−'} ${Math.abs(abilityMod)}` : '';
                  damageDisplay = `${equippedItem.damageDice}${bonusString}`;
                }

                // Check weapon proficiency
                // Per 2024 PHB / 5e rules: Non-proficient = no proficiency bonus to attack rolls, no weapon mastery properties.
                const isProficient = isWeaponProficient(character, equippedItem);
                if (!isProficient) {
                  proficiencyMismatch = true;
                  // Use helper to determine type for display
                  const weaponType = isWeaponMartial(equippedItem) ? 'Martial weapons' : 'Simple weapons';
                  mismatchReason = `Not Proficient — No Proficiency Bonus to Attacks. Not proficient with ${weaponType}. Cannot add proficiency bonus to attack rolls or use weapon mastery.`;
                }
              }

              // Apply warning red styling if character is not proficient with the equipped weapon
              if (proficiencyMismatch) {
                slotStyle = "bg-red-900/20 border-red-500 ring-1 ring-red-500";
              }
            }

            // Highlight active filter slot
            if (isActiveFilter && !equippedItem) {
              slotStyle = "bg-sky-900/40 border-sky-500 ring-2 ring-sky-500 shadow-lg shadow-sky-500/50";
              iconColor = "text-sky-400";
            }

            const buttonTitle = equippedItem
              ? `${equippedItem.name} (In ${slotInfo.label})${proficiencyMismatch ? ` - Proficiency Mismatch! ${mismatchReason}` : ''}${damageDisplay ? ` | Damage: ${damageDisplay}` : ''}${onSlotClick ? ' - Unequip' : ''}`
              : `Empty ${slotInfo.label} Slot (Max Armor: ${characterMaxProficiencyLevel})${onSlotClick ? ' - Filter' : ''}`;

            return (
              <Tooltip key={slotInfo.id} content={buttonTitle}>
                <button
                  onClick={() => onSlotClick?.(slotInfo.id, equippedItem)}
                  style={{ gridArea: slotInfo.gridArea }}
                  className={`
                    relative flex flex-col items-center justify-center
                    w-full max-w-20 aspect-square rounded-lg border-2
                    transition-all duration-200
                    ${slotStyle}
                    ${onSlotClick && equippedItem ? 'hover:border-amber-400 hover:shadow-[0_0_10px_rgba(251,191,36,0.3)] cursor-pointer' : ''}
                    ${onSlotClick && !equippedItem ? 'hover:border-sky-500 hover:bg-sky-900/20 cursor-pointer' : ''}
                    ${!onSlotClick ? 'cursor-default' : ''}
                  `}
                  aria-label={buttonTitle}
                  disabled={!onSlotClick && !equippedItem}
                >
                  {/* Inner content container */}
                  <div className="w-full h-full p-2 flex flex-col items-center justify-center overflow-hidden">
                    {equippedItem ? (
                      <EquippedItemVisual item={equippedItem} />
                    ) : (
                      <div className={`w-8 h-8 sm:w-10 sm:h-10 opacity-40 ${iconColor}`}>
                        <DynamicMannequinSlotIcon
                          characterProficiency={characterMaxProficiencyLevel}
                          slotType={slotInfo.id}
                          fallbackIcon={slotInfo.defaultIcon}
                        />
                      </div>
                    )}
                  </div>

                  {/* Slot Label (Bottom Right) */}
                  {!equippedItem && (
                    <span className="absolute bottom-1 right-1 text-[9px] text-gray-600 uppercase font-bold tracking-wider pointer-events-none">
                      {slotInfo.label}
                    </span>
                  )}

                  {/* Proficiency Mismatch Warning Badge (Top-Right) */}
                  {proficiencyMismatch && (
                    <span
                      className="absolute -top-1.5 -right-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-red-600 border border-red-400 text-white shadow-sm z-10"
                      aria-label="Not Proficient"
                    >
                      <AlertTriangle size={10} />
                    </span>
                  )}

                  {/* Stats Overlay (if equipped) */}
                  {damageDisplay && (
                    <div className="absolute -bottom-2 bg-black/80 text-amber-300 text-[10px] px-1.5 py-0.5 rounded border border-amber-900/50 shadow-sm font-mono">
                      {damageDisplay}
                    </div>
                  )}
                </button>
              </Tooltip>
            );
          })}
        </div>
        </>
        )}
      </div>
    </div>
  );
};

export default EquipmentMannequin;
