/**
 * Scoped validation for agora-0519.6 (Lost Map quest path).
 *
 * Exercises the real item pickup handler and the real root/quest reducers to
 * prove:
 *  1. Picking up old_map_fragment accepts lost_map and completes find_map.
 *  2. No production source path completes return_map.
 *  3. An authorized return_map objective event completes the quest exactly
 *     once through questReducer (the reward owner).
 *
 * Static source evidence used by this test:
 *  - src/data/items/index.ts:93 (old_map_fragment onPickup hook)
 *  - src/data/quests/index.ts:41-56 (lost_map objectives and rewards)
 *  - src/state/reducers/questReducer.ts:234-267 (objective/completion owner)
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Dispatch } from 'react';
import { handleTakeItem, handleUseItem, fireItemQuestHook } from '../../../hooks/actions/handleItemInteraction';
import { appReducer } from '../../../state/appState';
import { questReducer } from '../../../state/reducers/questReducer';
import { createMockGameState, createMockPlayerCharacter } from '../../../utils/core/factories';
import { createInitialJournalState } from '../../../types/journal';
import { ITEMS } from '../../../data/items';
import { LOCATIONS } from '../../../data/world/locations';
import { QuestStatus } from '../../../types';
import type { AppAction } from '../../../state/actionTypes';

const asDispatch = (fn: ReturnType<typeof vi.fn>) => fn as unknown as Dispatch<AppAction>;

async function runRealPickup() {
  const hero = createMockPlayerCharacter({ id: 'hero', name: 'Hero', xp: 0, level: 1 });
  let state = createMockGameState({
    currentLocationId: 'clearing',
    dynamicLocationItemIds: { clearing: [...(LOCATIONS.clearing.itemIds ?? [])] },
    inventory: [],
    gold: 0,
    party: [hero],
    questLog: [],
    journal: createInitialJournalState(),
    adventureLog: [],
    notifications: [],
    discoveryLog: [],
    unreadDiscoveryCount: 0,
  });

  const dispatched: AppAction[] = [];
  const dispatch = ((action: AppAction) => {
    dispatched.push(action);
    state = appReducer(state, action);
  }) as unknown as Dispatch<AppAction>;

  await handleTakeItem({
    action: {
      type: 'take_item',
      label: 'Take',
      targetId: 'old_map_fragment',
      payload: { itemId: 'old_map_fragment' },
    },
    gameState: state,
    dispatch,
    addMessage: () => {},
  });

  return { state, dispatched };
}

function productionSourceFiles(root: string): string[] {
  const files: string[] = [];
  const testRoot = path.join(root, 'test');
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === '__mocks__' || full === testRoot) continue;
        walk(full);
      } else if (
        /\.(ts|tsx)$/.test(entry.name) &&
        !/\.(test|spec)\./.test(entry.name) &&
        !entry.name.endsWith('.d.ts')
      ) {
        files.push(full);
      }
    }
  };
  walk(root);
  return files;
}

describe('Lost Map quest flow (agora-0519.6)', () => {
  it('real pickup accepts lost_map, completes find_map, and leaves return_map open', async () => {
    const { state, dispatched } = await runRealPickup();

    // The real handler emits the take update, then the accepted quest and find_map progress.
    expect(dispatched.slice(0, 3).map(action => action.type)).toEqual([
      'APPLY_TAKE_ITEM_UPDATE',
      'ACCEPT_QUEST',
      'UPDATE_QUEST_OBJECTIVE',
    ]);

    expect(state.dynamicLocationItemIds.clearing ?? []).not.toContain('old_map_fragment');
    expect(state.inventory.some(item => item.id === 'old_map_fragment')).toBe(true);

    const lostMap = state.questLog.find(quest => quest.id === 'lost_map');
    expect(lostMap).toBeDefined();
    expect(lostMap?.status).toBe(QuestStatus.Active);
    const findMap = lostMap?.objectives.find(objective => objective.id === 'find_map');
    const returnMap = lostMap?.objectives.find(objective => objective.id === 'return_map');
    expect(findMap?.isCompleted).toBe(true);
    expect(returnMap?.isCompleted).toBe(false);

    // Pickup alone awards nothing and does not complete the quest.
    expect(state.gold).toBe(0);
    expect(state.party[0].xp).toBe(0);
    expect(state.journal?.pendingEvents.filter(event => event.type === 'quest_completed')).toHaveLength(0);
  });

  it('uses old_map_fragment without dispatching quest progress', async () => {
    const dispatch = vi.fn();
    fireItemQuestHook(asDispatch(dispatch), ITEMS['old_map_fragment'], 'onUse');
    expect(dispatch).not.toHaveBeenCalled();

    const useDispatch = vi.fn();
    handleUseItem(asDispatch(useDispatch), { itemId: 'old_map_fragment', characterId: 'hero' });
    expect(useDispatch.mock.calls.map(([action]) => action.type)).toEqual(['USE_ITEM']);
  });

  it('has no production source path that names lost_map or return_map outside authored data', () => {
    const srcRoot = path.resolve(process.cwd(), 'src');
    const files = productionSourceFiles(srcRoot);
    const lostMapFiles: string[] = [];
    const returnMapFiles: string[] = [];
    const scholarFiles: string[] = [];

    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      const rel = path.relative(process.cwd(), file).replace(/\\/g, '/');
      if (text.includes('lost_map')) lostMapFiles.push(rel);
      if (text.includes('return_map')) returnMapFiles.push(rel);
      if (text.includes('town_scholar')) scholarFiles.push(rel);
    }

    expect(lostMapFiles.sort()).toEqual([
      'src/data/items/index.ts',
      'src/data/quests/index.ts',
    ]);
    expect(returnMapFiles).toEqual(['src/data/quests/index.ts']);
    expect(scholarFiles).toEqual([]);
  }, 30_000);

  it('questReducer completes exactly once when given the authorized return_map event', async () => {
    const { state } = await runRealPickup();
    const returnMapAction: AppAction = {
      type: 'UPDATE_QUEST_OBJECTIVE',
      payload: { questId: 'lost_map', objectiveId: 'return_map', isCompleted: true },
    };

    const completionPatch = questReducer(state, returnMapAction);
    const completedState = { ...state, ...completionPatch };

    const completedQuest = completedState.questLog.find(quest => quest.id === 'lost_map');
    expect(completedQuest?.status).toBe(QuestStatus.Completed);
    expect(completedQuest?.objectives.every(objective => objective.isCompleted)).toBe(true);
    expect(completedState.gold).toBe(10);
    expect(completedState.party[0].xp).toBe(50);
    expect(completedState.journal?.pendingEvents.map(event => event.type)).toEqual([
      'quest_accepted',
      'quest_completed',
    ]);
    expect(completedState.journal?.pendingEvents[1]).toMatchObject({
      type: 'quest_completed',
      questId: 'lost_map',
    });
    expect(completedState.adventureLog.some(entry => entry.summary.includes('The Lost Map'))).toBe(true);
    expect(completedState.notifications.some(notification => notification.message === 'Quest Completed: The Lost Map')).toBe(true);

    // Repeating the objective event, or calling COMPLETE_QUEST after completion,
    // must not award the gold/XP/journal/adventure-log/notification a second time.
    const repeatPatch = questReducer(completedState, returnMapAction);
    const completeAgainPatch = questReducer(completedState, {
      type: 'COMPLETE_QUEST',
      payload: { questId: 'lost_map' },
    });
    expect(repeatPatch).toEqual({});
    expect(completeAgainPatch).toEqual({});
    expect(questReducer(completedState, { ...returnMapAction, payload: { ...returnMapAction.payload } } as AppAction)).toEqual({});
    expect(completedState.gold).toBe(10);
    expect(completedState.party[0].xp).toBe(50);
    expect(completedState.journal?.pendingEvents).toHaveLength(2);
  });
});
