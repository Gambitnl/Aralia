import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockGameState, logger } from '@/utils/core';
import { installBrowserLocksFixture } from './browserLocksFixture';
import { ensurePlaySession, releasePlaySession, sessionSaveKey } from '../playSession';
import { writeEmergencySnapshot } from '../emergencySnapshot';

let notices: string[];
function notice(event: Event) { notices.push((event as CustomEvent<string>).detail); }

beforeEach(async()=>{
  releasePlaySession();
  localStorage.clear();
  sessionStorage.clear();
  installBrowserLocksFixture();
  await ensurePlaySession();
  notices=[];
  window.addEventListener('aralia-save-failure',notice);
});
afterEach(()=>{
  vi.restoreAllMocks();
  releasePlaySession();
  window.removeEventListener('aralia-save-failure',notice);
});

describe('emergency snapshot writes',()=>{
  it.each([
    [new DOMException('Private technical quota detail.', 'QuotaExceededError'),
      'Browser storage is full. The emergency backup could not be updated. Previous recovery records are preserved.'],
    [new Error('Private technical write failure.'), 'Emergency save failed. Previous recovery records are preserved.'],
  ])('preserves previous bytes and reports safe failure details for %j',(error,expected)=>{
    const state=createMockGameState();
    const key=sessionSaveKey('emergency');
    const previous='{"previous":"owned recovery"}';
    const backupOther='{"previous":"separate backup"}';
    localStorage.setItem(key,previous);
    localStorage.setItem('test-other-backup',backupOther);
    const underlying=Storage.prototype.setItem;
    const write=vi.spyOn(Storage.prototype,'setItem').mockImplementation(function(this:Storage,k,value){
      if(this===localStorage&&k===key)throw error;
      return underlying.call(this,k,value);
    });
    const remove=vi.spyOn(Storage.prototype,'removeItem');
    const diagnostics=vi.spyOn(logger,'error').mockImplementation(()=>{});
    const result=writeEmergencySnapshot(state,{slotId:sessionSaveKey('autosave'),slotName:'Auto-Save',isAutoSave:true});
    expect(result.succeeded).toBe(false);
    result.clearIfCurrent();
    expect(write.mock.calls.filter(([k])=>k===key)).toHaveLength(1);
    expect(remove).not.toHaveBeenCalled();
    expect(localStorage.getItem(key)).toBe(previous);
    expect(localStorage.getItem('test-other-backup')).toBe(backupOther);
    expect(diagnostics).toHaveBeenCalledExactlyOnceWith('Emergency save failed',{error});
    expect(notices).toEqual([expected]);
  });

  it('still writes a normal emergency backup and does not clear a replacement',()=>{
    const state=createMockGameState({gold:42});
    const key=sessionSaveKey('emergency');
    const result=writeEmergencySnapshot(state,{slotId:sessionSaveKey('autosave'),slotName:'Auto-Save',isAutoSave:true});
    expect(result.succeeded).toBe(true);
    expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject({state:{gold:42},isAutoSave:true});
    expect(notices).toEqual([]);
    localStorage.setItem(key,'newer recovery bytes');
    result.clearIfCurrent();
    expect(localStorage.getItem(key)).toBe('newer recovery bytes');
  });
});
