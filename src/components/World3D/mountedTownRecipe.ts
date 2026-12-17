import type { TownLifeRegistry } from '@/systems/worldforge/roster/agentLife';
import type { ObservedTownSource } from '@/systems/worldforge/town/observedTownSource';
import type { SavedTownCapture } from '@/systems/worldforge/town/townSourceCustody';

/** Owns comparison evidence for one committed generation effect, not a save
 * or geometry cache. A genuine generation still receives the full recipe. */
export interface MountedTownRecipe {
  key: string;
  recipe: string;
  firstObservation?: ObservedTownSource;
  loggedReuse?: boolean;
}

/** Called only by its still-current, qualified resident capture owner after
 * the ordinary save path has admitted the receipt. The later reducer state
 * must nonetheless commit the exact observation before it may reuse a key. */
export function rememberMountedTownObservation(mounted: MountedTownRecipe, receipt: SavedTownCapture) {
  if (receipt.townSources?.length === 1 && mounted.firstObservation === undefined) {
    mounted.firstObservation = receipt.townSources[0];
  }
}

/** Render-time resolution is pure. Key and authoritative worker JSON are
 * intentionally distinct, so a change of cell, phase etc. reads the full
 * newest recipe even when this particular save needed no second worker. */
export function selectMountedTownRecipe(
  recipe: string, towns: TownLifeRegistry, mounted: MountedTownRecipe | null,
): {key: string; reused?: MountedTownRecipe} {
  if (!mounted) return {key: recipe};
  if (recipe === mounted.recipe) return {key: mounted.key};
  const owned = mounted.firstObservation;
  if (!owned) return {key: recipe};
  const town = towns[owned.burgId];
  if (!town?.observedTownSource) return {key: recipe};
  // This includes normalized and adapted content, exact site, complete
  // physical source, timestamp and seal, not a coincidentally equal id/hash.
  const {observedTownSource, ...withoutObservation} = town;
  if (observedTownSource.signature !== owned.signature
    || JSON.stringify(observedTownSource) !== JSON.stringify(owned)) return {key: recipe};
  // Includes every other town and all projected fields. Also refuses replacing
  // an existing seal: with the field removed, that base no longer matches.
  return JSON.stringify({...towns,[owned.burgId]:withoutObservation}) === mounted.recipe
    ? {key: mounted.key,reused:mounted} : {key: recipe};
}
