/**
 * Which archived agents a panel still shows, and why.
 *
 * Hiding archived rows is not a bare flag. In the default unarchived view the
 * sidebar REVEALS an archived chat that is open, working, or unread - hiding a
 * row the user is actively looking at, or one that is asking for attention,
 * would lose the thing it is asking about. That pairing is the rule, so it
 * lives in one place and every surface offering the "Show" facet gets it whole
 * rather than reimplementing the easy half.
 *
 * The candidate list is the CALLER's, because each surface knows which rows it
 * renders; what it must not decide for itself is which of those survive.
 */

import type { AgentActivityCoverage } from "@/lib/agent-activity";
import { type AgentActivityTier } from "@/lib/epic-selectors";
import {
  APPROVAL_TONE,
  attentionTone,
  FAILURE_TONE,
  FORK_TONE,
  INTERVIEW_TONE,
  terminalFailureTone,
} from "@/components/notifications/notification-indicator-tones";
import { type NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";

export type ChatDescendantStatusKind =
  | "failure"
  | "fork"
  | "interview"
  | "approval"
  | "running"
  | "background"
  | "done"
  | "terminal-failure";

/** The ladder kind an activity tier occupies. */
export function activityTierKind(
  tier: AgentActivityTier,
): ChatDescendantStatusKind {
  return tier === "turn" ? "running" : "background";
}

/**
 * The single tier a descendant chat is counted under - its own highest. The
 * attention precedence goes through the shared `attentionTone`, so
 * failure > interview > approval lives in exactly one place.
 */
export function chatDescendantKind(
  indicatorState: NotificationIndicatorState,
  tier: AgentActivityTier | undefined,
): ChatDescendantStatusKind | null {
  const tone = attentionTone(indicatorState);
  if (tone === FAILURE_TONE) return "failure";
  if (tone === FORK_TONE) return "fork";
  if (tone === INTERVIEW_TONE) return "interview";
  if (tone === APPROVAL_TONE) return "approval";
  // Terminal failure is demoted only for the exact chat's own glyph, where a
  // newer live turn/Done is a stronger statement of current state. Once this
  // chat is rolled into a collapsed parent it is a distinct failed child and
  // must remain attention-priority over a sibling's activity or completion.
  if (terminalFailureTone(indicatorState, "gui") !== null) return "failure";
  if (tier !== undefined) return activityTierKind(tier);
  if (indicatorState.unreadDone) return "done";
  return null;
}

/**
 * Rollup over a set of chats: the highest-priority kind plus per-tier counts
 * (each chat is counted once, under its own highest tier) so a tooltip or a
 * line can break the aggregate down instead of hiding it behind one glyph.
 */
export interface ChatDescendantStatusRollup {
  readonly kind: ChatDescendantStatusKind;
  readonly failureCount: number;
  readonly forkCount: number;
  readonly interviewCount: number;
  readonly approvalCount: number;
  readonly runningCount: number;
  readonly backgroundCount: number;
  readonly doneCount: number;
  readonly terminalFailureCount: number;
}

/** A chat's own state: the ladder, plus "unknown" for an unserved host. */
export type OwnChatStatusKind = ChatDescendantStatusKind | "unknown";

/**
 * A chat's OWN state, in the order its own glyph (`NotificationIndicatorIcon`)
 * says it: attention first, then a live turn or background work, then done,
 * then a terminal failure, and only then `unknown` when the plane does not
 * reach the chat's host - silence from an unserved host is not idleness. A
 * newer live turn outranks an older unread terminal failure here, which is
 * what separates it from {@link chatDescendantKind}'s collapsed-parent order.
 */
export function ownChatStatusKind(
  indicatorState: NotificationIndicatorState,
  tier: AgentActivityTier | undefined,
  coverage: AgentActivityCoverage,
): OwnChatStatusKind | null {
  if (attentionTone(indicatorState) === null) {
    if (tier !== undefined) return activityTierKind(tier);
    if (indicatorState.unreadDone) return "done";
  }
  const kind = chatDescendantKind(indicatorState, tier);
  if (kind === null && coverage === "unserved") return "unknown";
  return kind;
}
