import { useEffect, useState } from 'react';

// Only detached, rendered sites need staged React mounts. Batched shells
// already render independently; map markers never mount here.
export function detachedSitesInOrder<T extends { markerOnly?: boolean }>(
  sites: readonly T[], batchedSites: Iterable<T>,
): T[] {
  const batched = new Set(batchedSites);
  return sites.filter(site => !site.markerOnly && !batched.has(site));
}

const SITES_PER_FRAME = 12;

/** GG-606: do not schedule any work once a chunk has mounted its sites. */
export function useStagedSiteCount(total: number, immediate: boolean): number {
  const [count, setCount] = useState(immediate || total <= SITES_PER_FRAME ? Infinity : SITES_PER_FRAME);
  useEffect(() => {
    if (count === Infinity) return;
    if (immediate || count >= total) {
      setCount(Infinity);
      return;
    }
    const frame = requestAnimationFrame(() => setCount(
      shown => shown + SITES_PER_FRAME >= total ? Infinity : shown + SITES_PER_FRAME,
    ));
    return () => cancelAnimationFrame(frame);
  }, [count, immediate, total]);
  return immediate ? Infinity : count;
}
