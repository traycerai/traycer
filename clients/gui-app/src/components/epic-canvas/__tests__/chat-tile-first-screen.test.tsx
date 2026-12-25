/**
 * What the chat tile draws between a chat's snapshot and the rows of its first
 * screen: a Focused view keeps its loading state until they are loaded.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import {
  advanceLegendListTime,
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
import {
  evictChatTabStateForEpic,
  saveChatTabState,
} from "@/stores/chats/chat-tab-state-cache";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import {
  answerRange,
  emitPaged,
  mountedRow,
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

const ROWS = 30;
const NEWEST = ROWS - 1;
const SAVED = 5;
const rowId = (ordinal: number): string => `message-${String(ordinal)}`;

/** A bot's chat of thirty rows, as the index of one view lists it. */
function botChat(focused: boolean): PagedChat {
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

const streams: PagedStream[] = [];
let releaseRecordList: () => void = () => undefined;

/**
 * The tile on `chat`, a bot's from its first frame, once it has subscribed and
 * been sent a snapshot with only the newest row and the whole index.
 */
async function openOnNewestRow(chat: PagedChat): Promise<PagedStream> {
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
      requestResnapshot: () => undefined,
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

function loadingState(): Element | null {
  return document.querySelector(
    `[data-testid="chat-tile-pre-content-${CHAT_ARTIFACT.id}"]`,
  );
}

function listRows(): number {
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

function rowsOnScreen(): ReadonlyArray<string | null> {
  return onScreen("[data-row-key]").map((row) =>
    row.getAttribute("data-row-key"),
  );
}

function placeholdersOnScreen(): number {
  return onScreen('[data-testid="chat-transcript-placeholder-row"]').length;
}

/**
 * Answer the tile's asks one at a time for as long as it is loading, with no
 * timer advanced. Returns the ordinals answered.
 */
function answerWhileLoading(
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
  streams.length = 0;
});
afterEach(() => {
  releaseRecordList();
  clearNewTaskBots();
  cleanUpQueueEditTileTest();
});

describe("a bot's chat opening with only its newest row", () => {
  it("shows the loading state until the first screen is loaded, then the list with no placeholder", async () => {
    const chat = botChat(true);
    const stream = await openOnNewestRow(chat);

    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);

    const answered = answerWhileLoading(stream, chat);

    expect(placeholdersOnScreen()).toBe(0);
    await settleLegendList();

    expect(answered).toContain(NEWEST - 1);
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining([rowId(NEWEST - 1), rowId(NEWEST)]),
    );
    expect(placeholdersOnScreen()).toBe(0);
  });

  it("asks from a saved place and shows the loading state until those rows are loaded", async () => {
    const place = {
      tileInstanceId: `courier:${CHAT_ARTIFACT.instanceId}`,
      epicId: EPIC_ID,
      chatId: `courier:${CHAT_ARTIFACT.id}`,
      hostId: CHAT_ARTIFACT.hostId,
    };
    saveChatTabState({
      identity: place,
      mode: "free-scrolling",
      anchorMessageId: rowId(SAVED),
      anchorRowKey: rowId(SAVED),
      anchorIndex: SAVED,
      offset: 0,
    });
    const chat = botChat(true);
    const stream = await openOnNewestRow(chat);

    expect(loadingState()).not.toBeNull();
    expect(stream.rangeRequests[0]?.fromOrdinal).toBe(SAVED);

    const answered = answerWhileLoading(stream, chat);

    expect(answered).toContain(SAVED + 1);
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining([rowId(SAVED), rowId(SAVED + 1)]),
    );
    expect(placeholdersOnScreen()).toBe(0);
  });

  it("draws the list at once in Detailed", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);

    await openOnNewestRow(botChat(false));

    expect(loadingState()).toBeNull();
    expect(mountedRow(rowId(NEWEST))).not.toBeNull();
  });
});

describe("a switch to Detailed whose stream does not answer", () => {
  it("shows the loading state after two seconds, until the screen it opens on is loaded", async () => {
    const focused = botChat(true);
    const stream = await openOnNewestRow(focused);
    answerWhileLoading(stream, focused);
    await settleLegendList();

    act(() => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
    });
    expect(streams).toHaveLength(2);
    await advanceLegendListTime(1_999);
    expect(loadingState()).toBeNull();
    expect(listRows()).toBeGreaterThan(0);

    await advanceLegendListTime(1);
    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);

    const detailed = botChat(false);
    const beside = streams[1];
    act(() => {
      beside.callbacks.onConnectionStatus("open", null, null, null);
    });
    emitPaged(beside, detailed, NEWEST, []);
    expect(loadingState()).not.toBeNull();
    const answered = answerWhileLoading(beside, detailed);
    await settleLegendList();

    expect(answered).toContain(NEWEST - 1);
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining([rowId(NEWEST - 1), rowId(NEWEST)]),
    );
  });
});
