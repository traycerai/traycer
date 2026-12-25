import {
  EVERY_SEVERITY_COUNTED,
  type CountedNotificationSeverities,
} from "@/lib/notifications/notification-count-gate";
import { notificationBellAccessibleLabel } from "@/stores/notifications/merged-notifications";
import { usePushCountedSeveritiesStore } from "@/stores/notifications/counted-notification-severities-store";
import type { ComputerClient } from "../../client";
import { useReadable } from "../../live/directory/use-readable";
import { feedOf } from "./feed";
import type { Notice } from "./sections";
import { useSkillNews } from "./skills/useSkillNews";

export interface Bell {
  /** Notices that need the person, drawn as a number. */
  readonly count: number;
  /** Nothing needs them, but something is unread: a quiet dot. */
  readonly quiet: boolean;
  readonly label: string;
}

const unreadIn = (
  rows: readonly Pick<Notice, "readAt" | "severity">[],
  counted: CountedNotificationSeverities,
) => rows.some((row) => row.readAt === null && counted[row.severity]);

/** What the bell shows, without the kinds switched off in Settings › Alerts. */
export function useBell(computer: ComputerClient): Bell {
  const { attention, recent, unreadCount, attentionCount } = useReadable(
    feedOf(computer),
  );
  const news = useReadable(useSkillNews(computer));
  const userId = computer.remote?.userId ?? null;
  const muted = usePushCountedSeveritiesStore();
  const counted =
    (muted.userId === userId ? muted.delivers : null) ?? EVERY_SEVERITY_COUNTED;
  const everyKind = Object.values(counted).every(Boolean);
  const quiet =
    attentionCount === 0 &&
    (unreadIn(news, counted) ||
      (everyKind
        ? unreadCount > 0
        : unreadIn(attention, counted) || unreadIn(recent, counted)));
  return {
    count: attentionCount,
    quiet,
    label: notificationBellAccessibleLabel(
      attentionCount > 0
        ? { kind: "attention", count: attentionCount }
        : { kind: quiet ? "quietDot" : "clear" },
    ),
  };
}
