/**
 * @file src/types/business.ts
 * Types for the business ownership and simulation system.
 * BusinessState: legacy stronghold-linked businesses.
 * WorldBusiness: standalone businesses with NPC or player ownership.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * CRITICAL CORE SYSTEM: Changes here ripple across the entire city.
 *
 * Last Sync: 07/11/2026, 07:27:11
 * Dependents: components/ActionPane/useActionGeneration.ts, components/DesignPreview/steps/PreviewEconCraft.tsx, components/Economy/CommerceDesk.tsx, components/Economy/LedgerBook.tsx, components/Economy/RealEstateModal.tsx, components/Economy/commerceDeskSelectors.ts, components/World3D/residentMarketDetour.ts, components/World3D/useResidentMarketLife.ts, data/economy/businessStock.ts, data/economy/businessTemplates.ts, hooks/actions/handleMerchantInteraction.ts, hooks/useBusinessAttendance.ts, services/dialogueService.ts, systems/economy/BusinessAcquisition.ts, systems/economy/BusinessManagement.ts, systems/economy/BusinessSimulation.ts, systems/economy/NpcBusinessManager.ts, systems/economy/businessAttendance.ts, systems/economy/businessMarketVisit.ts, systems/economy/businessStockLocations.ts, systems/economy/businessTradeAccounts.ts, systems/worldforge/bridge/groundChunkLoader.ts, systems/worldforge/bridge/groundProps.ts, systems/worldforge/bridge/townEconomy.ts, systems/worldforge/townsim/npcsForCell.ts, systems/worldforge/townsim/registerBurgMerchants.ts, systems/worldforge/townsim/shopLife.ts, systems/worldforge/townsim/townBusinessIdentity.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

export type BusinessType =
  | 'tavern'
  | 'smithy'
  | 'apothecary'
  | 'general_store'
  | 'trading_company'
  | 'mine'
  | 'farm'
  | 'enchanter_shop';

export interface BusinessMetrics {
  customerSatisfaction: number;   // 0-100
  reputation: number;             // 0-100 (local business reputation)
  competitorPressure: number;     // 0-100
  supplyChainHealth: number;      // 0-100
  staffEfficiency: number;        // 0-100 (derived from morale + skills)
}

export interface SupplyContract {
  id: string;
  goodCategory: string;           // 'iron', 'food', 'luxury', etc.
  supplierId: string;             // NPC or faction providing goods
  regionId: string;
  costPerUnit: number;
  unitsPerDay: number;
  reliabilityScore: number;       // 0-100, affected by trade route status
  tradeRouteId?: string;
}

export interface BusinessDailyReport {
  day: number;
  revenue: number;
  costs: number;
  profit: number;
  customersSatisfied: number;
  customersLost: number;
  supplyIssues: string[];
  competitorActions: string[];
  staffIssues: string[];
}

export interface BusinessState {
  strongholdId: string;           // Links to the parent stronghold
  businessType: BusinessType;
  metrics: BusinessMetrics;
  supplyContracts: SupplyContract[];
  dailyCustomers: number;
  priceMultiplier: number;        // Player-set markup (0.5 to 2.0)
  specialization?: string;
  competitorIds: string[];
  lastDailyReport: BusinessDailyReport;
}

// --- NPC Business Ownership & Acquisition ---

export type AcquisitionType = 'purchased' | 'coerced' | 'partnership' | 'faction_grant' | 'founded';

/** Standalone business with NPC or player ownership. Extends BusinessState. */
export interface WorldBusiness extends Omit<BusinessState, 'strongholdId'> {
  id: string;
  name: string;
  locationId: string;
  ownerId: string;                  // NPC ID or 'player'
  ownerType: 'npc' | 'player';
  strongholdId?: string;            // Optional — only if linked to a stronghold
  burgId?: number;                  // ID of the Azgaar burg/town if generated
  plotId?: number;                  // ID of the TownPlan building plot if generated

  /**
   * Persisted, owned shop inventory. Generated deterministically at registration
   * from `businessType` (see generateBusinessStock). When present, the merchant
   * browse flow builds its item list from this stock instead of an LLM call, and
   * purchases decrement quantities. Absent on simulation-only businesses (mines,
   * farms) that don't run a storefront.
   */
  stock?: BusinessStockEntry[];

  /** Optional additional physical stores of this SAME business's goods.
   * `stock` remains its shop shelves. Goods moved here are removed from those
   * shelves; neither a crate prop nor a family link creates inventory. Normal
   * play must admit the real holder/site before creating one of these records.
   * Older businesses omit this field and retain their existing shop behavior. */
  stockLocations?: Record<string, BusinessStockLocation>;

  /** Actual successful goods trades with the player, scoped to the resident
   * who owned the business at settlement. Absent means no recorded history,
   * not zero lifetime income. These totals are neither profit nor spendable
   * opening cash, and never backfill the abstract daily customer simulation. */
  tradeAccounts?: Record<string, BusinessTradeAccount>;

  /** One current/last real goods trip by this business's resident keeper.
   * Stock remains in the existing shop/carried/stall stores. A saved phase
   * grants no arrival or service without the current physical authority. */
  marketVisit?: BusinessMarketVisit;

  npcOwnerProfile?: NpcBusinessProfile;

  // Management tracking
  daysSinceManaged: number;
  managerId?: string;
  managerEfficiency: number;        // 0-100

  // Acquisition state
  acquisitionType?: AcquisitionType;
  partnershipTerms?: PartnershipTerms;
  foundedDay?: number;
}

/** Conserved proceeds and payments from observed goods settlements only.
 * Household identity survives shop succession; lastTrade is a bounded receipt
 * while integer-copper totals preserve all recorded settlements for this owner. */
export interface BusinessTradeAccount {
  ownerId: string;
  resident?: {burgId: number; memberId: string};
  receivedCopper: number;
  paidCopper: number;
  unitsSold: number;
  unitsBought: number;
  lastTrade: {itemId: string; direction: 'sale' | 'purchase'; amountCopper: number; servedById: string | null; at: string | null};
}

/**
 * A single line of persisted, owned shop stock: a catalog item id, how many are
 * on the shelf, and an optional flat GP price override. When `priceOverride` is
 * absent the sale price is derived at browse time from the item's base cost via
 * `calculatePrice` × the business's `priceMultiplier` (see businessStock.ts).
 */
export interface BusinessStockEntry {
  itemId: string;        // key into ALL_ITEMS
  quantity: number;      // units currently on the shelf (>= 0)
  priceOverride?: number; // optional flat GP price; bypasses the derived formula
}

/** A separately counted load or stall stock, owned by its enclosing business.
 * Identity is a household member key, never a generated roster array index.
 * These records do not themselves grant work, property access or trading. */
export interface BusinessStockLocation {
  kind: 'carried' | 'market_stall';
  holderMemberId: string;
  /** Recorded carrier/source prop identity; do not infer it from proximity. */
  sourceId: string;
  stock: BusinessStockEntry[];
}

export type BusinessMarketPhase = 'loading' | 'outbound' | 'setting_up' | 'trading'
  | 'packing' | 'inbound' | 'unloading' | 'complete' | 'held';

/** Accepted world metres, shared by the normal resident walking owner. */
export interface BusinessMarketPoint { xM: number; yM: number; zM: number }

/** A plain saved trip receipt, never a second NPC, shop or inventory.
 * The route and measured body retain the admission that prepared this visit;
 * live movement still checks support, doors and other bodies at every step.
 * Phase times use game-clock milliseconds, including dates before year 1970.
 * Receipts do not simulate customers, mint stock or award income. */
export interface BusinessMarketVisit {
  id: string;
  worldSeed: number;
  day: number;
  ownerId: string;
  holderMemberId: string;
  sourceId: string;
  sourceSignature: string;
  loadLocationId: string;
  stallLocationId: string;
  phase: BusinessMarketPhase;
  startedAt: number;
  phaseStartedAt: number;
  lastObservedAt: number;
  closesAt: number;
  returnBy: number;
  revision: number;
  position: BusinessMarketPoint;
  /** Last physically accepted facing; absent older trips keep their live facing. */
  facingY?: number;
  shopPosition: BusinessMarketPoint;
  stallPosition: BusinessMarketPoint;
  route: BusinessMarketPoint[];
  /** Original permission corridor, captured before the first live detour.
   * Further replanning cannot gradually widen access through its own routes. */
  admittedRoute?: BusinessMarketPoint[];
  /** Next physically reached waypoint; clock jumps cannot skip it. */
  routeIndex: number;
  walkMetersPerSecond: number;
  body: {
    radiusM: number;
    heightM: number;
    marginM?: number;
    footprint?: { minXM: number; maxXM: number; minZM: number; maxZM: number; yawRad: number };
  };
  capacityLb: number;
  personalLoadLb: number;
  /** The selected owned quantities, not a rolled market inventory. */
  load: Array<{ itemId: string; quantity: number; shelfQuantity: number }>;
  heldReason?: string;
}

export interface NpcBusinessProfile {
  businessSkill: number;            // 0-100
  willingnessToSell: number;        // 0-100, dynamic
  financialPressure: number;        // 0-100, rises when business loses money
  attachmentToShop: number;         // 0-100
  askingPriceMultiplier: number;    // 1.0-3.0x of calculated valuation
  daysUnprofitable: number;
}

export interface PartnershipTerms {
  partnerId: string;
  playerShare: number;              // 0-1
  partnerShare: number;             // 0-1
  partnerManages: boolean;
  investedByPlayer: number;
  investedByPartner: number;
  startDay: number;
  canBuyOut: boolean;
}

export interface BusinessValuation {
  baseValue: number;
  reputationModifier: number;
  locationModifier: number;
  contractValue: number;
  goodwillValue: number;
  totalValue: number;
}

export interface BusinessEvent {
  id: string;
  businessId: string;
  type: 'positive' | 'negative' | 'neutral';
  name: string;
  description: string;
  effects: {
    reputationChange?: number;
    goldChange?: number;
    customerSatisfactionChange?: number;
    supplyChainHealthChange?: number;
    staffEfficiencyChange?: number;
    durationDays?: number;
  };
  day: number;
}
