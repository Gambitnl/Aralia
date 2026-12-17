/**
 * Focused tests for CMB-GAP-004/005 rich combat channels (VISUAL_EFFECT and AUDIO_CUE).
 *
 * Verifies that messageFactory draft extractors and useCombatMessaging forward
 * visualEffect and soundCue payloads to registered consumers when enabled, and
 * stay silent when disabled or when a message does not opt into those channels.
 */
import { describe, it, expect, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  CombatMessageType,
  MessageChannel,
  MessagePriority,
  type CombatMessage,
} from '../../../types/combatMessages';
import { toVisualEffectDraft, toAudioCueDraft } from '../../../utils/combat/messageFactory';
import { useCombatMessaging } from '../useCombatMessaging';

// ============================================================================
// Draft Extractor Unit Tests
// ============================================================================
describe('CMB-GAP-004/005 channel draft extractors', () => {
  const baseMessage: CombatMessage = {
    id: 'msg-1',
    type: CombatMessageType.CRITICAL_HIT,
    priority: MessagePriority.HIGH,
    timestamp: 1000,
    channels: [MessageChannel.COMBAT_LOG, MessageChannel.VISUAL_EFFECT, MessageChannel.AUDIO_CUE],
    title: 'Critical Hit!',
    description: 'Aria crits Goblin for 24 slashing damage.',
    sourceEntityId: 'aria',
    targetEntityId: 'goblin-1',
    data: {
      damageType: 'slashing',
      isCritical: true,
      isSneakAttack: false,
      rawValue: 24,
      formattedValue: '24',
    },
    visualEffect: 'critical_slash',
    soundCue: 'sfx_crit_hit',
    duration: 2500,
  };

  it('extracts a visual effect draft when channel and visualEffect are present', () => {
    const draft = toVisualEffectDraft(baseMessage);
    expect(draft).toEqual({
      effectId: 'critical_slash',
      messageId: 'msg-1',
      messageType: CombatMessageType.CRITICAL_HIT,
      priority: MessagePriority.HIGH,
      sourceEntityId: 'aria',
      targetEntityId: 'goblin-1',
      duration: 2500,
    });
  });

  it('returns null from toVisualEffectDraft when channel is absent or visualEffect is missing', () => {
    expect(toVisualEffectDraft({ ...baseMessage, channels: [MessageChannel.COMBAT_LOG] })).toBeNull();
    expect(toVisualEffectDraft({ ...baseMessage, visualEffect: undefined })).toBeNull();
  });

  it('extracts an audio cue draft when channel and soundCue are present', () => {
    const draft = toAudioCueDraft(baseMessage);
    expect(draft).toEqual({
      soundCue: 'sfx_crit_hit',
      messageId: 'msg-1',
      messageType: CombatMessageType.CRITICAL_HIT,
      priority: MessagePriority.HIGH,
      sourceEntityId: 'aria',
      targetEntityId: 'goblin-1',
    });
  });

  it('returns null from toAudioCueDraft when channel is absent or soundCue is missing', () => {
    expect(toAudioCueDraft({ ...baseMessage, channels: [MessageChannel.COMBAT_LOG] })).toBeNull();
    expect(toAudioCueDraft({ ...baseMessage, soundCue: undefined })).toBeNull();
  });
});

// ============================================================================
// Hook Consumer Dispatch Tests
// ============================================================================
describe('useCombatMessaging channel dispatch', () => {
  it('forwards VISUAL_EFFECT and AUDIO_CUE payloads to registered callbacks', () => {
    const onVisualEffect = vi.fn();
    const onAudioCue = vi.fn();
    const { result } = renderHook(() => useCombatMessaging({ onVisualEffect, onAudioCue }));

    act(() => {
      result.current.addMessage({
        type: CombatMessageType.CRITICAL_HIT,
        priority: MessagePriority.HIGH,
        channels: [MessageChannel.COMBAT_LOG, MessageChannel.VISUAL_EFFECT, MessageChannel.AUDIO_CUE],
        title: 'Critical Hit!',
        description: 'Aria crits Goblin.',
        sourceEntityId: 'aria',
        targetEntityId: 'goblin-1',
        data: { damageType: 'slashing', isCritical: true, isSneakAttack: false },
        visualEffect: 'critical_slash',
        soundCue: 'sfx_crit_hit',
      });
    });

    expect(onVisualEffect).toHaveBeenCalledTimes(1);
    expect(onVisualEffect.mock.calls[0][0].effectId).toBe('critical_slash');
    expect(onAudioCue).toHaveBeenCalledTimes(1);
    expect(onAudioCue.mock.calls[0][0].soundCue).toBe('sfx_crit_hit');
  });

  it('respects enableVisualEffects and enableAudioCues config toggles', () => {
    const onVisualEffect = vi.fn();
    const onAudioCue = vi.fn();
    const { result } = renderHook(() => useCombatMessaging({ onVisualEffect, onAudioCue }));

    act(() => {
      result.current.updateConfig({ enableVisualEffects: false, enableAudioCues: false });
    });

    act(() => {
      result.current.addMessage({
        type: CombatMessageType.CRITICAL_HIT,
        priority: MessagePriority.HIGH,
        channels: [MessageChannel.VISUAL_EFFECT, MessageChannel.AUDIO_CUE],
        title: 'Critical Hit!',
        description: 'Muted hit.',
        data: { damageType: 'slashing', isCritical: true, isSneakAttack: false },
        visualEffect: 'critical_slash',
        soundCue: 'sfx_crit_hit',
      });
    });

    expect(onVisualEffect).not.toHaveBeenCalled();
    expect(onAudioCue).not.toHaveBeenCalled();
  });
});
