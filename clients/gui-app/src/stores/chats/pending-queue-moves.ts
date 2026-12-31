import {
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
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
// The chat has a single draft row across all its panes. Keep confirmed
// documents rooted independently while that row contains a correction or a
// side question whose delayed clear has not yet run.
const confirmed = new Map<string, HeldMove>();
const occupied = new Map<string, Set<symbol>>();

export function occupyChatDraft(address: ChatDraftAddress): () => void {
  const key = chatDraftKey(address);
  const id = Symbol();
  const uses = occupied.get(key) ?? new Set<symbol>();
  occupied.set(key, uses);
  uses.add(id);
  return () => {
    if (!uses.delete(id) || uses.size || occupied.get(key) !== uses) return;
    occupied.delete(key);
    // Map iteration follows confirmation order. Each document prepends to
    // the ordinary draft left by the preceding write.
    for (const [action, move] of confirmed) {
      if (chatDraftKey(move.scope) === key) releaseMove(action, true);
    }
  };
}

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
  for (const move of [...waiting.values(), ...confirmed.values()]) {
    if (matches(move.scope, scope) && move.queueItemId === queueItemId)
      return false;
  }
  const { epicId, chatId, hostId, userId } = scope;
  waiting.set(id, {
    scope: { epicId, chatId, hostId, userId },
    queueItemId,
    finish: hold(id, () => releaseMove(id, false)),
    detached: false,
  });
  return true;
}

export function answerQueueMove(id: string, removed: boolean): void {
  if (waiting.has(id)) releaseMove(id, removed);
}

function releaseMove(id: string, removed: boolean): void {
  const move = waiting.get(id) ?? confirmed.get(id);
  if (!move) return;
  waiting.delete(id);
  if (removed && occupied.has(chatDraftKey(move.scope))) {
    confirmed.set(id, move);
    return;
  }
  confirmed.delete(id);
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

  queue: OpenChatQueueState,
): void {
  for (const [id, move] of waiting) {
    if (move.detached && matches(move.scope, scope)) {
      answerQueueMove(
        id,
        !queue.items.some((row) => row.queueItemId === move.queueItemId),
      );
    }
  }
}

export function discardQueueMoves(): void {
  occupied.clear();
  for (const id of waiting.keys()) answerQueueMove(id, false);
  for (const id of confirmed.keys()) releaseMove(id, false);
}
