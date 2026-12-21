import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import { tabWaitingReason } from "../tab-waiting";
import {
  APPROVAL_TONE,
  DONE_TONE,
  FAILURE_TONE,
  INTERVIEW_TONE,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";

/**
 * The one state on a task that needs the user, by priority: what the header
 * tabs, the strip's sections, a tile's hover card and status, the waiting
 * pulse and the meter's attention pip read. Running is not here: the meter
 * carries it. The rail tile itself draws counts and its bold monogram.
 */
export type RailBadgeKind = "approval" | "reply" | "failed" | "unread";

/**
 * The tone each state draws in a tile's hover card, the notification feed's
 * own. A task's failure takes the chat failure, as the Agents tree's
 * collapsed rollup does.
 */
export const RAIL_BADGE_TONE: Readonly<Record<RailBadgeKind, IndicatorTone>> = {
  approval: APPROVAL_TONE,
  reply: INTERVIEW_TONE,
  failed: FAILURE_TONE,
  unread: DONE_TONE,
};

/**
 * The one state a task needs the user for: waiting (as approval or reply),
 * then failed, then unread-done. The indicator already carries a warm session's waiting
 * reason (`withWaitingIndicator`). When both a question and an approval are
 * pending the reply wins, the order `tabWaitingReason` uses.
 */
export function railBadgeOf(
  indicator: NotificationIndicatorState,
): RailBadgeKind | null {
  const waiting = tabWaitingReason(indicator, null);
  if (waiting !== null) return waiting;
  if (indicator.unreadFailure) return "failed";
  if (indicator.unreadDone) return "unread";
  return null;
}
