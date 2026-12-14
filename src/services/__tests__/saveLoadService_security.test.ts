import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadGame, getSaveSlots } from '../saveLoadService';
// Mock storage
const mockStorage: Record<string, string> = {};

// jsdom has no Web Locks; playSession refuses saves without it. Stub a
// grant-everything lock manager so load paths reach the mocked storage.
Object.defineProperty(navigator, 'locks', {
  configurable: true,
  value: {
    request: async (
      _name: string,
      optionsOrCallback: unknown,
      callback?: (lock: object) => Promise<unknown>,
    ) => {
      const cb = (typeof optionsOrCallback === 'function' ? optionsOrCallback : callback) as (
        lock: object,
      ) => Promise<unknown>;
      return cb({});
    },
  },
});

vi.mock('../../utils/core/storageUtils', () => ({
  SafeStorage: {
    getItem: vi.fn((key: string) => mockStorage[key] || null),
    setItem: vi.fn((key: string, value: string) => { mockStorage[key] = value; }),
    removeItem: vi.fn((key: string) => { delete mockStorage[key]; }),
    getAllKeys: vi.fn(() => Object.keys(mockStorage)),
  },
  SafeSession: {
    getItem: vi.fn(),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  }
}));

describe('saveLoadService Security Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key in mockStorage) delete mockStorage[key];
  });

  it('should handle malformed JSON in save slot gracefully', async () => {
    mockStorage['aralia_rpg_default_save'] = '{ "invalid": "json", '; // Malformed

    // Explicit slot: bare loadGame() now resolves the continue slot from the
    // slot index and reports 'Choose a Chronicle...' when there is none.
    const result = await loadGame('aralia_rpg_default_save');

    expect(result.success).toBe(false);
    expect(result.message).toContain('Save data corrupted');
  });

  it('should handle null/empty content in save slot', async () => {
    mockStorage['aralia_rpg_default_save'] = '';

    const result = await loadGame('aralia_rpg_default_save');

    expect(result.success).toBe(false);
    expect(result.message).toContain('No save game found');
  });

  it('should handle malformed JSON in slot index', () => {
    mockStorage['aralia_rpg_save_slots_index'] = 'NOT_JSON';

    const slots = getSaveSlots();

    // Should recover by ignoring the index and falling back to scanning slots (which are empty here)
    expect(Array.isArray(slots)).toBe(true);
    expect(slots.length).toBe(0);
  });
});


