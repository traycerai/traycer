import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { act, screen, waitFor } from "@testing-library/react";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import {
  clearNewTaskBots,
  noteNewTaskBot,
} from "@/lib/bots-in-tasks/new-task-bot";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { evictChatTabStateForEpic } from "@/stores/chats/chat-tab-state-cache";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  answerRange,
  emitPaged,
  personMessage,
  skeletonOf,
  type PagedChat,
  type PagedStream,
} from "./chat-tile-focused-jump-scene";
import { publishBot } from "./chat-tile-old-history-harness";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  holdChatRecordList,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

// The phone's message box, with the theme it reads.
vi.mock("@/components/home/mobile/composer-options-sheet", () => ({
  ComposerOptionsSheet: () => null,
}));

export const ROWS = 30;
export const NEWEST = ROWS - 1;
export const SAVED = 5;
export const rowId = (ordinal: number): string => `message-${String(ordinal)}`;

/** A bot's chat of thirty rows, as the index of one view lists it. */
export function botChat(focused: boolean): PagedChat {
  const messages = Array.from({ length: ROWS }, (_, at) =>
    personMessage(rowId(at), 100 + at),
  );
  const skeleton = skeletonOf(messages);
  return {
    messages,
    skeleton: focused
      ? skeleton.map((entry) => ({ ...entry, focusedClass: "drawn" as const }))
      : skeleton,
    epoch: focused ? 7 : 1,
    focused,
  };
}

export const streams: PagedStream[] = [];
export const requestResnapshot = vi.fn();
let releaseRecordList: () => void = () => undefined;

/**
 * The tile on `chat`, a bot's from its first frame, once it has subscribed and
 * been sent a snapshot with only the newest row and the whole index.
 */
export async function openOnNewestRow(chat: PagedChat): Promise<PagedStream> {
  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    const stream: PagedStream = { callbacks, rangeRequests: [] };
    streams.push(stream);
    const client: ChatStreamClientHandle = {
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      focusedIndexProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: (request) => {
        stream.rangeRequests.push(request);
      },
      requestResnapshot,
      heldRecordsLine: () => null,
      close: () => undefined,
    };
    return client;
  });
  // Its bot before the session picks a view, as a new task's first chat is.
  releaseRecordList = holdChatRecordList();
  forgetChatCreatedHere(CHAT_ARTIFACT.id);
  noteNewTaskBot(CHAT_ARTIFACT.hostId, EPIC_ID, CHAT_ARTIFACT.id);
  renderChatTile();
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  publishBot({ version: 1, state: "new" }, 2);
  await waitFor(() => {
    expect(streams).toHaveLength(1);
  });
  const stream = streams[0];
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
  });
  emitPaged(stream, chat, NEWEST, []);
  return stream;
}

export function loadingState(): Element | null {
  return document.querySelector(
    `[data-testid="chat-tile-pre-content-${CHAT_ARTIFACT.id}"]`,
  );
}

export function listRows(): number {
  return document.querySelectorAll("[data-row-key]").length;
}

/** The elements matching `selector` that are inside the list's viewport. */
function onScreen(selector: string): ReadonlyArray<Element> {
  const view = screen
    .getByTestId("chat-messages-scroll")
    .getBoundingClientRect();
  return [...document.querySelectorAll(selector)].filter((element) => {
    const box = element.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom;
  });
}

export function rowsOnScreen(): ReadonlyArray<string | null> {
  return onScreen("[data-row-key]").map((row) =>
    row.getAttribute("data-row-key"),
  );
}

export function placeholdersOnScreen(): number {
  return onScreen('[data-testid="chat-transcript-placeholder-row"]').length;
}

/**
 * Answer the tile's asks one at a time for as long as it is loading, with no
 * timer advanced. Returns the ordinals answered.
 */
export function answerWhileLoading(
  stream: PagedStream,
  chat: PagedChat,
): ReadonlyArray<number> {
  const answered: number[] = [];
  while (loadingState() !== null) {
    expect(listRows()).toBe(0);
    const request = stream.rangeRequests.shift();
    if (request === undefined) {
      throw new Error("the tile is loading and has asked for nothing more");
    }
    for (let at = request.fromOrdinal; at <= request.toOrdinal; at += 1) {
      answered.push(at);
    }
    answerRange(stream, chat, request);
  }
  return answered;
}

beforeEach(() => {
  resetQueueEditTileTest();
  evictChatTabStateForEpic(EPIC_ID);
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  // The height of the thirty rows, so the list opens where a real one would.
  setLegendListScrollContainerScrollHeightOverride(2_700);
  requestResnapshot.mockClear();
  streams.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
  releaseRecordList();
  clearNewTaskBots();
  cleanUpQueueEditTileTest();
});

/** Answers every ask of `stream`, and those that follow, until none comes. */
export async function answerAll(
  stream: PagedStream,
  chat: PagedChat,
): Promise<void> {
  await settleLegendList();
  for (
    let request = stream.rangeRequests.shift();
    request !== undefined;
    request = stream.rangeRequests.shift()
  ) {
    answerRange(stream, chat, request);
    await settleLegendList();
  }
}

/** The stream of the view just picked, or loading behind this one, sends its index. */
export function sendIndex(stream: PagedStream, chat: PagedChat): void {
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
  });
  emitPaged(stream, chat, NEWEST, []);
}

export const ordinalsOf = (
  request: ChatLoadRangeRequest,
): readonly number[] => [request.fromOrdinal, request.toOrdinal];
