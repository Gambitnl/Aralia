/** Recovery copies preserve the original stored text before any world load.
 * These fixtures exercise store precedence and failures, not native geography. */
import {beforeEach,describe,expect,it,vi} from 'vitest';
import * as IDBStorage from '../../indexedDBStorageService';
import {setIndexedDbAvailable} from '../saveLoadHelpers';
import {waitForStorageInitialization} from '../saveStorageInit';
import {readStoredSavePayload} from '../saveLoadCore';

vi.mock('../../indexedDBStorageService',async importOriginal=>({
  ...await importOriginal<typeof import('../../indexedDBStorageService')>(),
  getSave:vi.fn(),putSave:vi.fn(),deleteSave:vi.fn(),
}));
vi.mock('../saveStorageInit',()=>({waitForStorageInitialization:vi.fn(async()=>{})}));

beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();vi.clearAllMocks();
  vi.mocked(IDBStorage.getSave).mockReset().mockResolvedValue(null);
  vi.mocked(waitForStorageInitialization).mockReset().mockResolvedValue(undefined);
  setIndexedDbAvailable(true);
});

describe('original saved-payload copies',()=>{
  it('copies primary text exactly instead of loading, parsing or substituting older legacy text',async()=>{
    const raw=' {"state":{"worldSeed":17,"position":447.45781531215005,"name":"Mára"},"checksum":77}\n';
    vi.mocked(IDBStorage.getSave).mockResolvedValue(raw);
    localStorage.setItem('aralia_rpg_slot_original','older legacy copy');
    localStorage.setItem('aralia_rpg_save_slots_index','original metadata');
    const before=JSON.stringify(Object.entries(localStorage));
    expect(await readStoredSavePayload('original')).toBe(raw);
    expect(IDBStorage.getSave).toHaveBeenCalledWith('aralia_rpg_slot_original');
    expect(IDBStorage.putSave).not.toHaveBeenCalled();
    expect(IDBStorage.deleteSave).not.toHaveBeenCalled();
    expect(JSON.stringify(Object.entries(localStorage))).toBe(before);
  });
  it('preserves malformed and empty primary records as evidence rather than falling back',async()=>{
    localStorage.setItem('aralia_rpg_autosave','different legacy world');
    for(const raw of ['unfinished {','']){
      vi.mocked(IDBStorage.getSave).mockResolvedValue(raw);
      expect(await readStoredSavePayload('aralia_rpg_autosave')).toBe(raw);
    }
  });
  it('uses legacy storage only when the primary record is absent',async()=>{
    localStorage.setItem('aralia_rpg_checkpoint_5min','original checkpoint');
    expect(await readStoredSavePayload('aralia_rpg_checkpoint_5min')).toBe('original checkpoint');
    expect(await readStoredSavePayload('missing')).toBeNull();
  });
  it('does not contact IndexedDB when existing storage selection is legacy-only',async()=>{
    setIndexedDbAvailable(false);
    localStorage.setItem('aralia_rpg_slot_legacy','original legacy text');
    expect(await readStoredSavePayload('legacy')).toBe('original legacy text');
    expect(IDBStorage.getSave).not.toHaveBeenCalled();
  });
  it('does not mask a primary read failure with another world from legacy storage',async()=>{
    localStorage.setItem('aralia_rpg_autosave','older world');
    vi.mocked(IDBStorage.getSave).mockRejectedValue(new Error('Primary read failed'));
    await expect(readStoredSavePayload('aralia_rpg_autosave')).rejects.toThrow('Primary read failed');
    expect(localStorage.getItem('aralia_rpg_autosave')).toBe('older world');
  });
  it('waits for storage ownership to settle before reading a record',async()=>{
    let ready!:()=>void;
    vi.mocked(waitForStorageInitialization).mockImplementation(()=>new Promise<void>(resolve=>{ready=resolve;}));
    const pending=readStoredSavePayload('original');
    expect(IDBStorage.getSave).not.toHaveBeenCalled();
    ready();await pending;
    expect(IDBStorage.getSave).toHaveBeenCalledTimes(1);
  });
  it('does not read either store when initialization refuses',async()=>{
    vi.mocked(waitForStorageInitialization).mockRejectedValue(new Error('Storage unavailable'));
    await expect(readStoredSavePayload('original')).rejects.toThrow('Storage unavailable');
    expect(IDBStorage.getSave).not.toHaveBeenCalled();
  });
});
