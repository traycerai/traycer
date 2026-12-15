import {
  act,
  cleanup,
  fireEvent,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COURIER_PERSON_RECIPIENT,
  botGreetingMessageId,
} from "@traycer/protocol/host/courier/constants";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/roles";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatLoadRangeRequest,
  ChatTranscriptDerived,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { getProcessMemoryRuntime } from "@/stores/replica-memory/process-memory-accountant";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import { hydratedRecords } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  BOT,
  EPIC_ID,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  sceneIdentity,
  scrollAwayFromEnd,
  settle,
} from "./chat-messages-old-history-helpers";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

vi.mock("@/stores/epics/canvas/tile-instance-liveness", () => ({
  isEpicCanvasTileInstanceLive: () => true,
}));

beforeEach(installOldHistoryEnvironment);

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
});

/**
 * The bots view over the REAL session store, with its real rows: the list's viewport report goes
 * to the store, the store plans and asks for what the list shows, and the
 * host's answers come back through the store's own range handling. The claim
 * in each case is what the store is asked to load, and what then is drawn.
 */

const CHAT_ID = BOT;
const OWNER_ID = "owner-bots";
const HOST_ID = "host-bots";

const DISPLAY_CONTEXT: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Bot",
    providerLabel: "Claude",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function person(messageId: string, timestamp: number): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: doc(messageId),
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  };
}

/** A person's reaction (or, with `null`, the clearing of one) to the bot's send. */
function reactionRecord(
  messageId: string,
  emoji: "👍" | null,
  timestamp: number,
): Message {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: OWNER_ID },
    message: {
      kind: "user",
      content: personReactionContent({
        emoji,
        onMessageId: "assistant:greeted",
        onBlockId: "send-greeted",
      }),
      browserAnnotations: [],
    },
    timestamp,
    sessionAnchor: null,
  };
}

const SEND = {
  receiverAgentId: COURIER_PERSON_RECIPIENT,
  message: "All done.",
  responseId: null,
  expectReply: false,
};

/** A finished bot turn whose one tool call sends the person a message. */
function sendTurn(turnId: string, timestamp: number): Message {
  return {
    role: "assistant",
    messageId: `m-${turnId}`,
    turnId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "bot",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "tool_call",
        blockId: `send-${turnId}`,
        status: "completed",
        timestamp,
        parentBlockId: null,
        toolName: "mcp__traycer_a2a__traycer_send_message",
        inputSummary: null,
        inputDetail: null,
        taskTodoItems: null,
        error: null,
        agentMessageSend: SEND,
        agentMessageReceipt: null,
        agentMessageDelivery: null,
        botSendReceipt: null,
        managedCommand: null,
        sandbox: null,
        artifact: null,
        mcpApp: null,
        feedbackDraft: null,
        progress: null,
        backgroundOutput: null,
        startedAt: timestamp,
        endedAt: timestamp + 1,
        backgroundTask: null,
        stopped: false,
        imageResults: [],
        request: null,
      },
    ],
    startedAt: timestamp,
    timestamp,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/** A finished bot turn that only wrote to itself, which the bots view hides. */
function silentTurn(turnId: string, timestamp: number): Message {
  const base = sendTurn(turnId, timestamp);
  if (base.role !== "assistant") throw new Error("expected an assistant row");
  return {
    ...base,
    blocks: [
      {
        type: "text",
        blockId: `text-${turnId}`,
        status: "completed",
        timestamp,
        text: "Thinking it over.",
        providerNotice: null,
      },
    ],
  };
}

function personEntry(
  rowId: string,
  createdAt: number,
  extra: Partial<RowSkeletonEntry>,
): RowSkeletonEntry {
  return {
    rowId,
    createdAt,
    role: "user",
    byteLength: 64,
    bodyDigest: `d-${rowId}`,
    preview: rowId,
    ...extra,
  };
}

function turnEntry(
  turnId: string,
  createdAt: number,
  bodyDigest: string,
): RowSkeletonEntry {
  return {
    rowId: `assistant:${turnId}`,
    createdAt,
    role: "assistant",
    byteLength: 64,
    bodyDigest,
  };
}

interface Opened {
  readonly handle: ChatSessionStoreHandle;
  readonly requests: ChatLoadRangeRequest[];
  callbacks(): ChatStreamCallbacks;
}

function openStore(): Opened {
  const requests: ChatLoadRangeRequest[] = [];
  let callbacks: ChatStreamCallbacks | null = null;
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: OWNER_ID,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, next) => {
      callbacks = next;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: (request) => {
          requests.push(request);
        },
        requestResnapshot: () => undefined,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    requests,
    callbacks: () => {
      if (callbacks === null) throw new Error("no stream callbacks");
      return callbacks;
    },
  };
}

const DERIVED: ChatTranscriptDerived = {
  latestAssistantUsage: null,
  pinnedTodo: null,
  pinnedTaskTodoItems: [],
  latestForkableAssistantMessageId: null,
  restorableSetupInterruption: null,
  interviewAnswerability: [],
  latestAssistantAuthFailureTurnKey: null,
  setupCardWindows: [],
};

function snapshot(input: {
  readonly rowCount: number;
  readonly tailFromOrdinal: number;
  readonly tail: readonly Message[];
  readonly epoch?: number;
}): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: OWNER_ID,
        hostId: HOST_ID,
        title: "Bot",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        lastDeliveredRolesDigest: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: OWNER_ID, canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: input.epoch ?? 1,
      rowCount: input.rowCount,
      indexRevision: null,
      tail: {
        fromOrdinal: input.tailFromOrdinal,
        rowIds: input.tail.map((record) =>
          record.role === "assistant"
            ? `assistant:${record.turnId ?? record.messageId}`
            : record.messageId,
        ),
        messages: [...input.tail],
        events: [],
      },
      derived: DERIVED,
    },
  };
}

function skeletonChunk(
  entries: readonly RowSkeletonEntry[],
): Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0] {
  return skeletonChunkAt(1, entries);
}

function skeletonChunkAt(
  epoch: number,
  entries: readonly RowSkeletonEntry[],
): Parameters<ChatStreamCallbacks["onSkeletonChunk"]>[0] {
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch,
      fromOrdinal: 0,
      entries: [...entries],
      isFinal: true,
    },
  };
}

/** The bots view over the store: the list reports to it and is fed from it. */
function mountOverStore(opened: Opened): () => Promise<void> {
  const store = opened.handle.store;
  const rendered = (): readonly ChatMessage[] => {
    const state = store.getState();
    const { messages, events, rowContext } = hydratedRecords(
      state.transcriptWindow,
    );
    return renderHook(() =>
      useRenderedMessages(
        {
          epicId: EPIC_ID,
          ownerId: CHAT_ID,
          ownerKind: "chat",
          viewTabId: "tab-1",
          messages,
          events,
          rowContext,
          pendingUserMessages: [],
          withdrawnMessageId: null,
          liveAssistantMessage: state.liveAssistantMessage,
          activeTurn: null,
          runStatus: "idle",
          setupCardWindows: [],
        },
        DISPLAY_CONTEXT,
      ),
    ).result.current;
  };
  const view = mount({
    ...scene(null, rendered()),
    transcriptWindow: store.getState().transcriptWindow,
    readerSession: opened.handle,
    onVisibleOrdinalRangeChange: (range) =>
      store.getState().reportVisibleTranscriptRange(range),
  });
  // The store changes while the list renders (its viewport report); the list
  // is fed again after, never from inside that render.
  let stale = false;
  store.subscribe(() => {
    stale = true;
  });
  return async () => {
    for (let round = 0; round < 10 && stale; round += 1) {
      stale = false;
      const messages = rendered();
      act(() => {
        view.update({
          messages,
          transcriptWindow: store.getState().transcriptWindow,
        });
      });
      await settle();
    }
  };
}

function answer(
  opened: Opened,
  request: ChatLoadRangeRequest,
  rowIds: readonly string[],
  messages: readonly Message[],
): void {
  answerAt({ epoch: 1, opened, request, rowIds, messages });
}

function answerAt(input: {
  readonly epoch: number;
  readonly opened: Opened;
  readonly request: ChatLoadRangeRequest;
  readonly rowIds: readonly string[];
  readonly messages: readonly Message[];
}): void {
  const { epoch, opened, request, rowIds, messages } = input;
  act(() => {
    opened.callbacks().onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range: {
        requestId: request.requestId,
        epoch,
        fromOrdinal: request.fromOrdinal,
        rowIds: [...rowIds],
        incompleteRowIds: [],
        messages: [...messages],
        events: [],
        rowContext: {},
        reachedStart: request.fromOrdinal === 0,
        reachedEnd: false,
      },
    });
  });
}

/** The requests the store sent from `since` on. */
function requestsSince(
  opened: Opened,
  since: number,
): readonly ChatLoadRangeRequest[] {
  return opened.requests.slice(since);
}

function asksFor(opened: Opened, since: number, ordinal: number): boolean {
  return requestsSince(opened, since).some(
    (request) => request.fromOrdinal <= ordinal && ordinal <= request.toOrdinal,
  );
}

describe("the bots view over the session store", () => {
  it("asks for a send to the person that a turn's transient live copy missed, and draws it once loaded", async () => {
    const opened = openStore();
    const callbacks = opened.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      snapshot({
        rowCount: 3,
        tailFromOrdinal: 0,
        tail: [person("p-0", 1), person("p-1", 2)],
      }),
    );
    // A turn runs, writes a text and starts a send whose completion never
    // arrives, then ends: the store keeps its live copy, which is silent.
    callbacks.onTurnStateChanged({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      runStatus: "running",
      activeTurn: {
        agentMode: "regular",
        sameTurnSteeringSupported: false,
        turnId: "first-send",
        status: "running",
        harnessId: "claude",
        model: "m",
        profileId: null,
        userMessageId: "p-1",
        startedAt: 5,
        updatedAt: 5,
        reasoningEffort: null,
        serviceTier: null,
      },
      turnInProgress: true,
      sendWouldQueue: false,
    });
    callbacks.onBlockDelta({
      kind: "blockDelta",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      event: {
        type: "text.delta",
        blockId: "live-text",
        timestamp: 6,
        delta: "Thinking.",
      },
    });
    callbacks.onTurnStateChanged({
      kind: "turnStateChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      runStatus: "idle",
      activeTurn: null,
      turnInProgress: false,
      sendWouldQueue: false,
    });
    callbacks.onSkeletonChunk(
      skeletonChunk([
        personEntry("p-0", 1, {}),
        personEntry("p-1", 2, {}),
        turnEntry("first-send", 5, "d-first-send-live"),
      ]),
    );
    expect(
      opened.handle.store
        .getState()
        .transcriptWindow.liveMessages.map((message) => message.messageId),
    ).toEqual(["transient-live-assistant:first-send"]);
    const refresh = mountOverStore(opened);

    // A bounded snapshot serves only the silent turn that follows, and a
    // non-echo update advertises the finished send at ordinal 2.
    const mark = opened.requests.length;
    act(() => {
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount: 4,
          tailFromOrdinal: 3,
          tail: [silentTurn("silent", 8)],
        }),
      );
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: 4,
        indexRevision: 1,
        changes: [
          { type: "appended", entries: [turnEntry("silent", 8, "d-silent")] },
          {
            type: "updated",
            entries: [
              { ordinal: 2, entry: turnEntry("first-send", 5, "d-first-send") },
            ],
          },
        ],
      });
    });
    await refresh();

    expect(asksFor(opened, mark, 2)).toBe(true);
    const request = requestsSince(opened, mark).findLast(
      (candidate) => candidate.fromOrdinal <= 2 && 2 <= candidate.toOrdinal,
    );
    if (request === undefined) throw new Error("no request for ordinal 2");
    // The host serves what was asked for, of the first three rows.
    const stored: ReadonlyArray<readonly [string, Message]> = [
      ["p-0", person("p-0", 1)],
      ["p-1", person("p-1", 2)],
      ["assistant:first-send", sendTurn("first-send", 5)],
    ];
    const served = stored.slice(
      request.fromOrdinal,
      Math.min(request.toOrdinal, 2) + 1,
    );
    answer(
      opened,
      request,
      served.map(([rowId]) => rowId),
      served.map(([, record]) => record),
    );
    await refresh();

    expect(screen.queryByText("All done.")).not.toBeNull();
    opened.handle.dispose();
  });

  it("does not ask for a person's reaction that is not loaded, and draws nothing for it", async () => {
    const opened = openStore();
    const callbacks = opened.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      snapshot({
        rowCount: 2,
        tailFromOrdinal: 0,
        tail: [person("p-0", 1), sendTurn("send-1", 3)],
      }),
    );
    callbacks.onSkeletonChunk(
      skeletonChunk([personEntry("p-0", 1, {}), turnEntry("send-1", 3, "d-s")]),
    );
    const refresh = mountOverStore(opened);

    // The person reacts to the bot's send; a silent turn follows. Only the
    // silent turn is served, so the reaction at ordinal 2 is not loaded.
    const mark = opened.requests.length;
    act(() => {
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount: 4,
          tailFromOrdinal: 3,
          tail: [silentTurn("silent", 8)],
        }),
      );
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: 4,
        indexRevision: 1,
        changes: [
          {
            type: "appended",
            entries: [
              personEntry("m-react", 4, { personReaction: true }),
              turnEntry("silent", 8, "d-silent"),
            ],
          },
        ],
      });
    });
    await refresh();

    // The reaction is a mark, not a row: it keeps no placeholder, so the list
    // never asks for it.
    expect(asksFor(opened, mark, 2)).toBe(false);
    await refresh();

    expect(document.querySelector('[data-message-id="m-react"]')).toBeNull();
    opened.handle.dispose();
  });
});

describe("a new bot's greeting, then a peer's message the bots view hides, then a failed reply", () => {
  const GREETING_ID = botGreetingMessageId(CHAT_ID);

  /** A message an agent sent into the chat. */
  function agentUserMessage(input: {
    readonly messageId: string;
    readonly agentId: string;
    readonly text: string;
    readonly timestamp: number;
  }): Message {
    return {
      role: "user",
      messageId: input.messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: input.agentId,
        displayName: input.agentId,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      message: {
        kind: "agent",
        content: doc(input.text),
        fromAgentId: input.agentId,
        senderTitle: null,
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
      timestamp: input.timestamp,
      sessionAnchor: null,
    };
  }

  function greetingInstruction(): Message {
    return agentUserMessage({
      messageId: GREETING_ID,
      agentId: TRAYCER_SYSTEM_SENDER_AGENT_ID,
      text: "Greet the person.",
      timestamp: 1,
    });
  }

  function peerMessage(): Message {
    return agentUserMessage({
      messageId: "peer-msg",
      agentId: "peer-agent",
      text: "A peer's message",
      timestamp: 4,
    });
  }

  /** A bot turn with internal prose that ended on a failure. */
  function failedTurn(): Message {
    const base = silentTurn("failed", 6);
    if (base.role !== "assistant") throw new Error("expected an assistant row");
    return {
      ...base,
      blocks: [
        ...base.blocks,
        {
          type: "error",
          blockId: "error-failed",
          status: "completed",
          timestamp: 7,
          message: "provider blew up",
          recoverable: false,
          code: null,
          failure: null,
        },
      ],
    };
  }

  function agentEntry(rowId: string, createdAt: number): RowSkeletonEntry {
    return personEntry(rowId, createdAt, { sentByAgent: true });
  }

  /** The greeting and its successful turn are loaded and drawn. */
  function openGreeted(): { opened: Opened; refresh: () => Promise<void> } {
    const opened = openStore();
    const callbacks = opened.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      snapshot({
        rowCount: 2,
        tailFromOrdinal: 0,
        tail: [greetingInstruction(), sendTurn("greeted", 3)],
      }),
    );
    callbacks.onSkeletonChunk(
      skeletonChunk([
        agentEntry(GREETING_ID, 1),
        turnEntry("greeted", 3, "d-greeted"),
      ]),
    );
    return { opened, refresh: mountOverStore(opened) };
  }

  /** A same-epoch snapshot whose tail holds only the failed turn at ordinal
   *  3, and the whole index: ordinal 2, the peer's message, stays cold. */
  function refreshWithOnlyTheFailedTurn(opened: Opened): void {
    const callbacks = opened.callbacks();
    act(() => {
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount: 4,
          tailFromOrdinal: 3,
          tail: [failedTurn()],
        }),
      );
      callbacks.onSkeletonChunk(
        skeletonChunk([
          agentEntry(GREETING_ID, 1),
          turnEntry("greeted", 3, "d-greeted"),
          agentEntry("peer-msg", 4),
          turnEntry("failed", 6, "d-failed"),
        ]),
      );
    });
  }

  async function expectPeerRowLoadsAndErrorShows(
    opened: Opened,
    refresh: () => Promise<void>,
    mark: number,
  ): Promise<void> {
    await refresh();
    // Until the peer's message loads, the failure reads as the greeting's.
    expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
    expect(asksFor(opened, mark, 2)).toBe(true);
    const request = requestsSince(opened, mark).findLast(
      (candidate) => candidate.fromOrdinal <= 2 && 2 <= candidate.toOrdinal,
    );
    if (request === undefined) throw new Error("no request for ordinal 2");
    const stored: ReadonlyArray<readonly [string, Message]> = [
      [GREETING_ID, greetingInstruction()],
      ["assistant:greeted", sendTurn("greeted", 3)],
      ["peer-msg", peerMessage()],
    ];
    const served = stored.slice(
      request.fromOrdinal,
      Math.min(request.toOrdinal, 2) + 1,
    );
    answer(
      opened,
      request,
      served.map(([rowId]) => rowId),
      served.map(([, record]) => record),
    );
    await refresh();

    // The error is the failed turn's own, not the greeting's: it shows, and
    // the peer's message that told the two apart is not drawn itself.
    expect(screen.queryByText("The bot couldn't reply.")).not.toBeNull();
    expect(document.querySelector('[data-message-id="peer-msg"]')).toBeNull();
  }

  it("asks for the peer's message after a plain refresh, so the failed reply shows", async () => {
    const { opened, refresh } = openGreeted();
    const mark = opened.requests.length;

    refreshWithOnlyTheFailedTurn(opened);

    await expectPeerRowLoadsAndErrorShows(opened, refresh, mark);
    opened.handle.dispose();
  });

  it("asks for it after the stream drops and resumes, so the failed reply shows", async () => {
    const { opened, refresh } = openGreeted();
    const mark = opened.requests.length;

    act(() => {
      opened.callbacks().onConnectionStatus("reconnecting", null, null, null);
    });
    act(() => {
      opened.callbacks().onConnectionStatus("open", null, null, null);
    });
    refreshWithOnlyTheFailedTurn(opened);

    await expectPeerRowLoadsAndErrorShows(opened, refresh, mark);
    opened.handle.dispose();
  });

  describe("then the person's reaction to the greeting, then a failed reply", () => {
    const REACTION_ID = "m-react";

    function reactionEntry(): RowSkeletonEntry {
      return personEntry(REACTION_ID, 4, { personReaction: true });
    }

    const EMOJI = [
      ["a reaction", "👍"],
      ["a clear", null],
    ] as const;

    it.each(EMOJI)(
      "draws the failed reply when %s is loaded",
      async (_name, emoji) => {
        const opened = openStore();
        const callbacks = opened.callbacks();
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(
          snapshot({
            rowCount: 4,
            tailFromOrdinal: 0,
            tail: [
              greetingInstruction(),
              sendTurn("greeted", 3),
              reactionRecord(REACTION_ID, emoji, 4),
              failedTurn(),
            ],
          }),
        );
        callbacks.onSkeletonChunk(
          skeletonChunk([
            agentEntry(GREETING_ID, 1),
            turnEntry("greeted", 3, "d-greeted"),
            reactionEntry(),
            turnEntry("failed", 6, "d-failed"),
          ]),
        );
        const refresh = mountOverStore(opened);
        await refresh();

        // The reaction ended the greeting's turn: the error is the failed
        // turn's own, and the reaction itself is not drawn.
        expect(screen.queryByText("The bot couldn't reply.")).not.toBeNull();
        expect(
          document.querySelector(`[data-message-id="${REACTION_ID}"]`),
        ).toBeNull();
        opened.handle.dispose();
      },
    );

    it.each(EMOJI)(
      "loads %s known by its entry only, and then draws the failed reply",
      async (_name, emoji) => {
        const { opened, refresh } = openGreeted();
        const mark = opened.requests.length;
        const callbacks = opened.callbacks();
        act(() => {
          callbacks.onWindowedSnapshot(
            snapshot({
              rowCount: 4,
              tailFromOrdinal: 3,
              tail: [failedTurn()],
            }),
          );
          callbacks.onSkeletonChunk(
            skeletonChunk([
              agentEntry(GREETING_ID, 1),
              turnEntry("greeted", 3, "d-greeted"),
              reactionEntry(),
              turnEntry("failed", 6, "d-failed"),
            ]),
          );
        });
        await refresh();

        // Until the reaction loads, the failure reads as the greeting's.
        expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
        expect(asksFor(opened, mark, 2)).toBe(true);
        const request = requestsSince(opened, mark).findLast(
          (candidate) => candidate.fromOrdinal <= 2 && 2 <= candidate.toOrdinal,
        );
        if (request === undefined) throw new Error("no request for ordinal 2");
        const stored: ReadonlyArray<readonly [string, Message]> = [
          [GREETING_ID, greetingInstruction()],
          ["assistant:greeted", sendTurn("greeted", 3)],
          [REACTION_ID, reactionRecord(REACTION_ID, emoji, 4)],
        ];
        const served = stored.slice(
          request.fromOrdinal,
          Math.min(request.toOrdinal, 2) + 1,
        );
        answer(
          opened,
          request,
          served.map(([rowId]) => rowId),
          served.map(([, record]) => record),
        );
        await refresh();

        expect(screen.queryByText("The bot couldn't reply.")).not.toBeNull();
        expect(
          document.querySelector(`[data-message-id="${REACTION_ID}"]`),
        ).toBeNull();
        opened.handle.dispose();
      },
    );
  });

  it("re-asks for an evicted failed reply after the cold peer ending the greeting arrives", async () => {
    const { opened, refresh } = openGreeted();
    const callbacks = opened.callbacks();
    const peerAfter = agentUserMessage({
      messageId: "peer-after",
      agentId: "peer-agent",
      text: "Another peer message",
      timestamp: 8,
    });
    const accountant = getProcessMemoryRuntime().accountant;
    const planeId = BUDGET_PLANE_IDS.chatWindows;
    const pressureId = "greeting-failed-reply-eviction";
    try {
      const mark = opened.requests.length;
      act(() => {
        callbacks.onWindowedSnapshot(
          snapshot({
            rowCount: 4,
            tailFromOrdinal: 3,
            tail: [failedTurn()],
          }),
        );
        callbacks.onWindowedSnapshot(
          snapshot({
            rowCount: 5,
            tailFromOrdinal: 4,
            tail: [peerAfter],
          }),
        );
        callbacks.onSkeletonChunk(
          skeletonChunk([
            agentEntry(GREETING_ID, 1),
            turnEntry("greeted", 3, "d-greeted"),
            agentEntry("peer-msg", 4),
            turnEntry("failed", 6, "d-failed"),
            agentEntry("peer-after", 8),
          ]),
        );
      });
      await refresh();

      expect(screen.queryByText("The bot couldn't reply.")).toBeNull();
      const peerRequest = requestsSince(opened, mark).findLast(
        (candidate) => candidate.fromOrdinal <= 2 && 2 <= candidate.toOrdinal,
      );
      if (peerRequest === undefined)
        throw new Error("expected a range request for peer ordinal 2");

      const plane = accountant
        .snapshot()
        .planes.find((entry) => entry.planeId === planeId);
      if (plane === undefined) throw new Error("missing chat-windows budget");
      act(() => {
        accountant.settle(planeId, pressureId, plane.softLimitBytes);
        accountant.reconcile(planeId);
      });
      accountant.release(planeId, pressureId);
      await refresh();
      expect(
        opened.handle.store
          .getState()
          .transcriptWindow.spans.some((held) =>
            held.rowIds.includes("assistant:failed"),
          ),
      ).toBe(false);

      const markBeforePeer = opened.requests.length;
      const peerStored: ReadonlyArray<readonly [string, Message]> = [
        [GREETING_ID, greetingInstruction()],
        ["assistant:greeted", sendTurn("greeted", 3)],
        ["peer-msg", peerMessage()],
      ];
      const servedPeer = peerStored.slice(
        peerRequest.fromOrdinal,
        Math.min(peerRequest.toOrdinal, 2) + 1,
      );
      answer(
        opened,
        peerRequest,
        servedPeer.map(([rowId]) => rowId),
        servedPeer.map(([, record]) => record),
      );
      await refresh();

      expect(asksFor(opened, markBeforePeer, 3)).toBe(true);
      const failedRequest = requestsSince(opened, markBeforePeer).findLast(
        (candidate) => candidate.fromOrdinal <= 3 && 3 <= candidate.toOrdinal,
      );
      if (failedRequest === undefined)
        throw new Error("expected a range request for failed ordinal 3");
      const failedStored: ReadonlyArray<readonly [string, Message]> = [
        ...peerStored,
        ["assistant:failed", failedTurn()],
      ];
      const servedFailed = failedStored.slice(
        failedRequest.fromOrdinal,
        Math.min(failedRequest.toOrdinal, 3) + 1,
      );
      answer(
        opened,
        failedRequest,
        servedFailed.map(([rowId]) => rowId),
        servedFailed.map(([, record]) => record),
      );
      await refresh();

      expect(screen.queryByText("The bot couldn't reply.")).not.toBeNull();
    } finally {
      accountant.release(planeId, pressureId);
      opened.handle.dispose();
    }
  });
});

describe("stale silent turn rebased into a send", () => {
  it.each([false, true])(
    "asks for ordinal 0 when epoch 2 changes its digest from a silent turn to a send (evict stale=%s)",
    async (evictStale) => {
      const opened = openStore();
      const callbacks = opened.callbacks();
      const accountant = getProcessMemoryRuntime().accountant;
      const planeId = BUDGET_PLANE_IDS.chatWindows;
      const pressureId = "stale-silent-turn-eviction";
      try {
        callbacks.onConnectionStatus("open", null, null, null);
        callbacks.onWindowedSnapshot(
          snapshot({
            rowCount: 2,
            tailFromOrdinal: 0,
            tail: [silentTurn("turn-0", 1), person("p-1", 2)],
            epoch: 1,
          }),
        );
        callbacks.onSkeletonChunk(
          skeletonChunkAt(1, [
            turnEntry("turn-0", 1, "d-silent-v1"),
            personEntry("p-1", 2, {}),
          ]),
        );
        const refresh = mountOverStore(opened);
        await refresh();

        expect(
          document.querySelector('[data-message-id="p-1"]'),
        ).not.toBeNull();
        expect(screen.queryByText("All done.")).toBeNull();

        const markEpoch2 = opened.requests.length;
        act(() => {
          callbacks.onWindowedSnapshot(
            snapshot({
              rowCount: 2,
              tailFromOrdinal: 1,
              tail: [person("p-1", 2)],
              epoch: 2,
            }),
          );
          callbacks.onSkeletonChunk(
            skeletonChunkAt(2, [
              turnEntry("turn-0", 1, "d-send-v2"),
              personEntry("p-1", 2, {}),
            ]),
          );
        });
        await refresh();

        if (evictStale) {
          const plane = accountant
            .snapshot()
            .planes.find((entry) => entry.planeId === planeId);
          if (plane === undefined)
            throw new Error("missing chat-windows budget");
          act(() => {
            accountant.settle(planeId, pressureId, plane.softLimitBytes);
            accountant.reconcile(planeId);
          });
          accountant.release(planeId, pressureId);
          await refresh();
        }

        expect(asksFor(opened, markEpoch2, 0)).toBe(true);
        const request = requestsSince(opened, markEpoch2).findLast(
          (candidate) => candidate.fromOrdinal === 0,
        );
        if (request === undefined)
          throw new Error("expected a range request for ordinal 0");
        answerAt({
          epoch: 2,
          opened,
          request,
          rowIds: ["assistant:turn-0"],
          messages: [sendTurn("turn-0", 1)],
        });
        await refresh();

        expect(screen.queryByText("All done.")).not.toBeNull();
      } finally {
        accountant.release(planeId, pressureId);
        opened.handle.dispose();
      }
    },
  );
});

describe("evictor and index-hidden probes over the real store", () => {
  function heavySilentTurn(
    turnId: string,
    timestamp: number,
    bodySize: number,
  ): Message {
    const base = silentTurn(turnId, timestamp);
    if (base.role !== "assistant") throw new Error("expected an assistant row");
    return {
      ...base,
      blocks: [
        {
          type: "text",
          blockId: `text-${turnId}`,
          status: "completed",
          timestamp,
          text: "x".repeat(bodySize),
          providerNotice: null,
        },
      ],
    };
  }

  function agentSentMessage(messageId: string, timestamp: number): Message {
    return {
      role: "user",
      messageId,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId: "worker-1",
        displayName: "Worker",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      message: {
        kind: "agent",
        content: doc(messageId),
        fromAgentId: "worker-1",
        senderTitle: null,
        senderHarnessId: null,
        reply: { expectsReply: false },
      },
      timestamp,
      sessionAnchor: null,
    };
  }

  it("keeps row 0 drawn without pausing or re-asking for evicted hidden bot work across repeated budget evictions", async () => {
    const rowCount = 25;
    const bodyBytes = 380_000;
    const opened = openStore();
    const callbacks = opened.callbacks();
    const hiddenRecords = Array.from({ length: rowCount - 1 }, (_, index) => {
      const ordinal = index + 1;
      return {
        ordinal,
        rowId: `assistant:work-${String(ordinal)}`,
        record: heavySilentTurn(
          `work-${String(ordinal)}`,
          ordinal + 1,
          bodyBytes,
        ),
      };
    });
    const skeleton: RowSkeletonEntry[] = [
      personEntry("p-0", 1, {}),
      ...hiddenRecords.map(({ ordinal }) => ({
        ...turnEntry(
          `work-${String(ordinal)}`,
          ordinal + 1,
          `d-work-${String(ordinal)}`,
        ),
        byteLength: bodyBytes,
      })),
    ];
    const accountant = getProcessMemoryRuntime().accountant;
    const planeId = BUDGET_PLANE_IDS.chatWindows;
    const pressureId = "bots-ready-evictor-probe";
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 0,
          tail: [person("p-0", 1)],
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();

      // Fulfill range requests in ~2-row chunks until all 1..24 hidden rows
      // have been loaded and decided once.
      const servedIds = new Set<string>();
      for (let step = 0; step < 20; step += 1) {
        const pending = opened.requests.find(
          (request) =>
            !servedIds.has(request.requestId) && request.toOrdinal >= 1,
        );
        if (pending === undefined) break;
        servedIds.add(pending.requestId);
        const from = Math.max(1, pending.fromOrdinal);
        const to = Math.min(rowCount - 1, Math.max(from, from + 1));
        const slice = hiddenRecords.filter(
          ({ ordinal }) => ordinal >= from && ordinal <= to,
        );
        answer(
          opened,
          pending,
          slice.map(({ rowId }) => rowId),
          slice.map(({ record }) => record),
        );
        await refresh();
      }

      expect(document.querySelector('[data-message-id="p-0"]')).not.toBeNull();
      const spansBefore =
        opened.handle.store.getState().transcriptWindow.spans.length;
      expect(spansBefore).toBeGreaterThan(1);
      const plane = accountant
        .snapshot()
        .planes.find((entry) => entry.planeId === planeId);
      if (plane === undefined) throw new Error("missing chat-windows budget");

      const mark = opened.requests.length;
      for (let round = 0; round < 3; round += 1) {
        act(() => {
          accountant.settle(planeId, pressureId, plane.softLimitBytes);
          accountant.reconcile(planeId);
        });
        await refresh();
        expect(
          opened.handle.store.getState().transcriptWindow.spans.length,
        ).toBeLessThan(spansBefore);
        expect(
          document.querySelector('[data-message-id="p-0"]'),
        ).not.toBeNull();
        expect(
          document.querySelector(
            '[data-testid="chat-transcript-edge-above"][data-state="paused"]',
          ),
        ).toBeNull();
        expect(
          requestsSince(opened, mark).filter(
            (request) => request.fromOrdinal <= 24 && request.toOrdinal >= 1,
          ),
        ).toEqual([]);
      }
    } finally {
      accountant.release(planeId, pressureId);
      opened.handle.dispose();
    }
  });

  it("keeps the top edge loading rather than paused across 20 MiB of held index-hidden rows above a drawn row", async () => {
    const rowCount = 22;
    const oneMiB = 1024 * 1024;
    const opened = openStore();
    const callbacks = opened.callbacks();
    const agentRecords = Array.from({ length: 20 }, (_, index) =>
      agentSentMessage(`a-${String(index + 1)}`, index + 2),
    );
    const skeleton: RowSkeletonEntry[] = [
      personEntry("p-0", 1, {}),
      ...agentRecords.map((record, index) =>
        personEntry(record.messageId, index + 2, {
          sentByAgent: true,
          byteLength: oneMiB,
        }),
      ),
      personEntry("p-21", 22, {}),
    ];
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 1,
          tail: [...agentRecords, person("p-21", 22)],
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();

      expect(document.querySelector('[data-message-id="p-21"]')).not.toBeNull();
      expect(
        screen
          .getByTestId("chat-transcript-edge-above")
          .getAttribute("data-state"),
      ).toBe("loading");
    } finally {
      opened.handle.dispose();
    }
  });

  it("never asks the host for a cold index-hidden prefix above a drawn row", async () => {
    const rowCount = 22;
    const opened = openStore();
    const callbacks = opened.callbacks();
    const skeleton: RowSkeletonEntry[] = [
      ...Array.from({ length: 21 }, (_, ordinal) =>
        personEntry(`a-${String(ordinal)}`, ordinal + 1, {
          sentByAgent: true,
        }),
      ),
      personEntry("p-21", 22, {}),
    ];
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 21,
          tail: [person("p-21", 22)],
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();

      expect(document.querySelector('[data-message-id="p-21"]')).not.toBeNull();
      expect(
        opened.requests.filter((request) => request.fromOrdinal <= 20),
      ).toEqual([]);
    } finally {
      opened.handle.dispose();
    }
  });
});

function alternatingRows(count: number): {
  readonly records: readonly Message[];
  readonly rowIds: readonly string[];
  readonly skeleton: readonly RowSkeletonEntry[];
} {
  const records: Message[] = [];
  const rowIds: string[] = [];
  const skeleton: RowSkeletonEntry[] = [];
  for (let ordinal = 0; ordinal < count; ordinal += 1) {
    if (ordinal % 2 === 0) {
      const id = `p-${String(ordinal)}`;
      records.push(person(id, ordinal + 1));
      rowIds.push(id);
      skeleton.push(personEntry(id, ordinal + 1, {}));
    } else {
      const turnId = `turn-${String(ordinal)}`;
      records.push(silentTurn(turnId, ordinal + 1));
      rowIds.push(`assistant:${turnId}`);
      skeleton.push(turnEntry(turnId, ordinal + 1, `d-${turnId}`));
    }
  }
  return { records, rowIds, skeleton };
}

function serveRequest(
  opened: Opened,
  request: ChatLoadRangeRequest,
  rowIds: readonly string[],
  records: readonly Message[],
): void {
  const from = request.fromOrdinal;
  const to = Math.min(rowIds.length - 1, request.toOrdinal);
  answer(
    opened,
    request,
    rowIds.slice(from, to + 1),
    records.slice(from, to + 1),
  );
}

describe("confirming held fenced bodies from the bots view's edge", () => {
  it("confirms fenced inline bodies on a null-revision cold open so the oldest person row becomes reachable", async () => {
    const rowCount = 60;
    const { records, rowIds, skeleton } = alternatingRows(rowCount);
    const opened = openStore();
    const callbacks = opened.callbacks();
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 4,
          tail: records.slice(4),
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();

      const servedIds = new Set<string>();
      const servePending = async (): Promise<
        readonly ChatLoadRangeRequest[]
      > => {
        const newlyServed: ChatLoadRangeRequest[] = [];
        for (const request of opened.requests) {
          if (servedIds.has(request.requestId)) continue;
          servedIds.add(request.requestId);
          newlyServed.push(request);
          serveRequest(opened, request, rowIds, records);
          await refresh();
        }
        return newlyServed;
      };

      // Scroll to the top of the end stretch so the top edge is reached and
      // the store requests the cold prefix [0, 4).
      await scrollAwayFromEnd();
      await refresh();

      // Answer the ordinary request for the cold prefix [0, 4).
      await servePending();

      // The store now holds [0, 60) with fenced inline bodies; the cut row
      // outside the live edge (ordinal 39) must be confirmed via a range read.
      expect(
        opened.requests.some(
          (request) => request.fromOrdinal <= 39 && request.toOrdinal >= 39,
        ),
      ).toBe(true);

      // Serve confirmation reads while scrolling to the top until row 0 draws.
      for (let round = 0; round < 10; round += 1) {
        const served = await servePending();
        await scrollAwayFromEnd();
        await refresh();
        if (document.querySelector('[data-message-id="p-0"]') !== null) break;
        if (served.length === 0) break;
      }

      expect(document.querySelector('[data-message-id="p-0"]')).not.toBeNull();
    } finally {
      opened.handle.dispose();
    }
  });

  it("confirms a two-row all-silent inline snapshot and clears the loading line once served", async () => {
    const records: readonly Message[] = [
      silentTurn("turn-0", 1),
      silentTurn("turn-1", 2),
    ];
    const rowIds = ["assistant:turn-0", "assistant:turn-1"];
    const skeleton: readonly RowSkeletonEntry[] = [
      turnEntry("turn-0", 1, "d-turn-0"),
      turnEntry("turn-1", 2, "d-turn-1"),
    ];
    const opened = openStore();
    const callbacks = opened.callbacks();
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount: 2,
          tailFromOrdinal: 0,
          tail: records,
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();

      expect(opened.requests.length).toBeGreaterThan(0);

      const servedIds = new Set<string>();
      for (let round = 0; round < 5; round += 1) {
        const pending = opened.requests.filter(
          (request) => !servedIds.has(request.requestId),
        );
        if (pending.length === 0) break;
        for (const request of pending) {
          servedIds.add(request.requestId);
          serveRequest(opened, request, rowIds, records);
          await refresh();
        }
      }

      expect(
        document.querySelector(
          '[data-testid="chat-transcript-edge-above"][data-state="loading"]',
        ),
      ).toBeNull();
    } finally {
      opened.handle.dispose();
    }
  });

  it("confirms a fenced saved restore target and lands the restore once served", async () => {
    const rowCount = 60;
    const { records, rowIds, skeleton } = alternatingRows(rowCount);
    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: "assistant:turn-11",
      anchorIndex: 11,
      offset: 0,
      readerAnchorFallbacks: [{ key: "p-10", offset: 0 }],
    });
    const opened = openStore();
    const callbacks = opened.callbacks();
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 4,
          tail: records.slice(4),
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();

      const confirmRequest = opened.requests.find(
        (request) => request.fromOrdinal <= 11 && request.toOrdinal >= 11,
      );
      expect(confirmRequest).toBeDefined();
      if (confirmRequest === undefined) return;

      serveRequest(opened, confirmRequest, rowIds, records);
      await refresh();

      expect(document.querySelector('[data-message-id="p-10"]')).not.toBeNull();
      expect(
        screen.getByTestId("chat-messages-scroll").dataset.scrollMode,
      ).toBe("free-scrolling");
    } finally {
      opened.handle.dispose();
    }
  });

  it("shows failed with Retry when a confirm read settles without confirming the fenced cut, and Retry asks again", async () => {
    const rowCount = 25;
    const { records, skeleton } = alternatingRows(rowCount);
    const opened = openStore();
    const callbacks = opened.callbacks();
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 0,
          tail: records,
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();
      await scrollAwayFromEnd();
      await refresh();

      const confirmRequest = opened.requests.find(
        (request) => request.fromOrdinal <= 3 && request.toOrdinal >= 3,
      );
      expect(confirmRequest).toBeDefined();
      if (confirmRequest === undefined) return;

      // Answer without confirming ordinal 3: the passive read settles while
      // the fence stays up, so the proof closes.
      answer(opened, confirmRequest, [], []);
      await refresh();

      expect(
        screen
          .getByTestId("chat-transcript-edge-above")
          .getAttribute("data-state"),
      ).toBe("failed");

      const retryButton = screen.getByRole("button", { name: /retry/i });
      const beforeRetry = opened.requests.length;
      fireEvent.click(retryButton);
      await refresh();

      expect(asksFor(opened, beforeRetry, 3)).toBe(true);
    } finally {
      opened.handle.dispose();
    }
  });

  it("retires the ready-edge demand after each confirmed target and leaves it closed at the top", async () => {
    const rowCount = 60;
    const { records, rowIds, skeleton } = alternatingRows(rowCount);
    const opened = openStore();
    const callbacks = opened.callbacks();
    const store = opened.handle.store;
    const readerId = "instance-fold:ready-edge";
    const events: ("confirm" | "complete")[] = [];
    const origConfirm = store.getState().confirmTranscriptBodies;
    const origComplete = store.getState().completePassiveFollowBodyProof;
    store.setState({
      confirmTranscriptBodies: (range, id) => {
        if (id === readerId) events.push("confirm");
        origConfirm(range, id);
      },
      completePassiveFollowBodyProof: (id) => {
        if (id === readerId) events.push("complete");
        origComplete(id);
      },
    });
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 4,
          tail: records.slice(4),
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();

      const servedIds = new Set<string>();
      for (let round = 0; round < 10; round += 1) {
        await scrollAwayFromEnd();
        await refresh();
        const pending = opened.requests.filter(
          (request) => !servedIds.has(request.requestId),
        );
        for (const request of pending) {
          servedIds.add(request.requestId);
          serveRequest(opened, request, rowIds, records);
          await refresh();
        }
        if (document.querySelector('[data-message-id="p-0"]') !== null) break;
      }

      await scrollAwayFromEnd();
      await refresh();

      expect(document.querySelector('[data-message-id="p-0"]')).not.toBeNull();
      expect(store.getState().isPassiveFollowBodyProofOpen(readerId)).toBe(
        false,
      );
      // Every confirmed target retires its demand before the next confirm asks,
      // and the final target retires once confirmed.
      const confirms = events.filter((event) => event === "confirm").length;
      expect(confirms).toBeGreaterThanOrEqual(2);
      expect(events).toEqual(
        Array.from({ length: confirms }, () => ["confirm", "complete"]).flat(),
      );
    } finally {
      opened.handle.dispose();
    }
  });

  it("does not flash failed when a demand report runs after the confirming answer hits the store but before React commits", async () => {
    const rowCount = 25;
    const { records, rowIds, skeleton } = alternatingRows(rowCount);
    const opened = openStore();
    const callbacks = opened.callbacks();
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 0,
          tail: records,
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(skeleton));
      const refresh = mountOverStore(opened);
      await refresh();
      await scrollAwayFromEnd();
      await refresh();

      const confirmRequest = opened.requests.find(
        (request) => request.fromOrdinal <= 3 && request.toOrdinal >= 3,
      );
      expect(confirmRequest).toBeDefined();
      if (confirmRequest === undefined) return;

      // Apply the confirming answer to the store WITHOUT calling refresh(), so
      // ChatMessages still holds the pre-commit transcriptWindow prop while the
      // store has already closed the proof and lifted the fence.
      serveRequest(opened, confirmRequest, rowIds, records);

      // Trigger a demand report synchronously before React commits the new window.
      await scrollAwayFromEnd();

      expect(
        document.querySelector(
          '[data-testid^="chat-transcript-edge-"][data-state="failed"]',
        ),
      ).toBeNull();

      await refresh();

      expect(
        document.querySelector(
          '[data-testid^="chat-transcript-edge-"][data-state="failed"]',
        ),
      ).toBeNull();
      expect(document.querySelector('[data-message-id="p-0"]')).not.toBeNull();
    } finally {
      opened.handle.dispose();
    }
  });

  it("extends a below-edge confirm read away from the drawn stretch across a run of fenced rows", async () => {
    const rowCount = 60;
    const { records, rowIds, skeleton } = alternatingRows(rowCount);
    // Replace ordinals 10..13 with four consecutive silent turns so the cut
    // below stretch [0, 10) begins a run of >= 3 fenced rows.
    const customRecords = [...records];
    const customRowIds = [...rowIds];
    const customSkeleton = [...skeleton];
    for (let ordinal = 10; ordinal <= 13; ordinal += 1) {
      const turnId = `silent-run-${String(ordinal)}`;
      customRecords[ordinal] = silentTurn(turnId, ordinal + 1);
      customRowIds[ordinal] = `assistant:${turnId}`;
      customSkeleton[ordinal] = turnEntry(turnId, ordinal + 1, `d-${turnId}`);
    }

    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: "p-0",
      anchorIndex: 0,
      offset: 0,
      readerAnchorFallbacks: [],
    });

    const opened = openStore();
    const callbacks = opened.callbacks();
    try {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount,
          tailFromOrdinal: 10,
          tail: customRecords.slice(10),
        }),
      );
      callbacks.onSkeletonChunk(skeletonChunk(customSkeleton));
      const refresh = mountOverStore(opened);
      await refresh();

      // Serve the ordinary read for [0, 10) so stretch 0 [0..9] is fresh and
      // drawn, with loadingBelow at ordinal 10 (the start of the fenced run).
      const servedIds = new Set<string>();
      for (const request of opened.requests) {
        if (servedIds.has(request.requestId)) continue;
        if (request.fromOrdinal < 10) {
          servedIds.add(request.requestId);
          serveRequest(opened, request, customRowIds, customRecords);
          await refresh();
        }
      }

      const belowConfirm = opened.requests.find(
        (request) =>
          !servedIds.has(request.requestId) && request.fromOrdinal === 10,
      );
      expect(belowConfirm).toBeDefined();
      expect(belowConfirm?.toOrdinal).toBeGreaterThanOrEqual(13);
    } finally {
      opened.handle.dispose();
    }
  });
});
