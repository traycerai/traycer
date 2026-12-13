import type { AgentActivityTier } from "@/lib/epic-selectors";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import {
  isPublishedChatTileRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";

/**
 * The chat in front, as the tree draws it: a local row by its chat id, or a
 * cloud row by its owner-qualified row key. `null` for no chat.
 */
export type ChatTreeFront =
  | { readonly kind: "local"; readonly chatId: string }
  | { readonly kind: "cloud"; readonly rowKey: string }
  | null;

/**
 * The chat a tile in front shows, as the tree draws it. A published copy is
 * the local row when this task holds that chat under the same owner, else
 * the cloud row of its owner; never a chat of another owner with the same id.
 */
export function chatTreeFrontOf(
  ref: EpicCanvasTileRef | null,
  localOwnerOf: (chatId: string) => string | null | undefined,
): ChatTreeFront {
  if (ref === null) return null;
  if (isPublishedChatTileRef(ref)) {
    if (localOwnerOf(ref.chatId) === ref.ownerUserId) {
      return { kind: "local", chatId: ref.chatId };
    }
    return {
      kind: "cloud",
      rowKey: cloudChatRowKey({
        taskId: ref.taskId,
        ownerUserId: ref.ownerUserId,
        chatId: ref.chatId,
      }),
    };
  }
  return ref.type === "chat" ? { kind: "local", chatId: ref.id } : null;
}

/**
 * Whether "Working" keeps a chat: it runs a turn or background work, or it
 * waits on the person (an approval, a question or a fork), from the two
 * sources the row's status icon reads.
 */
export function chatIsWorking(
  indicator: Pick<
    NotificationIndicatorState,
    "pendingApproval" | "pendingInterview" | "pendingFork"
  >,
  tier: AgentActivityTier | undefined,
): boolean {
  return (
    tier !== undefined ||
    indicator.pendingApproval ||
    indicator.pendingInterview ||
    indicator.pendingFork
  );
}
