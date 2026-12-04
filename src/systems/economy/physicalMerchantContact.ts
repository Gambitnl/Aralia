/** Connects the normal trade handler to one currently reached 3D proprietor.
 * Only an opaque reference enters the merchant window. Body readers stay here,
 * outside campaign data; reload, teardown or a new contact invalidates old ones.
 * This supplies presence, not stock, prices, ownership or opening hours. */

// @dependencies-start
/**
 * ARCHITECTURAL ADVISORY:
 * LOCAL HELPER: This file has a small, manageable dependency footprint.
 *
 * Last Sync: 06/11/2026, 23:47:13
 * Dependents: components/World3D/World3DWrapper.tsx, hooks/actions/handleMerchantInteraction.ts
 * Imports: None
 *
 * MULTI-AGENT SAFETY:
 * If you modify exports/imports, re-run the sync tool to update this header:
 * > npx tsx misc/dev_hub/codebase-visualizer/server/index.ts --sync [this-file-path]
 * See misc/dev_hub/codebase-visualizer/VISUALIZER_README.md for more info.
 */
// @dependencies-end

type Contact = {id: string; merchantId: string; read: () => string | null};
let active: Contact | null = null;

export function registerPhysicalMerchantContact(merchantId: string, read: () => string | null): {id: string; release: () => void} {
  const contact: Contact = {id: `physical-shop:${crypto.randomUUID()}`, merchantId, read};
  active = contact;
  return {id: contact.id, release: () => {if (active === contact) active = null;}};
}

/** A reference alone never grants service. Re-read the actual body, doors,
 * ownership and current routine before each economic or social trade effect. */
export function physicalMerchantContactError(id: string, merchantId: string | undefined): string | null {
  if (!active || active.id !== id || active.merchantId !== merchantId) {
    return 'This physical shop contact has ended. Approach the keeper again.';
  }
  try { return active.read(); }
  catch { return 'The keeper’s physical location could not be verified.'; }
}
