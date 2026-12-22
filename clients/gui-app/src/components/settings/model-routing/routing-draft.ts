import {
  createDefaultFallbackPolicy,
  type FallbackPolicy,
  type TierCandidate,
} from "@traycer/protocol/host/fallback-policy";
import {
  buildSeededFallbackTierGroups,
  SEEDED_DEFAULT_TIER_GROUP_ID,
} from "@traycer/protocol/host/fallback-tier-seed";

export type RoutingStepKind = "profile" | "tier" | "wait";

const STEP_KINDS: readonly RoutingStepKind[] = ["profile", "tier", "wait"];

export interface RoutingStep {
  readonly kind: RoutingStepKind;
  readonly on: boolean;
}

export interface RoutingTier {
  /** Stays the same through a rename, so the row keeps its focus and picker. */
  readonly key: string;
  readonly name: string;
  readonly candidates: readonly TierCandidate[];
  /**
   * Part of what the page saves. A new tier joins once it has a name and a
   * model; from then on it is saved even with no models left.
   */
  readonly saved: boolean;
}

/** What the page shows: the saved policy plus tiers not complete enough to save. */
export interface RoutingDraft {
  readonly enabled: boolean;
  /** All three steps in the order shown; the ladder is the ones turned on. */
  readonly steps: readonly RoutingStep[];
  readonly maxWaitMinutes: number;
  readonly returnToPreferred: FallbackPolicy["returnToPreferred"];
  readonly tiers: readonly RoutingTier[];
  readonly defaultTierGroupId: string | null;
}

/** The page always gives a switch 15 seconds, and writes one order for every problem. */
const GRACE_WINDOW_SECONDS = 15;

/** What an environment with nothing saved shows, and saves with its first change. */
export function seededRoutingPolicy(): FallbackPolicy {
  return {
    ...createDefaultFallbackPolicy(),
    tierGroups: buildSeededFallbackTierGroups(),
    defaultTierGroupId: SEEDED_DEFAULT_TIER_GROUP_ID,
  };
}

/** Reset: routing off, the default steps and the default tiers, in either store. */
export function resetRoutingPolicy(): FallbackPolicy {
  return { ...seededRoutingPolicy(), enabled: false };
}

let nextTierKey = 0;

function newTierKey(): string {
  nextTierKey += 1;
  return `tier-${String(nextTierKey)}`;
}

/**
 * The steps as listed: the ones on in their order, and each one off after the
 * last listed step that comes before it by default. Only the order of those on
 * is saved, so this is the same before and after a reload.
 */
function arrangeSteps(on: readonly RoutingStepKind[]): readonly RoutingStep[] {
  const listed: RoutingStepKind[] = [...on];
  STEP_KINDS.forEach((kind, at) => {
    if (listed.includes(kind)) return;
    const earlier = STEP_KINDS.slice(0, at).map((before) =>
      listed.indexOf(before),
    );
    listed.splice(Math.max(-1, ...earlier) + 1, 0, kind);
  });
  return listed.map((kind) => ({ kind, on: on.includes(kind) }));
}

function ladderFromSteps(
  steps: readonly RoutingStep[],
): readonly RoutingStepKind[] {
  return steps.filter((step) => step.on).map((step) => step.kind);
}

/**
 * The draft for `policy`. With the draft on screen, tiers keep their keys by
 * name, and tiers not yet saved stay on the page.
 */
export function draftFromPolicy(
  policy: FallbackPolicy,
  shown: RoutingDraft | null,
): RoutingDraft {
  const keyOf = (name: string): string =>
    shown?.tiers.find((tier) => tier.saved && tier.name === name)?.key ??
    newTierKey();
  return {
    enabled: policy.enabled,
    steps: arrangeSteps(
      policy.ladder.filter(
        (kind): kind is RoutingStepKind => kind !== "notify",
      ),
    ),
    maxWaitMinutes: policy.maxWaitMinutes,
    returnToPreferred: policy.returnToPreferred,
    tiers: [
      ...policy.tierGroups.map((group) => ({
        key: keyOf(group.id),
        name: group.id,
        candidates: group.candidates,
        saved: true,
      })),
      ...(shown?.tiers.filter((tier) => !tier.saved) ?? []),
    ],
    defaultTierGroupId: policy.defaultTierGroupId,
  };
}

/** Whether `tier` is saved by the next write. Names are unique by `tierNameProblem`. */
function joinsSave(tier: RoutingTier): boolean {
  return (
    tier.saved || (tier.name.trim().length > 0 && tier.candidates.length > 0)
  );
}

/** The draft with every tier now complete enough to save marked saved. */
export function withSavableTiers(draft: RoutingDraft): RoutingDraft {
  if (draft.tiers.every((tier) => tier.saved || !joinsSave(tier))) return draft;
  return {
    ...draft,
    tiers: draft.tiers.map((tier) =>
      joinsSave(tier) ? { ...tier, saved: true } : tier,
    ),
  };
}

/** The policy the page writes for `draft`: only saved tiers, no per-problem orders. */
export function policyFromDraft(draft: RoutingDraft): FallbackPolicy {
  const tierGroups = draft.tiers
    .filter((tier) => tier.saved)
    .map((tier) => ({ id: tier.name, candidates: [...tier.candidates] }));
  return {
    enabled: draft.enabled,
    ladder: [...ladderFromSteps(draft.steps), "notify"],
    graceWindowSeconds: GRACE_WINDOW_SECONDS,
    maxWaitMinutes: draft.maxWaitMinutes,
    returnToPreferred: draft.returnToPreferred,
    tierGroups,
    defaultTierGroupId: tierGroups.some(
      (group) => group.id === draft.defaultTierGroupId,
    )
      ? draft.defaultTierGroupId
      : null,
  };
}

export function samePolicy(a: FallbackPolicy, b: FallbackPolicy): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A tier just started: on the page, and saved once it has a name and a model. */
export function newTier(): RoutingTier {
  return { key: newTierKey(), name: "", candidates: [], saved: false };
}

export function addTier(draft: RoutingDraft, tier: RoutingTier): RoutingDraft {
  return { ...draft, tiers: [...draft.tiers, tier] };
}

/** Drops new tiers with nothing written in them, other than `keepKey`. */
export function discardBlankTiers(
  draft: RoutingDraft,
  keepKey: string | null,
): RoutingDraft {
  const tiers = draft.tiers.filter(
    (tier) =>
      tier.key === keepKey ||
      tier.saved ||
      tier.name !== "" ||
      tier.candidates.length > 0,
  );
  return tiers.length === draft.tiers.length ? draft : { ...draft, tiers };
}

/** Why `name` cannot be `key`'s name, or `null` when it can. */
export function tierNameProblem(
  draft: RoutingDraft,
  key: string,
  name: string,
): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "Name this tier";
  return draft.tiers.some(
    (tier) =>
      tier.key !== key &&
      // A default tier is taken under its stored id as well as its shown name.
      (tier.name === trimmed || tierDisplayName(tier.name) === trimmed),
  )
    ? "Another tier has this name"
    : null;
}

const SEEDED_TIER_NAMES: ReadonlyMap<string, string> = new Map([
  ["frontier", "Frontier"],
  ["flagship", "Flagship"],
  ["standard", "Standard"],
]);

/**
 * A tier's name as the page draws it: the default tiers' ids with a capital,
 * anything a person typed exactly as typed. The stored id is unchanged.
 */
export function tierDisplayName(name: string): string {
  return SEEDED_TIER_NAMES.get(name) ?? name;
}

/**
 * Renames a tier. A saved tier's id is its name, so the default tier follows
 * it in the same save. A name `tierNameProblem` refuses changes nothing.
 */
export function renameTier(
  draft: RoutingDraft,
  key: string,
  name: string,
): RoutingDraft {
  const tier = draft.tiers.find((candidate) => candidate.key === key);
  if (tier === undefined || tierNameProblem(draft, key, name) !== null)
    return draft;
  const trimmed = name.trim();
  if (trimmed === tierDisplayName(tier.name)) return draft;
  return {
    ...draft,
    tiers: draft.tiers.map((candidate) =>
      candidate.key === key ? { ...candidate, name: trimmed } : candidate,
    ),
    defaultTierGroupId:
      tier.saved && draft.defaultTierGroupId === tier.name
        ? trimmed
        : draft.defaultTierGroupId,
  };
}

export function removeTier(draft: RoutingDraft, key: string): RoutingDraft {
  const tier = draft.tiers.find((candidate) => candidate.key === key);
  if (tier === undefined) return draft;
  return {
    ...draft,
    tiers: draft.tiers.filter((candidate) => candidate.key !== key),
    defaultTierGroupId:
      tier.saved && draft.defaultTierGroupId === tier.name
        ? null
        : draft.defaultTierGroupId,
  };
}

/** Puts back a deleted tier, unless a tier of that name exists again. */
export function restoreTier(
  draft: RoutingDraft,
  removed: { readonly tier: RoutingTier; readonly index: number },
  wasDefault: boolean,
): RoutingDraft {
  if (
    draft.tiers.some(
      (tier) =>
        tier.key === removed.tier.key || tier.name === removed.tier.name,
    )
  )
    return draft;
  const tiers = [...draft.tiers];
  tiers.splice(Math.min(removed.index, tiers.length), 0, removed.tier);
  return {
    ...draft,
    tiers,
    defaultTierGroupId:
      wasDefault && draft.defaultTierGroupId === null
        ? removed.tier.name
        : draft.defaultTierGroupId,
  };
}

export function moveInList<T>(
  list: readonly T[],
  from: number,
  to: number,
): readonly T[] {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= list.length ||
    to >= list.length
  )
    return list;
  const next = [...list];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export function moveTier(
  draft: RoutingDraft,
  from: number,
  to: number,
): RoutingDraft {
  const tiers = moveInList(draft.tiers, from, to);
  return tiers === draft.tiers ? draft : { ...draft, tiers };
}

/** Changes `key`'s models; the same draft when the tier is gone or nothing moved. */
export function editTierCandidates(
  draft: RoutingDraft,
  key: string,
  change: (candidates: readonly TierCandidate[]) => readonly TierCandidate[],
): RoutingDraft {
  const held = draft.tiers.find((tier) => tier.key === key);
  if (held === undefined) return draft;
  const candidates = change(held.candidates);
  if (candidates === held.candidates) return draft;
  return {
    ...draft,
    tiers: draft.tiers.map((tier) =>
      tier.key === key ? { ...tier, candidates } : tier,
    ),
  };
}

/** Whether two rows say the same; `b` null is no row. */
export function sameCandidate(
  a: TierCandidate | undefined,
  b: TierCandidate | null,
): boolean {
  return (
    a !== undefined &&
    b !== null &&
    a.harnessId === b.harnessId &&
    a.modelFamily === b.modelFamily &&
    a.reasoningEffort === b.reasoningEffort
  );
}

/** Puts back a removed model, if its tier is still on the page. */
export function restoreCandidate(
  draft: RoutingDraft,
  key: string,
  candidate: TierCandidate,
  index: number,
): RoutingDraft {
  return editTierCandidates(draft, key, (candidates) =>
    candidates.toSpliced(Math.min(index, candidates.length), 0, candidate),
  );
}

/** Moves a step that is on one place among those on. */
export function moveStep(
  draft: RoutingDraft,
  kind: RoutingStepKind,
  by: -1 | 1,
): RoutingDraft {
  const on = ladderFromSteps(draft.steps);
  const from = on.indexOf(kind);
  const moved = moveInList(on, from, from + by);
  return moved === on ? draft : { ...draft, steps: arrangeSteps(moved) };
}

/** Turns a step on or off, where it is listed. */
export function toggleStep(
  draft: RoutingDraft,
  kind: RoutingStepKind,
  on: boolean,
): RoutingDraft {
  const steps = draft.steps.map((step) =>
    step.kind === kind ? { ...step, on } : step,
  );
  return { ...draft, steps: arrangeSteps(ladderFromSteps(steps)) };
}

export function stepIsOn(draft: RoutingDraft, kind: RoutingStepKind): boolean {
  return draft.steps.some((step) => step.kind === kind && step.on);
}

/** Whether a blocked chat waits for the reset after the tier's models, rather than stopping. */
export function waitsAfterTier(draft: RoutingDraft): boolean {
  const on = ladderFromSteps(draft.steps);
  const wait = on.indexOf("wait");
  return wait !== -1 && wait > on.indexOf("tier");
}
