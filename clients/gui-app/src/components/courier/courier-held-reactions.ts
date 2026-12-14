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

/**
 * Drops the viewer's held reactions ({@link heldPersonReactionIds}) through
 * `cancel`, at most once per item on each connection. `sent` is the caller's
 * memory of those cancels (item to the connection it went out on): a cancel
 * the host refused is not sent again on that connection, where every replay
 * of the same paused queue would be refused the same way, and a new
 * connection, which may have lost it, sends it once more. An item is
 * forgotten only once it has left the queue: while its cancel is on its way
 * it is not held, but still remembered.
 */
export function dropHeldPersonReactions(
  state: Pick<
    ChatSessionState,
    "queue" | "pendingActions" | "acceptedActions" | "connectionEpoch"
  >,
  viewerUserId: string,
  sent: Map<string, number>,
  cancel: (queueItemId: string) => string | null,
): void {
  const queued = new Set(state.queue.items.map((item) => item.queueItemId));
  for (const queueItemId of sent.keys()) {
    if (!queued.has(queueItemId)) sent.delete(queueItemId);
  }
  const held = heldPersonReactionIds(state, viewerUserId);
  for (const queueItemId of held) {
    if (sent.get(queueItemId) === state.connectionEpoch) continue;
    if (cancel(queueItemId) !== null) {
      sent.set(queueItemId, state.connectionEpoch);
    }
  }
}
