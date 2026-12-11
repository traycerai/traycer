import { personReactionOfContent } from "@traycer/protocol/host/courier/person-reaction";
import type {
  OpenChatQueuedItem,
  ChatQueuedManagedCommandItem,
  OpenChatQueuedPromptItem,
  OpenChatQueueState,
} from "@traycer/protocol/host/agent/gui/subscribe";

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
 * A person's message that has not reached its turn yet: sent while a turn
 * ran, waiting for a safe point in it or for the next turn. In a bot's or a
 * thread's chat it is drawn as a sent message with its status line, not as a
 * queue row (`splitWaitingPersonSends`). Not one that is paused (Stop, a
 * sign-out or a restart parked it; its queue row keeps Resume) nor one the
 * host has delivered.
 */
export function isWaitingPersonSend(
  item: OpenChatQueuedItem,
): item is OpenChatQueuedPromptItem {
  return (
    item.kind === "prompt" &&
    item.sender.type === "user" &&
    item.message.kind === "user" &&
    item.status !== "paused" &&
    item.status !== "injected"
  );
}

/**
 * An agent's message to this chat, or Traycer's own notice, waiting in a
 * queue that runs: the host holds every one there until it runs, an instant
 * for a chat that is free to take it. Not a paused one, nor one in a paused
 * queue: its queue row is the only place to resume it or stop it first.
 */
function isRunningAgentDelivery(
  queue: OpenChatQueueState,
  item: OpenChatQueuedItem,
): boolean {
  return (
    isReceivedAgentResponse(item) &&
    item.status !== "paused" &&
    queue.status !== "paused"
  );
}

/**
 * In a bot's or a thread's chat shown as its conversation, the person's
 * waiting messages, which the transcript draws, apart from the rest of the
 * queue, which the queue panel keeps: commands' deliveries, and the person's
 * and agents' paused messages. Agents' messages waiting to run are in
 * neither: the conversation draws nothing of them, so they never show as a
 * queue row, not even for the moment between arriving and running. Any
 * other chat, and the Detailed view, keeps its whole queue in the panel.
 */
export function splitWaitingPersonSends(
  queue: OpenChatQueueState,
  steerByDefault: boolean,
): {
  readonly waiting: ReadonlyArray<OpenChatQueuedPromptItem>;
  readonly panel: OpenChatQueueState;
} {
  if (!steerByDefault) return { waiting: NO_WAITING_SENDS, panel: queue };
  const drawnInTranscript = (
    item: OpenChatQueuedItem,
  ): item is OpenChatQueuedPromptItem =>
    isWaitingPersonSend(item) || isQueuedPersonReaction(item);
  const waiting = queue.items.filter(drawnInTranscript);
  const panelItems = queue.items.filter(
    (item) => !drawnInTranscript(item) && !isRunningAgentDelivery(queue, item),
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
 * A person's reaction to a bot's message waiting in the queue, paused or not:
 * never a queue row. The transcript holds it as a mark under the bubble it
 * names, from the moment it is sent.
 */
function isQueuedPersonReaction(
  item: OpenChatQueuedItem,
): item is OpenChatQueuedPromptItem {
  return (
    item.kind === "prompt" &&
    item.sender.type === "user" &&
    item.message.kind === "user" &&
    personReactionOfContent(item.message.content) !== null
  );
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
