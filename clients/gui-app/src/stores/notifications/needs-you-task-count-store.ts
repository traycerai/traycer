import { useMemo } from "react";
import { create } from "zustand";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import {
  useNotificationBellState,
  type NotificationBellState,
} from "@/stores/notifications/merged-notifications";
import { useSkillChangeLines } from "@/stores/notifications/skill-change-lines-store";
import {
  useBellSkillReviewRows,
  WAITING_ROWS_IN_RECENT,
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
 * The notification surfaces' amber count: the tasks needing the person. None
 * while Needs action is switched off on this device.
 */
export function useNotificationsNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const count = useNeedsYouTaskCountStore((state) => state.count);
  return counted ? count : 0;
}

/**
 * The bell's state with the skill news in it. The changed-without-approval
 * lines and the unread waiting rows are unread activity like any other Recent
 * row: the quiet dot, in no number. The lines are Info, so they light it only
 * while Info is switched on on this device; waiting rows stay decisions and
 * follow Needs action. With
 * `WAITING_ROWS_IN_RECENT` off, an unread waiting row is one of Needs
 * attention's rows instead, an environment's several skills or one skill's
 * change, and adds one to the red count, as a notification there does. While
 * the feed's own state is unknown the bell stays unknown: a mark from the
 * skills alone would read as exact.
 */
export function useBellState(): NotificationBellState {
  const state = useNotificationBellState();
  const { needs_action: counted, info: infoCounted } =
    useCountedNotificationSeverities();
  const unreadRows = useBellSkillReviewRows().unread.length;
  const lines = useSkillChangeLines().length;
  const attentionRows = WAITING_ROWS_IN_RECENT || !counted ? 0 : unreadRows;
  const quietNews =
    (infoCounted ? lines : 0) +
    (WAITING_ROWS_IN_RECENT && counted ? unreadRows : 0);
  return useMemo(() => {
    if (state.kind === "unknown") return state;
    if (attentionRows > 0) {
      const notifications = state.kind === "attention" ? state.count : 0;
      return { kind: "attention", count: notifications + attentionRows };
    }
    if (state.kind === "clear" && quietNews > 0) return { kind: "quietDot" };
    return state;
  }, [state, attentionRows, quietNews]);
}
