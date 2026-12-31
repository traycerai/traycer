import { useMemo } from "react";
import { useNeedsYouConversations } from "@/components/layout/tabs/side-strip/task-needs-you-counts";
import { useCountedNotificationSeverities } from "@/stores/notifications/counted-notification-severities-store";
import { useFiledNeedsYouItems } from "@/stores/notifications/needs-you-items";
import {
  useNotificationBellState,
  type NotificationBellState,
} from "@/stores/notifications/merged-notifications";
import { useSkillChangeLines } from "@/stores/notifications/skill-change-lines-store";
import { useBellSkillReviewRows } from "@/stores/notifications/skill-review-requests-store";

/**
 * The notification surfaces' amber count: the bots and threads waiting on the
 * person, which is the rows of the bell's Needs you group. The task rows'
 * amber numbers sum to it, less a prompt only a live session holds: that one
 * has no notification row to list. None while Needs action is switched off
 * on this device.
 */
export function useNotificationsNeedsYouCount(): number {
  const counted = useCountedNotificationSeverities().needs_action;
  const count = useNeedsYouConversations(useFiledNeedsYouItems("all")).length;
  return counted ? count : 0;
}

/**
 * The bell's state with the skill news in it. The changed-without-approval
 * lines and the unread waiting rows are unread activity like any other Recent
 * row: the quiet dot, in no number. The lines are Info, so they light it only
 * while Info is switched on on this device; waiting rows stay decisions and
 * follow Needs action. While the feed's own state is unknown the bell stays
 * unknown: a mark from the skills alone would read as exact.
 */
export function useBellState(): NotificationBellState {
  const state = useNotificationBellState();
  const { needs_action: counted, info: infoCounted } =
    useCountedNotificationSeverities();
  const unreadRows = useBellSkillReviewRows().unread.length;
  const lines = useSkillChangeLines().length;
  const quietNews = (infoCounted ? lines : 0) + (counted ? unreadRows : 0);
  return useMemo(() => {
    if (state.kind === "unknown") return state;
    if (state.kind === "clear" && quietNews > 0) return { kind: "quietDot" };
    return state;
  }, [state, quietNews]);
}
