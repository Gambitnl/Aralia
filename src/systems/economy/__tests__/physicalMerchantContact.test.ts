/** References are not permission: only a still-mounted, matching live reader
 * can admit a trade. These checks do not claim native body/route acceptance. */
import {describe, expect, it} from 'vitest';
import {physicalMerchantContactError, registerPhysicalMerchantContact} from '../physicalMerchantContact';

describe('physical merchant contact lifetime', () => {
  it('re-reads presence rather than retaining a successful first encounter', () => {
    let reason: string | null = null;
    const contact = registerPhysicalMerchantContact('keeper', () => reason);
    expect(physicalMerchantContactError(contact.id, 'keeper')).toBeNull();
    reason = 'The keeper is walking home.';
    expect(physicalMerchantContactError(contact.id, 'keeper')).toBe(reason);
    contact.release();
    expect(physicalMerchantContactError(contact.id, 'keeper')).toContain('ended');
  });
  it('refuses another merchant and an unknown reference restored from data', () => {
    const contact = registerPhysicalMerchantContact('keeper', () => null);
    expect(physicalMerchantContactError(contact.id, 'neighbor')).toContain('ended');
    expect(physicalMerchantContactError('physical-shop:old-save', 'keeper')).toContain('ended');
    contact.release();
  });
  it('invalidates an old contact without letting its cleanup release a newer one', () => {
    const old = registerPhysicalMerchantContact('keeper', () => null);
    const current = registerPhysicalMerchantContact('keeper', () => null);
    old.release();
    expect(physicalMerchantContactError(old.id, 'keeper')).toContain('ended');
    expect(physicalMerchantContactError(current.id, 'keeper')).toBeNull();
    current.release();
  });
  it('fails closed for a disposed body reader', () => {
    const contact = registerPhysicalMerchantContact('keeper', () => {throw new Error('unmounted');});
    expect(physicalMerchantContactError(contact.id, 'keeper')).toContain('could not be verified');
    contact.release();
  });
});
