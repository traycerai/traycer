/**
 * The chat the Focused view's jump cases run on, and how they read the view:
 * one scene for a window of every row and a window of the Focused index.
 */
import { expect } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import {
  type Message,
  type UserMessage,
  userMessageSchema,
} from "@traycer/protocol/persistence/epic/messages";
import { CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import {
  advanceLegendListFrames,
  ITEM_HEIGHT_PX,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  type ChatTranscriptJumpTarget,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import {
  CHAT_ARTIFACT,
  emitChatSnapshot,
  EPIC_ID,
} from "./chat-tile-queue-edit-harness";
import {
  assistantRecord,
  opening,
} from "./chat-tile-courier-reactions-fixtures";

export function sendBlock(
  blockId: string,
  at: number,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    status: "completed",
    timestamp: at,
    toolName: "mcp__traycer_a2a__traycer_send_message",
    agentMessageSend: {
      receiverAgentId: COURIER_PERSON_RECIPIENT,
      message: `Sent as ${blockId}.`,
      responseId: null,
      expectReply: false,
    },
    agentMessageReceipt: null,
    error: null,
  };
}

/** A tool call the Focused view does not draw. */
export function readBlock(
  blockId: string,
  at: number,
): Record<string, unknown> {
  return {
    type: "tool_call",
    blockId,
    toolName: "Read",
    status: "completed",
    timestamp: at,
    error: null,
  };
}

/** A line of the bot's own work, where a long turn starts a new list row. */
export function textBlock(
  blockId: string,
  at: number,
): Record<string, unknown> {
  return {
    type: "text",
    blockId,
    status: "completed",
    timestamp: at,
    text: `Working on ${blockId}.`,
  };
}

export function sends(from: number, count: number): Message[] {
  return Array.from({ length: count }, (_unused, offset) => {
    const index = from + offset;
    return assistantRecord(`message-send-${String(index)}`, 100 + index, [
      sendBlock(`send-${String(index)}`, 100 + index),
    ]);
  });
}

export function personMessage(messageId: string, at: number): UserMessage {
  return userMessageSchema.parse({
    ...opening(),
    messageId,
    timestamp: at,
  });
}

export function jumpTo(target: ChatTranscriptJumpTarget): void {
  act(() => {
    useChatTranscriptJumpStore
      .getState()
      .requestJump(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id, target);
  });
}

export function mountedRow(rowId: string): HTMLElement | null {
  return screen
    .getByTestId("chat-messages-scroll")
    .querySelector<HTMLElement>(`[data-message-id="${rowId}"][data-row-key]`);
}

export function rowOf(rowId: string): HTMLElement {
  const row = mountedRow(rowId);
  if (row === null) throw new Error(`expected a mounted row ${rowId}`);
  return row;
}

export function scrollTop(): number {
  return screen.getByTestId("chat-messages-scroll").scrollTop;
}

export type ViewPlace = "the end" | "in place" | "elsewhere";

/**
 * Where a view that stood at `before` is once `rows` more are listed below: one
 * at the end is sent down by just their height, and any other stays in place.
 */
export function placeAfterRows(before: number, rows: number): ViewPlace {
  const moved = scrollTop() - before;
  if (moved === rows * ITEM_HEIGHT_PX) return "the end";
  return moved === 0 ? "in place" : "elsewhere";
}

/** The rows and cards a landing has marked. */
export function highlighted(): number {
  return document.querySelectorAll('[data-navigation-highlighted="true"]')
    .length;
}

export function expectLandedOn(rowId: string): void {
  expect(rowOf(rowId).getBoundingClientRect().top).toBe(
    CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
  );
}

export async function showDetailed(): Promise<void> {
  act(() => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
  });
  await settleLegendList();
}

/** A wheel up the list, to `top`. */
export async function wheelTo(top: number): Promise<void> {
  const scroller = screen.getByTestId("chat-messages-scroll");
  await act(async () => {
    fireEvent.wheel(scroller, { deltaY: -120 });
    scroller.scrollTop = top;
    fireEvent.scroll(scroller);
    await advanceLegendListFrames(1);
    fireEvent(scroller, new Event("scrollend"));
  });
  await settleLegendList();
}

export const HIDDEN_READ = "hidden-read";

export function personTurns(): Message[] {
  return [
    opening(),
    ...sends(0, 3),
    personMessage("message-person", 150),
    ...sends(60, 14),
  ];
}

/** Long enough that the person's message, at ordinal 100, is not loaded. */
export function longChat(): Message[] {
  return [
    opening(),
    ...sends(0, 99),
    personMessage("message-person", 250),
    ...sends(200, 100),
  ];
}

export function silentTurn(): Message {
  return assistantRecord("message-silent", 130, [
    readBlock("silent-read", 130),
  ]);
}

/** What the person added to a running turn, which a new row starts after. */
function steerBlock(at: number): Record<string, unknown> {
  return {
    type: "steer",
    blockId: "steer-1",
    status: "completed",
    timestamp: at,
    queueItemId: "queue-1",
    messageId: "message-steer",
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Also check the dates." }],
        },
      ],
    },
    mode: "safe_point",
    sender: { type: "user", userId: "owner-1" },
  };
}

/** A send, a steer and then nothing Focused draws. */
export function steeredTurn(): Message {
  return assistantRecord("message-steered", 130, [
    sendBlock("send-before-steer", 130),
    steerBlock(131),
    readBlock("after-steer-read", 132),
  ]);
}

export function mixedTurn(): Message {
  return assistantRecord("message-mixed", 130, [
    readBlock(HIDDEN_READ, 130),
    sendBlock("send-mixed", 131),
  ]);
}

export function around(turn: Message): Message[] {
  return [opening(), ...sends(0, 4), turn, ...sends(60, 10)];
}

const HELPER_BLOCK = "helper-block";
/** The row of the turn that started the helper. */
export const HELPER_ROW = "assistant:turn-message-helper";
/** That row where a steer split the turn before the helper started. */
export const STEERED_HELPER_ROW = `${HELPER_ROW}:part:1`;
/** The last turn that holds a copy of the helper's block, and its row. */
export const LAST_COPY_MESSAGE = "message-copy-2";
export const LAST_COPY_ROW = "assistant:turn-message-copy-2";

/** The helper's block; only the turn that started it holds its task. */
export function helperBlock(
  task: string | null,
  at: number,
): Record<string, unknown> {
  return {
    type: "subagent",
    blockId: HELPER_BLOCK,
    status: "streaming",
    timestamp: at,
    name: task === null ? null : "general",
    agentType: null,
    task,
    progressUpdates: task === null ? ["Reading the notes"] : [],
    result: null,
    startedAt: at,
  };
}

/** A turn after the helper's start: a send to the person, and a copy. */
function copyTurn(messageId: string, at: number): Message {
  return assistantRecord(messageId, at, [
    sendBlock(`send-${messageId}`, at),
    helperBlock(null, at + 1),
  ]);
}

/**
 * A chat whose helper outlived the turn that started it, so two later turns
 * hold its block again. Focused hides the starting turn when the helper is all
 * it holds, and draws it without the card when it also sent a message. A
 * steered one started the helper after a steer.
 */
export function helperChat(start: "hidden" | "drawn" | "steered"): Message[] {
  return [
    opening(),
    ...sends(0, 4),
    personMessage("message-before-helper", 129),
    assistantRecord("message-helper", 130, [
      ...(start === "steered"
        ? [sendBlock("send-before-steer", 130), steerBlock(130)]
        : []),
      helperBlock("Check the notes", 130),
      ...(start === "drawn" ? [sendBlock("send-helper", 131)] : []),
    ]),
    personMessage("message-before-copy-1", 134),
    copyTurn("message-copy-1", 135),
    personMessage("message-before-copy-2", 139),
    copyTurn(LAST_COPY_MESSAGE, 140),
    ...sends(60, 10),
  ];
}

export const HELPER_ITEM: BackgroundItem = {
  taskId: "task-helper",
  kind: "subagent",
  title: "Slow helper",
  blockId: HELPER_BLOCK,
  parentTaskId: null,
  scheduledFor: null,
};

/** A press on the helper in the Background panel, the one item it lists. */
export async function pressHelper(): Promise<void> {
  fireEvent.click(
    screen.getByRole("button", { name: /Background.*1 running/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: /Slow helper/ }));
  await settleLegendList();
}

export function openedReads(): string[] {
  return [...useToolOpenStore.getState().openIds].filter((id) =>
    id.endsWith(HIDDEN_READ),
  );
}

/** One subscription of a host that pages the transcript. */
export interface PagedStream {
  readonly callbacks: ChatStreamCallbacks;
  /** The ranges asked of it and not yet served. */
  readonly rangeRequests: ChatLoadRangeRequest[];
}

/** What that subscription's index lists. */
export interface PagedChat {
  readonly messages: ReadonlyArray<Message>;
  readonly skeleton: ReadonlyArray<RowSkeletonEntry>;
  readonly epoch: number;
  /** Whether it is the Focused index. */
  readonly focused: boolean;
}

export function skeletonOf(
  messages: ReadonlyArray<Message>,
): ReadonlyArray<RowSkeletonEntry> {
  return buildRowSkeleton(
    {
      messages: [...messages],
      events: [],
      activeTurnId: null,
      chatId: CHAT_ARTIFACT.id,
    },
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

/** A snapshot and its whole index; rows below `tailFrom` are not held. */
export function emitPaged(
  stream: PagedStream,
  chat: PagedChat,
  tailFrom: number,
  backgroundItems: ReadonlyArray<BackgroundItem>,
): void {
  const { callbacks } = stream;
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          const {
            messages: _held,
            events: _events,
            ...record
          } = frame.snapshot.chat;
          const paged: Parameters<
            ChatStreamCallbacks["onWindowedSnapshot"]
          >[0] = {
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: record,
              backgroundItems: [...backgroundItems],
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
                latestForkableAssistantMessageId: null,
                restorableSetupInterruption: null,
                interviewAnswerability: [],
                latestAssistantAuthFailureTurnKey: null,
                setupCardWindows: [],
              },
            },
          };
          callbacks.onWindowedSnapshot(paged);
        },
      },
      "owner",
      [],
    );
    callbacks.onSkeletonChunk({
      kind: "skeletonChunk",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      chunk: {
        epoch: chat.epoch,
        fromOrdinal: 0,
        entries: [...chat.skeleton],
        isFinal: true,
      },
    });
  });
}

/** The host answers one range asked of it. */
export function answerRange(
  stream: PagedStream,
  chat: PagedChat,
  request: ChatLoadRangeRequest,
): void {
  const rows = chat.skeleton.slice(request.fromOrdinal, request.toOrdinal + 1);
  act(() => {
    stream.callbacks.onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      range: {
        requestId: request.requestId,
        epoch: chat.epoch,
        fromOrdinal: request.fromOrdinal,
        rowIds: rows.map((row) => row.rowId),
        messages: recordsOf(chat, rows),
        events: [],
        rowContext: {},
        reachedStart: request.fromOrdinal === 0,
        reachedEnd: request.toOrdinal >= chat.skeleton.length - 1,
      },
    });
  });
}

/** The host answers every range asked of it, and any asked because of those. */
export async function serveRanges(
  stream: PagedStream,
  chat: PagedChat,
): Promise<void> {
  for (;;) {
    const request = stream.rangeRequests.shift();
    if (request === undefined) return;
    answerRange(stream, chat, request);
    await settleLegendList();
  }
}
