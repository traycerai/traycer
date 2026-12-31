import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { NO_EXCHANGE_PEERS } from "@/components/courier/courier-bot-exchanges";
import {
  courierHidesUnloadedRow,
  courierRowsAdjacent,
  joinCourierLinesAcrossRows,
  projectCourierTranscript,
  withoutRowsLeftOut,
} from "@/components/courier/courier-transcript-projection";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import {
  transcriptListRows,
  transcriptRowsForView,
  type TranscriptListRow,
} from "@/stores/chats/transcript-list-rows";
import {
  focusedIndexLeavesOut,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";

/**
 * One chat as a window of every row and as a window of the Focused index, and
 * the rows the Focused view lists for each.
 */

const OTHER_AGENT_ID = "other-agent";
const START = new Date(2026, 5, 10, 10, 0, 0, 0).getTime();
const MINUTE = 60_000;
/** In minutes. */
const NEXT_DAY = 24 * 60;

interface ChatRow {
  readonly id: string;
  readonly role: "user" | "assistant";
  /** Minutes after the chat's first message. */
  readonly minute: number;
  readonly loaded: boolean;
  /**
   * `shown` draws in Focused. `agent` is another agent's message, `silent` a
   * turn with nothing to draw and `settled` such a turn that the Focused index
   * had already listed: Focused draws none of the three.
   */
  readonly kind: "shown" | "agent" | "silent" | "settled";
}

/** A person's message, loaded and not loaded, stands on each side of hidden rows. */
const CHAT: ReadonlyArray<ChatRow> = [
  {
    id: "p0",
    role: "user",
    minute: 0,
    loaded: true,
    kind: "shown",
  },
  {
    id: "b1",
    role: "assistant",
    minute: 1,
    loaded: true,
    kind: "shown",
  },
  {
    id: "h2",
    role: "user",
    minute: 2,
    loaded: false,
    kind: "agent",
  },
  {
    id: "p3",
    role: "user",
    minute: 3,
    loaded: false,
    kind: "shown",
  },
  {
    id: "t4",
    role: "assistant",
    minute: 4,
    loaded: true,
    kind: "silent",
  },
  {
    id: "b5",
    role: "assistant",
    minute: 5,
    loaded: true,
    kind: "shown",
  },
  {
    id: "a6",
    role: "user",
    minute: 6,
    loaded: true,
    kind: "agent",
  },
  {
    id: "p7",
    role: "user",
    minute: 7,
    loaded: false,
    kind: "shown",
  },
  {
    id: "a8",
    role: "user",
    minute: 8,
    loaded: false,
    kind: "agent",
  },
  {
    id: "p9",
    role: "user",
    minute: 9,
    loaded: true,
    kind: "shown",
  },
  {
    id: "b10",
    role: "assistant",
    minute: NEXT_DAY,
    loaded: true,
    kind: "shown",
  },
  {
    id: "p11",
    role: "user",
    minute: NEXT_DAY + 1,
    loaded: true,
    kind: "shown",
  },
  {
    id: "b12",
    role: "assistant",
    minute: NEXT_DAY + 2,
    loaded: true,
    kind: "shown",
  },
  {
    id: "t13",
    role: "assistant",
    minute: NEXT_DAY + 3,
    loaded: true,
    kind: "settled",
  },
  {
    id: "b14",
    role: "assistant",
    minute: NEXT_DAY + 4,
    loaded: true,
    kind: "shown",
  },
];

function timeOf(row: ChatRow): number {
  return START + row.minute * MINUTE;
}

/** Everything up to `b5` has been seen. */
export const UNSEEN = {
  after: START + 5 * MINUTE,
  upTo: START + (NEXT_DAY + 4) * MINUTE,
};
export const NOW = START + NEXT_DAY * MINUTE;

function model(row: ChatRow): ChatMessage {
  const base = makeMessageAt(0, row.role, timeOf(row));
  return {
    ...base,
    id: row.id,
    content: row.role === "user" ? `Message ${row.id}` : "",
    persistentMessageId: row.id,
    segments:
      row.role === "assistant" && row.kind === "shown"
        ? [
            {
              id: `${row.id}-text`,
              kind: "text",
              markdown: `Reply ${row.id}`,
              isStreaming: false,
              externalReply: { sendId: `${row.id}-send`, status: "posted" },
            },
          ]
        : [],
    agentSenderInfo:
      row.kind === "agent"
        ? {
            agentId: OTHER_AGENT_ID,
            senderTitle: "Other agent",
            expectReply: false,
            responseId: null,
          }
        : null,
  };
}

function entry(row: ChatRow): RowSkeletonEntry {
  return {
    ...skeletonEntry(row.id),
    role: row.role,
    createdAt: timeOf(row),
    ...(row.role === "user" && row.kind === "shown"
      ? { preview: `Message ${row.id}` }
      : {}),
    ...(row.kind === "agent" ? { sentByAgent: true } : {}),
  };
}

export interface FocusedIndexChat {
  readonly window: TranscriptWindow;
  readonly messages: ReadonlyArray<ChatMessage>;
}

function denseEntry(row: ChatRow): RowSkeletonEntry {
  if (row.kind === "agent") {
    return {
      ...entry(row),
      focusedClass: "exchange",
      focusedExchangeAgentIds: [OTHER_AGENT_ID],
    };
  }
  return {
    ...entry(row),
    focusedClass: row.kind === "settled" ? "none" : "drawn",
  };
}

function chatOf(
  rows: ReadonlyArray<ChatRow>,
  skeleton: ReadonlyArray<RowSkeletonEntry>,
): FocusedIndexChat {
  return {
    window: windowOf({
      rowCount: rows.length,
      spans: rows.flatMap((row, ordinal) =>
        row.loaded ? [span(ordinal, [row.id])] : [],
      ),
      skeleton,
      skeletonComplete: true,
      invalidated: false,
    }),
    messages: rows.filter((row) => row.loaded).map(model),
  };
}

export const WHOLE_INDEX: FocusedIndexChat = chatOf(CHAT, CHAT.map(entry));

/**
 * The Focused index lists every user row and each drawn turn at its own
 * ordinals, and `t13`, which was listed and then settled as hidden, at the one
 * it had. Another agent's message is listed as drawn only beside a sibling bot.
 */
function denseIndex(settledRowLoaded: boolean): FocusedIndexChat {
  const listed = CHAT.filter((row) => row.kind !== "silent").map((row) =>
    row.kind === "settled" ? { ...row, loaded: settledRowLoaded } : row,
  );
  const chat = chatOf(listed, listed.map(denseEntry));
  return {
    ...chat,
    window: { ...chat.window, focused: { ruleVersion: 1 } },
  };
}

export const DENSE_INDEX: FocusedIndexChat = denseIndex(true);
export const DENSE_INDEX_UNLOADED_NONE: FocusedIndexChat = denseIndex(false);

/** The rows the Focused view lists, projected as the chat list projects them. */
export function focusedListRows(
  chat: FocusedIndexChat,
): ReadonlyArray<TranscriptListRow> {
  const { messages, window } = chat;
  const drawn = joinCourierLinesAcrossRows(
    withoutRowsLeftOut(
      projectCourierTranscript({
        messages,
        judgingApprovalIds: new Set<string>(),
        exchangePeers: NO_EXCHANGE_PEERS,
      }),
      window,
    ),
    courierRowsAdjacent(messages, window, NO_EXCHANGE_PEERS),
  );
  const drawnIds = new Set(drawn.map((message) => message.id));
  return transcriptRowsForView(
    transcriptListRows({
      window,
      rendered: drawn,
      projected: messages,
      splitLongTurns: true,
      oldHistory: null,
    }),
    {
      withheldRowIds: new Set(
        messages
          .filter((message) => !drawnIds.has(message.id))
          .map((message) => message.id),
      ),
      hidesUnloadedRow: (entry) =>
        (entry !== null &&
          window.focused !== null &&
          focusedIndexLeavesOut(entry, NO_EXCHANGE_PEERS)) ||
        courierHidesUnloadedRow(entry),
    },
  );
}
