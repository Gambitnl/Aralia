// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 16/07/2026, 01:42:00
 * Dependents: components/gameEntry/OpeningSituationGate.tsx
 * Imports: 14 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

/**
 * Copyright (c) 2024 Aralia RPG
 * Licensed under the MIT License
 *
 * @file src/hooks/useOpeningSituation.ts
 *
 * Orchestrates the opening-situation entry flow. When the entry state machine
 * enters `generating` (fired once by startGame for a brand-new game), this hook
 * runs the non-deterministic Ollama generator, then drops the player straight
 * into a conversation seeded with the predicament + the NPC's opening line.
 *
 * NO FALLBACK: if generation throws (model down / unparseable), the hook moves
 * the machine to `model-unavailable`. The entry gate surfaces the honest
 * dependency block + retry — it never invents a scene.
 */

import { useEffect, useRef, useCallback } from 'react';
import { GameState } from '../types';
import { AppAction } from '../state/actionTypes';
import { LOCATIONS, STARTING_LOCATION_ID } from '../data/world/locations';
import { biomeIdForCell } from '../systems/worldforge/local/biomeForCell';
import { generateId } from '../utils/core/idGenerator';
import { getTimeOfDay } from '../utils/core/timeUtils';
import { getTimeModifiers } from '../systems/time/seasonContract';
import type { ConversationMessage, ConversationNpcParticipant } from '../types/conversation';
import {
    generateOpeningSituation,
    composeOpeningNarration,
    filterPlayerEchoNpcs,
    type GenerateOpeningSituationDeps,
} from '../systems/gameEntry/generateOpeningSituation';
import { situationNpcsToRichNpcs } from '../systems/gameEntry/situationNpcToRichNpc';
import { buildOpeningQuest } from '../systems/gameEntry/openingQuest';
import { buildOpeningScenePrompt } from '../systems/gameEntry/openingScenePrompt';
import { battlefieldSourceForState } from '../systems/gameEntry/battlefieldSourceForState';
import { generateSceneUrl } from '../services/SceneService';
import { ENV } from '../config/env';
import type {
    OpeningSituation,
    OpeningSituationCharacter,
    OpeningSituationLocation,
} from '../systems/gameEntry/types';

export interface UseOpeningSituationOptions {
    /** Inject the generator (tests). Defaults to the real Ollama generator. */
    generate?: (
        character: OpeningSituationCharacter,
        location: OpeningSituationLocation,
        deps?: GenerateOpeningSituationDeps,
    ) => Promise<OpeningSituation>;
    /** Inject the scene-image generator (tests). Defaults to the real SceneService. */
    generateScene?: (prompt: string) => Promise<string>;
    /**
     * Whether to attempt the opening-scene illustration. Defaults to the portrait
     * feature flag (image gen is a local-only dev capability).
     */
    enableScene?: boolean;
}

/**
 * Read the dev-only `?openingMood=peaceful|hostile` QA knob. Returns undefined
 * outside dev, when the param is absent, or when it is not a recognized value —
 * so production and normal play are never steered.
 */
export function readOpeningMoodHint(): 'peaceful' | 'hostile' | undefined {
    if (!import.meta.env?.DEV) return undefined;
    if (typeof window === 'undefined') return undefined;
    const value = new URLSearchParams(window.location.search).get('openingMood');
    return value === 'peaceful' || value === 'hostile' ? value : undefined;
}

/**
 * Build the character context fed to the generator from the player party head.
 */
export function buildSituationCharacter(state: GameState): OpeningSituationCharacter | null {
    const pc = state.party?.[0];
    if (!pc) return null;
    return {
        name: pc.name,
        race: pc.race?.name ?? 'unknown',
        characterClass: pc.class?.name ?? 'adventurer',
        background: pc.background ?? 'wanderer',
    };
}

/**
 * Build the location context from the current/starting location.
 */
export function buildSituationLocation(state: GameState): OpeningSituationLocation {
    const locId = state.currentLocationId || STARTING_LOCATION_ID;
    const loc = LOCATIONS[locId];
    // Ground the situation in the REAL world clock so the generated scene cannot
    // contradict the HUD (previously the model invented "dusk, misty" while the
    // game read 7 AM / sun high). gameTime may be a Date or an ISO string.
    const gameTime = state.gameTime ? new Date(state.gameTime) : null;
    const validTime = gameTime && !Number.isNaN(gameTime.getTime()) ? gameTime : null;
    // The opening biome is the player's canonical atlas cell's biome (cell-native;
    // Stage 6: the legacy mapData.tiles isPlayerCurrent scan is removed).
    const cellBiome = state.playerCell ? biomeIdForCell(state.worldSeed, state.playerCell.cellId) : undefined;
    // Prefer the town the player chose at Start Point Selection (+ its region) so
    // the opening scene is set in their actual settlement, not the static
    // 'clearing' node. Falls back to the static location for dev/skip/load flows.
    const placeName = state.startTownName
        ? (state.startTownRegion ? `${state.startTownName}, ${state.startTownRegion}` : state.startTownName)
        : (loc?.name ?? locId);
    // Freeze the authoritative world identity beside the human-readable place.
    // The model sees only the ordinary location fields below; this receipt is
    // copied onto a valid hostile threat after generation, preventing model
    // output from relocating combat or manufacturing its own source lineage.
    // Shared with the intent flow, which stamps the same receipt when a peaceful
    // conversation turns violent.
    const battlefieldSource = battlefieldSourceForState(state, placeName);
    return {
        name: placeName,
        biome: cellBiome ?? loc?.biomeId,
        timeOfDay: validTime ? getTimeOfDay(validTime) : undefined,
        weather: validTime ? getTimeModifiers(validTime).description : undefined,
        battlefieldSource,
    };
}

/**
 * Translate a generated situation into the conversation seed: a narration
 * message (the predicament) followed by the NPC's opening utterance.
 */
export function buildConversationSeed(situation: OpeningSituation): {
    initialMessages: ConversationMessage[];
    npcParticipants: ConversationNpcParticipant[];
    participantIds: string[];
} {
    const now = Date.now();
    const narration: ConversationMessage = {
        id: generateId(),
        speakerId: 'narrator',
        // Normalised join — avoids the comma-before-capital / doubled-period glue
        // artifacts the old raw template produced (see composeOpeningNarration).
        text: composeOpeningNarration(situation.setting, situation.predicament),
        timestamp: now,
    };
    const utterance: ConversationMessage = {
        id: generateId(),
        speakerId: situation.openingLine.speakerId,
        text: situation.openingLine.text,
        timestamp: now + 1,
    };

    const npcParticipants: ConversationNpcParticipant[] = situation.npcs.map((n) => ({
        id: n.id,
        name: n.name,
        personality: `${n.role}. Disposition toward the player: ${n.disposition}. Immediate goal: ${n.goal}.`,
    }));

    // The speaker responds first when the player replies, so order it first.
    const speakerId = situation.openingLine.speakerId;
    const participantIds = [
        speakerId,
        ...situation.npcs.map((n) => n.id).filter((id) => id !== speakerId),
    ];

    return { initialMessages: [narration, utterance], npcParticipants, participantIds };
}

export function useOpeningSituation(
    gameState: GameState,
    dispatch: React.Dispatch<AppAction>,
    options: UseOpeningSituationOptions = {},
): void {
    const generate = options.generate ?? generateOpeningSituation;
    const generateScene = options.generateScene ?? ((prompt: string) => generateSceneUrl({ prompt }));
    const enableScene = options.enableScene ?? ENV.VITE_ENABLE_PORTRAITS;
    // Guard so a single `generating` window fires exactly one model call even
    // across re-renders. Reset whenever we leave the generating state.
    const runningRef = useRef(false);
    // Each generation attempt gets its own token. If the player skips or leaves
    // the opening gate while Ollama is still thinking, the token changes and the
    // stale promise drops its result instead of forcing an unwanted conversation.
    const runTokenRef = useRef(0);
    const status = gameState.gameEntry?.status ?? 'idle';
    const statusRef = useRef(status);
    statusRef.current = status;
    // Illustration is optional work owned by the resolved opening, not by
    // the narrative gate. Its pending request normally outlives that gate.
    const sceneAttemptRef = useRef<object | null>(null);
    const situationRef = useRef(gameState.gameEntry?.situation);
    situationRef.current = gameState.gameEntry?.situation;

    const run = useCallback(async (token: number) => {
        const isCurrentAttempt = () =>
            runTokenRef.current === token && statusRef.current === 'generating';

        let buildingContext = true;

        // The model call itself is logged centrally by the Ollama client (see
        // ollamaLogSink / useOllamaLogBridge): a successful transport call records
        // the RAW response there even when the JSON below fails to parse, so the
        // unparseable output is always inspectable in the in-app viewer.
        try {
            const character = buildSituationCharacter(gameState);
            if (!character) throw new Error('No player character to ground the situation.');
            const location = buildSituationLocation(gameState);
            buildingContext = false;

            // Dev-only QA knob: `?openingMood=peaceful|hostile` forces the model's
            // hostility choice so a peaceful (or hostile) opening can be reliably
            // reproduced for live verification. Import.meta.env.DEV gates it out of
            // production; it steers the prompt only — it never invents a scene.
            const moodHint = readOpeningMoodHint();
            const generated = await generate(
                character,
                location,
                moodHint ? { moodHint } : undefined,
            );
            // If the player clicked Skip while waiting on the model, discard this reply.
            if (!isCurrentAttempt()) return;
            // The model occasionally echoes the PLAYER back as a scene NPC
            // ("Talk to <yourself>"); drop any generated NPC whose name matches
            // a party member before placement and conversation seeding.
            const situation = filterPlayerEchoNpcs(
                generated,
                (gameState.party ?? []).map((p) => p.name),
            );

            // Place the generated strangers into the scene as real, interactable
            // NPCs (not just chat voices) before opening the conversation.
            const placedNpcs = situationNpcsToRichNpcs(situation);
            dispatch({ type: 'PLACE_SITUATION_NPCS', payload: { npcs: placedNpcs } });

            const { initialMessages, npcParticipants, participantIds } = buildConversationSeed(situation);
            dispatch({
                type: 'START_CONVERSATION',
                payload: {
                    companionIds: participantIds,
                    initialMessages,
                    kind: 'situation',
                    npcParticipants,
                },
            });
            dispatch({ type: 'RESOLVE_OPENING_SITUATION', payload: situation });

            // Give the predicament STAKES: log it as a real quest the moment the
            // scene resolves, so the opening is something the player can act on and
            // close (its objective completes when they engage the strangers — see
            // handleTalk) instead of a conversation that leads nowhere.
            dispatch({ type: 'ACCEPT_QUEST', payload: buildOpeningQuest(situation, location.name) });

            // Fire-and-forget the establishing illustration. It must NEVER block the
            // conversation: the player reads the predicament immediately and the
            // picture fades in when ready. On failure the scene area shows an honest
            // "unavailable" note (NO FALLBACK — never a stock image).
            if (enableScene) {
                const sceneAttempt = {};
                sceneAttemptRef.current = sceneAttempt;
                const isCurrentScene = () => sceneAttemptRef.current === sceneAttempt &&
                    (isCurrentAttempt() || (statusRef.current === 'in-situation' && situationRef.current === situation));
                dispatch({ type: 'SCENE_IMAGE_REQUEST_START' });
                void (async () => {
                    let result: AppAction;
                    try {
                        const url = await generateScene(buildOpeningScenePrompt(situation));
                        result = { type: 'SCENE_IMAGE_REQUEST_SUCCESS', payload: { url } };
                    } catch (sceneErr) {
                        result = {
                            type: 'SCENE_IMAGE_REQUEST_ERROR',
                            payload: { error: sceneErr instanceof Error ? sceneErr.message : String(sceneErr) },
                        };
                    }
                    if (!isCurrentScene()) return;
                    sceneAttemptRef.current = null;
                    dispatch(result);
                })();
            }
        } catch (err) {
            // Ignore errors from a generation attempt the player already skipped.
            if (!isCurrentAttempt()) return;
            const message = err instanceof Error ? err.message : String(err);
            // The entry gate surfaces both transport and parse failures as
            // "model-unavailable"; log the real error so the two are
            // distinguishable (the raw model output is in the central Ollama log).
            console.error('[opening-situation] generation failed:', err);
            dispatch({
                type: 'FAIL_OPENING_SITUATION',
                payload: buildingContext ? 'Opening context: ' + message : message,
            });
        }
    }, [gameState, dispatch, generate, generateScene, enableScene]);

    useEffect(() => () => {
        runTokenRef.current += 1;
        runningRef.current = false;
        sceneAttemptRef.current = null;
    }, []);

    useEffect(() => {
        if (status !== 'in-situation') sceneAttemptRef.current = null;
        if (status === 'generating' && !runningRef.current) {
            runningRef.current = true;
            // Start a fresh attempt token so any prior skipped promise stays ignored.
            runTokenRef.current += 1;
            const token = runTokenRef.current;
            void run(token);
        } else if (status !== 'generating') {
            // Invalidate any in-flight generation immediately when skipping or leaving.
            runTokenRef.current += 1;
            runningRef.current = false;
        }
        // `run` intentionally omitted: we only want to fire on the status edge,
        // not on every gameState change while a generation is already in flight.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status]);
}
