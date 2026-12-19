import { hasUnreadNonTerminalFailure } from "@/components/notifications/notification-indicator-tones";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";

/**
 * `state` less what a task row's pills draw: its requests and an unread
 * failure, so the row's other marks (its status icon or glyph, its meter's
 * attention) never repeat or outlive them. A terminal failure stays.
 */
export function withoutPillStates(
  state: NotificationIndicatorState,
): NotificationIndicatorState {
  const failed = hasUnreadNonTerminalFailure(state);
  return {
    ...state,
    pendingApproval: false,
    pendingInterview: false,
    ...(failed
      ? {
          unreadFailure: state.unreadTerminalFailure === true,
          unreadNonTerminalFailure: false,
        }
      : {}),
  };
}
