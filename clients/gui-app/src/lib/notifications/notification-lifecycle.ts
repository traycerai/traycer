import type {
  HostNotificationKind,
  HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";
import type { MergedNotificationSource } from "@/stores/notifications/merged-notifications";

/**
 * Attention's classes, in order: prompts that block, failures, then what
 * another person asks of them: a task shared with them, a team's task to take
 * or a sandbox setup to save. An invitation is attention-grade without an
 * agent waiting behind it, which is why it is not `blocking`: the
 * surfaces that say "an agent is waiting" read that tier alone.
 */
export type NotificationAttentionTier = "blocking" | "failure" | "invitation";

export interface NotificationLifecycleInput {
  readonly source: MergedNotificationSource;
  readonly severity: HostNotificationSeverity;
  readonly readAt: number | null;
  readonly hostKind?: HostNotificationKind | null;
}

export type NotificationLifecycleClassification =
  | { readonly section: "attention"; readonly tier: NotificationAttentionTier }
  | { readonly section: "recent" };

/** What another person asks of the reader, with no agent waiting on it. */
const INVITATION_KINDS: ReadonlySet<NotificationLifecycleInput["hostKind"]> =
  new Set(["collab.invited", "task.move.requested", "setup.proposal.sent"]);

/**
 * The single lifecycle classifier: every feed row belongs to Attention or
 * Recent, never both. Attention membership is unread host prompts,
 * unread host failures, unread app-local failures and unread bot answers, as
 * the hosts’ summaries count them, unread invitations to a task, requests to
 * take a team's task (`task.move.requested`) and setups sent to be saved
 * (`setup.proposal.sent`).
 * Other collaboration rows stay in Recent.
 */
export function classifyNotificationLifecycle(
  row: NotificationLifecycleInput,
): NotificationLifecycleClassification {
  if (row.severity === "needs_action") {
    if (row.readAt !== null) return { section: "recent" };
    return {
      section: "attention",
      tier: INVITATION_KINDS.has(row.hostKind) ? "invitation" : "blocking",
    };
  }
  if (row.severity === "failure") {
    return row.readAt === null
      ? { section: "attention", tier: "failure" }
      : { section: "recent" };
  }
  return { section: "recent" };
}

const ATTENTION_TIER_ORDER: Readonly<
  Record<NotificationAttentionTier, number>
> = {
  blocking: 0,
  failure: 1,
  invitation: 2,
};

export interface AttentionOrderCandidate {
  readonly tier: NotificationAttentionTier;
  readonly createdAt: number;
  readonly feedId: string;
}

/** Deterministic byte-order ascending comparison, matching SQLite's `id ASC`
 * tie-break - never locale-sensitive, so ordering can't drift by ICU version
 * or system locale. */
export function compareFeedIdAscending(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Negative when tier `a` lists before tier `b`. */
export function compareAttentionTiers(
  a: NotificationAttentionTier,
  b: NotificationAttentionTier,
): number {
  return ATTENTION_TIER_ORDER[a] - ATTENTION_TIER_ORDER[b];
}

/** Blocking prompts, then failures, then answers; newest first within each
 * tier; a stable `feedId` tie-break so equal timestamps still order
 * deterministically. */
export function compareAttentionOrder(
  a: AttentionOrderCandidate,
  b: AttentionOrderCandidate,
): number {
  const tierDelta = compareAttentionTiers(a.tier, b.tier);
  if (tierDelta !== 0) return tierDelta;
  const createdAtDelta = b.createdAt - a.createdAt;
  if (createdAtDelta !== 0) return createdAtDelta;
  return compareFeedIdAscending(a.feedId, b.feedId);
}
