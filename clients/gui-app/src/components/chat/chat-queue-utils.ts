import type {
  OpenChatQueuedItem,
  ChatQueuedManagedCommandItem,
  OpenChatQueuedPromptItem,
  OpenChatQueueState,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { isDrainingQueueItem } from "@/lib/chat/draining-queue-item";
import { isQueuedPersonReaction } from "@/lib/chat/person-reaction-rows";
import { queueWithDrainingPrompts } from "@/stores/chats/chat-effective-queue";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";

export type ReceivedAgentQueueItem = OpenChatQueuedPromptItem & {
  readonly sender: Extract<
    OpenChatQueuedPromptItem["sender"],
    { type: "agent" }
  >;
};

/**
 * A2A (agent-to-agent) responses ride the same chat queue plumbing as user
 * messages but are system-owned. They surface in the queue UI so the user can
 * see pending responses received from other agents and reorder them, but they
 * render read-only - reorder only, never edit / delete / hand-steer. This
 * guard is the single origin marker the queue UI gates per-row behavior on
 * (`"agent"` for A2A delivery, `"user"` for user-typed sends).
 *
 * Scoped to prompt items on purpose. Managed-command items are system-owned
 * too, but their policy keys on their own `kind` (see
 * `isManagedCommandQueueItem`), so relaxing an A2A gate later can never leak
 * onto them.
 */
export function isReceivedAgentResponse(
  item: OpenChatQueuedItem,
): item is ReceivedAgentQueueItem {
  return item.kind === "prompt" && item.sender.type === "agent";
}

/**
 * A pending delivery of a shell's output (a watcher's log digest, a
 * backgrounded shell's completion digest). Content-free: the chip renders from
 * `description`, and the host renders the digest itself from the command's log
 * at dispatch. The user may reorder or cancel it; it is never editable or
 * hand-steerable.
 */
export function isManagedCommandQueueItem(
  item: OpenChatQueuedItem,
): item is ChatQueuedManagedCommandItem {
  return item.kind === "managed-command";
}

/**
 * Whether an item is still parked in the queue as paused. A prompt carried
 * across the queue-to-turn handoff (`isDrainingQueueItem`) has already left
 * the host's queue even if its last-seen status before Resume was `"paused"`.
 */
function isPausedQueueItem(item: OpenChatQueuedItem): boolean {
  return item.status === "paused" && !isDrainingQueueItem(item);
}

/**
 * A person's message that is waiting or in transit to its turn: sent while a
 * turn ran, waiting for a safe point or the next turn, being steered,
 * injected before the persisted row arrives, or draining into its turn. In a
 * bot's or a thread's chat it is drawn as a sent message in the transcript,
 * not as a queue row (`splitWaitingPersonSends`). Not one that is paused
 * (Stop, a sign-out or a restart parked it; its queue row keeps Resume).
 */
export function isWaitingPersonSend(
  item: OpenChatQueuedItem,
): item is OpenChatQueuedPromptItem {
  return (
    item.kind === "prompt" &&
    item.sender.type === "user" &&
    item.message.kind === "user" &&
    !isPausedQueueItem(item)
  );
}

/**
 * In a bot's or a thread's chat shown as its conversation, the queue panel
 * draws ONLY paused items and non-person, non-draining items held by a paused
 * queue. Nothing merely waiting or in transit ever enters `panel`, whatever
 * its kind or status (a person's send, an agent's prompt, a Slack prompt, or
 * a host delivery such as shell output or a port forward). The person's
 * non-paused typed messages stay in `waiting` (even while `queue.status` is
 * `"paused"`, such as an optimistic send before the host parks it) so the
 * transcript keeps drawing them as sent bubbles. Any other chat, and the
 * Detailed view, keeps the rest of its queue in the panel.
 *
 * A person's reaction is never a queue row, in any view: it waits with the
 * transcript's rows, where it is a mark under the message it names.
 */
export function splitWaitingPersonSends(
  queue: OpenChatQueueState,
  steerByDefault: boolean,
): {
  readonly waiting: ReadonlyArray<OpenChatQueuedPromptItem>;
  readonly panel: OpenChatQueueState;
} {
  const queueIsPaused = queue.status === "paused";
  const drawnInTranscript = (
    item: OpenChatQueuedItem,
  ): item is OpenChatQueuedPromptItem =>
    isQueuedPersonReaction(item) ||
    (steerByDefault && isWaitingPersonSend(item));
  const waiting = queue.items.filter(drawnInTranscript);
  const panelItems = queue.items.filter(
    (item) =>
      !isQueuedPersonReaction(item) &&
      (!steerByDefault ||
        (queueIsPaused
          ? !isWaitingPersonSend(item) && !isDrainingQueueItem(item)
          : isPausedQueueItem(item))),
  );
  return {
    waiting: waiting.length === 0 ? NO_WAITING_SENDS : waiting,
    panel:
      panelItems.length === queue.items.length
        ? queue
        : { ...queue, items: panelItems },
  };
}

const NO_WAITING_SENDS: ReadonlyArray<OpenChatQueuedPromptItem> = [];

/**
 * Prefixes the queue row of a message a new task queued behind its first one,
 * drawn before the chat's own queue holds it. No host knows this id, so
 * nothing in the panel may act while one is listed.
 */
export const OPENING_QUEUE_ITEM_ID_PREFIX = "opening-follow-up:";

export function isOpeningQueueItem(
  item: Pick<OpenChatQueuedItem, "queueItemId">,
): boolean {
  return item.queueItemId.startsWith(OPENING_QUEUE_ITEM_ID_PREFIX);
}

/**
 * Prompt ids the host still holds in the queue.
 *
 * While one of these ids is queued, that queue row is the prompt's only
 * visible copy. The optimistic chat row stays in session state and is not
 * drawn.
 */
export function queuedPromptMessageIds(
  items: ReadonlyArray<OpenChatQueuedItem>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const item of items) {
    if (item.kind === "prompt") ids.add(item.messageId);
  }
  return ids;
}

/**
 * Prompt ids whose local copy of a send is not drawn: every prompt the host's
 * queue lists, one a pending cancel hides from the panel included, and every
 * copy of one the host has taken out to start (`drainingQueueItems`), which
 * is drawn until its stored row replaces it. Without the draining copies, a
 * send whose queue item drains while this device still holds its copy would
 * be drawn twice.
 */
export function localSendHiddenPromptIds(
  state: Pick<ChatSessionState, "queue" | "drainingQueueItems">,
): ReadonlySet<string> {
  return queuedPromptMessageIds(queueWithDrainingPrompts(state).items);
}

/**
 * The queue the message panel should draw once a prompt has reached the
 * transcript.
 *
 * Accepting a queued prompt persists the user message and then removes the
 * queue item. A frame can carry the persisted message while the item is still
 * listed, and drawing both shows the prompt twice at the handoff. The
 * transcript row is the copy from then on.
 *
 * A paused row is not that handoff. A start can persist the user message,
 * fail before the provider turn exists, and put the same id back on a paused
 * queue. That row is Resume and Cancel. Dropping it because the id is already
 * in the transcript hides those controls while the host queue stays paused.
 *
 * Display only. Setup, pause, and cancel keep reading the session queue.
 */
export function queueWithoutPersistedPrompts(
  queue: OpenChatQueueState,
  messages: ReadonlyArray<{
    readonly role: string;
    readonly messageId: string;
  }>,
): OpenChatQueueState {
  if (queue.items.length === 0) return queue;
  const persistedUserMessageIds = new Set<string>();
  for (const message of messages) {
    if (message.role === "user") persistedUserMessageIds.add(message.messageId);
  }
  if (persistedUserMessageIds.size === 0) return queue;
  const queueIsPaused = queue.status === "paused";
  const items = queue.items.filter((item) => {
    if (item.kind !== "prompt") return true;
    if (!persistedUserMessageIds.has(item.messageId)) return true;
    return queueIsPaused || item.status === "paused";
  });
  if (items.length === queue.items.length) return queue;
  // SPREAD, never picked: the queue grows optional keys (`pausedReason`, from
  // `chat.subscribe@1.18`), and a copy naming its fields drops each new one
  // without the compiler noticing.
  return { ...queue, items };
}

/**
 * The `pausedReason` values that mean "held because the last turn failed".
 *
 * An OPEN string on the wire, so it is matched here rather than parsed: a
 * reason this build has not heard of keeps today's plain "Paused", which is
 * still true.
 */
const PAUSED_AFTER_ERROR_REASONS: ReadonlySet<string> = new Set([
  "turn_error",
  "routing",
]);

/**
 * Whether the queue is held because a turn failed - the Paused pill's tooltip
 * then says so, since the transcript draws no separate card for it on a line
 * that sends the reason (`queuePausedNoticeHidden`).
 *
 * Read off the queue alone. The reason survives a host restart, so this never
 * consults a live session or a failed attempt to confirm it. It does consult
 * the queue's own status: a reason names why a PAUSED queue is paused, and one
 * left behind on an idle or running queue (a rebuild that changed the status
 * but kept the key) must not make the pill claim a pause that has ended.
 */
export function queuePausedAfterError(queue: OpenChatQueueState): boolean {
  if (queue.status !== "paused") return false;
  const reason = queue.pausedReason ?? null;
  return reason !== null && PAUSED_AFTER_ERROR_REASONS.has(reason);
}
