import type { HostNotificationEntry } from "@traycer/protocol/host/notifications/contracts";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";

/**
 * Holds `count` unresolved approval rows in the host notification store, each
 * from a chat of its own in one task, so that `count` conversations wait on
 * the person. The rows replace whatever the store held; `summary` is the
 * host's own counts beside them, which the amber number does not read.
 */
export function holdWaitingPrompts(
  count: number,
  summary: { readonly unreadCount: number; readonly attentionCount: number },
): void {
  const entries = Array.from(
    { length: count },
    (_, index): HostNotificationEntry => {
      const id = `waiting-${String(index)}`;
      const chatId = `waiting-chat-${String(index)}`;
      return {
        id,
        updatedAt: index + 1,
        readAt: null,
        kind: "approval.requested",
        sourceRef: id,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "waiting-task",
        chatId,
        payload: {
          kind: "approval",
          epicId: "waiting-task",
          chatId,
          chatTitle: "Deploy checkout fix",
          taskTitle: "Checkout notifications",
          approvalId: id,
        },
      };
    },
  );
  useHostNotificationsStore.getState().applySnapshot({
    attention: { entries, nextCursor: null },
    recent: { entries, nextCursor: null },
    summary,
  });
}
