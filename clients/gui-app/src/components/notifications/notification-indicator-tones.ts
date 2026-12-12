import {
  GitFork,
  MessageSquareCheck,
  MessageSquareWarning,
  MessageSquareX,
  TerminalSquare,
  type LucideIcon,
} from "lucide-react";
import { GlobeAlert } from "@/components/notifications/globe-alert";
import { MessageSquareQuestionMark } from "@/components/notifications/message-square-question-mark";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import type {
  HostNotificationKind,
  HostNotificationSeverity,
} from "@traycer/protocol/host/notifications/contracts";

/**
 * Shared presentation metadata for the notification status tiers. Both the
 * per-row `NotificationIndicatorIcon` and the chat tree's descendant-status
 * rollup badge derive their glyph and color from these, so the two surfaces
 * cannot drift apart. `attentionTone` also encodes the high-attention tier
 * precedence (non-terminal failure > fork > interview > approval); the running,
 * unread-done, and terminal-failure tiers slot in below it at each consumer.
 */
export type NotificationStatusKind =
  | "failure"
  | "fork"
  | "interview"
  | "interview-resolved"
  | "browser"
  | "approval"
  | "approval-resolved"
  | "done";

export interface IndicatorTone {
  readonly testId: NotificationStatusKind;
  readonly title: string;
  readonly className: string;
  readonly Icon: LucideIcon;
}

/**
 * Source of truth for agent-work status presentation. Chat rows, canvas tabs,
 * descendant rollups, and notification-center rows all resolve through this
 * registry, so adding a future surface cannot silently invent another glyph
 * or color for the same state.
 */
export const NOTIFICATION_STATUS_TONES: Readonly<
  Record<NotificationStatusKind, IndicatorTone>
> = {
  done: {
    testId: "done",
    title: "Task completed",
    // `--success-foreground` (unlike `--success`) is verified >=3:1 against
    // every preset's `--background`/`--canvas` - see index.css.
    className: "text-success-foreground",
    Icon: MessageSquareCheck,
  },
  failure: {
    testId: "failure",
    title: "Task needs attention",
    className: "text-destructive",
    Icon: MessageSquareX,
  },
  fork: {
    testId: "fork",
    // States the temporary condition, and nothing else. The dialog and the
    // resolve RPC this copy used to point at are gone: the host submits the
    // deterministic decision itself and files a notification afterwards, so
    // there is no choice for a user to go looking for.
    title: "Agent publishing paused while a fork is resolved",
    className: "text-warning-foreground",
    Icon: GitFork,
  },
  interview: {
    testId: "interview",
    title: "Task waiting for your interview response",
    className: "text-warning-foreground",
    Icon: MessageSquareQuestionMark,
  },
  "interview-resolved": {
    testId: "interview-resolved",
    title: "Question resolved",
    className: "text-warning-foreground",
    Icon: MessageSquareQuestionMark,
  },
  browser: {
    testId: "browser",
    title: "Browser needs you",
    className: "text-warning-foreground",
    Icon: GlobeAlert,
  },
  approval: {
    testId: "approval",
    title: "Task waiting for your approval",
    className: "text-warning-foreground",
    Icon: MessageSquareWarning,
  },
  "approval-resolved": {
    testId: "approval-resolved",
    title: "Approval resolved",
    className: "text-warning-foreground",
    Icon: MessageSquareWarning,
  },
};

export const DONE_TONE = NOTIFICATION_STATUS_TONES.done;
export const FAILURE_TONE = NOTIFICATION_STATUS_TONES.failure;
export const TERMINAL_FAILURE_TONE: IndicatorTone = {
  testId: "failure",
  title: "Task needs attention",
  className: FAILURE_TONE.className,
  Icon: TerminalSquare,
};
export const FORK_TONE = NOTIFICATION_STATUS_TONES.fork;
export const INTERVIEW_TONE = NOTIFICATION_STATUS_TONES.interview;
export const APPROVAL_TONE = NOTIFICATION_STATUS_TONES.approval;
export const RESOLVED_INTERVIEW_TONE =
  NOTIFICATION_STATUS_TONES["interview-resolved"];
export const RESOLVED_APPROVAL_TONE =
  NOTIFICATION_STATUS_TONES["approval-resolved"];

/**
 * An unread failure on a NON-terminal agent - the one reading that outranks
 * every other flag. A terminal agent's failure is history the feed still
 * carries, and a newer running turn is allowed to own the row. The derived
 * field is preferred; the two raw flags reproduce it where a state predates it.
 */
export function hasUnreadNonTerminalFailure(
  state: NotificationIndicatorState,
): boolean {
  return (
    state.unreadNonTerminalFailure ??
    (state.unreadFailure && state.unreadTerminalFailure !== true)
  );
}

export function attentionTone(
  state: NotificationIndicatorState,
): IndicatorTone | null {
  if (hasUnreadNonTerminalFailure(state)) return FAILURE_TONE;
  if (state.pendingFork) return FORK_TONE;
  if (state.pendingInterview) return INTERVIEW_TONE;
  if (state.pendingApproval) return APPROVAL_TONE;
  return null;
}

export function terminalFailureTone(
  state: NotificationIndicatorState,
  surface: AgentNotificationSurface,
): IndicatorTone | null {
  if (!state.unreadFailure || state.unreadTerminalFailure !== true) return null;
  return surface === "tui" ? TERMINAL_FAILURE_TONE : FAILURE_TONE;
}

export type AgentNotificationSurface = "gui" | "tui";

interface NotificationFeedToneInput {
  readonly severity: HostNotificationSeverity;
  readonly hostKind: HostNotificationKind | null;
  readonly resolvedAt: number | null;
  readonly agentSurface?: AgentNotificationSurface | null;
}

/** Resolve a durable feed event onto the same semantic status vocabulary used
 * by live chat surfaces. A prompt's kind and disposition are independent:
 * resolution changes its tooltip without replacing its approval/question
 * glyph or color with the generic completion presentation. Informational
 * events have no agent-work tone and stay on the notification center's neutral
 * fallback. */
export function notificationFeedTone(
  input: NotificationFeedToneInput,
): IndicatorTone | null {
  if (input.severity === "failure") {
    return input.agentSurface === "tui" ? TERMINAL_FAILURE_TONE : FAILURE_TONE;
  }
  if (input.severity === "done") return DONE_TONE;
  if (input.severity !== "needs_action") return null;
  if (input.hostKind === "browser.human.needed") {
    return NOTIFICATION_STATUS_TONES.browser;
  }
  if (
    input.hostKind === "interview.requested" ||
    input.hostKind === "request.opened"
  ) {
    return input.resolvedAt === null ? INTERVIEW_TONE : RESOLVED_INTERVIEW_TONE;
  }
  if (input.hostKind === "approval.requested") {
    return input.resolvedAt === null ? APPROVAL_TONE : RESOLVED_APPROVAL_TONE;
  }
  return null;
}
