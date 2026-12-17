/**
 * @file characters/characterActor/frozenVisual.ts
 * Shared Frozen read for the 3D combat renderers (task agora-f821.4).
 *
 * WHAT THIS IS: one pure lookup that answers whether a living combatant is
 * Frozen, plus the ice-block bounds derived from the generated body frame.
 * The WebGL `CharacterActor` and the WebGPU battle scene both read this file,
 * so the two 3D paths cannot disagree about when ice appears or how large it
 * is.
 *
 * WHAT IT PRESERVES: combat state and condition rules stay where they are.
 * Frozen is read from the existing conditions / statusEffects through the
 * shared condition palette (exact key or alias, never a substring guess), and
 * 0 HP keeps defeat precedence exactly as `actorStatusShading` does: a dead
 * body is never encased in ice. The existing condition chip, 2D marker and
 * combat-tile label tables are untouched — this is an added 3D cue, not a
 * replacement.
 */
import { lookupConditionVisual } from '../../../../utils/visuals/conditionPalette';
import { FT_TO_M, heightM, type Frame } from '@/systems/entities3d/types';

/** Minimal actor shape the Frozen lookup reads. */
export interface FrozenActorLike {
  currentHP: number;
  conditions?: ReadonlyArray<{ name?: string }>;
  statusEffects?: ReadonlyArray<{ name?: string }>;
}

/** Ice block dimensions in body-local meters (before CharacterBody's MODEL_SCALE). */
export interface FrozenIceBounds {
  width: number;
  height: number;
  depth: number;
  /** Block center above the body's ground plane. */
  centerY: number;
}

/**
 * True when a living combatant carries Frozen in conditions or statusEffects.
 *
 * Defeat wins: a 0 HP combatant returns false so death animation and the
 * defeated marker keep precedence over the ice visual.
 */
export function isFrozenCombatant(character: FrozenActorLike): boolean {
  if (character.currentHP <= 0) return false;
  const names: string[] = [];
  for (const condition of character.conditions ?? []) names.push(String(condition.name ?? ''));
  for (const effect of character.statusEffects ?? []) names.push(String(effect.name ?? ''));
  return names.some((name) => lookupConditionVisual(name)?.key === 'frozen');
}

/**
 * Size a readable ice block around the generated body at tactical zoom.
 *
 * Width clears the shoulders and depth gives the block real volume, while
 * height adds a small crown/ground margin. `centerY` keeps the block resting
 * on the actor's ground plane. All values scale with the blueprint frame, so a
 * Large or Huge combatant gets a proportionally larger encasement.
 */
export function frozenIceBounds(frame: Frame): FrozenIceBounds {
  const bodyHeight = heightM(frame);
  const shoulderWidth = frame.shoulderWidthFt * FT_TO_M;
  const width = Math.max(shoulderWidth * 1.6, bodyHeight * 0.62, 0.9);
  const depth = Math.max(width * 0.85, bodyHeight * 0.48, 0.8);
  const height = bodyHeight * 1.06 + 0.12;
  return { width, height, depth, centerY: height / 2 };
}

/** Shared cool palette for the translucent ice block and its edge lines. */
export const FROZEN_ICE_COLOR = 0xcfe9ff;
export const FROZEN_ICE_EDGE_COLOR = 0xeaf7ff;
export const FROZEN_ICE_OPACITY = 0.34;
