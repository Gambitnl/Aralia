/**
 * Re-export shim: the implementation moved to
 * systems/worldforge/residentSourceDigest.ts so systems-layer code can import
 * it without violating the C11 layering rule (systems/ must not import
 * components/). Component importers keep using this path unchanged.
 */
export { residentSourceDigest, writeResidentSourceJson } from '@/systems/worldforge/residentSourceDigest';
