import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { buildTranscriptRecordLookup } from "@traycer/protocol/persistence/chat-transcript/read-range";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { TranscriptIndex } from "@/stores/chats/transcript-window";
import {
  answer,
  inIndex,
  type FakeStream,
  type SnapshotFrame,
} from "./chat-transcript-views-harness";
import {
  CHAT_ID,
  hostAnswer,
  hostSkeleton,
  snapshot,
  userMessage,
  type HostTranscript,
} from "./held-records-host-fixture";

/** A host chat of user rows, some of them exchanges with a worker. */

export const WORKER = "agent-worker";

/** `rowCount` rows, `u-<ordinal>`; `isWorkerRow` names the worker's. */
export function chatOf(
  rowCount: number,
  isWorkerRow: (ordinal: number) => boolean,
): HostTranscript {
  const messages = Array.from({ length: rowCount }, (_, at) =>
    messageSchema.parse(userMessage(`u-${at}`, at)),
  );
  return hostChat(messages, isWorkerRow);
}

/**
 * `rowCount` rows of the person's, each with a text `textLength` long, so what
 * a window holds of a row weighs what the index lists for it.
 */
export function chatWithLongTexts(
  rowCount: number,
  textLength: (ordinal: number) => number,
): HostTranscript {
  const messages = Array.from({ length: rowCount }, (_, at) => {
    const message = userMessage(`u-${at}`, at);
    if (message.role !== "user") throw new Error("Expected a user message");
    return messageSchema.parse({
      ...message,
      message: {
        ...message.message,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "x".repeat(textLength(at)) }],
            },
          ],
        },
      },
    });
  });
  return hostChat(messages, () => false);
}

export function hostChat(
  messages: ReadonlyArray<Message>,
  isWorkerRow: (ordinal: number) => boolean,
): HostTranscript {
  const input = {
    messages,
    events: [],
    activeTurnId: null,
    chatId: CHAT_ID,
  };
  const entries = buildRowSkeleton(input, () => "", null).map(
    (entry, at): RowSkeletonEntry =>
      isWorkerRow(at)
        ? {
            ...entry,
            focusedClass: "exchange",
            focusedExchangeAgentIds: [WORKER],
          }
        : { ...entry, focusedClass: "drawn" },
  );
  return {
    rows: projectTranscriptRows(input),
    entries,
    lookup: buildTranscriptRecordLookup(messages, []),
  };
}

/** The host's snapshot of `chat` with the rows from `tailFromOrdinal` on. */
export function snapshotOf(
  chat: HostTranscript,
  tailFromOrdinal: number,
): SnapshotFrame {
  const rowCount = chat.rows.length;
  const tailMessages = Array.from(
    { length: rowCount - tailFromOrdinal },
    (_, at) => {
      const id = `u-${tailFromOrdinal + at}`;
      const message = chat.lookup.messagesById.get(id);
      if (message === undefined) throw new Error(`Expected ${id}`);
      return message;
    },
  );
  return snapshot({ rowCount, tailFromOrdinal, tailMessages });
}

/** Deliver `chat` to `stream`: its snapshot, then its whole index. */
export function deliver(
  stream: FakeStream,
  index: TranscriptIndex,
  chat: HostTranscript,
  tailFromOrdinal: number,
): void {
  answer(stream, inIndex(index, snapshotOf(chat, tailFromOrdinal)));
  stream.callbacks.onSkeletonChunk(
    hostSkeleton(chat, 1, { fromOrdinal: 0, toOrdinal: chat.rows.length }),
  );
}

/** `chat` with each row's listed size set by `byteLength`. */
export function weighing(
  chat: HostTranscript,
  byteLength: (ordinal: number) => number,
): HostTranscript {
  return {
    ...chat,
    entries: chat.entries.map((entry, at) => ({
      ...entry,
      byteLength: byteLength(at),
    })),
  };
}

/** The ask at `at` of the ones made so far, the newest at -1. */
export function askAt(stream: FakeStream, at: number): ChatLoadRangeRequest {
  const request = stream.ranges.at(at);
  if (request === undefined) throw new Error("Expected a range request");
  return request;
}

export function answerAsk(
  stream: FakeStream,
  chat: HostTranscript,
  request: ChatLoadRangeRequest,
): void {
  stream.callbacks.onRange(hostAnswer(chat, request, request.epoch));
}

/** Answer the newest ask; an ask names its last ordinal as `toOrdinal`. */
export function answerLastAsk(stream: FakeStream, chat: HostTranscript): void {
  answerAsk(stream, chat, askAt(stream, -1));
}
