import {installBrowserLocksFixture} from './browserLocksFixture';
/** Missing chronicle listings must be recovered from real saved bytes, never a rebuilt journey. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { simpleHash } from '../../../utils/core';
import { MIGRATION_FLAG_KEY, SLOT_INDEX_KEY, SLOT_PREFIX } from '../saveLoadConstants';

const records = vi.hoisted(() => new Map<string, string>());
const idb = vi.hoisted(() => ({ put: vi.fn(), keys: vi.fn() }));
vi.mock('../../indexedDBStorageService', () => ({
  isAvailable: async () => true,
  getAllKeys: idb.keys,
  getSave: async (key: string) => records.get(key) ?? null,
  putSave: idb.put,
}));
const key = `${SLOT_PREFIX}evening`;
const envelope = () => {
  const state = { saveTimestamp: 200, gold: 23.99, party: [], inventory: [], currentLocationId: 'cell_1378' };
  return { version: '0.1.0', slotId: key, slotName: 'Mira - market return and evening',
    state, checksum: simpleHash(JSON.stringify(state)), preview: { playtimeSeconds: 123 } };
};

beforeEach(() => {
  installBrowserLocksFixture();
  vi.resetModules(); vi.clearAllMocks(); records.clear(); localStorage.clear(); sessionStorage.clear();
  localStorage.setItem(MIGRATION_FLAG_KEY, 'true');
  idb.keys.mockImplementation(async () => [...records.keys()]);
});
afterEach(async () => (await import('../saveSlotIndex')).teardownSlotIndexStorageSync());

describe('recovering a missing saved chronicle listing', () => {
  it('recovers an IndexedDB-only named record during startup without writing any campaign bytes', async () => {
    const bytes = JSON.stringify(envelope()); records.set(key, bytes);
    const index = await import('../saveSlotIndex');
    expect(index.getSaveSlots()).toEqual([]); // The title menu already cached the incomplete list.
    await (await import('../saveStorageInit')).initializeStorage();
    expect(index.getSaveSlots()).toEqual([expect.objectContaining({
      slotId: key, slotName: 'Mira - market return and evening', lastSaved: 200, playtimeSeconds: 123,
    })]);
    expect(records.get(key)).toBe(bytes);
    expect(idb.put).not.toHaveBeenCalled();
  });

  it.each(['checksum', 'slotId', 'timestamp', 'version', 'missing'] as const)(
    'does not advertise an unverified %s record', async defect => {
      const saved = envelope();
      if (defect === 'checksum') saved.checksum++;
      if (defect === 'slotId') saved.slotId = `${SLOT_PREFIX}someone-else`;
      if (defect === 'timestamp') { saved.state.saveTimestamp = NaN; saved.checksum = simpleHash(JSON.stringify(saved.state)); }
      if (defect === 'version') saved.version = 'future';
      if (defect !== 'missing') records.set(key, JSON.stringify(saved));
      idb.keys.mockResolvedValue([key]);
      await (await import('../saveStorageInit')).initializeStorage();
      expect((await import('../saveSlotIndex')).getSaveSlots()).toEqual([]);
      expect(idb.put).not.toHaveBeenCalled();
    },
  );

  it('merges a fresh shared index instead of overwriting another page with a stale cache', async () => {
    const index = await import('../saveSlotIndex');
    const { setIndexedDbAvailable } = await import('../saveLoadHelpers'); setIndexedDbAvailable(true);
    expect(index.getSaveSlots()).toEqual([]);
    const other = { slotId: `${SLOT_PREFIX}other`, slotName: 'Other earned journey', lastSaved: 300 };
    localStorage.setItem(SLOT_INDEX_KEY, JSON.stringify([other]));
    index.upsertSlotMetadata({ slotId: key, slotName: 'Evening', lastSaved: 200 });
    expect(index.getSaveSlots()).toEqual([other, expect.objectContaining({ slotId: key })]);
    index.removeSlotMetadata(key);
    expect(index.getSaveSlots()).toEqual([other]);
  });

  it('does not resurrect a deleted record on a later startup', async () => {
    records.set(key, JSON.stringify(envelope()));
    const { initializeStorage } = await import('../saveStorageInit'); await initializeStorage();
    const index = await import('../saveSlotIndex');
    records.delete(key); index.removeSlotMetadata(key);
    await initializeStorage(); expect(index.getSaveSlots()).toEqual([]);
  });

  it('keeps an entry another page writes while payload enumeration is pending', async () => {
    records.set(key, JSON.stringify(envelope()));
    let finish!: (keys: string[]) => void;
    idb.keys.mockImplementation(() => new Promise<string[]>(resolve => { finish = resolve; }));
    const startup = (await import('../saveStorageInit')).initializeStorage();
    await vi.waitFor(() => expect(idb.keys).toHaveBeenCalledOnce());
    const other = { slotId: `${SLOT_PREFIX}other`, slotName: 'Other journey', lastSaved: 300 };
    localStorage.setItem(SLOT_INDEX_KEY, JSON.stringify([other]));
    finish([key]); await startup;
    expect((await import('../saveSlotIndex')).getSaveSlots()).toEqual([
      other, expect.objectContaining({ slotId: key, lastSaved: 200 }),
    ]);
  });

  it('retains normal loading metadata when enumeration fails', async () => {
    const existing = { slotId: key, slotName: 'Existing chronicle', lastSaved: 200 };
    localStorage.setItem(SLOT_INDEX_KEY, JSON.stringify([existing]));
    idb.keys.mockRejectedValue(new Error('read transaction failed'));
    await (await import('../saveStorageInit')).initializeStorage();
    expect((await import('../saveSlotIndex')).getSaveSlots()).toEqual([existing]);
    expect(idb.put).not.toHaveBeenCalled();
  });

  it('enriches an already-listed bare legacy record without inventing play or saved dates', async () => {
    const original = JSON.stringify({ party: [{ id: 'legacy-hero', name: 'Ryn' }], worldSeed: 17, currentLocationId: 'cell_12' });
    records.set(key, original);
    localStorage.setItem(SLOT_INDEX_KEY, JSON.stringify([{ slotId: key, slotName: 'Old journey', lastSaved: 999 }]));
    await (await import('../saveStorageInit')).initializeStorage();
    const slots = (await import('../saveSlotIndex')).getSaveSlots();
    expect(slots).toEqual([expect.objectContaining({ slotId: key, characterName: 'Ryn', journeyName: 'World 17', lastSaved: 0 })]);
    expect(slots[0].lastPlayed).toBeUndefined();
    expect(records.get(key)).toBe(original);
    expect(idb.put).not.toHaveBeenCalled();
  });
});
