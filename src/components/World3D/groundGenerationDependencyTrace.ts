/** Labels-only debug receipt for the ordinary 3D generation effect.
 * Identity checks match React's Object.is semantics; raw values never leave
 * the per-mounted diagnostic instance, and are freed after its record cap.
 */
const LABELS = [
  'location', 'world-seed', 'terrain-revision', 'ground-mode', 'phase',
  'entry-anchor', 'building-event-history', 'building-repair',
  'resident-source-transition', 'town-life-recipe', 'town-life-day',
  'retained-atlas-selection', 'world-position-setter', 'atlas-cell',
] as const;
type GroundGenerationLabel = typeof LABELS[number];
export type GroundGenerationDependencies = Readonly<Record<GroundGenerationLabel, unknown>>;
const MAX_RECORDS = 24;
const RECIPE_FIELDS = [
  ['canonical-population', 'canonicalPopulation'], ['layout-revision', 'layoutRevision'],
  ['staff-occupancy-policy', 'staffOccupancyRevision'], ['resident-age-policy', 'residentAgePolicyRevision'],
  ['shop-tenure', 'shops'], ['resident-roster', 'villagers'],
] as const;
type TownLifeChangedLabel = typeof RECIPE_FIELDS[number][0] |
  'town-registered' | 'town-removed' | 'first-observed-source' | 'retained-observed-source' | 'other-recipe-change';
type Recipe = Record<string, Record<string, unknown>>;

/** Examine the already-projected strings only when this one opt-in effect
 * dependency changed. Only fixed categories leave this private comparison. */
function townLifeChanges(before: unknown, after: unknown): TownLifeChangedLabel[] | undefined {
  if (typeof before !== 'string' || typeof after !== 'string') return undefined;
  try {
    const old = JSON.parse(before) as Recipe, current = JSON.parse(after) as Recipe;
    if (!old || !current || typeof old !== 'object' || typeof current !== 'object'
      || Array.isArray(old) || Array.isArray(current)) return undefined;
    const labels = new Set<TownLifeChangedLabel>();
    for (const id of new Set([...Object.keys(old), ...Object.keys(current)])) {
      if (!Object.hasOwn(old, id)) { labels.add('town-registered'); continue; }
      if (!Object.hasOwn(current, id)) { labels.add('town-removed'); continue; }
      const a = old[id], b = current[id];
      if (JSON.stringify(a.observedTownSource) !== JSON.stringify(b.observedTownSource))
        labels.add(a.observedTownSource === undefined ? 'first-observed-source' : 'retained-observed-source');
      for (const [label, field] of RECIPE_FIELDS) {
        if (JSON.stringify(a[field]) !== JSON.stringify(b[field])) labels.add(label);
      }
    }
    return labels.size ? [...labels] : ['other-recipe-change'];
  } catch { return undefined; }
}

export function shouldTraceGroundGeneration(devBuild: boolean, devMode: boolean, flag: string | null): boolean {
  return devBuild && devMode && flag === '1';
}

export function createGroundGenerationDependencyTrace() {
  let previous: GroundGenerationDependencies | undefined;
  let attempt = 0;
  return {
    record(inputs: GroundGenerationDependencies, nowMs: number) {
      if (attempt >= MAX_RECORDS) return null;
      const changed = previous ? LABELS.filter(label => !Object.is(previous?.[label], inputs[label])) : [];
      const kind = !previous ? 'initial' : changed.length === 0 ? 'effect-replay' : 'dependencies-changed';
      const recipeChanges = previous && changed.includes('town-life-recipe')
        ? townLifeChanges(previous['town-life-recipe'], inputs['town-life-recipe']) : undefined;
      attempt++;
      previous = attempt < MAX_RECORDS ? inputs : undefined;
      return { attempt, atMs: Number.isFinite(nowMs) ? Math.round(nowMs) : null, kind, changedLabels: changed,
        ...(recipeChanges ? {townLifeChangedLabels: recipeChanges} : {}) };
    },
  };
}
