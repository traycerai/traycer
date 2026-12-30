import type { OpenChatQueuedPromptItem } from "@traycer/protocol/host/agent/gui/subscribe";
import { isQueuedPersonReaction } from "@/lib/chat/person-reaction-rows";
import { queueWithDrainingPrompts } from "@/stores/chats/chat-effective-queue";
import {
  projectQueueWithPendingCancellations,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";
import { isOptimisticQueuedItem } from "@/stores/chats/optimistic-queue";
import type { QueueItemInFlight } from "@/stores/chats/queue-edit-custody";
import {
  isHeldPrompt,
  isWaitingPersonSend,
  isWaitingServiceMessage,
  queueWithoutPersistedPrompts,
} from "./chat-queue-utils";
import type { HeldSend } from "./waiting-send-context";

export type TranscriptQueueState = Pick<
  ChatSessionState,
  "queue" | "drainingQueueItems" | "pendingActions" | "acceptedActions"
>;

/** Waiting rows belong to the view that will replace them. Actions and
 * the actual queue still belong to the session. */
export function transcriptSendSource<T>(session: T, view: T, records: boolean) {
  return records ? view : session;
}

export function transcriptPendingRows(
  state: Pick<ChatSessionState, "pendingUserMessages" | "drainingUserMessages">,
) {
  if (!state.drainingUserMessages?.length) return state.pendingUserMessages;
  if (!state.pendingUserMessages.length) return state.drainingUserMessages;
  return [...state.drainingUserMessages, ...state.pendingUserMessages];
}

// The chat and a standalone place tab can be looking at different transcript
// windows. Both must follow the same live queue through cancellation and drain.
export function transcriptQueue(
  {
    queue,
    drainingQueueItems,
    pendingActions,
    acceptedActions,
  }: TranscriptQueueState,
  messages: Parameters<typeof queueWithoutPersistedPrompts>[1],
) {
  return queueWithoutPersistedPrompts(
    projectQueueWithPendingCancellations(
      queueWithDrainingPrompts({ queue, drainingQueueItems }),
      pendingActions,
      acceptedActions,
    ),
    messages,
  );
}

export function heldPromptActions(
  queue: ChatSessionState["queue"],
  foldServiceMessages: boolean,
  inFlight: ReadonlyMap<string, QueueItemInFlight>,
  cancelQueuedItem: ((item: OpenChatQueuedPromptItem) => void) | null,
) {
  const held = new Map<string, HeldSend>();
  for (const item of queue.items) {
    if (
      !(
        isWaitingPersonSend(item) ||
        (foldServiceMessages && isWaitingServiceMessage(item))
      )
    )
      continue;
    if (isOptimisticQueuedItem(item) || !isHeldPrompt(item, queue)) continue;
    const { messageId, queueItemId } = item;
    const reaction: boolean = isQueuedPersonReaction(item);
    if (reaction) continue;
    held.set(messageId, {
      cancel:
        cancelQueuedItem && !inFlight.has(queueItemId)
          ? () => cancelQueuedItem(item)
          : null,
    });
  }
  return held.size === 0 ? null : held;
}
