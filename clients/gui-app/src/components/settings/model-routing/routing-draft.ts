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

function stepsFromLadder(
  ladder: FallbackPolicy["ladder"],
  shown: readonly RoutingStep[] | null,
): readonly RoutingStep[] {
  const on = ladder.filter(
    (kind): kind is RoutingStepKind => kind !== "notify",
  );
  if (shown !== null && sameOrder(ladderFromSteps(shown), on)) {
    return shown.map((step) => ({ ...step, on: on.includes(step.kind) }));
  }
  return [
    ...on.map((kind) => ({ kind, on: true })),
    ...STEP_KINDS.filter((kind) => !on.includes(kind)).map((kind) => ({
      kind,
      on: false,
    })),
  ];
}

function ladderFromSteps(
  steps: readonly RoutingStep[],
): readonly RoutingStepKind[] {
  return steps.filter((step) => step.on).map((step) => step.kind);
}

function sameOrder(
  a: readonly RoutingStepKind[],
  b: readonly RoutingStepKind[],
): boolean {
  return a.length === b.length && a.every((kind, at) => kind === b[at]);
}

/**
 * The draft for `policy`. With the draft on screen, tiers keep their keys by
 * name, the steps keep their order where the ladder agrees, and tiers not yet
 * saved stay on the page.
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
    steps: stepsFromLadder(policy.ladder, shown?.steps ?? null),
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

/** Whether `tier` is saved by the next write, given the tiers before it. */
function joinsSave(tier: RoutingTier, others: readonly RoutingTier[]): boolean {
  if (tier.saved) return true;
  const name = tier.name.trim();
  return (
    name.length > 0 &&
    tier.candidates.length > 0 &&
    !others.some((other) => other.saved && other.name === name)
  );
}

/** The draft with every tier now complete enough to save marked saved. */
export function withSavableTiers(draft: RoutingDraft): RoutingDraft {
  if (draft.tiers.every((tier) => tier.saved || !joinsSave(tier, draft.tiers)))
    return draft;
  return {
    ...draft,
    tiers: draft.tiers.map((tier) =>
      joinsSave(tier, draft.tiers)
        ? { ...tier, name: tier.name.trim(), saved: true }
        : tier,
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

export function addTier(draft: RoutingDraft): {
  readonly draft: RoutingDraft;
  readonly key: string;
} {
  const key = newTierKey();
  return {
    draft: {
      ...draft,
      tiers: [...draft.tiers, { key, name: "", candidates: [], saved: false }],
    },
    key,
  };
}

/** Why `name` cannot be `key`'s name, or `null` when it can. */
export function tierNameProblem(
  draft: RoutingDraft,
  key: string,
  name: string,
): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "Name this tier";
  return draft.tiers.some((tier) => tier.key !== key && tier.name === trimmed)
    ? "Another tier has this name"
    : null;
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
  if (trimmed === tier.name) return draft;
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

export function withTierCandidates(
  draft: RoutingDraft,
  key: string,
  candidates: readonly TierCandidate[],
): RoutingDraft {
  return {
    ...draft,
    tiers: draft.tiers.map((tier) =>
      tier.key === key ? { ...tier, candidates } : tier,
    ),
  };
}

/** Puts back a removed model, if its tier is still on the page. */
export function restoreCandidate(
  draft: RoutingDraft,
  key: string,
  candidate: TierCandidate,
  index: number,
): RoutingDraft {
  const tier = draft.tiers.find((candidateTier) => candidateTier.key === key);
  if (tier === undefined) return draft;
  const candidates = [...tier.candidates];
  candidates.splice(Math.min(index, candidates.length), 0, candidate);
  return withTierCandidates(draft, key, candidates);
}

export function moveStep(
  draft: RoutingDraft,
  from: number,
  to: number,
): RoutingDraft {
  const steps = moveInList(draft.steps, from, to);
  return steps === draft.steps ? draft : { ...draft, steps };
}

export function toggleStep(
  draft: RoutingDraft,
  kind: RoutingStepKind,
  on: boolean,
): RoutingDraft {
  return {
    ...draft,
    steps: draft.steps.map((step) =>
      step.kind === kind ? { ...step, on } : step,
    ),
  };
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
