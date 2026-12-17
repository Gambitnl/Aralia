import {expect,it,vi} from 'vitest';
import {createSaveTraceRecorder,saveTraceEnabled} from '../saveTrace';

it('requires a DEV build, developer mode and a deliberate flag; a current opt-out beats the original URL',()=>{
  const prior='https://test.invalid/?wf_save_trace=1';
  expect(saveTraceEnabled(true,true,'',undefined)).toBe(false);
  expect(saveTraceEnabled(false,true,'?wf_save_trace=1',prior)).toBe(false);
  expect(saveTraceEnabled(true,false,'?wf_save_trace=1',prior)).toBe(false);
  expect(saveTraceEnabled(true,true,'?phase=playing',prior)).toBe(true);
  expect(saveTraceEnabled(true,true,'?wf_save_trace=0',prior)).toBe(false);
  expect(saveTraceEnabled(true,true,'?wf_save_trace=1',undefined)).toBe(true);
});

it('separates first capture from waiting, payload and persistence without logging save identity',()=>{
  const log=vi.fn();
  let time=10;
  const recorder=createSaveTraceRecorder(()=>time,log);
  const a=recorder.begin('manual')!;
  time=14;
  a.captureReady('first-source');
  a.stage('storage-ready');
  a.stage('mutation-wait');
  time=36;
  a.stage('mutation-entered');
  a.stage('payload-stored');
  time=40;
  a.stage('persisted');
  const data=log.mock.calls.map(([line])=>{
    expect(line.startsWith('[world3d-save-trace] ')).toBe(true);
    return JSON.parse(line.slice('[world3d-save-trace] '.length));
  });
  expect(data.map(row=>row.stage)).toEqual([
    'start','capture-ready','storage-ready','mutation-wait','mutation-entered','payload-stored','persisted',
  ]);
  expect(data[1]).toEqual({attempt:1,kind:'manual',stage:'capture-ready',atMs:14,elapsedMs:4,captureKind:'first-source'});
  expect(data[4]).toEqual({attempt:1,kind:'manual',stage:'mutation-entered',atMs:36,elapsedMs:26});
  expect(data.at(-1)).toEqual({attempt:1,kind:'manual',stage:'persisted',atMs:40,elapsedMs:30});
});

it('bounds attempts and does not let a broken debug clock or sink affect saving',()=>{
  const broken=()=>{throw Error('SECRET');};
  const trace=createSaveTraceRecorder(broken,broken);
  for(let i=0;i<24;i++) expect(()=>trace.begin('rolling')?.stage('failed')).not.toThrow();
  expect(trace.begin('rolling')).toBeUndefined();
});
import {installBrowserLocksFixture} from './browserLocksFixture';
import {releasePlaySession} from '../playSession';
import {setIndexedDbAvailable} from '../saveLoadHelpers';
import {createMockGameState,createMockPlayerCharacter} from '@/utils/core';
import {GamePhase} from '@/types';
import {saveGame,refreshSaveSlotIndex} from '@/services/saveLoadService';

it('observes an actual ordinary save without an owner and does not change successful storage',async()=>{
  installBrowserLocksFixture();
  const url=window.location.href;
  localStorage.clear();sessionStorage.clear();
  setIndexedDbAvailable(false);refreshSaveSlotIndex();
  const observe=vi.spyOn(console,'info').mockImplementation(()=>{});
  const state=createMockGameState({phase:GamePhase.PLAYING,worldSeed:17,isDevModeEnabled:true,
    party:[createMockPlayerCharacter({id:'DO_NOT_PRINT_LEADER'})]});
  try {
    window.history.replaceState(null,'','?wf_save_trace=1');
    const result=await saveGame(state,'DO_NOT_PRINT_SLOT',undefined,{captureLiveResidents:true});
    expect(result.success).toBe(true);
    const lines=observe.mock.calls.map(([line])=>line).filter(line=>typeof line==='string'&&line.startsWith('[world3d-save-trace] '));
    const text=lines.join('\n');
    expect(text).not.toContain('DO_NOT_PRINT');
    const parsed=lines.map(line=>JSON.parse(line.slice('[world3d-save-trace] '.length)));
    expect(parsed.map(x=>x.stage)).toEqual([
      'start','capture-ready','storage-ready','mutation-wait','mutation-entered','payload-prepared','payload-stored','persisted',
    ]);
    expect(parsed[1].captureKind).toBe('no-owner');
    expect(localStorage.getItem('aralia_rpg_slot_DO_NOT_PRINT_SLOT')).not.toBeNull();
    observe.mockClear();
    window.history.replaceState(null,'','?wf_save_trace=0');
    expect((await saveGame(state,'off-proof',undefined,{captureLiveResidents:true})).success).toBe(true);
    expect(observe.mock.calls.every(([line])=>typeof line!=='string'||!line.startsWith('[world3d-save-trace] '))).toBe(true);
  } finally {offset(); }
  function offset(){releasePlaySession();localStorage.clear();sessionStorage.clear();observe.mockRestore();window.history.replaceState(null,'',url);}
});
