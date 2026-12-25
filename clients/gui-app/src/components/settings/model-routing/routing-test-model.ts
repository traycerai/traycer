import {
  findTierGroupForFailedTuple,
  REASON_ELIGIBLE_RUNGS,
  routeTierGroupForFailedTuple,
  type FallbackPolicy,
  type TierCandidate,
  type TierCandidatePreview,
  type TierModelIdentity,
} from "@traycer/protocol/host/fallback-policy";
import type { HarnessId } from "@traycer/protocol/host/agent/shared";
import { LOCAL_SIGN_IN_LABEL } from "@traycer/protocol/host/agent/gui/profile-label";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { profileCommitId } from "@/components/providers/provider-profile-model";
import { assessProfileRateLimit } from "@/lib/rate-limits/rate-limit-scope-match";
import { harnessLabel } from "@/components/settings/panels/fallback/fallback-harness-label";
import { stepIsOn, tierDisplayName, type RoutingDraft } from "./routing-draft";
import type { RoutingCatalog } from "./routing-catalogs";
import type { RoutingStepKind } from "./routing-draft";
import { waitLabel } from "./routing-copy";
import type { ProviderNotice } from "./use-provider-notice";

export type RoutingProblem =
  | "rate_limit"
  | "auth"
  | "billing"
  | "provider_unavailable"
  | "model_unavailable"
  | "provider_connection_failed";

export const ROUTING_PROBLEMS: readonly {
  readonly value: RoutingProblem;
  readonly label: string;
}[] = [
  { value: "rate_limit", label: "Rate limit reached" },
  { value: "auth", label: "Signed out" },
  { value: "billing", label: "Billing issue" },
  { value: "provider_unavailable", label: "Temporarily unavailable" },
  { value: "model_unavailable", label: "Model unavailable" },
  { value: "provider_connection_failed", label: "Connection failed" },
];

export function routingProblem(value: string): RoutingProblem {
  return (
    ROUTING_PROBLEMS.find((problem) => problem.value === value)?.value ??
    "rate_limit"
  );
}

/** The steps a chat stopped by `problem` takes, in the order set. */
export function problemSteps(
  draft: RoutingDraft,
  problem: RoutingProblem,
): readonly RoutingStepKind[] {
  const eligible = REASON_ELIGIBLE_RUNGS[problem];
  return draft.steps
    .filter(
      (step) => stepIsOn(draft, step.kind) && eligible.includes(step.kind),
    )
    .map((step) => step.kind);
}

/** The model the test says is stopped. */
export interface TestSubject {
  readonly harnessId: HarnessId;
  readonly model: string;
  /** The model's own name, else its id. */
  readonly label: string;
}

/** Which tier a stopped model moves through, and every tier that lists it. */
export interface TestTiers {
  /** The tier used: the first that lists the model, else the default tier. */
  readonly used: FallbackPolicy["tierGroups"][number] | null;
  readonly claimedBy: readonly string[];
}

export function testTiers(
  policy: FallbackPolicy,
  subject: TestSubject,
  catalog: readonly TierModelIdentity[] | null,
): TestTiers {
  const { harnessId, model } = subject;
  return {
    used: routeTierGroupForFailedTuple({
      groups: policy.tierGroups,
      defaultTierGroupId: policy.defaultTierGroupId,
      harnessId,
      model,
      catalog,
    }),
    claimedBy: policy.tierGroups
      .filter(
        (group) =>
          findTierGroupForFailedTuple([group], harnessId, model, catalog) !==
          null,
      )
      .map((group) => tierDisplayName(group.id)),
  };
}

/** The sentence above the rows: which tier the model's chat moves through. */
export function testLead(args: {
  readonly enabled: boolean;
  readonly tierStep: boolean;
  readonly subject: TestSubject;
  readonly tiers: TestTiers;
}): string {
  const { enabled, tierStep, subject, tiers } = args;
  let lead = "";
  if (tierStep) {
    const [first, ...rest] = tiers.claimedBy;
    if (tiers.claimedBy.length > 0) {
      lead = `${subject.label} is in ${first}.`;
      if (rest.length > 0) {
        const others = rest.slice(0, 2).join(" and ");
        const more =
          rest.length > 2 ? ` and ${String(rest.length - 2)} more` : "";
        lead += ` It’s also in ${others}${more}; the first tier in the list is used.`;
      }
    } else if (tiers.used !== null) {
      lead = `${subject.label} isn’t in any tier, so ${tierDisplayName(tiers.used.id)} is used.`;
    } else {
      lead = `${subject.label} isn’t in any tier, so there’s no next model.`;
    }
  }
  if (enabled) return lead;
  const off = "Model routing is off, so nothing moves by itself.";
  return lead === "" ? off : `${off} With it on: ${lead}`;
}

/** One line of the answer, in the order things are tried. */
export interface TestRow {
  readonly key: string;
  readonly harnessId: HarnessId | null;
  readonly name: string;
  /** Why the row is passed over, or `null` when it is not. */
  readonly note: string | null;
  /** Its place in the order; `null` for a row that is passed over. */
  readonly number: number | null;
  /** The first place the chat can go. */
  readonly goesHere: boolean;
}

interface DraftRow {
  readonly key: string;
  readonly harnessId: HarnessId | null;
  readonly name: string;
  readonly note: string | null;
  /** `takes` can be where the chat goes; `listed` is only counted. */
  readonly kind: "takes" | "listed" | "passed";
  /** Nothing after this row can be said to be where the chat goes. */
  readonly unsure: boolean;
}

type AccountState = "ok" | "near" | "signed-out" | "used-up" | "unknown";

function accountState(
  profile: ProviderProfile,
  model: GuiAgentModelOption | null,
): AccountState {
  if (profile.auth.status === "unauthenticated") return "signed-out";
  const assessment = assessProfileRateLimit(profile, model);
  if (!assessment.known) return "unknown";
  if (assessment.severity === "hard_limit") return "used-up";
  return assessment.severity === "near_limit" ? "near" : "ok";
}

/** The standings a chat can move to, best first. */
const TAKING_STANDINGS = ["ok", "near"] as const;

/** Why an account in any other standing is not one the chat moves to. */
const ACCOUNT_NOTES: Readonly<
  Record<Exclude<AccountState, (typeof TAKING_STANDINGS)[number]>, string>
> = {
  "signed-out": "Skipped, signed out",
  "used-up": "Skipped, used up",
  unknown: "Usage not known",
};

/**
 * The accounts of one standing, as one destination. The computer picks between
 * them by who has used least, which this page has no figure for.
 */
function accountsPhrase(names: readonly string[]): string {
  if (names.length === 1) return names[0];
  if (names.length === 2)
    return `${names[0]} or ${names[1]}, whichever has more room left`;
  return `whichever of ${String(names.length)} accounts has the most room left`;
}

/** A provider's account as the answering computer lists it, turned-off ones left out. */
export interface TestAccount {
  readonly profileId: string | null;
  readonly name: string;
  readonly profile: ProviderProfile;
}

export function testAccounts(
  profiles: readonly ProviderProfile[],
  labels: ReadonlyMap<string, string>,
): readonly TestAccount[] {
  return profiles
    .filter((profile) => profile.enabled)
    .map((profile) => {
      const profileId = profileCommitId(profile);
      return {
        profileId,
        name:
          profileId === null
            ? LOCAL_SIGN_IN_LABEL
            : (labels.get(profile.profileId) ?? profile.label),
        profile,
      };
    });
}

function accountRows(args: {
  readonly subject: TestSubject;
  readonly accounts: readonly TestAccount[];
  readonly accountId: string | null;
  readonly model: GuiAgentModelOption | null;
}): readonly DraftRow[] {
  const { subject, accounts, accountId, model } = args;
  const others = accounts
    .filter((account) => account.profileId !== accountId)
    .map((account) => ({
      account,
      state: accountState(account.profile, model),
    }));
  if (others.length === 0) {
    return [
      {
        key: "account-none",
        harnessId: subject.harnessId,
        name: `Another ${harnessLabel(subject.harnessId)} account`,
        note: "Skipped, no other account",
        kind: "passed",
        unsure: false,
      },
    ];
  }
  const takers = TAKING_STANDINGS.flatMap((standing): readonly DraftRow[] => {
    const names = others
      .filter(({ state }) => state === standing)
      .map(({ account }) => account.name);
    if (names.length === 0) return [];
    return [
      {
        key: `account-${standing}`,
        harnessId: subject.harnessId,
        name: `${subject.label} on ${accountsPhrase(names)}`,
        note: null,
        kind: "takes",
        unsure: false,
      },
    ];
  });
  const passed = others.flatMap(({ account, state }): readonly DraftRow[] => {
    if (state === "ok" || state === "near") return [];
    return [
      {
        key: `account-${account.profile.profileId}`,
        harnessId: subject.harnessId,
        name: `${subject.label} on ${account.name}`,
        note: ACCOUNT_NOTES[state],
        kind: "passed",
        // The computer checks such an account only when no other can take the
        // chat, and what follows then depends on that check.
        unsure: state === "unknown" && takers.length === 0,
      },
    ];
  });
  return [...takers, ...passed];
}

const MATCHES_SHOWN = 3;

/** The one row for a tier the computer's answer says nothing about. */
const WALK_FAILED: DraftRow = {
  key: "tier-walk",
  harnessId: null,
  name: "Couldn’t check the next models",
  note: null,
  kind: "listed",
  unsure: true,
};

function tierRows(args: {
  readonly subject: TestSubject;
  readonly tier: NonNullable<TestTiers["used"]>;
  readonly preview: readonly TierCandidatePreview[];
  readonly accountId: string | null;
  readonly problem: RoutingProblem;
  readonly catalogOf: (harnessId: HarnessId) => RoutingCatalog | null;
  readonly providerNotice: ProviderNotice;
  readonly modelName: (candidate: TierCandidate, model: string) => string;
  readonly accountName: (
    harnessId: HarnessId,
    profileId: string | null,
  ) => string | null;
}): readonly DraftRow[] {
  const { subject, tier, preview, catalogOf, modelName, accountName } = args;
  if (
    tier.candidates.length > 0 &&
    !preview.some((row) => row.groupId === tier.id)
  )
    return [WALK_FAILED];
  return tier.candidates.flatMap((candidate, index): readonly DraftRow[] => {
    const answer = preview.find(
      (row) => row.groupId === tier.id && row.candidateIndex === index,
    );
    if (answer === undefined) return [];
    // An account still to answer can change which model this row reaches.
    const waiting = catalogOf(candidate.harnessId)?.pending !== false;
    const base = { harnessId: candidate.harnessId, unsure: waiting };
    // The provider's own trouble, worded as on the tier card, says more than
    // the computer's label for the same row.
    const notice = args.providerNotice(candidate.harnessId);
    const skipped = (label: string | null): string =>
      notice ?? `Skipped, ${label ?? "can’t be used"}`;
    if (answer.matches.length === 0) {
      const row = {
        ...base,
        key: `tier-${String(index)}`,
        name: candidate.modelFamily,
        kind: "passed" as const,
      };
      if (notice !== null || answer.skipReason !== "family-unmatched")
        return [{ ...row, note: skipped(answer.skipLabel) }];
      return catalogOf(candidate.harnessId)?.complete === true
        ? [{ ...row, note: "Skipped, matches nothing" }]
        : [{ ...row, note: null, unsure: true }];
    }
    // The stopped model itself is the account step's business, not a next model.
    const matches = answer.matches.filter(
      (match) =>
        candidate.harnessId !== subject.harnessId ||
        match.model !== subject.model,
    );
    // Enough to reach the first one the chat can go to.
    const count = Math.max(
      MATCHES_SHOWN,
      matches.findIndex((match) => match.skipReason === null) + 1,
    );
    const shown = matches.slice(0, count).map((match): DraftRow => {
      const account = accountName(candidate.harnessId, match.profileId);
      const model = modelName(candidate, match.model);
      const passed = match.skipReason !== null;
      const signedOut = onSignedOutAccount(args, candidate, match.profileId);
      return {
        ...base,
        unsure: base.unsure || (signedOut && !passed),
        key: `tier-${String(index)}-${match.model}-${match.profileId ?? ""}`,
        name: account === null || passed ? model : `${model} on ${account}`,
        note: passed ? skipped(match.skipLabel) : null,
        kind: passed ? "passed" : "takes",
      };
    });
    const rest = matches.slice(count);
    if (rest.length === 0) return shown;
    // One row for the others: counted only when the chat can go to one of them.
    const usable = rest.some((match) => match.skipReason === null);
    const reasons = [...new Set(rest.map((match) => skipped(match.skipLabel)))];
    const shared = reasons.length === 1 ? reasons[0] : "Skipped";
    return [
      ...shown,
      {
        ...base,
        key: `tier-${String(index)}-more`,
        name: `${String(rest.length)} more matching ${candidate.modelFamily}`,
        note: usable ? null : shared,
        kind: usable ? "listed" : "passed",
      },
    ];
  });
}

/** The test says this account is signed out; the computer's walk does not. */
function onSignedOutAccount(
  args: {
    readonly subject: TestSubject;
    readonly problem: RoutingProblem;
    readonly accountId: string | null;
  },
  candidate: TierCandidate,
  profileId: string | null,
): boolean {
  return (
    args.problem === "auth" &&
    candidate.harnessId === args.subject.harnessId &&
    profileId === args.accountId
  );
}

/** Numbers the rows and marks the first place the chat can go. */
function answered(rows: readonly DraftRow[]): readonly TestRow[] {
  let number = 0;
  let settled = false;
  return rows.map((row) => {
    const goesHere = row.kind === "takes" && !row.unsure && !settled;
    if (goesHere || row.unsure) settled = true;
    if (row.kind !== "passed") number += 1;
    return {
      key: row.key,
      harnessId: row.harnessId,
      name: row.name,
      note: row.note,
      number: row.kind === "passed" ? null : number,
      goesHere,
    };
  });
}

/** What the host's walk of the tier has answered so far. */
export type TestWalk =
  | { readonly kind: "pending" }
  | { readonly kind: "failed" }
  | {
      readonly kind: "answered";
      readonly preview: readonly TierCandidatePreview[];
    };

export function testRows(args: {
  readonly draft: RoutingDraft;
  readonly steps: readonly RoutingStepKind[];
  readonly subject: TestSubject;
  readonly accounts: readonly TestAccount[];
  readonly accountId: string | null;
  readonly model: GuiAgentModelOption | null;
  readonly tier: TestTiers["used"];
  readonly walk: TestWalk;
  readonly problem: RoutingProblem;
  readonly catalogOf: (harnessId: HarnessId) => RoutingCatalog | null;
  readonly providerNotice: ProviderNotice;
  readonly modelName: (candidate: TierCandidate, model: string) => string;
  readonly accountName: (
    harnessId: HarnessId,
    profileId: string | null,
  ) => string | null;
}): readonly TestRow[] {
  const { draft, steps, subject, tier, walk } = args;
  const rows = steps.flatMap((step): readonly DraftRow[] => {
    if (step === "profile") return accountRows(args);
    if (step === "wait") {
      return [
        {
          key: "wait",
          harnessId: null,
          name: `Wait for the reset, up to ${waitLabel(draft.maxWaitMinutes)}`,
          note: null,
          kind: "takes",
          unsure: false,
        },
      ];
    }
    if (tier === null) return [];
    if (walk.kind === "answered") {
      return tierRows({ ...args, subject, tier, preview: walk.preview });
    }
    return walk.kind === "pending"
      ? [{ ...WALK_FAILED, name: "Checking the next models…" }]
      : [WALK_FAILED];
  });
  return answered([
    ...rows,
    {
      key: "notify",
      harnessId: null,
      name: "Notify you",
      note: null,
      kind: "takes",
      unsure: false,
    },
  ]);
}
