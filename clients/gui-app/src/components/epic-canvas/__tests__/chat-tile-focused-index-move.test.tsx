/**
 * A bot moved to this computer before the destination has sent anything: the
 * rows carried from a Focused window are reduced copies, so only the Focused
 * view draws them.
 */
import "./chat-tile-queue-edit-stubs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import {
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { forgetChatCreatedHere } from "@/lib/bots-in-tasks/created-here";
import {
  beginChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { __setChatStreamClientFactoryForTests } from "@/lib/registries/chat-session-registry";
import type { ChatStreamClientHandle } from "@/stores/chats/chat-session-store";
import { evictChatTabStateForEpic } from "@/stores/chats/chat-tab-state-cache";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import {
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  windowInIndex,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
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
  HIDDEN_READ,
  mixedTurn,
  skeletonOf,
  wheelTo,
  type PagedChat,
  type PagedStream,
} from "./chat-tile-focused-jump-scene";

const CARRIED_TEXT = "Sent as send-mixed.";
const FOCUSED_EPOCH = 7;
/** The session's subscription first, then the Detailed view's once opened. */
const streams: PagedStream[] = [];

const FULL: ReadonlyArray<Message> = around(mixedTurn());

/** The records as the Focused index serves them: hidden blocks gone. */
function reduced(messages: ReadonlyArray<Message>): Message[] {
  return messages.map((message) =>
    message.role === "assistant"
      ? {
          ...message,
          blocks: message.blocks.filter(
            (block) => block.type !== "tool_call" || block.toolName !== "Read",
          ),
        }
      : message,
  );
}

function focusedChat(): PagedChat {
  const messages = reduced(FULL);
  return {
    messages,
    skeleton: skeletonOf(messages).map((entry) => ({
      ...entry,
      focusedClass: "drawn" as const,
    })),
    epoch: FOCUSED_EPOCH,
    focused: true,
  };
}

function detailedChat(): PagedChat {
  return {
    messages: FULL,
    skeleton: skeletonOf(FULL),
    epoch: 1,
    focused: false,
  };
}

/** The source's window of `chat`, every row loaded. */
function windowOf(chat: PagedChat): TranscriptWindow {
  const empty = windowInIndex(
    emptyTranscriptWindow(),
    chat.focused ? { ruleVersion: BOTS_VIEW_RULE_VERSION } : undefined,
  );
  const seated = applyWindowedSnapshot(
    empty,
    {
      epoch: chat.epoch,
      rowCount: chat.skeleton.length,
      indexRevision: null,
      tail: {
        fromOrdinal: 0,
        rowIds: chat.skeleton.map((row) => row.rowId),
        messages: [...chat.messages],
        events: [],
      },
    },
    null,
    null,
  );
  return applySkeletonChunk(seated, {
    epoch: chat.epoch,
    fromOrdinal: 0,
    entries: [...chat.skeleton],
    isFinal: true,
  });
}

/** The tile on the destination, which has sent nothing, mid-move. */
async function renderMidMove(carried: PagedChat): Promise<void> {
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
  forgetChatCreatedHere(CHAT_ARTIFACT.id);
  renderChatTile();
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  publishBot({ version: 1, state: "new" }, 2);
  act(() => {
    forgetChatCreatedHere(CHAT_ARTIFACT.id);
  });
  await settleLegendList();
  act(() => {
    beginChatLiveMove({
      epicId: EPIC_ID,
      chatId: CHAT_ARTIFACT.id,
      sourceHostId: "host-source",
      targetHostId: CHAT_ARTIFACT.hostId,
      targetLabel: "Studio",
      ownerUserId: "owner-1",
      carriedMessages: carried.messages,
      carriedTranscriptWindow: windowOf(carried),
      retry: null,
    });
  });
  await settleLegendList();
  setLegendListScrollContainerScrollHeightOverride(3_000);
  await settleLegendList();
}

async function pressEye(): Promise<void> {
  act(() => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
  });
  await settleLegendList();
}

/** The destination answers one of its subscriptions with `chat`. */
async function deliver(index: number, chat: PagedChat): Promise<void> {
  const stream = streams.at(index);
  if (stream === undefined) {
    throw new Error(`expected subscription ${String(index)}`);
  }
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
  });
  emitPaged(stream, chat, 0, []);
  await settleLegendList();
}

function bubbles(): number {
  return screen.queryAllByTestId("courier-bubble-line").length;
}

function hiddenCall(): Element | null {
  return document.querySelector(
    `[data-layout-instance="activity:${HIDDEN_READ}"]`,
  );
}

function expectFocusedOnScreen(): void {
  expect(bubbles()).toBeGreaterThan(0);
  expect(screen.getByText(CARRIED_TEXT)).toBeTruthy();
}

/** Detailed's own rows, the hidden call among them. */
async function expectDetailedOnScreen(): Promise<void> {
  expect(bubbles()).toBe(0);
  // Here a list that mounts at its end with every row draws none before it is
  // scrolled.
  await wheelTo(0);
  expect(hiddenCall()).not.toBeNull();
}

beforeEach(() => {
  resetQueueEditTileTest();
  evictChatTabStateForEpic(EPIC_ID);
  hostState.turnRunning = false;
  useToolOpenStore.setState({ openIds: new Set() });
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  streams.length = 0;
});
afterEach(() => {
  cleanUpQueueEditTileTest();
  resetChatLiveMovesForTests();
});

describe("a move in progress and the two views", () => {
  it("keeps the carried Focused rows on screen after the eye, until Detailed has its own", async () => {
    await renderMidMove(focusedChat());
    expectFocusedOnScreen();

    await pressEye();
    expectFocusedOnScreen();

    await deliver(0, focusedChat());
    expectFocusedOnScreen();

    await deliver(1, detailedChat());
    await expectDetailedOnScreen();
  });

  it("draws the carried Focused rows in Focused when the tile mounts wanting Detailed", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    await renderMidMove(focusedChat());
    expectFocusedOnScreen();

    await deliver(0, focusedChat());
    expectFocusedOnScreen();

    await deliver(1, detailedChat());
    await expectDetailedOnScreen();
  });

  it("replaces the list at once on the eye when the carried rows are whole", async () => {
    await renderMidMove(detailedChat());
    expectFocusedOnScreen();

    await pressEye();

    await expectDetailedOnScreen();
  });

  it("draws Detailed from carried whole rows when the tile mounts wanting it", async () => {
    setCourierDetailedView(CHAT_ARTIFACT.id, true);
    await renderMidMove(detailedChat());

    await expectDetailedOnScreen();
  });
});
