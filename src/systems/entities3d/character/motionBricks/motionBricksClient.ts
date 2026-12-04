// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * SHARED UTILITY: Multiple systems rely on these exports.
 *
 * Last Sync: 26/11/2026, 00:46:27
 * Dependents: systems/entities3d/character/index.ts, systems/entities3d/character/motionBricks/footLockIk.ts, systems/entities3d/character/motionBricks/propCollisionMath.ts, systems/entities3d/character/motionBricks/somaRetarget.ts, systems/entities3d/character/motionBricks/stagePropTypes.ts, systems/entities3d/character/motionBricks/stageProps.ts
 * Imports: 2 files
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

// ============================================================================
// FILE HEADER
// ============================================================================
// WHAT THIS FILE DOES:
//   Provides the browser-side HTTP client that asks the local MotionBricks GPU
//   sidecar service (running on 127.0.0.1:8791) to generate neural character
//   animations and reports whether the service is online and what modes it supports.
//
// WHY IT EXISTS:
//   MotionBricks runs TensorRT neural inference inside a Python/CUDA sidecar
//   process (`F:\Repos\motionbricks\aralia_sidecar.py`). Keeping the HTTP types
//   and requests cleanly isolated here lets Engine #6's retargeting and
//   streaming layers stay pure TypeScript and unit-testable without Python.
//
// HOW IT FITS IN THE ARCHITECTURE:
//   Called by: `CharacterEngine6Studio.tsx`
//   Depends on: `somaRetarget.ts` (`SomaPose` type) and `motionBricksStream.ts`
//              (`FootContactTuple` type)
// ============================================================================

import type { FootContactTuple } from './motionBricksStream';
import type { SomaPose } from './somaRetarget';

// ============================================================================
// CONFIGURATION & HEALTH / CAPABILITY CONTRACTS
// ============================================================================

export const MOTIONBRICKS_SIDECAR_URL = 'http://127.0.0.1:8791';

export type MotionBricksActionName =
  | 'idle_natural'
  | 'idle_look_around'
  | 'idle_warmup'
  | 'idle_legs_relax'
  | 'idle_playlist'
  | 'crouch_idle'
  | 'sit_stand'
  | 'jump_0_5m'
  | 'jump_0_75m'
  | 'jump_no_hand_0_75m'
  | 'duck_under'
  | 'duck_under_jog';

export type MotionBricksLocomotionMode =
  | 'linear'
  | 'walk'
  | 'jog'
  | 'run'
  | 'strafe'
  | 'strafe_forward'
  | 'strafe_backward'
  | 'strafe_left'
  | 'strafe_right'
  | 'crouch_walk'
  | 'combat'
  | 'zombie'
  | 'injured_leg'
  | 'injured_torso'
  | 'skipping'
  | 'vogue';

/** Legacy clip selector retained for backwards compatibility with older sidecars. */
export type MotionBricksLocomotionClip = 'walk' | 'jog' | 'run';

export type MotionBricksPropKind =
  | 'chair'
  | 'crate_0_5m'
  | 'vault_wall_0_75m'
  | 'archway_beam'
  | 'training_dummy'
  | 'treasure_chest'
  | 'anvil_forge'
  | 'weapon_rack'
  | 'water_well'
  | 'campfire_hearth';

export interface MotionBricksPropPlacement {
  /** Prop geometry family matching Smart Primitive or combat stage interactions. */
  kind: MotionBricksPropKind;
  /** Center base position `[x, y, z]` in SOMA model-space meters (`y = 0`). */
  position: [number, number, number];
  /** Ground yaw in radians (`0 = +Z`, `+pi/2 = +X`) in SOMA model space. */
  yaw: number;
  /** Bounding `[width, height, depth]` in SOMA model-space meters. */
  dimensions: [number, number, number];
  /** Optional vertical overhead clearance height in meters (archway beam bottom edge). */
  clearance_y?: number;
}

export interface MotionBricksCapabilities {
  foot_contacts?: boolean;
  blend_spaces?: boolean;
  props?: boolean;
  actions?: string[];
  locomotion_modes?: string[];
}

export interface MotionBricksHealth {
  ok: boolean;
  joints: number;
  sample_rate: number;
  model?: string;
  device?: string;
  capabilities?: MotionBricksCapabilities;
}

// ============================================================================
// REQUEST & RESPONSE CONTRACTS
// ============================================================================

export interface MotionBricksGenerateRequest {
  /** 1-4 recent poses, oldest first, each 77 joints x 7 floats. */
  context: SomaPose[];
  /** 1-4 target poses the generated motion should arrive at. */
  target: SomaPose[];
  /** Token counts 6..16 the model may choose; default lets it pick 8..14. */
  allowedTokenCounts?: number[];
  /** Endpoint correction so motion starts/ends exactly on the given poses. */
  correctGeneratedDiff?: boolean;
  /** Ground direction the last context pose is turned to face, model space (x,z). */
  headingAlignment?: [number, number];
}

export interface MotionBricksGenerateResponse {
  num_frames: number;
  sample_rate: number;
  frames: SomaPose[];
  /** Predicted [leftHeel, leftToe, rightHeel, rightToe] confidence (0..1) per frame. */
  foot_contacts?: FootContactTuple[];
  /** Recommended transition lead before chunk end when chaining. */
  transition_early_by_frames?: number;
  /** Intro transition frame index where seamless looping starts (for idle actions). */
  loop_start_frame?: number;
  /** Optional stage prop aligned with a Smart Primitive interaction sequence. */
  prop?: MotionBricksPropPlacement;
  timings_ms?: { wall?: number; engine?: Record<string, number> };
}

export interface MotionBricksLocomotionRequest {
  /** 1-4 recent poses, oldest first, each 77 joints x 7 floats. */
  context: SomaPose[];
  /** Smart Primitive blend-space mode (preferred over legacy `clip`). */
  mode?: MotionBricksLocomotionMode;
  /** Legacy gait clip selector kept for compatibility. */
  clip?: MotionBricksLocomotionClip;
  /** Ground speed in m/s (SOMA model space) the target window is scaled to. */
  speed?: number;
  /** Character ground position in SOMA model-space (x, z) meters. */
  position?: [number, number];
  /** Optional explicit destination `(x, z)` in SOMA model-space meters (skips `leadSec` extrapolation). */
  targetPosition?: [number, number];
  /** Desired travel heading in radians; 0 = +Z, +90 deg = +X. */
  heading?: number;
  /** Optional body facing yaw in radians (differs from `heading` when strafing). */
  facing?: number;
  /** Seconds ahead of the character where the target window is placed. */
  leadSec?: number;
  /** Legacy clip phase passed when using older sidecar builds. */
  phase?: number;
  allowedTokenCounts?: number[];
  correctGeneratedDiff?: boolean;
}

export interface MotionBricksLocomotionResponse extends MotionBricksGenerateResponse {
  /** Clip phase to pass to the next request on legacy sidecars. */
  phase: number;
  clip_duration: number;
}

export interface MotionBricksActionRequest {
  /** 1-4 recent poses, oldest first, each 77 joints x 7 floats. */
  context: SomaPose[];
  /** Action or Smart Primitive sequence identifier. */
  action: MotionBricksActionName;
  /** Character ground position in SOMA model-space (x, z) meters. */
  position?: [number, number];
  /** Character facing heading in radians; 0 = +Z, +90 deg = +X. */
  heading?: number;
  /** Approach speed in m/s for speed-matched actions like jumps and duck-under. */
  speed?: number;
  /** Optional fixed stage prop ground target `(x, z)` in SOMA meters for interactive clicks. */
  propPosition?: [number, number];
  /** Optional fixed stage prop yaw in radians (`0 = +Z`, `+pi/2 = +X`) in SOMA model space. */
  propYaw?: number;
  allowedTokenCounts?: number[];
  correctGeneratedDiff?: boolean;
}

export class MotionBricksUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MotionBricksUnavailableError';
  }
}

// ============================================================================
// HTTP CLIENT FUNCTIONS
// ============================================================================

/**
 * Probes the local MotionBricks sidecar `/health` endpoint and returns model
 * device and capability metadata, or null if offline. Default timeout is
 * generous (5s) so parsing heavy 24 MB MetaHuman GLBs on page mount never
 * falsely aborts a live local sidecar response.
 */
export async function checkMotionBricksHealth(
  baseUrl: string = MOTIONBRICKS_SIDECAR_URL,
  timeoutMs = 5000,
): Promise<MotionBricksHealth | null> {
  try {
    // In local Vite dev, route default health checks through the dev middleware
    // (`/Aralia/api/motionbricks-health`) so an offline optional sidecar returns
    // `{ ok: false }` cleanly instead of emitting Chromium ERR_CONNECTION_REFUSED
    // console errors every 2.5s; fall back to direct `baseUrl` in standalone hosts.
    if (baseUrl === MOTIONBRICKS_SIDECAR_URL && typeof window !== 'undefined') {
      const proxyRes = await fetch('/Aralia/api/motionbricks-health', {
        signal: AbortSignal.timeout(timeoutMs),
      });
      const ct = proxyRes.headers.get('content-type') ?? '';
      if (proxyRes.ok && ct.includes('application/json')) {
        const data = (await proxyRes.json()) as MotionBricksHealth;
        return data.ok ? data : null;
      }
    }
    const res = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MotionBricksHealth;
    return data.ok ? data : null;
  } catch {
    return null;
  }
}

/**
 * Generates an intermediate motion clip between recent `context` poses and
 * explicit `target` SOMA poses. Uses canonical [+1, 0] heading alignment.
 */
export async function generateMotionBricksMotion(
  request: MotionBricksGenerateRequest,
  baseUrl: string = MOTIONBRICKS_SIDECAR_URL,
  timeoutMs = 30000,
): Promise<MotionBricksGenerateResponse> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context: request.context,
        target: request.target,
        allowed_token_counts: request.allowedTokenCounts,
        correct_generated_diff: request.correctGeneratedDiff ?? true,
        heading_alignment: request.headingAlignment ?? [1, 0],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new MotionBricksUnavailableError(
      `MotionBricks sidecar unreachable at ${baseUrl}: ${String(err)}`,
    );
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`MotionBricks generate failed (${res.status}): ${detail.slice(0, 400)}`);
  }
  return (await res.json()) as MotionBricksGenerateResponse;
}

/**
 * Generates a locomotion chunk using NVIDIA's 1D/2D SOMA blend spaces (walk,
 * jog, run, directional strafing, crouch walk, and style gaits).
 */
export async function generateMotionBricksLocomotion(
  request: MotionBricksLocomotionRequest,
  baseUrl: string = MOTIONBRICKS_SIDECAR_URL,
  timeoutMs = 30000,
): Promise<MotionBricksLocomotionResponse> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/generate_locomotion`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context: request.context,
        mode: request.mode ?? request.clip ?? 'walk',
        clip: request.clip ?? 'jog',
        speed: request.speed ?? 1.8,
        position: request.position ?? [0, 0],
        target_position: request.targetPosition,
        heading: request.heading,
        facing: request.facing,
        lead_sec: request.leadSec,
        phase: request.phase ?? 0,
        allowed_token_counts: request.allowedTokenCounts,
        correct_generated_diff: request.correctGeneratedDiff ?? true,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new MotionBricksUnavailableError(
      `MotionBricks sidecar unreachable at ${baseUrl}: ${String(err)}`,
    );
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`MotionBricks locomotion failed (${res.status}): ${detail.slice(0, 400)}`);
  }
  return (await res.json()) as MotionBricksLocomotionResponse;
}

/**
 * Generates a multi-stage Smart Primitive interaction (sit/stand, jump, vault,
 * duck under) or transitions seamlessly into a real mocap idle clip.
 */
export async function generateMotionBricksAction(
  request: MotionBricksActionRequest,
  baseUrl: string = MOTIONBRICKS_SIDECAR_URL,
  timeoutMs = 45000,
): Promise<MotionBricksGenerateResponse> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/generate_action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        context: request.context,
        action: request.action,
        position: request.position ?? [0, 0],
        heading: request.heading ?? 0,
        speed: request.speed ?? 1.5,
        prop_position: request.propPosition,
        prop_yaw: request.propYaw,
        allowed_token_counts: request.allowedTokenCounts,
        correct_generated_diff: request.correctGeneratedDiff ?? true,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new MotionBricksUnavailableError(
      `MotionBricks sidecar unreachable at ${baseUrl}: ${String(err)}`,
    );
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`MotionBricks action failed (${res.status}): ${detail.slice(0, 400)}`);
  }
  return (await res.json()) as MotionBricksGenerateResponse;
}
