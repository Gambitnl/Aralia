/**
 * @file src/hooks/actions/handleSystemAndUi.ts
 * Handles system and UI actions like saving, main menu, and toggling UI panes.
 */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 08/11/2026, 22:55:35
 * Dependents: hooks/actions/actionHandlers.ts, hooks/useGameActions.ts
 * Imports: 5 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

import React from 'react';
import { GameState, GamePhase } from '../../types';
import { AppAction } from '../../state/actionTypes';
import * as SaveLoadService from '../../services/saveLoadService';
import {withExplicitManualSave} from '../../services/saveLoad/manualSavePriority';
import { AddMessageFn } from './actionHandlerTypes';
import { canUseDevTools } from '../../utils/core';

interface HandleSystemAndUiProps {
  gameState: GameState;
  dispatch: React.Dispatch<AppAction>;
  addMessage: AddMessageFn;
}

export async function handleSaveGame({
  gameState,
  dispatch,
  addMessage,
}: Omit<HandleSystemAndUiProps, 'action'>): Promise<void> {
  // Combat runtime is hook-local and never serialized, so a manual save during a
  // fight would silently drop the encounter and resume on the exploration
  // surface. Block it and point the player at the pre-combat checkpoint instead.
  if (gameState.phase === GamePhase.COMBAT || gameState.phase === GamePhase.BATTLE_MAP_DEMO) {
    addMessage("You can't save during combat. Your progress was checkpointed before the fight.", 'system');
    dispatch({
      type: 'ADD_NOTIFICATION',
      payload: { type: 'warning', message: "Saving is disabled during combat." },
    });
    return;
  }

  dispatch({ type: 'SET_LOADING', payload: { isLoading: true, message: "Saving your progress..." } });
  const result = await withExplicitManualSave(() => SaveLoadService.saveGame(gameState, undefined, undefined, {captureLiveResidents:true}));
  if (result.success) {
    // agora-f821.63: keep the in-memory counter level with the one just written,
    // so the next save advances instead of rewriting the same dice stream.
    if (typeof result.diceSaveCounter === 'number') {
      dispatch({ type: 'SET_DICE_SAVE_COUNTER', payload: result.diceSaveCounter });
    }
    addMessage("Game Saved!", 'system');
    dispatch({ type: 'ADD_NOTIFICATION', payload: { type: 'success', message: result.message || "Game saved successfully." } });
  } else {
    // Only the known ground-readiness refusal belongs in the durable log.
    // Other save failures may contain technical capture or storage details.
    const waitingForTownGround = "The party position is waiting for the town ground. Your previous save was kept.";
    addMessage(result.message === waitingForTownGround
      ? waitingForTownGround
      : "Failed to save game. Check console or try again later.", 'system');
    dispatch({ type: 'ADD_NOTIFICATION', payload: { type: 'error', message: result.message || "Failed to save game." } });
  }
  dispatch({ type: 'SET_LOADING', payload: { isLoading: false } });
  dispatch({ type: 'SET_GEMINI_ACTIONS', payload: null });
}

export async function handleGoToMainMenu({
  gameState,
  dispatch,
  addMessage,
}: Omit<HandleSystemAndUiProps, 'action'>): Promise<void> {
  addMessage("Returning to Main Menu...", 'system');
  if (!canUseDevTools()) {
    const result = await SaveLoadService.saveGame(gameState, undefined, undefined, {captureLiveResidents:true});
    if (!result.success) {
      dispatch({ type: 'ADD_NOTIFICATION', payload: { type: 'error', message: "Failed to save game on exit." } });
    } else if (typeof result.diceSaveCounter === 'number') {
      dispatch({ type: 'SET_DICE_SAVE_COUNTER', payload: result.diceSaveCounter });
    }
  }
  dispatch({ type: 'SET_GAME_PHASE', payload: GamePhase.MAIN_MENU });
}

export function handleToggleMap(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_MAP_VISIBILITY' });
  dispatch({ type: 'RESET_NPC_INTERACTION_CONTEXT' });
}

export function handleToggleDevMenu(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_DEV_MENU' });
}

export function handleToggleNpcTestModal(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_NPC_TEST_MODAL' });
}

export function handleToggleDiscoveryLog(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_DISCOVERY_LOG_VISIBILITY' });
}

export function handleToggleGlossary(dispatch: React.Dispatch<AppAction>, initialTermId?: string): void {
  dispatch({ type: 'TOGGLE_GLOSSARY_VISIBILITY', payload: { initialTermId } });
}

export function handleToggleLogbook(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_LOGBOOK' });
}

export function handleTogglePartyEditor(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_PARTY_EDITOR_MODAL' });
}

export function handleTogglePartyOverlay(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_PARTY_OVERLAY' });
}

export function handleToggleGameGuide(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_GAME_GUIDE' });
}

export function handleToggleQuestLog(dispatch: React.Dispatch<AppAction>): void {
  dispatch({ type: 'TOGGLE_QUEST_LOG' });
}
