# Economy and commerce ownership

Board task: agora-0519.7 (campaign agora-0519). 2026-12-16, hitagi-commerce-inventory.
Read-only research. No source file was changed.
Planning surfaces: public/planmap/topics.json:4317 (economy transaction scope); docs/projects/gameplay-flow/GAPS.md:1063 and GF-G70; docs/architecture/domains/items-trade-inventory.md; docs/architecture/domains/town-map.md:1335.

## 1. Verdict

There is one seeded daily route writer and a separate live investment score calculator, not two live route schedulers. The screens have overlapping names but separate roles. Keep the route writer and source-qualified merchant transactions authoritative; clarify displayed base values versus investment quotes before any consolidation.

## 2. Inventory

| Owner | Role and reachability |
| --- | --- |
| src/systems/economy/TradeRouteManager.ts:38,55 | Seeds canonical rows from src/data/tradeRoutes.ts and updates saved route status, day count and events with seeded draws. |
| src/systems/economy/TradeRouteSystem.ts:28,89,116,131 | Pure event/region score and risk helpers, plus legacy route creation and unseeded caravan simulation. Only profitability has a tracked production caller. |
| src/systems/economy/InvestmentManager.ts:43,125 | Settles economy investments against the same saved route facts and an event-adjusted profitability score. |
| src/systems/world/WorldEventManager.ts:615,679 | Canonical daily route mutation and regional wealth/inflation scheduling. |
| src/state/reducers/worldReducer.ts:762,800,872 | Advances player enterprises, world/NPC businesses and investments as distinct records; tick is the shared boundary, not a second route owner. |
| src/systems/economy/BusinessSimulation.ts:33,144; NpcBusinessManager.ts:210,341; RegionalEconomySystem.ts:16,83,120 | Enterprise simulation, NPC businesses, and region pricing/wealth; three distinct scopes. |
| src/state/reducers/economyReducer.ts:40,179,267,281,312 | Investment/loan and business-record writes; mobile stock visits and debit are explicit actions. |
| src/state/reducers/merchantTransactions.ts:42,88; src/systems/economy/businessTradeAccounts.ts:46,55; partyFunds.ts:49,58 | Merchant purchase/sale, business-local account settlement, and spendable party funds are distinct transaction layers. |
| src/utils/economy/economyUtils.ts:319; marketEvents.ts; src/data/economy/regions.ts | Region and event price modifiers and authored inputs, not inventory writers. |
| src/components/layout/GameModals.tsx:734,1038,1075,1122,1134 | Actual mounts: MerchantModal, TradeRouteDashboard, CommerceDesk, ShopModal, TradeRouteModal. Also mounts ledger, courier, bank, and real estate from their own modal flags. |
| src/services/lootService.ts; src/hooks/combat/useCombatOutcome.ts:9 | Loot roll/reward generation, not stock, route or wallet ownership. |

## 3. Findings

1. **One live writer, separate live score.** WorldEventManager.ts:615 invokes the seeded route transition. TradeRouteManager.ts:92–109 uses persistent route.riskLevel and route.profitability as baseline inputs and applies elapsed-day probability. InvestmentManager.ts:125 independently scores that saved route from region imports/exports, events and stored risk through TradeRouteSystem.ts:28–84. No tracked production callers for TradeRouteSystem.createRoute or simulateCaravan; the latter's Math.random at :133 is not the daily route roller. Do not remove the live score along with legacy helpers.
2. **The score and the route-state update intentionally answer different questions.** InvestmentManager.ts:125 supplies active events while TradeRouteManager.ts:92–109 derives risks from base route metrics, then writes visible transition/news. src/components/layout/GameModals.tsx:1038–1042 sends saved routes and events to the dashboard. Passing events to the monitor does not make its route values investment quotes: TradeRouteDashboard.tsx:108 renders RouteCard without events; RouteCard.tsx:73–92 shows saved risk and profit; InvestmentBoard.tsx:124 labels the same saved score “Profit potential”. The Iron Way follow-up fixture (TradeRouteQuoteProvenance.test.tsx) shows 40% risk and 50% saved profit with or without a typed +50% weapon Shortage. The seeded route stays Active, day 1. The arrival score instead changes from 67 to 72, and the same 100 GP seeded investment settles to 203.56 vs 214.62 GP. This is ambiguous wording, not two route mutations or an investment return guarantee. Prefer “Base profitability score” and explain valuation varies at arrival, rather than changing the math.
3. **Stock, funding, and income do not have interchangeable authority.** BusinessSimulation.ts:144 and NpcBusinessManager.ts:341 return disjoint record updates to worldReducer.ts:762/800. Economy state handles risk/loans and stock movement, while partyFunds.ts:49/58 owns party tender conversion, merchantTransactions.ts:42/88 admits physical purchase/sale, and businessTradeAccounts.ts:55 credits/debits one source-owned account. Combining them by changing a shared gold number would lose inventory/copper/account provenance.
4. **Mercantile UI overlaps at navigation and intent, not wholesale authority.** MerchantModal.tsx:136–138,238,256 uses party funds and merchant identity for physical trade. ShopModal.tsx:139,153 also dispatches BUY_ITEM/SELL_ITEM but is mounted by its own flag and does not thereby establish a physical contact, verified shop funding, or an active player entry path. Exact symbol search for TOGGLE_SHOP_MODAL and TOGGLE_TRADE_ROUTE_MODAL found registration/reducer/modal close, but no normal caller in tracked source. Do not delete; keep as unqualified surfaces until intentionally proven or parked. CommerceDesk.tsx:185 opens the route monitor, rather than replacing it with a checkout. Dashboard, bank/ledger/courier and merchant checkout are distinct player intents.
5. **Current proof supports narrow checks, not a blanket economy lifecycle claim.** TradeRouteManager.test.ts exercises seeded transitions; TradeRouteSystem.test.ts covers event-adjusted score and risk in isolation; merchantTransactions.test.ts:56–92 covers stale/replayed transaction and provenance refusal. Prior native trade evidence is separately recorded in the domain and GF-G70; this packet ran no browser or transactions.

## 4. Decisions for Remy

- Keep separate base metrics and investment quotes (recommended), or redesign daily transition risk to consume event-adjusted risk. The latter alters economic pacing and requires seed/replay and save compatibility proof, not an incidental renaming.
- Keep Commerce Desk as navigation and MerchantModal as contact-qualified checkout (recommended). Before pruning ShopModal or TradeRouteModal, decide whether to park them or deliberately expose distinct logistics/retail intents. Re-exposure needs source, pricing, stock and money parity, not a toggle alone.

## 5. Follow-up work filed on the board

| Task | Title | Change | Evidence |
| --- | --- | --- | --- |
| agora-0519.48 | Prove trade-route score ownership before wiring volatile quotes | Compare immutable base metrics, investment quote and rendered values against one typed event; pin seeded status behavior before proposing wiring. | Findings 1–2. |

## 6. Workflow gaps filed on the board

None.

## 7. Filed artifacts

This findings report. No Plan Map, gap registry, runtime, browser, or save edits.
