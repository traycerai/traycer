import { useMemo } from "react";
import { create } from "zustand";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import {
  useNotificationBellState,
  type NotificationBellState,
} from "@/stores/notifications/merged-notifications";
import { useSkillChangeLines } from "@/stores/notifications/skill-change-lines-store";
import {
  skillReviewRows,
  useSkillReviewRequests,
} from "@/stores/notifications/skill-review-requests-store";

/**
 * How many tasks need the person, counted as the window's tab strip sections
 * them: a split pair once, a task with no tab once. The strip publishes it.
 * 0 while no strip is mounted.
 */
export const useNeedsYouTaskCountStore = create<{ readonly count: number }>(
  () => ({ count: 0 }),
);

/**
 * The notification surfaces' amber count: the tasks needing the person, and
 * the changed-without-approval lines, which no task holds. None while Needs
 * action is switched off on this device.
 */
export function useNotificationsNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const count = useNeedsYouTaskCountStore((state) => state.count);
  const lines = useChangedWithoutApprovalCount();
  return (counted ? count : 0) + lines;
}

/**
 * The changed-without-approval lines, once each however many skills one sums
 * up. The bell counts them in amber, though they need no decision: its spoken
 * label names them apart from what needs the person. The phone's bell counts
 * them alone in amber; it has never counted tasks there, as its app icon,
 * which the server also sets while the app is closed, carries the red count
 * alone. None while Needs action is switched off on this device.
 */
export function useChangedWithoutApprovalCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const lines = useSkillChangeLines().length;
  return counted ? lines : 0;
}

/**
 * The bell's state with the skill decisions in it. Each of their rows, an
 * environment's several skills or one skill's change, is one of Needs
 * attention's rows, so it adds one to the red count, as a notification there
 * does. Counted only while Needs action is switched on on this device, as
 * they always were. While the feed's own state is unknown the bell stays
 * unknown: a count with the skills alone would read as exact.
 */
export function useBellState(): NotificationBellState {
  const state = useNotificationBellState();
  const counted = useCountedNotificationSeverities().needs_action;
  const requests = useSkillReviewRequests();
  const skillRows = counted ? skillReviewRows(requests).length : 0;
  return useMemo(() => {
    if (skillRows === 0 || state.kind === "unknown") return state;
    const notifications = state.kind === "attention" ? state.count : 0;
    return { kind: "attention", count: notifications + skillRows };
  }, [state, skillRows]);
}
