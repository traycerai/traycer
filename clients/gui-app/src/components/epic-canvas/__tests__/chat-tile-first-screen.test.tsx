/**
 * What the chat tile draws between a chat's snapshot and the rows of its first
 * screen: a Focused view keeps its loading state until they are loaded.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { act, screen, waitFor } from "@testing-library/react";
import {
  advanceLegendListTime,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import * as mobileViewport from "@/hooks/ui/use-mobile-viewport";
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
  scrollTop,
  skeletonOf,
  type PagedChat,
  type PagedStream,
  wheelTo,
} from "./chat-tile-focused-jump-scene";
import { publishBot, publishChats } from "./chat-tile-old-history-harness";
import {
  agentMessage,
  SIBLING,
} from "@/components/courier/__tests__/support/focused-turn-fixtures";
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

// Keep the real messages and their list measurements. These cases never
// open the action menu that each visible bubble mounts.
vi.mock("@/components/courier/courier-bubble-actions", async (load) => ({
  ...(await load<
    typeof import("@/components/courier/courier-bubble-actions")
  >()),
  CourierBubbleLine: () => null,
}));

// The editor and its controls mount on reveal, but these tests only read
// the transcript above them.
vi.mock("../renderers/chat-tile-lower-surfaces", async (load) => ({
  ...(await load<typeof import("../renderers/chat-tile-lower-surfaces")>()),
  ChatTileLowerSurfaces: () => null,
}));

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
const requestResnapshot = vi.fn();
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
  requestResnapshot.mockClear();
  streams.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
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

  it("waits for visible bodies in Detailed and opens with no placeholders", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);

    const chat = botChat(false);
    const stream = await openOnNewestRow(chat);
    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);
    expect(answerWhileLoading(stream, chat)).toContain(NEWEST - 1);
    await settleLegendList();
    expect(placeholdersOnScreen()).toBe(0);
    expect(loadingState()).toBeNull();
    expect(mountedRow(rowId(NEWEST))).not.toBeNull();
  });
});

describe("a restored chat whose index resets", () => {
  const original = botChat(false);
  const messages = [
    ...original.messages.slice(0, NEWEST - 1),
    personMessage("changed-key", 100 + NEWEST - 1),
    personMessage("provider-key", 100 + NEWEST),
  ];
  const replacement: PagedChat = {
    ...original,
    epoch: original.epoch + 1,
    messages,
    skeleton: skeletonOf(messages),
  };

  function resetIndex(stream: PagedStream) {
    act(() => {
      stream.callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        epoch: replacement.epoch,
        rowCount: ROWS,
        indexRevision: ROWS,
        changes: [{ type: "reindexed" }],
      });
    });
  }

  function expectLoading() {
    expect(loadingState()).not.toBeNull();
    expect(listRows()).toBe(0);
  }

  function expectRevealed() {
    expect(loadingState()).toBeNull();
    expect(screen.queryByTestId("chat-tile-preparing")).toBeNull();
    expect(screen.queryByText("Loading conversation…")).toBeNull();
  }

  it("waits through a reset for the new first screen, then reveals it without placeholders", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    const stream = await openOnNewestRow(original);
    expectLoading();
    const oldRequest = stream.rangeRequests.shift();
    if (!oldRequest) throw new Error("no first screen request");

    resetIndex(stream);
    expect(requestResnapshot).toHaveBeenCalledTimes(1);
    expectLoading();
    emitPaged(stream, replacement, NEWEST, []);
    expectLoading();
    answerRange(stream, original, oldRequest);
    await advanceLegendListTime(2_100);
    expectLoading();
    expect(stream.rangeRequests[0]?.epoch).toBe(replacement.epoch);

    expect(answerWhileLoading(stream, replacement)).toContain(NEWEST - 1);
    expect(placeholdersOnScreen()).toBe(0);
    await settleLegendList();
    expectRevealed();
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining(["changed-key", "provider-key"]),
    );
    expect(placeholdersOnScreen()).toBe(0);
  });

  it("does not bring loading back on a reset just after the first reveal", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    const stream = await openOnNewestRow(original);
    expectLoading();
    answerWhileLoading(stream, original);
    await settleLegendList();
    expectRevealed();
    expect(rowsOnScreen()).toContain(rowId(NEWEST));

    resetIndex(stream);
    expect(requestResnapshot).toHaveBeenCalledTimes(1);
    expectRevealed();
    emitPaged(stream, replacement, NEWEST, []);
    expectRevealed();
    await answerAll(stream, replacement);
    expectRevealed();
    expect(rowsOnScreen()).toContain("provider-key");
  });
});

describe("a switch to Detailed whose stream does not answer", () => {
  it("keeps Focused rows past two seconds until the Detailed screen has loaded", async () => {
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

    const before = rowsOnScreen();
    await advanceLegendListTime(1);
    expect(loadingState()).toBeNull();
    expect(rowsOnScreen()).toEqual(before);

    const detailed = botChat(false);
    const beside = streams[1];
    sendIndex(beside, detailed);
    expect(loadingState()).toBeNull();
    expect(rowsOnScreen()).toEqual(before);
    expect(
      beside.rangeRequests.some(
        ({ fromOrdinal, toOrdinal }) =>
          fromOrdinal <= NEWEST - 1 && toOrdinal >= NEWEST - 1,
      ),
    ).toBe(true);
    await answerAll(beside, detailed);
    expect(loadingState()).toBeNull();
    expect(rowsOnScreen()).toEqual(
      expect.arrayContaining([rowId(NEWEST - 1), rowId(NEWEST)]),
    );
  });
});

/** Answers every ask of `stream`, and those that follow, until none comes. */
async function answerAll(stream: PagedStream, chat: PagedChat): Promise<void> {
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
function sendIndex(stream: PagedStream, chat: PagedChat): void {
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
  });
  emitPaged(stream, chat, NEWEST, []);
}

const ordinalsOf = (request: ChatLoadRangeRequest): readonly number[] => [
  request.fromOrdinal,
  request.toOrdinal,
];

describe("a switch by a reader who is scrolled up", () => {
  /** Row 8 begins 40 px above the top, and row 15 is cut by the bottom. */
  const SCROLLED_TO = 8 * 90 + 40;
  const READING = [8, 9, 10, 11, 12, 13, 14, 15].map(rowId);

  it.each([
    { screenOf: "a computer", to: "Detailed", asked: [8, 17] },
    { screenOf: "a computer", to: "Focused", asked: [7, 25] },
    { screenOf: "a phone", to: "Detailed", asked: [8, 17] },
    { screenOf: "a phone", to: "Focused", asked: [7, 25] },
  ])(
    "asks for the rows being read, draws them first and stays there: $screenOf, to $to",
    async ({ screenOf, to, asked }) => {
      vi.spyOn(mobileViewport, "useIsMobileViewport").mockReturnValue(
        screenOf === "a phone",
      );
      const toFocused = to === "Focused";
      setCourierDetailedView(CHAT_ARTIFACT.id, toFocused);
      const from = botChat(!toFocused);
      const stream = await openOnNewestRow(from);
      await answerAll(stream, from);
      await wheelTo(SCROLLED_TO);
      await answerAll(stream, from);
      expect(rowsOnScreen().toSorted()).toEqual(READING.toSorted());
      const before = streams.length;

      act(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, !toFocused);
      });
      const picked = streams[before];
      const chat = botChat(toFocused);
      sendIndex(picked, chat);

      expect(picked.rangeRequests.map(ordinalsOf)).toEqual([asked]);
      answerRange(picked, chat, picked.rangeRequests[0]);
      expect(rowsOnScreen()).toEqual(READING);
      expect(placeholdersOnScreen()).toBe(0);
      expect(scrollTop()).toBe(SCROLLED_TO);

      picked.rangeRequests.length = 0;
      await answerAll(picked, chat);
      expect(rowsOnScreen().toSorted()).toEqual(READING.toSorted());
      expect(scrollTop()).toBe(SCROLLED_TO);
    },
  );
});

describe("a view loaded behind the one on screen", () => {
  it("holds the newest rows for a reader at the end, though it was left further up itself", async () => {
    saveChatTabState({
      identity: {
        tileInstanceId: CHAT_ARTIFACT.instanceId,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        hostId: CHAT_ARTIFACT.hostId,
      },
      mode: "free-scrolling",
      anchorMessageId: rowId(SAVED),
      anchorRowKey: rowId(SAVED),
      anchorIndex: SAVED,
      offset: 0,
    });
    const focused = botChat(true);
    const stream = await openOnNewestRow(focused);
    await answerAll(stream, focused);
    // The chat has been quiet for long enough, and its older rows are read.
    for (let waited = 0; streams.length < 2 && waited < 10; waited += 1) {
      await advanceLegendListTime(1_000);
      await answerAll(stream, focused);
    }
    const behind = streams[1];
    const detailed = botChat(false);
    sendIndex(behind, detailed);
    expect(behind.rangeRequests.map(ordinalsOf)).toEqual([
      [NEWEST - 9, NEWEST - 1],
    ]);
    await answerAll(behind, detailed);

    act(() => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
    });

    expect(loadingState()).toBeNull();
    await settleLegendList();
    expect(rowsOnScreen()).toContain(rowId(NEWEST));
    expect(placeholdersOnScreen()).toBe(0);
    expect(behind.rangeRequests).toEqual([]);
  });
});

describe("a reader who left off at another bot's message", () => {
  const FROM_SIBLING = 5;

  it.each([
    { what: "with no other row noted", noted: [] },
    { what: "with the rows below noted", noted: [6, 7, 8] },
  ])("opens there with that row loaded: $what", async ({ noted }) => {
    saveChatTabState({
      identity: {
        tileInstanceId: `courier:${CHAT_ARTIFACT.instanceId}`,
        epicId: EPIC_ID,
        chatId: `courier:${CHAT_ARTIFACT.id}`,
        hostId: CHAT_ARTIFACT.hostId,
      },
      mode: "free-scrolling",
      anchorMessageId: rowId(FROM_SIBLING),
      anchorRowKey: rowId(FROM_SIBLING),
      anchorIndex: FROM_SIBLING,
      offset: 0,
      ...(noted.length === 0
        ? {}
        : {
            readerAnchorFallbacks: noted.map((ordinal, at) => ({
              key: rowId(ordinal),
              offset: (at + 1) * 90,
            })),
          }),
    });
    const plain = botChat(true);
    const messages = plain.messages.map((message, at) =>
      at === FROM_SIBLING
        ? agentMessage(rowId(at), SIBLING, "From the sibling", 100 + at)
        : message,
    );
    const chat: PagedChat = {
      ...plain,
      messages,
      skeleton: skeletonOf(messages).map((entry) => ({
        ...entry,
        focusedClass: "drawn" as const,
      })),
    };
    const stream = await openOnNewestRow(chat);
    // The sibling is a bot of the task too, so the view draws its message.
    publishChats(
      [
        { oldHistory: { version: 1, state: "new" } },
        { chatId: SIBLING, title: "Sibling" },
      ],
      3,
    );

    const answered = answerWhileLoading(stream, chat);
    expect(answered).toContain(FROM_SIBLING);
    expect(rowsOnScreen()).toContain(rowId(FROM_SIBLING));
    await answerAll(stream, chat);
    expect(rowsOnScreen()).toContain(rowId(FROM_SIBLING));
    expect(mountedRow(rowId(FROM_SIBLING))?.getBoundingClientRect().top).toBe(
      0,
    );
  });
});
