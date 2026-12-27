import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * The two sides of a conversation between two chats of a task, each the chats
 * that stand for one of them (`conversationSideOf`). Which side the tab was
 * opened from does not matter.
 */
export interface AgentConversationSides {
  readonly a: ReadonlySet<string>;
  readonly b: ReadonlySet<string>;
}

/** The conversation as the tab draws it. */
export interface AgentConversation {
  /** One bot row per message, oldest first, each a bubble of its text. */
  readonly rows: ReadonlyArray<ChatMessage>;
  /** The chat that wrote each row, by row id. */
  readonly authors: ReadonlyMap<string, string>;
  /**
   * Each row's id by the receiver's message id the log names
   * (`originRefId`), which a send's receipt and a received row both carry:
   * where a line's message is in the tab.
   */
  readonly rowByMessageId: ReadonlyMap<string, string>;
}

const ROW_PREFIX = "agent-conversation:";

/**
 * Each message's row, by the log row it is drawn from: a log row is never
 * rewritten, so its row is built once, and traffic between other chats or a
 * late historical insert leaves every other row as it was.
 */
const rowByEvent = new WeakMap<CommGraphEvent, ChatMessage>();

/**
 * The messages `sides` sent each other, from the task's communication log:
 * every delivered message from one side to the other, in the order of
 * `events`, which is oldest first. `previous` is handed back when the rows are the
 * same, so a log that grew elsewhere redraws nothing here.
 */
export function agentConversation(
  events: ReadonlyArray<CommGraphEvent>,
  sides: AgentConversationSides,
  previous: AgentConversation | null,
): AgentConversation {
  const rows: ChatMessage[] = [];
  const authors = new Map<string, string>();
  const rowByMessageId = new Map<string, string>();
  for (const event of events) {
    if (!isConversationMessage(sides, event)) continue;
    const { senderAgentId } = event;
    if (senderAgentId === null) continue;
    let row = rowByEvent.get(event);
    if (row === undefined) {
      row = conversationRow(
        `${ROW_PREFIX}${event.hostId}:${String(event.id)}`,
        event.messageText ?? "",
        event.timestamp,
      );
      rowByEvent.set(event, row);
    }
    rows.push(row);
    authors.set(row.id, senderAgentId);
    if (event.originRefId !== null) {
      rowByMessageId.set(event.originRefId, row.id);
    }
  }
  const next = { rows, authors, rowByMessageId };
  return previous !== null && sameConversation(previous, next)
    ? previous
    : next;
}

/**
 * Whether an event is a message from one side to the other: the one
 * membership rule the tab's rows, its paged read and its live rows share.
 */
export function isConversationMessage(
  sides: AgentConversationSides,
  event: Pick<CommGraphEvent, "kind" | "senderAgentId" | "receiverAgentId">,
): boolean {
  const { senderAgentId: sender, receiverAgentId: receiver } = event;
  if (event.kind !== "a2a_message" || sender === null || receiver === null) {
    return false;
  }
  return (
    (sides.a.has(sender) && sides.b.has(receiver)) ||
    (sides.b.has(sender) && sides.a.has(receiver))
  );
}

/**
 * The order the pair's own read shows its messages in: by when each was sent,
 * then by event id. Its pages are cut in this order, so an older page always
 * goes above the one it was read past.
 */
export function compareBySentTime(
  a: CommGraphEvent,
  b: CommGraphEvent,
): number {
  if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
  const aEventId = a.eventId ?? "";
  const bEventId = b.eventId ?? "";
  if (aEventId === bEventId) return 0;
  return aEventId < bEventId ? -1 : 1;
}

function sameConversation(a: AgentConversation, b: AgentConversation): boolean {
  return (
    a.rows.length === b.rows.length &&
    a.rows.every((row, index) => row === b.rows[index]) &&
    sameEntries(a.authors, b.authors) &&
    sameEntries(a.rowByMessageId, b.rowByMessageId)
  );
}

function sameEntries(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

/**
 * A message as a bot row the bot view draws as a bubble: a finished send of
 * its text, as a bot's own message to the person is.
 */
function conversationRow(id: string, text: string, at: number): ChatMessage {
  return {
    id,
    role: "assistant",
    content: "",
    segments: [
      {
        id: `${id}:send`,
        kind: "tool",
        toolName: "traycer_send_message",
        inputSummary: null,
        inputDetail: null,
        taskTodoItems: null,
        error: null,
        agentMessageSend: {
          receiverAgentId: COURIER_PERSON_RECIPIENT,
          message: text,
          responseId: null,
          expectReply: false,
        },
        managedCommand: null,
        agentMessageReceipt: null,
        agentMessageDelivery: null,
        botSendReceipt: null,
        status: "completed",
        isStreaming: false,
        endState: null,
        stopped: false,
        progress: null,
        backgroundOutput: null,
        backgroundTask: false,
        imageResults: [],
        artifact: null,
        mcpApp: null,
        feedbackDraft: null,
        startedAt: at,
        durationMs: null,
        parentId: null,
      },
    ],
    structuredContent: null,
    attachments: [],
    settings: null,
    createdAt: at,
    completedAt: at,
    stopped: null,
    persistentMessageId: null,
    senderLabel: null,
    assistantMeta: null,
    statusLabel: null,
    agentSenderInfo: null,
    agentMessage: null,
    runState: null,
    sessionAnchor: null,
    steerBadge: null,
  };
}
