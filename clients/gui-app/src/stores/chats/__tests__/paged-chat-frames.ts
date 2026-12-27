/**
 * The frames of a host that sends a chat's rows a page at a time. Pure, so that
 * a test's fake stream and a browser page's both send them.
 */
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { Message } from "@traycer/protocol/persistence/epic/messages";

type WholeSnapshot = Parameters<ChatStreamCallbacks["onSnapshot"]>[0];
type PagedSnapshot = Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0];
type IndexChunk = Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0];
type Range = Parameters<ChatStreamCallbacks["onRange"]>[0];
type Address = Pick<PagedSnapshot, "epicId" | "chatId">;

/** What one subscription's index lists. */
export interface PagedChat {
  readonly messages: ReadonlyArray<Message>;
  readonly skeleton: ReadonlyArray<RowSkeletonEntry>;
  readonly epoch: number;
  /** Whether it is the Focused index. */
  readonly focused: boolean;
  /** Taken from the full chat even when this index hides the last turn. */
  readonly latestForkableAssistantMessageId?: string | null;
}

export function rowSkeletonOf(
  chatId: string,
  messages: ReadonlyArray<Message>,
): ReadonlyArray<RowSkeletonEntry> {
  return buildRowSkeleton(
    { messages: [...messages], events: [], activeTurnId: null, chatId },
    transcriptPreviewProjection,
    null,
  );
}

/** The records the rows are drawn from. */
function recordsOf(
  chat: PagedChat,
  rows: ReadonlyArray<RowSkeletonEntry>,
): Message[] {
  return chat.messages.filter((message) =>
    rows.some((row) =>
      message.role === "assistant"
        ? row.rowId === `assistant:${message.turnId}` ||
          row.rowId.startsWith(`assistant:${message.turnId}:`)
        : row.rowId === message.messageId,
    ),
  );
}

/** `whole` with the rows of `chat` in its place; those below `tailFrom` are not held. */
export function pagedSnapshotOf(
  whole: WholeSnapshot,
  chat: PagedChat,
  tailFrom: number,
): PagedSnapshot {
  const { messages: _held, events: _events, ...record } = whole.snapshot.chat;
  return {
    ...whole,
    snapshot: {
      ...whole.snapshot,
      chat: record,
      accumulatedFileChangeCount: 0,
      transcriptEpoch: chat.epoch,
      rowCount: chat.skeleton.length,
      indexRevision: chat.skeleton.length,
      ...(chat.focused
        ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
        : {}),
      tail: {
        fromOrdinal: tailFrom,
        messages: recordsOf(chat, chat.skeleton.slice(tailFrom)),
        events: [],
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId:
          chat.latestForkableAssistantMessageId ?? null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  };
}

/** The whole index of `chat`. */
export function indexOf(address: Address, chat: PagedChat): IndexChunk {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: address.epicId,
    chatId: address.chatId,
    chunk: {
      epoch: chat.epoch,
      fromOrdinal: 0,
      entries: [...chat.skeleton],
      isFinal: true,
    },
  };
}

/** The rows `request` asks for. */
export function rangeOf(
  address: Address,
  chat: PagedChat,
  request: ChatLoadRangeRequest,
): Range {
  const { requestId, fromOrdinal, toOrdinal } = request;
  const rows = chat.skeleton.slice(fromOrdinal, toOrdinal + 1);
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: address.epicId,
    chatId: address.chatId,
    range: {
      requestId,
      epoch: chat.epoch,
      fromOrdinal,
      rowIds: rows.map((row) => row.rowId),
      messages: recordsOf(chat, rows),
      events: [],
      rowContext: {},
      reachedStart: fromOrdinal === 0,
      reachedEnd: toOrdinal >= chat.skeleton.length - 1,
    },
  };
}
