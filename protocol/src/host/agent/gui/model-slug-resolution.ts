import type { GuiAgentModelOption } from "./unary-schemas";

/**
 * Entitlement changes can add or remove tier markers in the live catalog,
 * leaving a stored slug out of sync.
 * Prefer exact slugs because multiple rows can share a resolved model.
 */
export type ModelMatch =
  | { readonly kind: "exact"; readonly model: GuiAgentModelOption }
  | {
      readonly kind: "alias";
      /**
       * First match in catalog order, for reads only. Even a unique alias
       * can float, so writing it back could silently replace a version pin.
       */
      readonly model: GuiAgentModelOption;
      /** `true` when more than one row publishes this canonical id. */
      readonly ambiguous: boolean;
      /** Every tied row, `model` first. Length 1 unless `ambiguous`. */
      readonly tied: readonly GuiAgentModelOption[];
    }
  | { readonly kind: "none" };

/**
 * Current routing metadata can be decorated, duplicated and change over
 * time. Use it for matching and display only, never as durable identity.
 */
export const RESOLVED_MODEL_METADATA_KEY = "resolvedModel";

/** Adapters may omit the canonical id. Such rows match exact slugs only. */
export function modelResolvedModel(model: GuiAgentModelOption): string | null {
  const resolved = model.metadata[RESOLVED_MODEL_METADATA_KEY];
  if (typeof resolved !== "string") return null;
  return resolved.length === 0 ? null : resolved;
}

/**
 * Claude stamps each fallback row after a failed live read. Diagnostics
 * can distinguish stale catalog misses, and the host skips saving stale
 * results as fresh model lists.
 */
export const CATALOG_SERVED_STALE_METADATA_KEY = "catalogServedStale";

/** Whether this catalog read was answered from a retained (stale) catalog. */
export function catalogServedStale(
  models: readonly GuiAgentModelOption[],
): boolean {
  return models.at(0)?.metadata[CATALOG_SERVED_STALE_METADATA_KEY] === true;
}

const NO_MATCH: ModelMatch = { kind: "none" };

// Match numeric tiers like [1m] and [200k], keeping [preview] distinct.
// Keep the grammar aligned with the host rate catalog.
const TIER_MARKER_PATTERN = /\[\d+[a-z]?\]$/i;

interface TierSplit {
  readonly bare: string;
  /** Lowercased, since the grammar is case-insensitive; `null` when absent. */
  readonly marker: string | null;
}

function splitTierMarker(value: string): TierSplit {
  const match = TIER_MARKER_PATTERN.exec(value);
  if (match === null) return { bare: value, marker: null };
  return {
    bare: value.slice(0, match.index),
    marker: match[0].toLowerCase(),
  };
}

/**
 * How closely `candidate` names the model `input` names, once markers are set
 * aside: `2` for the same marker on both sides (reachable only through a
 * case-only difference, since identical strings match in pass 1 or 2), `1` for
 * a marker on one side only, `0` for no match. Two different markers (`[1m]`,
 * `[200k]`) name two different tiers and never match.
 */
function tierMatchRank(input: TierSplit, candidate: string): number {
  const other = splitTierMarker(candidate);
  if (other.bare !== input.bare) return 0;
  if (input.marker === null || other.marker === null) return 1;
  return input.marker === other.marker ? 2 : 0;
}

/**
 * Whether any field of the row names a tier other than the one `input` names.
 * A row's `slug` and `resolvedModel` describe one model, so a conflicting marker
 * on the field that is not being compared still disqualifies it.
 */
function rowNamesOtherTier(
  input: TierSplit,
  slug: string,
  resolved: string,
): boolean {
  if (input.marker === null) return false;
  return [slug, resolved].some((value) => {
    const marker = splitTierMarker(value).marker;
    return marker !== null && marker !== input.marker;
  });
}

/**
 * How many distinct tiers the rows name across both fields. More than one
 * means the rows are the same id at different tiers, not one model.
 */
function distinctTierCount(rows: readonly GuiAgentModelOption[]): number {
  const markers = new Set<string>();
  for (const row of rows) {
    for (const value of [row.slug, modelResolvedModel(row)]) {
      if (value === null) continue;
      const marker = splitTierMarker(value).marker;
      if (marker !== null) markers.add(marker);
    }
  }
  return markers.size;
}

/**
 * The rows whose `field` is the closest tier match for `input`. Only a row that
 * publishes `resolvedModel` takes part: that is the signal of an adapter whose
 * catalog decorates slugs, and every other row stays on exact-only matching.
 */
function closestTierMatches(
  models: readonly GuiAgentModelOption[],
  input: TierSplit,
  field: (model: GuiAgentModelOption) => string | null,
): GuiAgentModelOption[] {
  let bestRank = 0;
  let best: GuiAgentModelOption[] = [];
  for (const candidate of models) {
    const resolved = modelResolvedModel(candidate);
    if (resolved === null) continue;
    if (rowNamesOtherTier(input, candidate.slug, resolved)) continue;
    const value = field(candidate);
    if (value === null) continue;
    const rank = tierMatchRank(input, value);
    if (rank === 0 || rank < bestRank) continue;
    if (rank > bestRank) {
      bestRank = rank;
      best = [];
    }
    best.push(candidate);
  }
  return best;
}

/**
 * Scope models to one harness with {@link modelsForHarness} because
 * different harnesses can share a slug. An empty slug means no selection.
 *
 * Try exact slug, then resolvedModel. Only rows with a nonempty resolvedModel
 * qualify for tier matching. Providers can add or drop tiers. Prefer slug to
 * resolvedModel, then matching markers to missing markers. Reject a
 * conflicting tier on either field and leave cross-tier ties unresolved.
 * Keep sending the stored slug to the CLI even when an alias matches.
 */
export function resolveModelBySlug(
  models: readonly GuiAgentModelOption[],
  slug: string,
): ModelMatch {
  if (slug.length === 0) return NO_MATCH;
  const exact = models.find((candidate) => candidate.slug === slug);
  if (exact !== undefined) return { kind: "exact", model: exact };
  const tied = models.filter(
    (candidate) => modelResolvedModel(candidate) === slug,
  );
  const first = tied.at(0);
  if (first !== undefined) {
    return { kind: "alias", model: first, ambiguous: tied.length > 1, tied };
  }
  const input = splitTierMarker(slug);
  if (input.bare.length === 0) return NO_MATCH;
  // Slug before resolvedModel, as in passes 1 and 2: merging the two into one
  // tie would pick between different models by catalog order.
  const bySlug = closestTierMatches(models, input, (row) => row.slug);
  const tierTied =
    bySlug.length > 0
      ? bySlug
      : closestTierMatches(models, input, modelResolvedModel);
  const tierFirst = tierTied.at(0);
  if (tierFirst === undefined) return NO_MATCH;
  // An unmarked input tied across rows that name different tiers says nothing
  // about which tier it means, so it stays unresolved rather than covered.
  if (distinctTierCount(tierTied) > 1) return NO_MATCH;
  return {
    kind: "alias",
    model: tierFirst,
    ambiguous: tierTied.length > 1,
    tied: tierTied,
  };
}

/** Scope a mixed catalog to one harness before resolving. */
export function modelsForHarness(
  models: readonly GuiAgentModelOption[],
  harnessId: string,
): GuiAgentModelOption[] {
  return models.filter((candidate) => candidate.harnessId === harnessId);
}

/**
 * Read shared capabilities from the first match. For fields that may
 * differ between tied rows, check {@link aliasTieDisagreement} first.
 */
export function readableModelMatch(
  match: ModelMatch,
): GuiAgentModelOption | null {
  return match.kind === "none" ? null : match.model;
}

/**
 * Whether the catalog covers this slug at all, by either pass.
 *
 * This is "is the selection valid?" - answered `true` for a held alias. It is
 * NOT "may I rewrite the stored slug?", which no alias ever licenses (see
 * {@link ModelMatch}). Conflating the two strands a working selection in the
 * same unconfirmed state as a dead one.
 */
export function modelMatchIsCovered(match: ModelMatch): boolean {
  return match.kind !== "none";
}

/**
 * Whether the rows tied on an ambiguous alias match disagree on a field the
 * caller actually consumes.
 *
 * `project` must return a primitive - comparison is `Object.is`, so a caller
 * reading an array or object field should project it to a stable string.
 */
export function aliasTieDisagreement<T>(
  match: ModelMatch,
  project: (model: GuiAgentModelOption) => T,
): boolean {
  if (match.kind !== "alias" || !match.ambiguous) return false;
  const first = project(match.model);
  return match.tied.some((candidate) => !Object.is(project(candidate), first));
}

/** Claude's own `default` row: no model by name, only what Claude picks. */
export function isClaudeDefaultModel(
  harnessId: GuiAgentModelOption["harnessId"],
  modelSlug: string,
): boolean {
  return harnessId === "claude" && modelSlug === "default";
}

/**
 * The model to use when none was chosen: the first row of the harness's list.
 *
 * Claude's first row is its `default`, whose model differs by account and
 * changes over time, so the named row for the same model stands in for it, or
 * the first named row when none is. `default` itself is the answer only when
 * the list names no model.
 */
export function pickDefaultModel(
  models: readonly GuiAgentModelOption[],
): GuiAgentModelOption | null {
  const first = models.at(0);
  if (first === undefined) return null;
  if (!isClaudeDefaultModel(first.harnessId, first.slug)) return first;
  const named = modelsForHarness(models, "claude").filter(
    (model) => !isClaudeDefaultModel(model.harnessId, model.slug),
  );
  const sameModel = readableModelMatch(
    resolveModelBySlug(named, modelResolvedModel(first) ?? ""),
  );
  return sameModel ?? named.at(0) ?? first;
}
