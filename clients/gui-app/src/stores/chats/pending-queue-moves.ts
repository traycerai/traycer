import type { ChatSessionStoreOptions } from "./chat-session-store";
import type { OpenChatQueueState } from "@traycer/protocol/host/agent/gui/subscribe";

type Scope = Pick<
  ChatSessionStoreOptions,
  "epicId" | "chatId" | "hostId" | "userId"
>;
export type QueueMove = (
  actionId: string,
  discard: () => void,
) => (removed: boolean) => void;

interface HeldMove {
  readonly scope: Scope;
  readonly queueItemId: string;
  readonly finish: (removed: boolean) => void;
  detached: boolean;
}

// A tile can release its stream while it is off screen. Keep only the
// unanswered action, never a reference to the stream or the session store.
const waiting = new Map<string, HeldMove>();

function matches(a: Scope, b: Scope) {
  return (
    a.epicId === b.epicId &&
    a.chatId === b.chatId &&
    a.hostId === b.hostId &&
    a.userId === b.userId
  );
}

export function holdQueueMove(
  scope: Scope,
  queueItemId: string,
  id: string,
  hold: QueueMove,
): boolean {
  for (const move of waiting.values()) {
    if (matches(move.scope, scope) && move.queueItemId === queueItemId)
      return false;
  }
  const { epicId, chatId, hostId, userId } = scope;
  waiting.set(id, {
    scope: { epicId, chatId, hostId, userId },
    queueItemId,
    finish: hold(id, () => answerQueueMove(id, false)),
    detached: false,
  });
  return true;
}

export function answerQueueMove(id: string, removed: boolean): void {
  const move = waiting.get(id);
  if (!move) return;
  waiting.delete(id);
  move.finish(removed);
}

export function detachQueueMoves(pendingIds: readonly string[]): void {
  for (const id of pendingIds) {
    const move = waiting.get(id);
    if (move) move.detached = true;
  }
}

// Only an authoritative queue after losing the reply can stand in for it.
// The projected queue already hides the row while a request is in flight.
export function reconcileQueueMoves(
  scope: Scope,
  swept: ReadonlySet<string>,
  queue: OpenChatQueueState,
): void {
  for (const [id, move] of waiting) {
    if ((move.detached || swept.has(id)) && matches(move.scope, scope)) {
      answerQueueMove(
        id,
        !queue.items.some((row) => row.queueItemId === move.queueItemId),
      );
    }
  }
}

export function discardQueueMoves(): void {
  for (const id of waiting.keys()) answerQueueMove(id, false);
}
