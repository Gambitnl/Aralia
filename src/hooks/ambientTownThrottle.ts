/**
 * Shared throttling helpers for ambient town chatter hooks (overheard gossip and
 * town crier announcements).
 *
 * Why this exists:
 * Ambient town hooks run on real-world intervals (75s / 105s) while the player is
 * in a living-world settlement. Without an idle guard, leaving the game open on a
 * town screen drains the entire 24-item town chronicle into the adventure log at
 * the same frozen game timestamp, burying the actual narrative.
 *
 * How it works:
 * 1. `isDocumentHidden()` pauses ambient intervals while the browser tab is hidden.
 * 2. `isAmbientTownIdleCapped()` counts consecutive trailing ambient town messages
 *    at the end of the message log for the same world, town, and game timestamp.
 *    Once `MAX_CONSECUTIVE_AMBIENT_IDLE_LINES` (2) have stacked up with no player
 *    or system activity in between, overheard gossip goes quiet until the player
 *    acts, game time advances, or they move to a different town.
 *
 * Called by: useOverheardGossip.ts, useTownCrierAnnouncements.ts
 */

import type { GameMessage } from '../types';

// ============================================================================
// Constants
// ============================================================================

/**
 * Maximum number of consecutive ambient town lines (overheard gossip + town crier)
 * allowed to stack at the end of the log while the player is idle in the same
 * town at the same game timestamp.
 */
export const MAX_CONSECUTIVE_AMBIENT_IDLE_LINES = 2;

// ============================================================================
// Visibility & Idle Cap Helpers
// ============================================================================

/**
 * Returns true when running in a browser whose tab is currently hidden.
 * Background tabs should not accumulate ambient street chatter.
 */
export function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden === true;
}

/**
 * Extracts the world/town/timestamp provenance from an ambient town message
 * (either overheard gossip or a town crier announcement), or returns null if
 * the message is not an ambient town line.
 */
function readAmbientTownStamp(
  message: GameMessage,
): { worldSeed: number; burgId: number; heardAtGameMs?: number } | null {
  if (message.sender !== 'npc' || !message.metadata) return null;

  const gossip = message.metadata.townGossip as Record<string, unknown> | undefined;
  if (
    gossip &&
    typeof gossip === 'object' &&
    typeof gossip.worldSeed === 'number' &&
    typeof gossip.burgId === 'number'
  ) {
    return {
      worldSeed: gossip.worldSeed,
      burgId: gossip.burgId,
      heardAtGameMs: typeof gossip.heardAtGameMs === 'number' ? gossip.heardAtGameMs : undefined,
    };
  }

  const crier = message.metadata.townCrier as Record<string, unknown> | undefined;
  if (
    crier &&
    typeof crier === 'object' &&
    typeof crier.worldSeed === 'number' &&
    typeof crier.burgId === 'number'
  ) {
    return {
      worldSeed: crier.worldSeed,
      burgId: crier.burgId,
      heardAtGameMs: typeof crier.heardAtGameMs === 'number' ? crier.heardAtGameMs : undefined,
    };
  }

  return null;
}

/**
 * Checks whether the adventure log already ends with at least
 * `MAX_CONSECUTIVE_AMBIENT_IDLE_LINES` consecutive ambient town messages from
 * the same world, town, and game timestamp.
 *
 * Any non-ambient message (player action, arrival narration, NPC dialogue, etc.),
 * any advance in `gameTime`, or moving to another town resets the trailing streak.
 */
export function isAmbientTownIdleCapped(
  messages: readonly GameMessage[] | undefined,
  worldSeed: number,
  burgId: number,
  nowGameMs: number,
  maxLines: number = MAX_CONSECUTIVE_AMBIENT_IDLE_LINES,
): boolean {
  if (!messages || messages.length === 0) return false;

  let trailingCount = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const stamp = readAmbientTownStamp(messages[i]);
    if (!stamp) break;

    // A different world, different town, or earlier game time means the player
    // moved or time progressed, so older ambient lines don't block fresh ones.
    if (stamp.worldSeed !== worldSeed || stamp.burgId !== burgId) break;
    if (stamp.heardAtGameMs !== undefined && stamp.heardAtGameMs !== nowGameMs) break;

    trailingCount++;
    if (trailingCount >= maxLines) return true;
  }

  return false;
}
