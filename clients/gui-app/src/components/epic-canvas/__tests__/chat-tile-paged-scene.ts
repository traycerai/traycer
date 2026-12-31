/**
 * The chat tile on a bot's chat of thirty rows, over a host that sends its rows
 * a page at a time, and how a test reads what the tile draws.
 */
import { act, screen, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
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
import {
  evictChatTabStateForEpic,
  saveChatTabState,
} from "@/stores/chats/chat-tab-state-cache";
import { emitOpeningText } from "@/stores/chats/__tests__/opening-text-frames";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import type { ChatRowsAhead } from "@/stores/epics/open-epic/chats-ahead";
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
  renderPrewarmedTile,
  resetQueueEditTileTest,
} from "./chat-tile-queue-edit-harness";

export const ROWS = 30;
export const NEWEST = ROWS - 1;
export const rowId = (ordinal: number): string => `message-${String(ordinal)}`;

/** One subscription of the tile's. */
export interface TileStream extends PagedStream {
  /** What the tile sent on it. */
  readonly sent: ChatSubscribeClientFrame[];
}

/** Every subscription since {@link resetPagedTileTest}. */
export const streams: TileStream[] = [];
export const requestResnapshot = vi.fn();
let releaseRecordList: () => void = () => undefined;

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

/**
 * The tile on a chat that is a bot's from its first frame, once its host has
 * taken its subscription and has sent nothing yet.
 */
export function openPagedTile(): Promise<TileStream> {
  return openTile(true, null);
}

/** {@link openPagedTile}, of a task that has not said yet which chats it has. */
export function openUnlistedTile(): Promise<TileStream> {
  return openTile(false, null);
}

export function openWrappedTile(
  wrap: (tile: React.ReactNode) => React.ReactNode,
): Promise<TileStream> {
  return openTile(false, wrap);
}

async function openTile(
  listed: boolean,
  wrap: ((tile: React.ReactNode) => React.ReactNode) | null,
): Promise<TileStream> {
  __setChatStreamClientFactoryForTests((_epicId, _chatId, callbacks) => {
    const stream: TileStream = { callbacks, rangeRequests: [], sent: [] };
    streams.push(stream);
    const client: ChatStreamClientHandle = {
      sendAction: (frame) => {
        stream.sent.push(frame);
      },
      sameTurnSteeringProtocolSupported: () => true,
      queuedWorktreeIntentProtocolSupported: () => true,
      accessPublicationProtocolSupported: () => true,
      focusedIndexProtocolSupported: () => true,
      spokenSendProtocolSupported: () => true,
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
  if (listed) {
    noteNewTaskBot(CHAT_ARTIFACT.hostId, EPIC_ID, CHAT_ARTIFACT.id);
    renderChatTile();
  } else {
    renderPrewarmedTile(wrap);
  }
  await waitFor(() => {
    expect(__getOpenEpicRegistryForTests().get(EPIC_ID)).not.toBeNull();
  });
  if (listed) publishBot({ version: 1, state: "new" }, 2);
  await waitFor(() => {
    expect(streams).toHaveLength(1);
  });
  connect(streams[0]);
  return streams[0];
}

export function connect(stream: PagedStream): void {
  act(() => {
    stream.callbacks.onConnectionStatus("open", null, null, null);
  });
}

/** `chat` ahead of its snapshot, with its index; rows below `tailFrom` are not in it. */
export function emitTextAhead(
  stream: PagedStream,
  chat: PagedChat,
  tailFrom: number,
  taskChats: ChatRowsAhead,
): void {
  const { callbacks, rangeRequests } = stream;
  const ahead: PagedStream = {
    rangeRequests,
    callbacks: {
      ...callbacks,
      onWindowedSnapshot: (frame) =>
        emitOpeningText(callbacks, frame, taskChats),
    },
  };
  emitPaged(ahead, chat, tailFrom, []);
}

/** The wait for rows, before the tile has a list to lay out. */
export function waitForRows(): Element | null {
  return document.querySelector(
    `[data-testid="chat-tile-pre-content-${CHAT_ARTIFACT.id}"]`,
  );
}

/** Any wait before the chat shows, also with its list laid out behind. */
export function loadingState(): Element | null {
  return document.querySelector(
    `[data-testid="chat-tile-pre-content-${CHAT_ARTIFACT.id}"], [data-testid="chat-tile-preparing"]`,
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

/** The person left one view of the chat scrolled up, with the row `ordinal` on top. */
export function leaveAt(view: "focused" | "detailed", ordinal: number): void {
  const scope = view === "focused" ? "courier:" : "";
  saveChatTabState({
    identity: {
      tileInstanceId: `${scope}${CHAT_ARTIFACT.instanceId}`,
      epicId: EPIC_ID,
      chatId: `${scope}${CHAT_ARTIFACT.id}`,
      hostId: CHAT_ARTIFACT.hostId,
    },
    mode: "free-scrolling",
    anchorMessageId: rowId(ordinal),
    anchorRowKey: rowId(ordinal),
    anchorIndex: ordinal,
    offset: 0,
  });
}

/** Before each case: a Focused view that is at rest, and no subscription. */
export function resetPagedTileTest(): void {
  resetQueueEditTileTest();
  evictChatTabStateForEpic(EPIC_ID);
  hostState.turnRunning = false;
  setCourierDetailedView(CHAT_ARTIFACT.id, false);
  // The height of the thirty rows, so the list opens where a real one would.
  setLegendListScrollContainerScrollHeightOverride(2_700);
  requestResnapshot.mockClear();
  streams.length = 0;
}

export function cleanUpPagedTileTest(): void {
  releaseRecordList();
  clearNewTaskBots();
  cleanUpQueueEditTileTest();
}
