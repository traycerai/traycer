import type { AppIconBadgeCountSource } from "@traycer-clients/shared/platform/runner-host";
import {
  notificationBellAccessibleLabel,
  type NotificationBellState,
} from "@/stores/notifications/merged-notifications";

/** The one mark the bell wears. */
export type BellMark = "needsYou" | "attention" | "unknown" | "quietDot" | null;

/**
 * The amber count of tasks, skill decisions and changed-without-approval
 * lines; else the red count of what needs attention, failures among it; else
 * the hollow `unknown` dot; else the quiet dot for anything unread.
 */
export function bellMarkOf(
  state: NotificationBellState,
  needsYou: number,
): BellMark {
  if (needsYou > 0) return "needsYou";
  switch (state.kind) {
    case "attention":
      return "attention";
    case "unknown":
      return "unknown";
    case "quietDot":
      return "quietDot";
    case "clear":
      return null;
  }
}

/**
 * The bell's name for a screen reader, on every surface that draws it. When
 * its mark is the amber `count`, it says that number in its two parts: what
 * needs the person, and the `changedWithoutApproval` lines among `count`,
 * which need no decision. The red count it hides is said after them, so the
 * name holds everything the panel lists. Else it says what the bell's state
 * says.
 */
export function bellAccessibleLabel(
  state: NotificationBellState,
  count: number,
  changedWithoutApproval: number,
): string {
  if (bellMarkOf(state, count) !== "needsYou")
    return notificationBellAccessibleLabel(state);
  const needsYou = count - changedWithoutApproval;
  const parts: string[] = [];
  if (needsYou > 0)
    parts.push(needsYou === 1 ? "1 needs you" : `${needsYou} need you`);
  if (changedWithoutApproval > 0)
    parts.push(`${changedWithoutApproval} changed without approval`);
  if (state.kind === "attention")
    parts.push(
      state.count === 1
        ? "1 needs attention"
        : `${state.count} need attention`,
    );
  if (state.kind === "unknown") parts.push("status unavailable");
  return `Notifications, ${parts.join(", ")}`;
}

/**
 * The number on the app icon: the number the app's own surface draws for
 * `source`. `"bell"` follows `bellMarkOf`, so it cannot drift from the header
 * bell: its amber or red count, and nothing for a dot. `"attention"` is the
 * red count alone, as the phone's app icon has always counted it.
 */
export function appIconBadgeCount(
  source: AppIconBadgeCountSource,
  bellState: NotificationBellState,
  needsYouCount: number,
): number {
  if (source === "attention") {
    return bellState.kind === "attention" ? bellState.count : 0;
  }
  switch (bellMarkOf(bellState, needsYouCount)) {
    case "needsYou":
      return needsYouCount;
    case "attention":
      return bellState.kind === "attention" ? bellState.count : 0;
    case "unknown":
    case "quietDot":
    case null:
      return 0;
  }
}
