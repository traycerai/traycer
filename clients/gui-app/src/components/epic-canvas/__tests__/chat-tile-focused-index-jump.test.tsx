/**
 * The Focused view's jump cases on a window of the Focused index: it lists
 * only what Focused draws, at its own ordinals, and the host says where a
 * target is.
 */
import "./chat-tile-queue-edit-stubs";
import { tabHost } from "./chat-tile-focused-index-jump-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatLocateRowRequest,
  ChatLocateRowResponse,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS } from "@/components/chat/chat-navigation-highlight";
import { CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __getChatSessionRegistryForTests,
  __setChatStreamClientFactoryForTests,
} from "@/lib/registries/chat-session-registry";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { evictChatTabStateForEpic } from "@/stores/chats/chat-tab-state-cache";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { QueryClient } from "@tanstack/react-query";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { publishBot } from "./chat-tile-old-history-harness";
import {
  around,
  emitPaged,
  expectLandedOn,
  highlighted,
  HIDDEN_READ,
  jumpTo,
  longChat,
  mixedTurn,
  mountedRow,
  openedReads,
  personMessage,
  personTurns,
  rowOf,
  scrollTop,
  sends,
  serveRanges,
  showDetailed,
  silentTurn,
  skeletonOf,
  steeredTurn,
  wheelTo,
  type PagedChat,
  type PagedStream,
} from "./chat-tile-focused-jump-scene";

const FOCUSED_EPOCH = 7;
const locateRequests: ChatLocateRowRequest[] = [];
let locate: (
  request: ChatLocateRowRequest,
) => ChatLocateRowResponse | Promise<ChatLocateRowResponse>;
/** The session's subscription first, then the Detailed view's once opened. */
const streams: PagedStream[] = [];
const closedStreams = new Set<PagedStream>();

function scriptedClient(): HostClient<HostRpcRegistry> {
  let requests = 0;
  const entry = { ...mockLocalHostEntry, hostId: CHAT_ARTIFACT.hostId };
  const client = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: () => entry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requests += 1;
        return `req-${String(requests)}`;
      },
      handlers: {
        "chat.locateRow": (params) => {
          locateRequests.push(params);
          return locate(params);
        },
      },
    }),
  });
  client.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return client.createRequester(entry);
}

/** The records as the Focused index serves them: hidden rows and blocks gone. */
function reduced(messages: ReadonlyArray<Message>): Message[] {
  return messages.flatMap((message): Message[] => {
    if (message.role !== "assistant") return [message];
    const blocks = message.blocks.filter(
      (block) => block.type !== "tool_call" || block.toolName !== "Read",
    );
    return blocks.length === 0 ? [] : [{ ...message, blocks }];
  });
}

function focusedChat(messages: ReadonlyArray<Message>): PagedChat {
  const listed = reduced(messages);
  return {
    messages: listed,
    skeleton: skeletonOf(listed).map((entry) => ({
      ...entry,
      focusedClass: "drawn" as const,
    })),
    epoch: FOCUSED_EPOCH,
    focused: true,
  };
}

function detailedChat(messages: ReadonlyArray<Message>): PagedChat {
  return {
    messages,
    skeleton: skeletonOf(messages),
    epoch: 1,
    focused: false,
  };
}

function ordinalIn(chat: PagedChat, rowId: string): number {
  const ordinal = chat.skeleton.findIndex((entry) => entry.rowId === rowId);
  if (ordinal < 0) throw new Error(`the index does not list ${rowId}`);
  return ordinal;
}

interface Opened {
  readonly focused: PagedChat;
  readonly session: PagedStream;
}

/** The tile on a host that answers with the Focused index, then the full one. */
interface Scene {
  readonly messages: ReadonlyArray<Message>;
  readonly focusedTailFrom: number;
  readonly detailedTailFrom: number;
  /** Whether the Detailed stream answers as soon as it is opened. */
  readonly detailedAnswers: boolean;
  /** How tall the list's content may scroll, in px. */
  readonly scrollHeight: number;
}

/** Every row loaded in both windows, as tall as the oracle's cases. */
function allLoaded(messages: ReadonlyArray<Message>): Scene {
  return {
    messages,
    focusedTailFrom: 0,
    detailedTailFrom: 0,
    detailedAnswers: true,
    scrollHeight: 3_000,
  };
}

async function openDense(scene: Scene): Promise<Opened> {
  const { messages, focusedTailFrom, detailedTailFrom } = scene;
  const focused = focusedChat(messages);
  const detailed = detailedChat(messages);
  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    const stream: PagedStream = { callbacks, rangeRequests: [] };
    const first = streams.length === 0;
    streams.push(stream);
    setTimeout(() => {
      callbacks.onConnectionStatus("open", null, null, null);
      if (!first && !scene.detailedAnswers) return;
      emitPaged(
        stream,
        first ? focused : detailed,
        first ? focusedTailFrom : detailedTailFrom,
        [],
      );
    }, 0);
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
      close: () => {
        closedStreams.add(stream);
      },
    };
    return client;
  });
  forgetChatCreatedHere(CHAT_ARTIFACT.id);
  renderChatTile();
  await waitFor(() => {
    expect(
      document.querySelector('[data-testid^="chat-tile-pre-content-"]'),
    ).toBeNull();
  });
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  publishBot({ version: 1, state: "new" }, 2);
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  await settleLegendList();
  setLegendListScrollContainerScrollHeightOverride(scene.scrollHeight);
  await settleLegendList();
  const session = streams.at(0);
  if (session === undefined) throw new Error("expected a subscription");
  return { focused, session };
}

/** Whether the view moves when rows arrive below, as one following the end does. */
async function followsNewRows(session: PagedStream): Promise<boolean> {
  const before = scrollTop();
  setLegendListScrollContainerScrollHeightOverride(4_000);
  act(() => {
    for (const at of [190, 191, 192]) {
      session.callbacks.onMessageAccepted({
        kind: "messageAccepted",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ARTIFACT.id,
        message: personMessage(`message-new-${String(at)}`, at),
      });
    }
  });
  await settleLegendList();
  return scrollTop() !== before;
}

function expectAskedInFocused(): void {
  expect(locateRequests.length).toBeGreaterThan(0);
  for (const request of locateRequests) {
    expect(request.focused).toEqual({ ruleVersion: BOTS_VIEW_RULE_VERSION });
  }
}

beforeEach(() => {
  resetQueueEditTileTest();
  evictChatTabStateForEpic(EPIC_ID);
  hostState.turnRunning = false;
  useToolOpenStore.setState({ openIds: new Set() });
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  locateRequests.length = 0;
  streams.length = 0;
  closedStreams.clear();
  locate = () => ({ found: false });
  tabHost.client = scriptedClient();
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

describe("a jump in the Focused view over the Focused index", () => {
  it("lands a loaded message of the person's and stops following the end", async () => {
    const messages = personTurns();
    const { session } = await openDense(allLoaded(messages));

    jumpTo({ kind: "message", messageId: "message-person" });
    await settleLegendList();

    expectLandedOn("message-person");
    expect(highlighted()).toBe(1);
    expect(await followsNewRows(session)).toBe(false);
    expect(locateRequests).toEqual([]);
  });

  it("asks for a message that is not loaded and lands it when its row arrives", async () => {
    const messages = longChat();
    const { focused, session } = await openDense({
      ...allLoaded(messages),
      focusedTailFrom: 190,
      detailedTailFrom: 190,
      // Room for every row of the chat, so no landing is clamped short.
      scrollHeight: 40_000,
    });
    const target = ordinalIn(focused, "message-person");
    locate = () => ({
      found: true,
      ordinal: target,
      epoch: FOCUSED_EPOCH,
      rowId: "message-person",
      blockId: null,
    });
    await serveRanges(session, focused);
    expect(mountedRow("message-person")).toBeNull();

    jumpTo({ kind: "message", messageId: "message-person" });
    await settleLegendList();
    expect(
      session.rangeRequests.some(
        (request) =>
          request.fromOrdinal <= target && request.toOrdinal >= target,
      ),
    ).toBe(true);
    await serveRanges(session, focused);

    expectLandedOn("message-person");
    expect(highlighted()).toBe(1);
    expect(locateRequests).toEqual([]);
  });

  it("lands nowhere on a turn the view hides, keeps following, and lands it in Detailed", async () => {
    const messages = around(silentTurn());
    const { session } = await openDense(allLoaded(messages));
    locate = () => ({
      found: false,
      hiddenInFocused: {
        epoch: FOCUSED_EPOCH,
        rowId: "assistant:turn-message-silent",
        blockId: null,
        lastListedOrdinal: null,
      },
    });
    const before = scrollTop();

    jumpTo({ kind: "message", messageId: "message-silent" });
    await settleLegendList();

    expectAskedInFocused();
    expect(session.rangeRequests).toEqual([]);
    expect(mountedRow("assistant:turn-message-silent")).toBeNull();
    expect(scrollTop()).toBe(before);
    expect(highlighted()).toBe(0);
    expect(await followsNewRows(session)).toBe(true);

    await showDetailed();
    expectLandedOn("assistant:turn-message-silent");
    expect(highlighted()).toBe(1);
  });

  it("lands a message jump nowhere when the record's last row is hidden, though an earlier row is listed", async () => {
    const messages = around(steeredTurn());
    const { focused, session } = await openDense(allLoaded(messages));
    locate = () => ({
      found: false,
      hiddenInFocused: {
        epoch: FOCUSED_EPOCH,
        rowId: "assistant:turn-message-steered:part:1",
        blockId: null,
        lastListedOrdinal: ordinalIn(
          focused,
          "assistant:turn-message-steered:part:0",
        ),
      },
    });
    const before = scrollTop();

    jumpTo({ kind: "message", messageId: "message-steered" });
    await settleLegendList();

    expectAskedInFocused();
    expect(session.rangeRequests).toEqual([]);
    expect(scrollTop()).toBe(before);
    expect(highlighted()).toBe(0);
    expect(await followsNewRows(session)).toBe(true);

    await showDetailed();
    expectLandedOn("assistant:turn-message-steered:part:1");
    expect(highlighted()).toBe(1);
  });

  const running = (title: string, blockId: string): BackgroundItem => ({
    taskId: `task-${blockId}`,
    kind: "command",
    title,
    blockId,
    parentTaskId: null,
    scheduledFor: null,
    individualStopUnavailable: null,
  });

  async function pressItem(title: string): Promise<void> {
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`${title}.*Command`) }),
    );
    await settleLegendList();
  }

  /**
   * A press on a running command whose block the Focused rows leave out, with
   * the rows from `tailFrom` on loaded. Another one's block is among them.
   */
  async function pressBackgroundItem(
    session: PagedStream,
    focused: PagedChat,
    tailFrom: number,
  ): Promise<void> {
    emitPaged(session, focused, tailFrom, [
      running("bun test", HIDDEN_READ),
      running("bun lint", "send-2"),
    ]);
    await settleLegendList();
    fireEvent.click(
      screen.getByRole("button", { name: /Background.*2 running/ }),
    );
    await pressItem("bun test");
  }

  const locateHiddenRead = (focused: PagedChat) => () => ({
    found: true as const,
    ordinal: ordinalIn(focused, "assistant:turn-message-mixed"),
    epoch: FOCUSED_EPOCH,
    rowId: "assistant:turn-message-mixed",
    blockId: HIDDEN_READ,
  });

  it("lands a block jump to a hidden block on its row and opens the block's card", async () => {
    const { focused } = await openDense(allLoaded(around(mixedTurn())));
    locate = locateHiddenRead(focused);

    jumpTo({ kind: "block", blockId: HIDDEN_READ });
    await settleLegendList();

    expectAskedInFocused();
    expectLandedOn("assistant:turn-message-mixed");
    expect(openedReads()).toHaveLength(1);
    expect(
      document.querySelector(`[data-block-id="${HIDDEN_READ}"]`),
    ).toBeNull();
  });

  it("lands a background item on its row and opens the hidden block's card", async () => {
    const { focused, session } = await openDense(
      allLoaded(around(mixedTurn())),
    );
    locate = locateHiddenRead(focused);
    await pressBackgroundItem(session, focused, 0);

    expectAskedInFocused();
    expectLandedOn("assistant:turn-message-mixed");
    expect(openedReads()).toHaveLength(1);
  });

  it("lands a background item in Detailed when the person switches before the host has answered", async () => {
    const messages = around(mixedTurn());
    const { focused, session } = await openDense({
      ...allLoaded(messages),
      detailedTailFrom: 12,
    });
    const detailed = detailedChat(messages);
    const target = ordinalIn(detailed, "assistant:turn-message-mixed");
    locate = (request) =>
      request.focused === undefined
        ? { found: true, ordinal: target, epoch: detailed.epoch }
        : new Promise(() => undefined);
    await pressBackgroundItem(session, focused, 0);
    expect(highlighted()).toBe(0);

    await showDetailed();
    const full = streams.at(1);
    if (full === undefined) throw new Error("expected the Detailed stream");
    await serveRanges(full, detailed);
    await settleLegendList();

    expectLandedOn("assistant:turn-message-mixed");
    expect(openedReads()).toHaveLength(1);
  });

  it("asks for a background item's row that is not loaded and lands it when it arrives", async () => {
    const { focused, session } = await openDense({
      ...allLoaded([
        ...personTurns().slice(0, 1),
        ...sends(0, 99),
        mixedTurn(),
        ...sends(200, 100),
      ]),
      focusedTailFrom: 190,
      // Room for every row of the chat, so no landing is clamped short.
      scrollHeight: 40_000,
    });
    locate = locateHiddenRead(focused);
    await serveRanges(session, focused);
    const target = ordinalIn(focused, "assistant:turn-message-mixed");

    await pressBackgroundItem(session, focused, 190);
    expect(
      session.rangeRequests.some(
        (request) =>
          request.fromOrdinal <= target && request.toOrdinal >= target,
      ),
    ).toBe(true);
    await serveRanges(session, focused);

    expectLandedOn("assistant:turn-message-mixed");
    expect(openedReads()).toHaveLength(1);
  });

  it("lands a newer press and not the background item still being looked up", async () => {
    const { focused, session } = await openDense(
      allLoaded(around(mixedTurn())),
    );
    let answer: (response: ChatLocateRowResponse) => void = () => undefined;
    locate = () =>
      new Promise((resolve) => {
        answer = resolve;
      });
    await pressBackgroundItem(session, focused, 0);

    await pressItem("bun lint");
    expectLandedOn("assistant:turn-message-send-2");
    const landedAt = scrollTop();
    answer(locateHiddenRead(focused)());
    await settleLegendList();

    expect(scrollTop()).toBe(landedAt);
    expect(openedReads()).toEqual([]);
  });

  const TARGET = "assistant:turn-message-send-2";

  /** The far bubble's details, the reader at the top of the chat. */
  async function openFarDetails(detailedAnswers: boolean) {
    const messages = [...personTurns().slice(0, 1), ...sends(0, 40)];
    const { focused, session } = await openDense({
      ...allLoaded(messages),
      detailedTailFrom: 30,
      detailedAnswers,
    });
    await wheelTo(0);
    await serveRanges(session, focused);
    await advanceLegendListTime(CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS);

    fireEvent.click(
      within(rowOf(TARGET)).getByRole("button", { name: "Message details" }),
    );
    await advanceLegendListTime(10);
    await settleLegendList();
    const full = streams.at(1);
    if (full === undefined) throw new Error("expected the Detailed stream");
    return { full, detailed: detailedChat(messages) };
  }

  /** The ordinals the Detailed window is keeping for a reader. */
  function detailedHolds(): ReadonlyArray<number> {
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((each) => each.chatId === CHAT_ARTIFACT.id);
    const views = handle?.transcripts;
    if (views === undefined) throw new Error("expected two transcript views");
    return views.storeOf("detailed").getState().heldReadOrdinals;
  }

  it("releases the far bubble's row when its details close", async () => {
    const { detailed } = await openFarDetails(true);
    const ordinal = ordinalIn(detailed, TARGET);
    expect(detailedHolds()).toContain(ordinal);

    fireEvent.keyDown(screen.getByTestId("courier-message-details"), {
      key: "Escape",
    });
    await advanceLegendListTime(10);
    await settleLegendList();

    expect(screen.queryByTestId("courier-message-details")).toBeNull();
    expect(detailedHolds()).not.toContain(ordinal);
  });

  function pressOpenInDetailed(): void {
    fireEvent.click(
      screen.getByRole("button", { name: "Open in Detailed view" }),
    );
  }

  const focusedOnScreen = () =>
    screen.queryAllByTestId("courier-bubble-line").length > 0;

  /** Where the target is drawn in each frame the Detailed list draws rows. */
  async function detailedPlaces(): Promise<number[]> {
    const places: number[] = [];
    for (let frame = 0; frame < 12; frame += 1) {
      const rows = screen
        .getByTestId("chat-messages-scroll")
        .querySelectorAll("[data-row-key]");
      if (!focusedOnScreen() && rows.length > 0) {
        places.push(
          mountedRow(TARGET)?.getBoundingClientRect().top ?? Number.NaN,
        );
      }
      await act(async () => {
        await advanceLegendListFrames(1);
      });
    }
    return places;
  }

  it("holds a far bubble's row while its details are open, and lands Detailed on it at once", async () => {
    const { full, detailed } = await openFarDetails(true);
    const ordinal = ordinalIn(detailed, TARGET);
    expect(
      full.rangeRequests.some(
        (request) =>
          request.fromOrdinal <= ordinal && request.toOrdinal >= ordinal,
      ),
    ).toBe(true);
    await serveRanges(full, detailed);

    pressOpenInDetailed();
    const places = await detailedPlaces();

    expect(places.length).toBeGreaterThan(0);
    expect(new Set(places)).toEqual(
      new Set([CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX]),
    );
  });

  it("leaves the Focused list alone while Detailed is not ready, then lands Detailed", async () => {
    const { full, detailed } = await openFarDetails(false);
    const before = scrollTop();

    pressOpenInDetailed();
    await settleLegendList();

    expect(focusedOnScreen()).toBe(true);
    expect(scrollTop()).toBe(before);
    expect(highlighted()).toBe(0);

    emitPaged(full, detailed, 30, []);
    await settleLegendList();
    await serveRanges(full, detailed);
    await settleLegendList();

    expect(focusedOnScreen()).toBe(false);
    expectLandedOn(TARGET);
  });
});

describe("the load of Detailed behind a Focused chat", () => {
  it("ends its stream when the person wheels the list", async () => {
    const { session } = await openDense({
      ...allLoaded(personTurns()),
      detailedAnswers: false,
    });
    // jsdom mounts rows once the list is scrolled, and the load waits for them.
    await wheelTo(1_000);
    // The two seconds a wheel puts the load off for.
    await advanceLegendListTime(2_000);
    const behind = streams.at(1);
    if (behind === undefined) throw new Error("expected the Detailed stream");
    expect(closedStreams.has(behind)).toBe(false);

    await wheelTo(200);

    expect(closedStreams.has(behind)).toBe(true);
    expect(closedStreams.has(session)).toBe(false);
  });
});
