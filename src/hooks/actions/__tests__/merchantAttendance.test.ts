import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMerchantAction, handleOpenDynamicMerchant } from '../handleMerchantInteraction';
import type { Action, GameState } from '../../../types';
import { businessAttendance } from '../../../systems/economy/businessAttendance';
import { registerPhysicalMerchantContact } from '../../../systems/economy/physicalMerchantContact';

vi.mock('../../../systems/economy/businessAttendance', () => ({ businessAttendance: vi.fn() }));

describe('off-duty merchant execution', () => {
  beforeEach(() => vi.mocked(businessAttendance).mockResolvedValue({open:false,hours:'08:00–18:00',reason:'The keeper is off duty. Trading hours: 08:00–18:00.'}));
  const state = { worldBusinesses:{shop:{id:'shop',ownerId:'keeper'}},generatedNpcs:{},gold:14.12,inventory:[],
    gameTime:new Date('0351-01-02T05:13:00Z') } as unknown as GameState;
  it('refuses browse before registration or stock backfill', async () => {
    const dispatch=vi.fn(),addMessage=vi.fn();
    await handleOpenDynamicMerchant({gameState:state,dispatch,addMessage,addGeminiLog:vi.fn(),generalActionContext:'',
      action:{type:'OPEN_DYNAMIC_MERCHANT',label:'Browse',payload:{merchantType:'shop_tavern',buildingId:'keeper'}}} as never);
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('off duty'),'system');
    // Off-duty refusals also reach the 3D notification surface; system logs
    // alone are hidden there. No registry, stock or meeting action is allowed.
    expect(dispatch.mock.calls.map(([action])=>action.type)).toEqual(['SET_LOADING','ADD_NOTIFICATION','SET_LOADING']);
  });
  it.each(['BUY_ITEM','SELL_ITEM','HAGGLE_ITEM'])('refuses %s from a window opened during the previous shift', async type => {
    const dispatch=vi.fn(),addMessage=vi.fn();
    await handleMerchantAction({gameState:state,dispatch,addMessage,
      action:{type,label:type,payload:{merchantId:'keeper'}} as Action} as never);
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('08:00–18:00'),'system');
    expect(dispatch.mock.calls.map(([action])=>action.type)).toEqual(['ADD_NOTIFICATION']);
    expect(state.gold).toBe(14.12);
  });
});

describe('physical merchant contact across asynchronous admission', () => {
  const state = {worldBusinesses: {shop: {id: 'shop', ownerId: 'keeper'}}, generatedNpcs: {},
    gameTime: new Date('0351-01-02T09:00:00Z')} as unknown as GameState;
  beforeEach(() => vi.mocked(businessAttendance).mockReset());
  async function browse(checkPhysicalAccess: () => string | null) {
    const dispatch = vi.fn(), addMessage = vi.fn();
    await handleOpenDynamicMerchant({gameState: state, dispatch, addMessage, addGeminiLog: vi.fn(), generalActionContext: '',
      action: {type: 'OPEN_DYNAMIC_MERCHANT', label: 'Browse', payload: {
        merchantType: 'shop_general', buildingId: 'keeper', checkPhysicalAccess}}} as never);
    return {dispatch, addMessage};
  }
  it('refuses lost initial contact before even loading business attendance', async () => {
    const result = await browse(() => 'Move closer to meet this resident.');
    expect(businessAttendance).not.toHaveBeenCalled();
    expect(result.addMessage).toHaveBeenCalledWith('Move closer to meet this resident.', 'system');
    expect(result.dispatch.mock.calls.map(([action]) => action.type)).toEqual(['SET_LOADING', 'ADD_NOTIFICATION', 'SET_LOADING']);
  });
  it('rechecks after attendance and makes no stock, registry or memory changes when the keeper leaves', async () => {
    let present = true;
    vi.mocked(businessAttendance).mockImplementation(async () => {
      present = false;
      return {open: true, hours: '08:00–18:00'};
    });
    const before = JSON.stringify(state), check = vi.fn(() => present ? null : 'The keeper has left the counter.');
    const result = await browse(check);
    expect(check).toHaveBeenCalledTimes(2);
    expect(businessAttendance).toHaveBeenCalledTimes(1);
    expect(result.dispatch.mock.calls.map(([action]) => action.type)).toEqual(['SET_LOADING', 'ADD_NOTIFICATION', 'SET_LOADING']);
    expect(result.addMessage).toHaveBeenCalledWith('The keeper has left the counter.', 'system');
    expect(JSON.stringify(state)).toBe(before);
  });
  it('fails closed when the body reader is no longer available', async () => {
    const result = await browse(() => {throw new Error('disposed body');});
    expect(businessAttendance).not.toHaveBeenCalled();
    expect(result.addMessage).toHaveBeenCalledWith(expect.stringContaining('could not be verified'), 'system');
    expect(result.dispatch.mock.calls.map(([action]) => action.type)).toEqual(['SET_LOADING', 'ADD_NOTIFICATION', 'SET_LOADING']);
  });
});

describe('physical contact throughout an open merchant window', () => {
  beforeEach(() => vi.mocked(businessAttendance).mockReset());
  it.each(['BUY_ITEM', 'SELL_ITEM', 'BARTER_ITEMS', 'HAGGLE_ITEM'])('refuses %s after the body leaves, before any effect', async type => {
    const contact = registerPhysicalMerchantContact('keeper', () => 'The keeper is no longer at the counter.');
    const state = {merchantModal: {isOpen: true, merchantId: 'keeper', physicalContactId: contact.id},
      gold: 24, inventory: [], npcMemory: {}} as unknown as GameState;
    const before = JSON.stringify(state), dispatch = vi.fn(), addMessage = vi.fn();
    await handleMerchantAction({gameState: state, dispatch, addMessage,
      action: {type, payload: {merchantId: 'keeper'}}} as never);
    expect(businessAttendance).not.toHaveBeenCalled();
    expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual(['ADD_NOTIFICATION']);
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('no longer'), 'system');
    expect(JSON.stringify(state)).toBe(before);
    contact.release();
  });
  it.each(['BUY_ITEM', 'SELL_ITEM', 'BARTER_ITEMS', 'HAGGLE_ITEM'])('rechecks %s after awaited attendance', async type => {
    let present = true;
    const contact = registerPhysicalMerchantContact('keeper', () => present ? null : 'The keeper left during the quote.');
    vi.mocked(businessAttendance).mockImplementation(async () => {present = false; return {open: true, hours: '08:00–18:00'};});
    const state = {merchantModal: {isOpen: true, merchantId: 'keeper', physicalContactId: contact.id},
      worldBusinesses: {shop: {id: 'shop', ownerId: 'keeper'}}, gold: 24, inventory: [], npcMemory: {}} as unknown as GameState;
    const before = JSON.stringify(state), dispatch = vi.fn(), addMessage = vi.fn();
    await handleMerchantAction({gameState: state, dispatch, addMessage, action: {type, payload: {merchantId: 'keeper'}}} as never);
    expect(businessAttendance).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual(['ADD_NOTIFICATION']);
    expect(addMessage).toHaveBeenCalledWith(expect.stringContaining('during the quote'), 'system');
    expect(JSON.stringify(state)).toBe(before);
    contact.release();
  });
  it('refuses merchant-id substitution and a physical reference restored without a mounted reader', async () => {
    const state = {merchantModal: {isOpen: true, merchantId: 'keeper', physicalContactId: 'physical-shop:old-save'}} as unknown as GameState;
    for (const merchantId of ['neighbor', 'keeper']) {
      const dispatch = vi.fn();
      await handleMerchantAction({gameState: state, dispatch, addMessage: vi.fn(),
        action: {type: 'BUY_ITEM', payload: {merchantId}}} as never);
      expect(dispatch.mock.calls.map(([action]) => action.type)).toEqual(['ADD_NOTIFICATION']);
    }
    expect(businessAttendance).not.toHaveBeenCalled();
  });
});
