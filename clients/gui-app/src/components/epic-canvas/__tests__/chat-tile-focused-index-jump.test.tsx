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
  setLegendListDayHeadingHeight,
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
import {
  chatTranscriptJumpKey,
  type ChatTranscriptJumpTarget,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { evictChatTabStateForEpic } from "@/stores/chats/chat-tab-state-cache";
import { scopedChatOpenId } from "@/stores/chats/open-store-scope";
import {
  evictSubagentOpenStoresForEpic,
  subagentOpenInitializedScopes,
  useSubagentOpenStore,
} from "@/stores/chats/subagent-open-store";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import {
  readCourierDetailedView,
  setCourierDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { QueryClient } from "@tanstack/react-query";
import {
  CHAT_ARTIFACT,
  cleanUpQueueEditTileTest,
  EPIC_ID,
  hostState,
  renderChatTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";
import { HELD_ROW_WAIT_MS } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { publishBot } from "./chat-tile-old-history-harness";
import {
  assistantRecord,
  opening,
} from "./chat-tile-courier-reactions-fixtures";
import {
  answerRange,
  around,
  emitPaged,
  expectLandedOn,
  helperBlock,
  HELPER_ITEM,
  HELPER_ROW,
  helperChat,
  highlighted,
  HIDDEN_READ,
  jumpTo,
  LAST_COPY_MESSAGE,
  LAST_COPY_ROW,
  longChat,
  mixedTurn,
  mountedRow,
  openedReads,
  personMessage,
  personTurns,
  placeAfterRows,
  pressHelper,
  readBlock,
  rowOf,
  scrollTop,
  sendBlock,
  sends,
  serveRanges,
  showDetailed,
  silentTurn,
  skeletonOf,
  STEERED_HELPER_ROW,
  steeredTurn,
  textBlock,
  wheelTo,
  type PagedChat,
  type PagedStream,
  type ViewPlace,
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

/**
 * The records as the Focused index serves them: hidden rows and blocks gone,
 * but for the turn that is running, which keeps its helper's card.
 */
function reduced(
  messages: ReadonlyArray<Message>,
  runningMessageId: string | null,
): Message[] {
  return messages.flatMap((message): Message[] => {
    if (message.role !== "assistant") return [message];
    const blocks = message.blocks.filter(
      (block) =>
        (block.type !== "tool_call" || block.toolName !== "Read") &&
        (block.type !== "subagent" || message.messageId === runningMessageId),
    );
    return blocks.length === 0 ? [] : [{ ...message, blocks }];
  });
}

function focusedChat(
  messages: ReadonlyArray<Message>,
  runningMessageId: string | null,
): PagedChat {
  const listed = reduced(messages, runningMessageId);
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
  /** The assistant record of the turn that is running, if one is. */
  readonly runningMessageId: string | null;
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
    runningMessageId: null,
    focusedTailFrom: 0,
    detailedTailFrom: 0,
    detailedAnswers: true,
    scrollHeight: 3_000,
  };
}

async function openDense(scene: Scene): Promise<Opened> {
  const { messages, focusedTailFrom, detailedTailFrom } = scene;
  const focused = focusedChat(messages, scene.runningMessageId);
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

/** Where the view is once rows have arrived below. */
async function afterNewRows(session: PagedStream): Promise<ViewPlace> {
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
  return placeAfterRows(before, 3);
}

function expectAskedInFocused(): void {
  expect(locateRequests.length).toBeGreaterThan(0);
  for (const request of locateRequests) {
    expect(request.focused).toEqual({ ruleVersion: BOTS_VIEW_RULE_VERSION });
  }
}

function expectAskedInDetailed(): void {
  expect(locateRequests.some((request) => request.focused === undefined)).toBe(
    true,
  );
}

function expectAskedOnlyInDetailed(): void {
  expect(locateRequests.length).toBeGreaterThan(0);
  for (const request of locateRequests) {
    expect(request.focused).toBeUndefined();
  }
}

beforeEach(() => {
  resetQueueEditTileTest();
  // A cold target can carry a day label until its predecessor loads.
  // Chrome measures one 16px line plus 8px above and 18px below.
  setLegendListDayHeadingHeight(42);
  evictChatTabStateForEpic(EPIC_ID);
  hostState.turnRunning = false;
  useToolOpenStore.setState({ openIds: new Set() });
  useChatTranscriptJumpStore.setState({ requestsByChatId: {} });
  useSubagentOpenStore.setState({ openIds: new Set() });
  subagentOpenInitializedScopes.delete(CHAT_ARTIFACT.instanceId);
  evictSubagentOpenStoresForEpic(EPIC_ID);
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  locateRequests.length = 0;
  streams.length = 0;
  closedStreams.clear();
  locate = () => ({ found: false });
  tabHost.client = scriptedClient();
  tabHost.unreachable = false;
});
afterEach(() => {
  cleanUpQueueEditTileTest();
});

/** The host, answering when it is told to. */
function heldAnswer(): (response: ChatLocateRowResponse) => void {
  const waiting: ((response: ChatLocateRowResponse) => void)[] = [];
  locate = () =>
    new Promise((resolve) => {
      waiting.push(resolve);
    });
  return (response) => {
    waiting.forEach((resolve) => {
      resolve(response);
    });
  };
}

describe("a jump in the Focused view over the Focused index", () => {
  it("lands a loaded message of the person's and stops following the end", async () => {
    const messages = personTurns();
    const { session } = await openDense(allLoaded(messages));

    jumpTo({ kind: "message", messageId: "message-person" });
    await settleLegendList();

    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(false);
    expectLandedOn("message-person");
    expect(highlighted()).toBe(1);
    expect(await afterNewRows(session)).toBe("in place");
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

  it("takes back a jump before its row arrives and scrolls nothing", async () => {
    const messages = longChat();
    const { focused, session } = await openDense({
      ...allLoaded(messages),
      focusedTailFrom: 190,
      detailedTailFrom: 190,
      scrollHeight: 40_000,
    });
    await serveRanges(session, focused);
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

    const takeBack = useChatTranscriptJumpStore
      .getState()
      .requestJump(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id, {
        kind: "message",
        messageId: "message-person",
      });
    await settleLegendList();
    const before = scrollTop();
    expect(
      session.rangeRequests.some(
        (request) =>
          request.fromOrdinal <= target && request.toOrdinal >= target,
      ),
    ).toBe(true);

    act(() => {
      expect(takeBack()).toBe(true);
    });
    await serveRanges(session, focused);

    expect(scrollTop()).toBe(before);
    expect(
      useChatTranscriptJumpStore.getState().requestsByChatId[
        chatTranscriptJumpKey(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id)
      ],
    ).toBeUndefined();
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((each) => each.chatId === CHAT_ARTIFACT.id);
    expect(handle?.store.getState().jumpTargetOrdinal).toBeNull();
  });

  it("stops a taken jump before its row arrives even after two later jumps are stopped", async () => {
    const messages = longChat();
    const { focused, session } = await openDense({
      ...allLoaded(messages),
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
    const before = scrollTop();
    const key = chatTranscriptJumpKey(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id);
    let requestId: number | null = null;
    let takeBack: (() => boolean) | null = null;
    let takeBackResult: boolean | null = null;
    const laterStops: boolean[] = [];
    const unsubscribe = useChatTranscriptJumpStore.subscribe(
      (state, previous) => {
        const id = requestId;
        if (
          id === null ||
          previous.requestsByChatId[key]?.requestId !== id ||
          state.requestsByChatId[key] !== undefined
        )
          return;
        queueMicrotask(() => {
          act(() => {
            if (takeBack === null) throw new Error("the jump was not parked");
            takeBackResult = takeBack();
            laterStops.push(
              useChatTranscriptJumpStore
                .getState()
                .requestJump(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id, {
                  kind: "message",
                  messageId: "message-person",
                })(),
            );
            laterStops.push(
              useChatTranscriptJumpStore
                .getState()
                .requestJump("another-host", "another-chat", {
                  kind: "message",
                  messageId: "message-person",
                })(),
            );
          });
        });
      },
    );

    act(() => {
      takeBack = useChatTranscriptJumpStore
        .getState()
        .requestJump(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id, {
          kind: "message",
          messageId: "message-person",
        });
      const request =
        useChatTranscriptJumpStore.getState().requestsByChatId[key];
      if (request === undefined) throw new Error("the jump was not parked");
      requestId = request.requestId;
    });
    await settleLegendList();
    await waitFor(() => expect(takeBackResult).toBe(false));
    unsubscribe();
    expect(laterStops).toEqual([true, true]);
    await serveRanges(session, focused);
    await settleLegendList();

    expect(scrollTop()).toBe(before);
    expect(highlighted()).toBe(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((each) => each.chatId === CHAT_ARTIFACT.id);
    expect(handle?.store.getState().jumpTargetOrdinal).toBeNull();

    jumpTo({ kind: "message", messageId: "message-person" });
    await settleLegendList();

    expectLandedOn("message-person");
    expect(highlighted()).toBe(1);
  });

  it("does not give a taken-back jump to the new Detailed list", async () => {
    const messages = longChat();
    const { focused } = await openDense({
      ...allLoaded(messages),
      detailedTailFrom: 190,
      detailedAnswers: false,
    });
    await serveRanges(streams[0], focused);
    await wheelTo(12_000);
    const before = scrollTop();
    act(() => {
      setCourierDetailedView(CHAT_ARTIFACT.id, true);
    });
    await waitFor(() => expect(streams).toHaveLength(2));

    const key = chatTranscriptJumpKey(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id);
    const takeBack = useChatTranscriptJumpStore
      .getState()
      .requestJump(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id, {
        kind: "message",
        messageId: "message-person",
      });
    const jump = useChatTranscriptJumpStore.getState().requestsByChatId[key];
    if (jump === undefined) throw new Error("the jump was not parked");
    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[key],
      ).toBeUndefined();
    });
    expect(takeBack()).toBe(false);
    expect(scrollTop()).toBe(before);

    act(() => {
      emitPaged(streams[1], detailedChat(messages), 190, []);
    });
    await settleLegendList();
    await serveRanges(streams[1], detailedChat(messages));
    await settleLegendList();

    expect(highlighted()).toBe(0);
    const handle = __getChatSessionRegistryForTests()
      .listHandles()
      .find((each) => each.chatId === CHAT_ARTIFACT.id);
    expect(handle?.store.getState().jumpTargetOrdinal).toBeNull();
  });

  it("keeps Focused when a message has not arrived", async () => {
    await openDense(allLoaded(personTurns()));
    jumpTo({ kind: "message", messageId: "message-not-here" });
    await settleLegendList();
    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(false);
  });

  const hiddenAnswer: ChatLocateRowResponse = {
    found: false,
    hiddenInFocused: {
      epoch: FOCUSED_EPOCH,
      rowId: "assistant:turn-message-silent",
      blockId: null,
      lastListedOrdinal: null,
    },
  };

  it.each(["visible", "hidden"])(
    "keeps the reader's place when a %s message is located after a wheel",
    async (visibility) => {
      const hidden = visibility === "hidden";
      const { focused } = await openDense(
        allLoaded(around(hidden ? silentTurn() : mixedTurn())),
      );
      const answer = heldAnswer();
      jumpTo({
        kind: "message",
        messageId: hidden ? "message-silent" : "message-mixed",
      });
      await settleLegendList();
      expectAskedInFocused();

      const start = scrollTop();
      await wheelTo(350);
      const reading = scrollTop();
      expect(reading).not.toBe(start);
      answer(
        hidden
          ? hiddenAnswer
          : {
              found: true,
              epoch: FOCUSED_EPOCH,
              ordinal: ordinalIn(focused, "assistant:turn-message-mixed"),
              rowId: "assistant:turn-message-mixed",
              blockId: null,
            },
      );
      await settleLegendList();

      expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(false);
      expect(scrollTop()).toBe(reading);
      expect(highlighted()).toBe(0);
    },
  );

  async function openWithDetailedWaiting() {
    const messages = around(silentTurn());
    await openDense({ ...allLoaded(messages), detailedAnswers: false });
    locate = () => hiddenAnswer;
    return async () => {
      const full = streams.at(1);
      if (full === undefined) throw new Error("expected the Detailed stream");
      emitPaged(full, detailedChat(messages), 0, []);
      await settleLegendList();
    };
  }

  async function followLink(messageId: string) {
    jumpTo({ kind: "message", messageId });
    await settleLegendList();
    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(true);
    expect(focusedOnScreen()).toBe(true);
  }

  const hiddenLink = "message-silent";

  it.each([
    { name: "one press", links: [hiddenLink] },
    { name: "two presses", links: [hiddenLink, hiddenLink] },
    { name: "three presses", links: [hiddenLink, hiddenLink, hiddenLink] },
    { name: "a different link", links: [hiddenLink, "message-opening"] },
  ])(
    "keeps the reader's place after $name and a wheel while Detailed loads",
    async ({ links }) => {
      const finishLoading = await openWithDetailedWaiting();
      for (const messageId of links) await followLink(messageId);

      const start = scrollTop();
      await wheelTo(350);
      const reading = scrollTop();
      expect(reading).not.toBe(start);
      await finishLoading();

      expect(focusedOnScreen()).toBe(true);
      expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(false);
      expect(scrollTop()).toBe(reading);
      expect(highlighted()).toBe(0);
    },
  );

  it.each([
    { name: "after a link", anotherLink: false },
    { name: "between links", anotherLink: true },
  ])(
    "honours a manual choice of Detailed $name even after a wheel",
    async ({ anotherLink }) => {
      const finishLoading = await openWithDetailedWaiting();
      await followLink(hiddenLink);
      await showDetailed();
      if (anotherLink) await followLink(hiddenLink);
      await wheelTo(350);
      await finishLoading();

      expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(true);
      expect(focusedOnScreen()).toBe(false);
      expect(highlighted()).toBe(0);
    },
  );

  it("keeps the linked switch cancellable when another chat changes view", async () => {
    const finishLoading = await openWithDetailedWaiting();
    await followLink(hiddenLink);
    act(() => {
      setCourierDetailedView("another-chat", true);
    });
    await wheelTo(350);
    await finishLoading();

    expect(focusedOnScreen()).toBe(true);
    expect(readCourierDetailedView("another-chat", "new")).toBe(true);
  });

  it("keeps Detailed when the reader wheels after the linked switch lands", async () => {
    const finishLoading = await openWithDetailedWaiting();
    await followLink(hiddenLink);
    await finishLoading();
    expectLandedOn("assistant:turn-message-silent");

    const landed = scrollTop();
    await wheelTo(350);
    expect(scrollTop()).not.toBe(landed);
    expect(focusedOnScreen()).toBe(false);
    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(true);
  });

  it("takes back a hidden link before the new Detailed list loads", async () => {
    const finishLoading = await openWithDetailedWaiting();
    const key = chatTranscriptJumpKey(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id);
    const takeBack = useChatTranscriptJumpStore
      .getState()
      .requestJump(CHAT_ARTIFACT.hostId, CHAT_ARTIFACT.id, {
        kind: "message",
        messageId: hiddenLink,
      });
    await waitFor(() => {
      expect(
        useChatTranscriptJumpStore.getState().requestsByChatId[key],
      ).toBeUndefined();
    });
    await settleLegendList();
    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(true);
    expect(focusedOnScreen()).toBe(true);

    act(() => {
      expect(takeBack()).toBe(false);
    });
    await finishLoading();

    expect(focusedOnScreen()).toBe(false);
    expect(highlighted()).toBe(0);
    expect(mountedRow("assistant:turn-message-silent")).toBeNull();
  });

  it("lands a newer link after a wheel cancels the first lookup", async () => {
    await openDense(allLoaded(around(silentTurn())));
    const answer = heldAnswer();
    jumpTo({ kind: "message", messageId: "message-silent" });
    await settleLegendList();
    expectAskedInFocused();
    await wheelTo(350);
    jumpTo({ kind: "message", messageId: "message-opening" });
    answer(hiddenAnswer);
    await settleLegendList();

    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(false);
    expect(scrollTop()).toBe(0);
    expect(highlighted()).toBe(1);
  });

  it("opens Detailed to land on a hidden message after the list moves with new replies", async () => {
    const { session } = await openDense(allLoaded(around(silentTurn())));
    const answer = heldAnswer();
    jumpTo({ kind: "message", messageId: "message-silent" });
    await settleLegendList();
    expectAskedInFocused();

    expect(await afterNewRows(session)).toBe("the end");
    answer(hiddenAnswer);
    await settleLegendList();

    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(true);
    expectLandedOn("assistant:turn-message-silent");
    expect(highlighted()).toBe(1);
  });

  it("opens Detailed for a hidden last row even when an earlier slice is visible", async () => {
    const messages = around(steeredTurn());
    const { focused } = await openDense(allLoaded(messages));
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

    jumpTo({ kind: "message", messageId: "message-steered" });
    await settleLegendList();

    expectAskedInFocused();
    expect(readCourierDetailedView(CHAT_ARTIFACT.id, "new")).toBe(true);
    expectLandedOn("assistant:turn-message-steered:part:1");
    expect(highlighted()).toBe(1);
  });

  const STEERED_ROW = "assistant:turn-message-steered:part:0";

  it("lands a message on its loaded row when the host stays silent, and a late answer moves nothing", async () => {
    const { focused } = await openDense(allLoaded(around(steeredTurn())));
    const answer = heldAnswer();
    const before = scrollTop();
    jumpTo({ kind: "message", messageId: "message-steered" });
    await settleLegendList();
    expectAskedInFocused();
    expect(scrollTop()).toBe(before);

    await advanceLegendListTime(HELD_ROW_WAIT_MS);
    await settleLegendList();
    expectLandedOn(STEERED_ROW);

    const landedAt = scrollTop();
    answer({
      found: false,
      hiddenInFocused: {
        epoch: FOCUSED_EPOCH,
        rowId: "assistant:turn-message-steered:part:1",
        blockId: null,
        lastListedOrdinal: ordinalIn(focused, STEERED_ROW),
      },
    });
    await settleLegendList();
    expect(scrollTop()).toBe(landedAt);
  });

  it("lands a message on its loaded row at once while its computer is reconnecting", async () => {
    const { session } = await openDense(allLoaded(around(steeredTurn())));
    heldAnswer();
    act(() => {
      session.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    await settleLegendList();

    jumpTo({ kind: "message", messageId: "message-steered" });
    await settleLegendList();

    expectLandedOn(STEERED_ROW);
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

  const openFarDetails = (detailedAnswers: boolean) =>
    openDetailsOf(TARGET, {
      ...allLoaded([...personTurns().slice(0, 1), ...sends(0, 40)]),
      detailedTailFrom: 30,
      detailedAnswers,
    });

  /** The details of the bubble in `rowId`, the reader at the top of the chat. */
  async function openDetailsOf(rowId: string, scene: Scene) {
    const { focused, session } = await openDense(scene);
    await wheelTo(0);
    await serveRanges(session, focused);
    await advanceLegendListTime(CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS);

    fireEvent.click(
      within(rowOf(rowId)).getByRole("button", { name: "Message details" }),
    );
    await advanceLegendListTime(10);
    await settleLegendList();
    const full = streams.at(1);
    if (full === undefined) throw new Error("expected the Detailed stream");
    return { full, detailed: detailedChat(scene.messages) };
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

  it("releases the rows around the far bubble when its details close", async () => {
    const { detailed } = await openFarDetails(true);
    // The landing's screen ends below the reader's, which stays held.
    const last = ordinalIn(detailed, TARGET) + 8;
    expect(detailedHolds()).toContain(last);

    fireEvent.keyDown(screen.getByTestId("courier-message-details"), {
      key: "Escape",
    });
    await advanceLegendListTime(10);
    await settleLegendList();

    expect(screen.queryByTestId("courier-message-details")).toBeNull();
    expect(detailedHolds()).not.toContain(last);
  });

  function pressOpenInDetailed(): void {
    fireEvent.click(
      screen.getByRole("button", { name: "Open in Detailed view" }),
    );
  }

  const focusedOnScreen = () =>
    screen.queryAllByTestId("courier-bubble-line").length > 0;

  /** The tops of the placeholders in view. */
  function greyInView(): number[] {
    const scroller = screen.getByTestId("chat-messages-scroll");
    return within(scroller)
      .queryAllByTestId("chat-transcript-placeholder-row")
      .map((row) => row.getBoundingClientRect())
      .filter(({ top, bottom }) => bottom > 0 && top < scroller.clientHeight)
      .map(({ top }) => top);
  }

  /**
   * The next frames, with the host answering one read in each. For every one
   * the Detailed list draws rows in: where the row `rowKey` stands, and the
   * tops of the placeholders in view.
   */
  async function detailedFrames(
    rowKey: string,
    answers: () => void,
  ): Promise<{ row: number | null; grey: number[] }[]> {
    const frames: { row: number | null; grey: number[] }[] = [];
    for (let frame = 0; frame < 40; frame += 1) {
      const scroller = screen.queryByTestId("chat-messages-scroll");
      const drawn = scroller?.querySelectorAll("[data-row-key]").length ?? 0;
      if (scroller !== null && !focusedOnScreen() && drawn > 0) {
        frames.push({
          row:
            scroller
              .querySelector(`[data-row-key="${rowKey}"]`)
              ?.getBoundingClientRect().top ?? null,
          grey: greyInView(),
        });
      }
      answers();
      await act(async () => {
        await advanceLegendListFrames(1);
      });
    }
    return frames;
  }

  /** Every frame of Detailed stands where the jump lands, with its rows in. */
  function expectOnlyTheLanding(
    frames: { row: number | null; grey: number[] }[],
    landing: number,
  ): void {
    expect(frames.length).toBeGreaterThan(0);
    expect(new Set(frames.map(({ row }) => row))).toEqual(new Set([landing]));
    expect(frames.flatMap(({ grey }) => grey)).toEqual([]);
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

    // Nothing is answered after the press.
    expectOnlyTheLanding(
      await detailedFrames(TARGET, () => undefined),
      CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    );
  });

  it("lands Detailed at once on the bubble an agent sent from inside a helper's card", async () => {
    const { full, detailed } = await openDetailsOf(HELPER_ROW, {
      ...allLoaded([
        opening(),
        ...sends(0, 2),
        assistantRecord("message-helper", 102, [
          helperBlock("Check the notes", 102),
          {
            ...sendBlock("send-from-helper", 103),
            parentBlockId: HELPER_ITEM.blockId,
          },
        ]),
        ...sends(4, 40),
      ]),
      // Focused keeps the card a bubble was lifted from.
      runningMessageId: "message-helper",
      detailedTailFrom: 30,
    });
    await serveRanges(full, detailed);

    pressOpenInDetailed();

    expectOnlyTheLanding(
      await detailedFrames(HELPER_ROW, () => undefined),
      CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    );
    expect(locateRequests).toEqual([]);
  });

  it("lands Detailed at once on the part of a long turn that holds the bubble", async () => {
    const messages = [
      opening(),
      ...sends(0, 2),
      assistantRecord("message-long", 110, [
        textBlock("long-text-1", 110),
        readBlock("long-read-1", 111),
        textBlock("long-text-2", 112),
        readBlock("long-read-2", 113),
        sendBlock("long-send", 114),
      ]),
      ...sends(20, 40),
    ];
    const { focused, session } = await openDense({
      ...allLoaded(messages),
      detailedTailFrom: 30,
    });
    await wheelTo(0);
    await serveRanges(session, focused);
    const bubble = rowOf("assistant:turn-message-long");
    fireEvent.click(
      within(bubble).getByRole("button", { name: "Message details" }),
    );
    await advanceLegendListTime(10);
    await settleLegendList();
    const full = streams.at(1);
    if (full === undefined) throw new Error("expected the Detailed stream");
    await serveRanges(full, detailedChat(messages));

    pressOpenInDetailed();

    expectOnlyTheLanding(
      await detailedFrames(
        "assistant:turn-message-long#long-text-2",
        () => undefined,
      ),
      CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    );
  });

  /** The first row stands under the list's top padding. */
  const FIRST_ROW_TOP_PX = 40;

  const JUMPS: ReadonlyArray<{
    readonly name: string;
    readonly target: ChatTranscriptJumpTarget;
    readonly rowId: string;
    readonly landing: number;
  }> = [
    {
      name: "a search result",
      target: {
        kind: "person-reply",
        messageId: "message-send-5",
        snippet: "Sent as send-5.",
        at: 0,
      },
      rowId: "assistant:turn-message-send-5",
      landing: CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    },
    {
      name: "a message link",
      target: { kind: "message", messageId: "message-person" },
      rowId: "message-person",
      landing: CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    },
    {
      name: "a background item",
      target: { kind: "block", blockId: HIDDEN_READ },
      rowId: "assistant:turn-message-mixed",
      landing: CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX,
    },
    {
      name: "the first message",
      target: { kind: "first-message" },
      rowId: "message-opening",
      landing: FIRST_ROW_TOP_PX,
    },
  ];

  /** The reader far from every jump's row, and Detailed with its end loaded. */
  async function readFarBelow() {
    const messages = [
      opening(),
      ...sends(0, 10),
      personMessage("message-person", 111),
      ...sends(12, 10),
      mixedTurn(),
      ...sends(40, 60),
    ];
    const { focused } = await openDense({
      ...allLoaded(messages),
      detailedTailFrom: 70,
      scrollHeight: 10_000,
    });
    const detailed = detailedChat(messages);
    locate = (request) =>
      request.focused === undefined
        ? {
            found: true,
            ordinal: ordinalIn(detailed, "assistant:turn-message-mixed"),
            epoch: detailed.epoch,
          }
        : locateHiddenRead(focused)();
    await wheelTo(45 * 90);
    const full = streams.at(1);
    if (full === undefined) throw new Error("expected the Detailed stream");
    return {
      answerOne: () => {
        const request = full.rangeRequests.shift();
        if (request !== undefined) answerRange(full, detailed, request);
      },
    };
  }

  /** Until the tile has the row of the parked jump, and no longer. */
  async function untilTakenUp(): Promise<void> {
    const parked = () =>
      Object.values(useChatTranscriptJumpStore.getState().requestsByChatId);
    for (let turn = 0; turn < 50 && parked().length > 0; turn += 1) {
      await advanceLegendListTime(1);
    }
    expect(parked()).toEqual([]);
    // The tile takes the landing up once the request is spent.
    await advanceLegendListTime(1);
  }

  async function press(target: ChatTranscriptJumpTarget): Promise<void> {
    jumpTo(target);
    await untilTakenUp();
  }

  it.each(JUMPS)(
    "opens Detailed on $name pressed while it loads",
    async ({ target, rowId, landing }) => {
      const { answerOne } = await readFarBelow();
      act(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
      });
      await settleLegendList();
      expect(focusedOnScreen()).toBe(true);

      await press(target);

      expectOnlyTheLanding(await detailedFrames(rowId, answerOne), landing);
    },
  );

  it.each(JUMPS)(
    "opens Detailed on $name still landing at the switch",
    async ({ target, rowId, landing }) => {
      const { answerOne } = await readFarBelow();

      await press(target);
      act(() => {
        setCourierDetailedView(CHAT_ARTIFACT.id, true);
      });

      expectOnlyTheLanding(await detailedFrames(rowId, answerOne), landing);
    },
  );

  it("opens Focused at the reader's place, with its rows in, when it lists no row of the jump", async () => {
    const messages = [
      opening(),
      ...sends(0, 10),
      silentTurn(),
      ...sends(40, 60),
    ];
    const { focused, session } = await openDense({
      ...allLoaded(messages),
      focusedTailFrom: 50,
      scrollHeight: 10_000,
    });
    await showDetailed();
    expect(focusedOnScreen()).toBe(false);
    await wheelTo(30 * 90);
    await press({ kind: "message", messageId: "message-silent" });
    await serveRanges(session, focused);

    act(() => {
      setCourierDetailedView(CHAT_ARTIFACT.id, false);
    });
    const greys: number[] = [];
    for (let frame = 0; frame < 40; frame += 1) {
      greys.push(...greyInView());
      const request = session.rangeRequests.shift();
      if (request !== undefined) answerRange(session, focused, request);
      await act(async () => {
        await advanceLegendListFrames(1);
      });
    }

    expect(focusedOnScreen()).toBe(true);
    expect(greys).toEqual([]);
    expectLandedOn("assistant:turn-message-send-9");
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

describe("a press on a running helper that later turns hold again", () => {
  /** The host, naming the turn that started the helper as a listed row. */
  const startAt = (ordinal: number): ChatLocateRowResponse => ({
    found: true,
    ordinal,
    epoch: FOCUSED_EPOCH,
    rowId: HELPER_ROW,
    blockId: HELPER_ITEM.blockId,
  });

  /** The first row after the turn that started the helper. */
  const AFTER_HELPER = "message-before-copy-1";

  async function openWithHelper(scene: Scene): Promise<Opened> {
    const opened = await openDense(scene);
    emitPaged(opened.session, opened.focused, scene.focusedTailFrom, [
      HELPER_ITEM,
    ]);
    await settleLegendList();
    return opened;
  }

  it.each([
    {
      name: "a later turn running and all of Detailed loaded",
      runningMessageId: LAST_COPY_MESSAGE,
      detailedFrom: "message-opening",
    },
    {
      name: "a later turn running and Detailed loaded from after the start",
      runningMessageId: LAST_COPY_MESSAGE,
      detailedFrom: AFTER_HELPER,
    },
    {
      name: "no turn running and Detailed loaded from after the start",
      runningMessageId: null,
      detailedFrom: AFTER_HELPER,
    },
  ])(
    "stays put when Focused hides the starting turn, then lands Detailed on it, with $name",
    async ({ runningMessageId, detailedFrom }) => {
      const messages = helperChat("hidden");
      const detailed = detailedChat(messages);
      await openWithHelper({
        ...allLoaded(messages),
        runningMessageId,
        detailedTailFrom: ordinalIn(detailed, detailedFrom),
      });
      locate = (request) =>
        request.focused === undefined
          ? {
              found: true,
              ordinal: ordinalIn(detailed, HELPER_ROW),
              epoch: detailed.epoch,
            }
          : {
              found: false,
              hiddenInFocused: {
                epoch: FOCUSED_EPOCH,
                rowId: HELPER_ROW,
                blockId: HELPER_ITEM.blockId,
                lastListedOrdinal: null,
              },
            };
      const before = scrollTop();

      await pressHelper();

      expectAskedInFocused();
      expect(scrollTop()).toBe(before);
      expect(highlighted()).toBe(0);

      await showDetailed();
      const full = streams.at(1);
      if (full === undefined) throw new Error("expected the Detailed stream");
      await serveRanges(full, detailed);
      await settleLegendList();

      expectLandedOn(HELPER_ROW);
    },
  );

  it("lands on the starting turn when Focused draws it, though a running turn holds the card", async () => {
    const { focused } = await openWithHelper({
      ...allLoaded(helperChat("drawn")),
      runningMessageId: LAST_COPY_MESSAGE,
    });
    locate = () => startAt(ordinalIn(focused, HELPER_ROW));

    await pressHelper();

    expectAskedInFocused();
    expectLandedOn(HELPER_ROW);
  });

  it("lands on the running turn that holds the card when the host cannot say", async () => {
    await openWithHelper({
      ...allLoaded(helperChat("hidden")),
      runningMessageId: LAST_COPY_MESSAGE,
    });
    locate = () => ({ found: false });

    await pressHelper();

    expectAskedInFocused();
    expectLandedOn(LAST_COPY_ROW);
  });

  /** A helper whose card only the running turn holds among the Focused rows. */
  const openWithHeldCopy = (): Promise<Opened> =>
    openWithHelper({
      ...allLoaded(helperChat("hidden")),
      runningMessageId: LAST_COPY_MESSAGE,
    });

  it.each([
    {
      name: "is reconnecting",
      lose: ({ session }: Opened) => {
        act(() => {
          session.callbacks.onConnectionStatus(
            "reconnecting",
            null,
            null,
            null,
          );
        });
      },
    },
    {
      name: "is out of reach",
      lose: ({ session, focused }: Opened) => {
        tabHost.unreachable = true;
        emitPaged(session, focused, 0, [HELPER_ITEM]);
      },
    },
  ])(
    "lands on the loaded turn at once, without asking, while its computer $name",
    async ({ lose }) => {
      const opened = await openWithHeldCopy();
      heldAnswer();
      lose(opened);
      await settleLegendList();

      await pressHelper();

      expectLandedOn(LAST_COPY_ROW);
      expect(locateRequests).toEqual([]);
    },
  );

  it("lands on the loaded turn as soon as the connection drops under the question", async () => {
    const { session } = await openWithHeldCopy();
    heldAnswer();
    const before = scrollTop();
    await pressHelper();
    expectAskedInFocused();
    expect(scrollTop()).toBe(before);

    act(() => {
      session.callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    await settleLegendList();

    expectLandedOn(LAST_COPY_ROW);
  });

  it("lands on the loaded turn when the host stays silent, and a late answer moves nothing", async () => {
    const { focused } = await openWithHelper({
      ...allLoaded(helperChat("drawn")),
      runningMessageId: LAST_COPY_MESSAGE,
    });
    const answer = heldAnswer();
    const before = scrollTop();
    await pressHelper();
    expectAskedInFocused();
    expect(scrollTop()).toBe(before);

    await advanceLegendListTime(HELD_ROW_WAIT_MS);
    await settleLegendList();
    expectLandedOn(LAST_COPY_ROW);

    const landedAt = scrollTop();
    answer(startAt(ordinalIn(focused, HELPER_ROW)));
    await settleLegendList();
    expect(scrollTop()).toBe(landedAt);
  });

  /** The starting turn not loaded yet, and the running one's copy loaded. */
  async function openBeforeStartLoads() {
    const messages = [...helperChat("drawn"), ...sends(80, 30)];
    const chat = focusedChat(messages, LAST_COPY_MESSAGE);
    const opened = await openWithHelper({
      ...allLoaded(messages),
      runningMessageId: LAST_COPY_MESSAGE,
      focusedTailFrom: ordinalIn(chat, "message-before-copy-1"),
    });
    return { ...opened, target: ordinalIn(opened.focused, HELPER_ROW) };
  }

  it("lands on the loaded turn when the row the host names does not load", async () => {
    const { session, target } = await openBeforeStartLoads();
    locate = () => startAt(target);
    await pressHelper();
    expect(
      session.rangeRequests.some(
        (request) =>
          request.fromOrdinal <= target && request.toOrdinal >= target,
      ),
    ).toBe(true);
    expect(highlighted()).toBe(0);

    await advanceLegendListTime(HELD_ROW_WAIT_MS);
    await settleLegendList();

    expectLandedOn(LAST_COPY_ROW);
  });

  it("gives the row the host names late its own time to load", async () => {
    const { focused, session, target } = await openBeforeStartLoads();
    const answer = heldAnswer();
    await pressHelper();
    await advanceLegendListTime(0.7 * HELD_ROW_WAIT_MS);
    answer(startAt(target));
    await advanceLegendListTime(0.7 * HELD_ROW_WAIT_MS);
    expect(highlighted()).toBe(0);

    await serveRanges(session, focused);

    expectLandedOn(HELPER_ROW);
  });

  it("still waits for a slow host when no loaded turn holds the card", async () => {
    const { focused } = await openWithHelper(allLoaded(helperChat("drawn")));
    const answer = heldAnswer();
    const before = scrollTop();
    await pressHelper();
    await advanceLegendListTime(5 * HELD_ROW_WAIT_MS);
    expect(scrollTop()).toBe(before);

    answer(startAt(ordinalIn(focused, HELPER_ROW)));
    await settleLegendList();

    expectLandedOn(HELPER_ROW);
  });

  function detailedStream(): PagedStream {
    const full = streams.at(1);
    if (full === undefined) throw new Error("expected the Detailed stream");
    return full;
  }

  async function openDetailedWithHelper(fromRowId: string): Promise<{
    readonly detailed: PagedChat;
    readonly full: PagedStream;
  }> {
    const messages = helperChat("hidden");
    const detailed = detailedChat(messages);
    await openWithHelper({
      ...allLoaded(messages),
      detailedTailFrom: ordinalIn(detailed, fromRowId),
    });
    await showDetailed();
    return { detailed, full: detailedStream() };
  }

  async function pressLocateAndServeInDetailed(
    fromRowId: string,
  ): Promise<void> {
    const { detailed, full } = await openDetailedWithHelper(fromRowId);
    const target = ordinalIn(detailed, HELPER_ROW);
    locate = () => ({
      found: true,
      ordinal: target,
      epoch: detailed.epoch,
    });

    await pressHelper();

    expectAskedOnlyInDetailed();
    expect(
      full.rangeRequests.some(
        (request) =>
          request.fromOrdinal <= target && request.toOrdinal >= target,
      ),
    ).toBe(true);
    await serveRanges(full, detailed);
    await settleLegendList();

    expectLandedOn(HELPER_ROW);
  }

  it("asks the host in Detailed and lands on the starting turn when no holder is loaded", async () => {
    await pressLocateAndServeInDetailed("assistant:turn-message-send-60");
  });

  it("asks the host in Detailed and opens the card on the starting turn when only later copies are loaded", async () => {
    await pressLocateAndServeInDetailed(AFTER_HELPER);

    expect(
      useSubagentOpenStore
        .getState()
        .openIds.has(
          scopedChatOpenId(CHAT_ARTIFACT.instanceId, HELPER_ITEM.blockId),
        ),
    ).toBe(true);
  });

  it("lands on the starting turn in Detailed without asking the host when all earlier rows are loaded", async () => {
    await openDetailedWithHelper("message-opening");

    await pressHelper();

    expect(locateRequests).toEqual([]);
    expectLandedOn(HELPER_ROW);
  });

  it.each([
    { name: "none of that turn is loaded", loadedFrom: AFTER_HELPER },
    { name: "only that part is loaded", loadedFrom: STEERED_HELPER_ROW },
  ])(
    "lands in Detailed on the part of a steered turn that started the helper when $name",
    async ({ loadedFrom }) => {
      const messages = helperChat("steered");
      const detailed = detailedChat(messages);
      const target = ordinalIn(detailed, STEERED_HELPER_ROW);
      await openWithHelper({
        ...allLoaded(messages),
        detailedTailFrom: ordinalIn(detailed, loadedFrom),
      });
      await showDetailed();
      locate = () => ({ found: true, ordinal: target, epoch: detailed.epoch });

      await pressHelper();

      expectAskedOnlyInDetailed();
      await serveRanges(detailedStream(), detailed);
      await settleLegendList();
      expectLandedOn(STEERED_HELPER_ROW);
    },
  );

  it("asks the host in Detailed when the loaded card is of more work the helper was given", async () => {
    const messages = [
      ...helperChat("hidden"),
      assistantRecord("message-more-work", 200, [
        helperBlock("Check the notes again", 200),
      ]),
      ...sends(120, 30),
    ];
    const detailed = detailedChat(messages);
    const target = ordinalIn(detailed, HELPER_ROW);
    await openWithHelper({
      ...allLoaded(messages),
      detailedTailFrom: ordinalIn(detailed, "assistant:turn-message-more-work"),
    });
    await showDetailed();
    locate = () => ({ found: true, ordinal: target, epoch: detailed.epoch });

    await pressHelper();

    expectAskedOnlyInDetailed();
    await serveRanges(detailedStream(), detailed);
    await settleLegendList();
    expectLandedOn(HELPER_ROW);
  });

  it("lands on the first loaded copy in Detailed when the host stays silent", async () => {
    await openDetailedWithHelper(AFTER_HELPER);
    heldAnswer();
    await pressHelper();
    expectAskedOnlyInDetailed();
    expect(highlighted()).toBe(0);

    await advanceLegendListTime(HELD_ROW_WAIT_MS);
    await settleLegendList();

    expectLandedOn("assistant:turn-message-copy-1");
  });

  it("asks the host in Detailed and falls back to the first loaded copy when the host cannot locate it", async () => {
    await openDetailedWithHelper(AFTER_HELPER);
    locate = () => ({ found: false });

    await pressHelper();

    expectAskedOnlyInDetailed();
    expectLandedOn("assistant:turn-message-copy-1");
  });

  it.each([
    { name: "a later turn running", runningMessageId: LAST_COPY_MESSAGE },
    { name: "no turn running", runningMessageId: null },
  ])(
    "asks Detailed and lands on the starting turn when switched before Focused answers, with $name",
    async ({ runningMessageId }) => {
      const messages = helperChat("hidden");
      const detailed = detailedChat(messages);
      const target = ordinalIn(detailed, HELPER_ROW);
      await openWithHelper({
        ...allLoaded(messages),
        runningMessageId,
        detailedTailFrom: ordinalIn(detailed, AFTER_HELPER),
      });
      locate = (request) =>
        request.focused === undefined
          ? { found: true, ordinal: target, epoch: detailed.epoch }
          : new Promise(() => undefined);

      await pressHelper();

      expectAskedInFocused();
      expect(highlighted()).toBe(0);

      await showDetailed();
      const full = detailedStream();
      expectAskedInDetailed();
      expect(
        full.rangeRequests.some(
          (request) =>
            request.fromOrdinal <= target && request.toOrdinal >= target,
        ),
      ).toBe(true);
      await serveRanges(full, detailed);
      await settleLegendList();

      expectLandedOn(HELPER_ROW);
    },
  );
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
