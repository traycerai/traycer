import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { isQueuedPersonReaction } from "@/lib/chat/person-reaction-rows";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";

/**
 * The viewer's reactions the host holds in a paused queue, to be dropped: a
 * reaction is never held. A Stop parks the person's queued prompts, a reaction
 * waiting for its safe point with them, and a held reaction would read as
 * delivered with no Resume to send it (a reaction is never a queue row). So
 * one the host parks is cancelled, and its mark goes with its queue item.
 *
 * Only the viewer's own, only items the host has placed (an optimistic item
 * has no id the host knows yet; its placed copy follows), and none a cancel is
 * already on its way for, so a second render or a second tile on the same
 * chat sends no second cancel.
 */
export function heldPersonReactionIds(
  state: Pick<ChatSessionState, "queue" | "pendingActions" | "acceptedActions">,
  viewerUserId: string,
): ReadonlyArray<string> {
  const { queue } = state;
  const held = queue.items.filter(
    (item) =>
      isQueuedPersonReaction(item) &&
      item.sender.type === "user" &&
      item.sender.userId === viewerUserId &&
      (item.status === "paused" || queue.status === "paused") &&
      !isOptimisticQueuedItem(item),
  );
  if (held.length === 0) return NO_HELD_REACTIONS;
  const cancelling = new Set(
    [
      ...Object.values(state.pendingActions),
      ...Object.values(state.acceptedActions),
    ].flatMap((action) =>
      action.action === "queueCancel" && action.queueItemId !== null
        ? [action.queueItemId]
        : [],
    ),
  );
  return held
    .map((item) => item.queueItemId)
    .filter((queueItemId) => !cancelling.has(queueItemId));
}

const NO_HELD_REACTIONS: ReadonlyArray<string> = [];
