import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { INITIAL_TRADE_ROUTES } from '@/data/tradeRoutes';
import { processAllInvestments } from '@/systems/economy/InvestmentManager';
import { processDailyRoutes } from '@/systems/economy/TradeRouteManager';
import { TradeRouteSystem } from '@/systems/economy/TradeRouteSystem';
import { MarketEventType, type PlayerInvestment } from '@/types/economy';
import { createMockGameState } from '@/utils/core';
import type { EnrichedMarketEvent } from '@/utils/economy/marketEvents';
import { SeededRandom } from '@/utils/random';
import TradeRouteDashboard from '../TradeRouteDashboard';
import CommerceDesk from '../../Economy/CommerceDesk';
import InvestmentBoard from '../../Economy/InvestmentBoard';

const context = vi.hoisted(() => ({state: {} as ReturnType<typeof createMockGameState>, dispatch: vi.fn()}));
vi.mock('@/state/GameContext', () => ({ useGameState: () => context }));

vi.mock('../../ui/WindowFrame', () => ({
    WindowFrame: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

const route = { ...INITIAL_TRADE_ROUTES.find(row => row.id === 'route_iron_way')! };
const shortage: EnrichedMarketEvent = {
    id: 'contract-weapon-shortage',
    type: MarketEventType.SHORTAGE,
    name: 'Weapon shortage',
    description: 'A controlled change to the value of weapons only.',
    affectedCategories: ['weapon'],
    priceModifier: 1.5,
    intensity: 1,
    startTime: 0,
    duration: 10,
};
const caravan: PlayerInvestment = {
    id: 'contract-caravan', type: 'caravan', tradeRouteId: route.id, principalGold: 100,
    currentValue: 100, startDay: 0, durationDays: 1, riskLevel: route.riskLevel,
    status: 'active', lastUpdateDay: 0,
};
const baseState = createMockGameState();
const economyWith = (marketEvents: EnrichedMarketEvent[]) => ({
    ...baseState.economy, tradeRoutes: [route], marketEvents,
});
const rng = () => new SeededRandom(424242);

describe('The Iron Way trade route score provenance', () => {
    it('shows the same persisted meters even while the Market Events view shows a typed shortage', () => {
        const monitor = (marketEvents: EnrichedMarketEvent[]) =>
            <TradeRouteDashboard tradeRoutes={[route]} marketEvents={marketEvents} onClose={() => {}} />;
        const view = render(monitor([]));
        fireEvent.click(screen.getByRole('button', { name: 'Routes (1)' }));
        const readCard = () => within(screen.getByRole('heading', { name: route.name }).parentElement!.parentElement!);
        for (const value of ['Risk', '40%', 'Base profitability score', '50/100']) expect(readCard().getByText(value)).toBeVisible();

        view.rerender(monitor([shortage]));
        for (const value of ['Risk', '40%', 'Base profitability score', '50/100']) expect(readCard().getByText(value)).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: 'Market Events (1)' }));
        expect(screen.getByText('Weapon shortage')).toBeVisible();
    });

    it('labels the same base score in the Commerce Desk before opening investments', () => {
        context.state = {...baseState,economy:economyWith([shortage])};
        render(<CommerceDesk isOpen onClose={() => {}} />);
        fireEvent.click(screen.getByRole('tab', { name: /Trade Map/ }));
        expect(screen.getByText(route.name)).toBeVisible();
        expect(screen.getByText(/base profitability score: 50\/100/i)).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: 'Investment Board' }));
        expect(context.dispatch).toHaveBeenLastCalledWith({type:'TOGGLE_INVESTMENT_BOARD'});
    });

    it('does not present the saved Investment Board score as the actual return', () => {
        context.state = {...baseState,economy:economyWith([shortage])};
        render(<InvestmentBoard isOpen onClose={() => {}} />);
        expect(screen.getByText(route.name)).toBeVisible();
        expect(screen.getByText(/base profitability score: 50\/100/i)).toBeVisible();
        expect(screen.getByText('At arrival, market conditions can change actual returns.')).toBeVisible();
    });

    it('settles the same caravan with an event-sensitive score while preserving seeded base route status', () => {
        const baseline = economyWith([]);
        const affected = economyWith([shortage]);
        const before = JSON.stringify({ baseline, affected, caravan });
        const baseScore = TradeRouteSystem.calculateProfitability(route, []);
        const eventScore = TradeRouteSystem.calculateProfitability(route, [shortage]);
        const atArrival = (economy: typeof baseline) => processAllInvestments([caravan], economy, 1, rng()).investments[0];
        const baseArrival = atArrival(baseline);
        const eventArrival = atArrival(affected);
        expect([baseScore, eventScore]).toEqual([67, 72]);
        expect(baseArrival.status).toBe('completed');
        expect(eventArrival.status).toBe('completed');
        expect([baseArrival.currentValue, eventArrival.currentValue]).toEqual([203.56, 214.62]);
        const variance = rng(); variance.next();
        const factor = 0.85 + variance.next() * 0.3;
        const expectedArrival = (score: number) => Math.round(100 * (0.5 + 2 * score / 100) * factor * 100) / 100;
        expect(baseArrival.currentValue).toBe(expectedArrival(baseScore));
        expect(eventArrival.currentValue).toBe(expectedArrival(eventScore));

        const step = (economy: typeof baseline) => processDailyRoutes({ ...baseState, economy }, 1, rng()).state.economy;
        const baseDay = step(baseline);
        const eventDay = step(affected);
        expect(baseDay.tradeRoutes).toEqual(eventDay.tradeRoutes);
        expect(eventDay.tradeRoutes[0]).toMatchObject({ status: 'active', daysInStatus: 1, riskLevel: 0.4, profitability: 50 });
        expect(eventDay.marketEvents).toContainEqual(shortage);
        expect(JSON.stringify({ baseline, affected, caravan })).toBe(before);
    });
});
