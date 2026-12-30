/**
 * A chat opened while the app does not know yet which view it shows: the task
 * has not listed it, or it is a bot's whose history is pending, and the person
 * has chosen neither view.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  advanceLegendListTime,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { evictChatTabStateForEpic } from "@/stores/chats/chat-tab-state-cache";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { listedComputer } from "@/components/epic-canvas/renderers/__tests__/listed-clone-wire-test-support";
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
import {
  laneHostId,
  publishChat,
  publishChatOfKind,
} from "./chat-tile-old-history-harness";
import { liveCloneFixture } from "./chat-tile-queue-edit-captures";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  holdChatRecordList,
  hostState,
  renderChatTile,
  renderChatTileOverPrewarm,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

const ROWS = 30;
const NEWEST = ROWS - 1;

/** The two indexes list other row ids here, to tell which one was drawn. */
function chatIn(index: "focused" | "full"): PagedChat {
  const focused = index === "focused";
  const messages = Array.from({ length: ROWS }, (_, at) =>
    personMessage(`${index}-${String(at)}`, 100 + at),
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

interface OpenedStream extends PagedStream {
  /** The index it asked for when it was opened. */
  readonly index: "focused" | "full";
}

const streams: OpenedStream[] = [];
let releaseRecordList: () => void = () => undefined;

/** The key of every row the list has held, however briefly. */
const drawnKeys = new Set<string>();
let observer: MutationObserver | null = null;

function noteRows(records: ReadonlyArray<MutationRecord>): void {
  const elements = records.flatMap((record) => [
    record.target,
    ...record.addedNodes,
  ]);
  for (const element of elements) {
    if (!(element instanceof Element)) continue;
    for (const row of [element, ...element.querySelectorAll("*")]) {
      const key = row.getAttribute("data-row-key");
      if (key !== null) drawnKeys.add(key);
    }
  }
}

function fullRowsDrawn(): ReadonlyArray<string> {
  if (observer !== null) noteRows(observer.takeRecords());
  return [...drawnKeys].filter((key) => key.startsWith("full-"));
}

/**
 * The tile on a chat of `chatKind` whose row states no history, or on one the
 * task has not listed yet.
 */
async function openTile(
  chatKind: "bot" | "agent" | "unlisted",
  hostListsFocused: boolean,
): Promise<OpenedStream> {
  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    const stream: OpenedStream = {
      callbacks,
      rangeRequests: [],
      index:
        (callbacks.readFocusedIndex?.() ?? null) === null ? "full" : "focused",
    };
    streams.push(stream);
    const client: ChatStreamClientHandle = {
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      focusedIndexProtocolSupported: () => hostListsFocused,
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
  releaseRecordList = holdChatRecordList();
  forgetChatCreatedHere(CHAT_ARTIFACT.id);
  if (chatKind === "unlisted") renderChatTileOverPrewarm();
  else renderChatTile();
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  if (chatKind !== "unlisted") publishChatOfKind(chatKind, undefined, 2);
  await waitFor(() => {
    expect(streams).not.toHaveLength(0);
  });
  return streams[0];
}

function connect(stream: PagedStream): void {
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
  });
}

/** The host's first answer, its snapshot stating `history` when it has one. */
function answerOpen(
  stream: PagedStream,
  chat: PagedChat,
  history: "pending" | "new" | "unfolded" | null,
): void {
  const { callbacks } = stream;
  emitPaged(
    {
      rangeRequests: stream.rangeRequests,
      callbacks: {
        ...callbacks,
        onWindowedSnapshot: (frame) => {
          callbacks.onWindowedSnapshot(
            history === null
              ? frame
              : {
                  ...frame,
                  snapshot: {
                    ...frame.snapshot,
                    history: {
                      value: { version: 1, state: history },
                      revision: 1,
                    },
                  },
                },
          );
        },
      },
    },
    chat,
    NEWEST,
    [],
  );
}

function loadingState(): Element | null {
  return document.querySelector(
    `[data-testid="chat-tile-pre-content-${CHAT_ARTIFACT.id}"]`,
  );
}

/** Answer the tile's asks for as long as it is loading, with no timer run. */
function answerWhileLoading(stream: PagedStream, chat: PagedChat): void {
  while (loadingState() !== null) {
    expect(document.querySelectorAll("[data-row-key]")).toHaveLength(0);
    const request = stream.rangeRequests.shift();
    if (request === undefined) {
      throw new Error("the tile is loading and has asked for nothing more");
    }
    answerRange(stream, chat, request);
  }
}

function openedIndexes(): ReadonlyArray<OpenedStream["index"]> {
  return streams.map((stream) => stream.index);
}

/** No chat has a chosen view: the store reads the cleared storage again. */
async function forgetViewChoices(): Promise<void> {
  window.dispatchEvent(
    new StorageEvent("storage", {
      key: persistKey(STORE_KEYS.courierDetailedView),
      newValue: null,
    }),
  );
  await advanceLegendListTime(0);
}

beforeEach(async () => {
  resetQueueEditTileTest();
  evictChatTabStateForEpic(EPIC_ID);
  hostState.turnRunning = false;
  await forgetViewChoices();
  setLegendListScrollContainerScrollHeightOverride(2_700);
  streams.length = 0;
  drawnKeys.clear();
  observer = new MutationObserver(noteRows);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-row-key"],
  });
});
afterEach(() => {
  observer?.disconnect();
  observer = null;
  releaseRecordList();
  cleanUpQueueEditTileTest();
});

describe("a bot's chat opened before the app knows which view it shows", () => {
  it("opens one stream and draws only Focused when the first answer brings the history", async () => {
    const chat = chatIn("focused");
    const session = await openTile("bot", true);
    connect(session);
    // A stream opened beside it may well answer first.
    const beside = streams.at(1);
    if (beside !== undefined) {
      connect(beside);
      const full = chatIn("full");
      answerOpen(beside, full, "new");
      expect(loadingState()).not.toBeNull();
      answerWhileLoading(beside, full);
      await settleLegendList();
    }

    answerOpen(session, chat, "new");
    answerWhileLoading(session, chat);
    await settleLegendList();

    expect(fullRowsDrawn()).toEqual([]);
    expect(openedIndexes()).toEqual(["focused"]);
    expect(mountedRow(`focused-${String(NEWEST)}`)).not.toBeNull();
    expect(mountedRow(`focused-${String(NEWEST - 1)}`)).not.toBeNull();
  });

  it("keeps loading until the history arrives on the same stream, then draws Focused", async () => {
    const chat = chatIn("focused");
    const session = await openTile("bot", true);
    connect(session);

    answerOpen(session, chat, null);
    // A stream opened beside it may answer before the history is known.
    const beside = streams.at(1);
    if (beside !== undefined) {
      connect(beside);
      answerOpen(beside, chatIn("full"), null);
    }
    // Long enough for a list to mount its rows.
    await settleLegendList();

    expect(fullRowsDrawn()).toEqual([]);
    expect(loadingState()).not.toBeNull();
    expect(openedIndexes()).toEqual(["focused"]);

    act(() => {
      session.callbacks.onChatHistoryChanged({
        kind: "chatHistoryChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        history: { value: { version: 1, state: "new" }, revision: 1 },
      });
    });
    answerWhileLoading(session, chat);
    await settleLegendList();

    expect(openedIndexes()).toEqual(["focused"]);
    expect(mountedRow(`focused-${String(NEWEST)}`)).not.toBeNull();
    expect(mountedRow(`focused-${String(NEWEST - 1)}`)).not.toBeNull();
  });

  it("opens Detailed only once the history has been missing for two seconds", async () => {
    const session = await openTile("bot", true);
    connect(session);
    answerOpen(session, chatIn("focused"), null);

    await advanceLegendListTime(1_999);

    expect(openedIndexes()).toEqual(["focused"]);
    expect(loadingState()).not.toBeNull();

    await advanceLegendListTime(1);

    expect(openedIndexes()).toEqual(["focused", "full"]);
  });

  it("opens only Focused for a bot's chat the task lists after the first answer", async () => {
    const chat = chatIn("focused");
    const session = await openTile("unlisted", true);
    connect(session);
    answerOpen(session, chat, "new");
    await settleLegendList();
    expect(openedIndexes()).toEqual(["focused"]);
    expect(fullRowsDrawn()).toEqual([]);

    publishChatOfKind("bot", undefined, 2);
    answerWhileLoading(session, chat);
    await settleLegendList();

    expect(fullRowsDrawn()).toEqual([]);
    expect(openedIndexes()).toEqual(["focused"]);
    expect(mountedRow(`focused-${String(NEWEST)}`)).not.toBeNull();
  });

  it("opens Detailed beside it for a worker's chat the task lists late", async () => {
    const session = await openTile("unlisted", true);
    connect(session);
    answerOpen(session, chatIn("focused"), "new");
    await settleLegendList();
    expect(openedIndexes()).toEqual(["focused"]);

    publishChatOfKind("agent", undefined, 2);
    expect(openedIndexes()).toEqual(["focused", "full"]);
    const beside = streams[1];
    connect(beside);
    const full = chatIn("full");
    answerOpen(beside, full, "new");
    expect(loadingState()).not.toBeNull();
    answerWhileLoading(beside, full);
    await settleLegendList();

    expect(mountedRow(`full-${String(NEWEST)}`)).not.toBeNull();
    expect(openedIndexes()).toEqual(["focused", "full"]);
  });

  it("waits for the older host's missing full rows on the same stream", async () => {
    const session = await openTile("bot", false);
    connect(session);

    const full = chatIn("full");
    answerOpen(session, full, "pending");

    expect(loadingState()).not.toBeNull();
    answerWhileLoading(session, full);
    await settleLegendList();
    expect(mountedRow(`full-${String(NEWEST)}`)).not.toBeNull();
    expect(streams).toHaveLength(1);
  });

  it("opens only the full index for the person who chose Detailed", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    const session = await openTile("bot", true);
    connect(session);

    const full = chatIn("full");
    answerOpen(session, full, null);

    expect(loadingState()).not.toBeNull();
    answerWhileLoading(session, full);
    await settleLegendList();
    expect(mountedRow(`full-${String(NEWEST)}`)).not.toBeNull();
    expect(openedIndexes()).toEqual(["full"]);
  });

  it("opens only the full index for a worker's chat", async () => {
    const session = await openTile("agent", true);
    connect(session);

    const full = chatIn("full");
    answerOpen(session, full, null);

    expect(loadingState()).not.toBeNull();
    answerWhileLoading(session, full);
    await settleLegendList();
    expect(mountedRow(`full-${String(NEWEST)}`)).not.toBeNull();
    expect(openedIndexes()).toEqual(["full"]);
  });
});

describe("a chat on another computer than the one serving the task, answered in the full index before the task lists it", () => {
  const full = chatIn("full");

  beforeEach(() => {
    liveCloneFixture.current = listedComputer(
      "task-computer",
      "owner-1",
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "cloud-chats",
        handlers: {
          "epic.listCloudChats": () => Promise.resolve({ chats: [] }),
        },
      }),
    );
  });
  afterEach(() => {
    liveCloneFixture.current?.spine.dispose();
    liveCloneFixture.current = null;
  });

  /** The chat with every row it asked for, and still no word of what it is. */
  async function openAnswered(): Promise<void> {
    const session = await openTile("unlisted", false);
    expect(laneHostId()).toBe("task-computer");
    // The harness holds the list back without counting as its reader.
    act(() => {
      __getOpenEpicRegistryForTests()
        .get(EPIC_ID)
        ?.store.setState({ chatRecordListReaders: 1 });
    });
    connect(session);
    answerOpen(session, full, "new");
    for (
      let request = session.rangeRequests.shift();
      request !== undefined;
      request = session.rangeRequests.shift()
    ) {
      answerRange(session, full, request);
    }
  }

  function eye(): HTMLElement | null {
    return screen.queryByTestId("courier-detailed-view-toggle");
  }

  it("draws no row until the list names the bot, then opens in Focused", async () => {
    await openAnswered();
    await advanceLegendListTime(1_999);

    expect(loadingState()).not.toBeNull();
    expect(fullRowsDrawn()).toEqual([]);

    publishChat(
      {
        originHostId: CHAT_ARTIFACT.hostId,
        oldHistory: { version: 1, state: "new" },
      },
      2,
    );
    await settleLegendList();

    expect(loadingState()).toBeNull();
    expect(mountedRow(`full-${String(NEWEST)}`)).not.toBeNull();
    expect(eye()?.getAttribute("aria-pressed")).toBe("false");
  });

  it("draws the full transcript once the list has been missing for two seconds", async () => {
    await openAnswered();
    await advanceLegendListTime(1_999);
    expect(loadingState()).not.toBeNull();

    await advanceLegendListTime(1);
    await settleLegendList();

    expect(loadingState()).toBeNull();
    expect(mountedRow(`full-${String(NEWEST)}`)).not.toBeNull();
    expect(eye()).toBeNull();
  });

  it("does not wait for the list where the person chose Detailed", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    await openAnswered();
    await settleLegendList();

    expect(loadingState()).toBeNull();
    expect(mountedRow(`full-${String(NEWEST)}`)).not.toBeNull();
  });
});
