import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptTail,
  TRANSCRIPT_TAIL_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { messageSchema } from "@traycer/protocol/persistence/epic/schemas";
import { recordByteLength } from "@traycer/protocol/persistence/chat-transcript/record-bytes";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { act, cleanup, renderHook, screen } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  COURIER_PERSON_RECIPIENT,
  botGreetingMessageId,
} from "@traycer/protocol/host/courier/constants";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatIndexChange,
  ChatLoadRangeRequest,
  ChatTranscriptDerived,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
  type PendingUserMessage,
} from "@/stores/chats/chat-session-store";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
} from "@/stores/chats/rendered-messages";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { hydratedRecords } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  BOT,
  EPIC_ID,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  scene,
  settle,
} from "./chat-messages-old-history-helpers";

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

function person(
  messageId: string,
  timestamp: number,
): Extract<Message, { role: "user" }> {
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
  readonly pending: PendingUserMessage[];
  readonly handle: ChatSessionStoreHandle;
  readonly requests: ChatLoadRangeRequest[];
  callbacks(): ChatStreamCallbacks;
}

function openStore(minor: number | null): Opened {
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
        heldRecordsLine: () => minor,
        close: () => undefined,
      };
    },
  });
  return {
    handle,
    pending: [],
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
      transcriptEpoch: 1,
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
  return {
    kind: "skeletonChunk",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: { epoch: 1, fromOrdinal: 0, entries: [...entries], isFinal: true },
  };
}

/** A chat view over the store: the list reports to it and is fed from it. */
function mountOverStore(opened: Opened, botView: boolean): () => Promise<void> {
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
          skeleton: state.transcriptWindow.skeleton,
          pendingUserMessages: opened.pending,
          withdrawnMessageId: null,
          liveAssistantMessage: state.liveAssistantMessage,
          activeTurn: state.activeTurn,
          runStatus: state.runStatus,
          setupCardWindows: [],
        },
        DISPLAY_CONTEXT,
      ),
    ).result.current;
  };
  const view = mount({
    ...scene(null, rendered()),
    courierSkin: botView,
    transcriptWindow: store.getState().transcriptWindow,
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
  act(() => {
    opened.callbacks().onRange({
      kind: "range",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      range: {
        requestId: request.requestId,
        epoch: 1,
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

/** A turn starts after `p-1` and writes only to itself. */
function startSilentTurn(callbacks: ChatStreamCallbacks, turnId: string): void {
  callbacks.onTurnStateChanged({
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "running",
    activeTurn: {
      agentMode: "regular",
      sameTurnSteeringSupported: false,
      turnId,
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
}

describe("the bots view over the session store", () => {
  it("asks for a send to the person that a turn's transient live copy missed, and draws it once loaded", async () => {
    const opened = openStore(null);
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
    startSilentTurn(callbacks, "first-send");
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
    const refresh = mountOverStore(opened, true);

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

  it("keeps a running silent turn undrawn when its body comes back incomplete and the index is then rebuilt", async () => {
    const opened = openStore(null);
    const callbacks = opened.callbacks();
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      snapshot({
        rowCount: 2,
        tailFromOrdinal: 0,
        tail: [sendTurn("sent", 1), person("p-1", 2)],
      }),
    );
    callbacks.onSkeletonChunk(
      skeletonChunk([
        turnEntry("sent", 1, "d-sent"),
        personEntry("p-1", 2, {}),
      ]),
    );
    startSilentTurn(callbacks, "running");
    const refresh = mountOverStore(opened, true);
    const greyOrdinalsAfter = async (change: () => void) => {
      act(change);
      await refresh();
      return Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-testid="chat-transcript-placeholder-row"]',
        ),
        (node) => node.dataset.ordinal,
      );
    };
    const indexChanged = (
      indexRevision: number,
      changes: Parameters<ChatStreamCallbacks["onIndexChanged"]>[0]["changes"],
    ): void =>
      callbacks.onIndexChanged({
        kind: "indexChanged",
        hasBinaryPayload: false,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        epoch: 1,
        rowCount: 3,
        indexRevision,
        changes,
      });

    expect(
      await greyOrdinalsAfter(() =>
        indexChanged(1, [
          {
            type: "appended",
            entries: [turnEntry("running", 5, "d-running-1")],
          },
        ]),
      ),
    ).toEqual([]);
    const request = opened.requests.at(-1);
    if (request === undefined)
      throw new Error("the last row was not asked for");
    expect(request.fromOrdinal).toBe(2);

    const running = ["assistant:running"];
    expect(
      await greyOrdinalsAfter(() =>
        callbacks.onRange({
          kind: "range",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          range: {
            requestId: request.requestId,
            epoch: 1,
            fromOrdinal: 2,
            rowIds: running,
            incompleteRowIds: running,
            messages: [silentTurn("running", 5)],
            events: [],
            rowContext: {},
            reachedStart: false,
            reachedEnd: true,
          },
        }),
      ),
    ).toEqual([]);
    expect(
      await greyOrdinalsAfter(() => indexChanged(2, [{ type: "reindexed" }])),
    ).toEqual([]);
    expect(opened.handle.store.getState().transcriptWindow.invalidated).toBe(
      true,
    );
    opened.handle.dispose();
  });

  /**
   * A person's message sent into a running reply splits that reply's row in
   * two, and the host answers by rebuilding the index. The steer reaches the
   * client before the rebuild (`live`) or only after it (`late`), and the
   * reply's own body can be loaded, loaded in part, or never loaded.
   */
  const STEERS = (["live", "late"] as const).flatMap((steer) =>
    (["silent", "bubble"] as const).flatMap((reply) =>
      (["never", "whole", "in part"] as const).flatMap((loaded) =>
        [true, false].map((botView) => ({ steer, reply, loaded, botView })),
      ),
    ),
  );

  it.each(STEERS)(
    "keeps every row drawn, and no other, while a message splits a running reply: $steer steer, $reply reply loaded $loaded, bot view $botView",
    async ({ steer, reply, loaded, botView }) => {
      const opened = openStore(null);
      const callbacks = opened.callbacks();
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        snapshot({
          rowCount: 2,
          tailFromOrdinal: 0,
          tail: [sendTurn("sent", 1), person("p-1", 2)],
        }),
      );
      callbacks.onSkeletonChunk(
        skeletonChunk([
          turnEntry("sent", 1, "d-sent"),
          personEntry("p-1", 2, {}),
        ]),
      );
      startSilentTurn(callbacks, "running");
      const refresh = mountOverStore(opened, botView);
      const step = async (run: () => void): Promise<readonly string[]> => {
        act(run);
        await refresh();
        return Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-row-key], [data-testid="chat-transcript-placeholder-row"]',
          ),
          (row) => row.dataset.rowKey ?? `grey ${row.dataset.ordinal}`,
        ).sort();
      };
      const steerSubmitted = (): void =>
        callbacks.onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "steer.submitted",
            blockId: "steer:q",
            timestamp: 9,
            queueItemId: "q",
            messageId: "p-steer",
            content: doc("p-steer"),
            mode: "safe_point",
            sender: { type: "user", userId: OWNER_ID },
          },
        });
      const expectEveryRowOnce = (rows: readonly string[]): void => {
        expect(rows).toEqual(
          expect.arrayContaining(["assistant:sent", "p-1", "p-steer"]),
        );
        expect(new Set(rows).size).toBe(rows.length);
        expect(rows.filter((row) => row.startsWith("grey"))).toEqual([]);
      };
      const indexChanged = (
        rowCount: number,
        indexRevision: number,
        changes: Parameters<
          ChatStreamCallbacks["onIndexChanged"]
        >[0]["changes"],
      ): void =>
        callbacks.onIndexChanged({
          kind: "indexChanged",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          epoch: 1,
          rowCount,
          indexRevision,
          changes,
        });

      await step(() =>
        indexChanged(3, 1, [
          {
            type: "appended",
            entries: [turnEntry("running", 5, "d-running-1")],
          },
        ]),
      );
      const request = opened.requests.at(-1);
      if (request === undefined)
        throw new Error("the running reply was not asked for");
      if (loaded !== "never") {
        const running = ["assistant:running"];
        await step(() =>
          callbacks.onRange({
            kind: "range",
            hasBinaryPayload: false,
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            range: {
              requestId: request.requestId,
              epoch: 1,
              fromOrdinal: 2,
              rowIds: running,
              incompleteRowIds: loaded === "in part" ? running : [],
              messages: [
                reply === "silent"
                  ? silentTurn("running", 5)
                  : sendTurn("running", 5),
              ],
              events: [],
              rowContext: {},
              reachedStart: false,
              reachedEnd: true,
            },
          }),
        );
      }
      let drawn = await step(() =>
        callbacks.onMessageAccepted({
          kind: "messageAccepted",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          message: person("p-steer", 9),
        }),
      );
      if (steer === "live") drawn = await step(steerSubmitted);
      expectEveryRowOnce(drawn);

      expect(
        await step(() => indexChanged(4, 2, [{ type: "reindexed" }])),
      ).toEqual(drawn);
      expect(opened.handle.store.getState().transcriptWindow.invalidated).toBe(
        true,
      );
      const rebuilt = snapshot({ rowCount: 4, tailFromOrdinal: 4, tail: [] });
      const { activeTurn } = opened.handle.store.getState();
      expect(
        await step(() =>
          callbacks.onWindowedSnapshot({
            ...rebuilt,
            snapshot: { ...rebuilt.snapshot, runStatus: "running", activeTurn },
          }),
        ),
      ).toEqual(drawn);
      expect(
        await step(() =>
          callbacks.onSkeletonChunk(
            skeletonChunk([
              turnEntry("sent", 1, "d-sent"),
              personEntry("p-1", 2, {}),
              {
                ...turnEntry("running", 5, "d-running-2"),
                rowId: "assistant:running:part:0",
              },
              personEntry("p-steer", 9, {}),
            ]),
          ),
        ),
      ).toEqual(drawn);
      if (steer === "late") {
        const split = await step(steerSubmitted);
        expectEveryRowOnce(split);
        // The reply is still on screen, now in parts.
        expect(split.some((row) => row.startsWith("assistant:running"))).toBe(
          drawn.some((row) => row.startsWith("assistant:running")),
        );
      }
      opened.handle.dispose();
    },
  );

  it("does not ask for a person's reaction that is not loaded, and draws nothing for it", async () => {
    const opened = openStore(null);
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
    const refresh = mountOverStore(opened, true);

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
    const opened = openStore(null);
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
    return { opened, refresh: mountOverStore(opened, true) };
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
        const opened = openStore(null);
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
        const refresh = mountOverStore(opened, true);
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
});

const steerBlock = (messageId: string, timestamp: number) =>
  ({
    type: "steer",
    blockId: "steer:" + messageId,
    status: "completed",
    timestamp,
    queueItemId: messageId,
    messageId,
    content: doc(messageId),
    mode: "safe_point",
    sender: { type: "user", userId: OWNER_ID },
  }) as const;

function runningPrefix() {
  const record = silentTurn("t", 5);
  if (record.role !== "assistant") throw new Error("Expected an assistant");
  return { ...record, blocksVersion: 1 };
}
function runningReply() {
  const record = sendTurn("t", 10);
  if (record.role !== "assistant") throw new Error("Expected an assistant");
  return { ...record, blocksVersion: 3 };
}

function rowTop(text: string) {
  let node: HTMLElement | null = screen.getByText(text);
  while (node && node.style.position !== "absolute") node = node.parentElement;
  if (!node?.style.top) throw new Error("Expected a positioned row");
  return Number.parseFloat(node.style.top);
}

function reply(blockId: string, message: string, timestamp: number) {
  const tool = runningReply().blocks[0];
  if (tool.type !== "tool_call") throw new Error("Expected a send");
  return {
    ...tool,
    blockId,
    timestamp,
    startedAt: timestamp,
    endedAt: timestamp,
    agentMessageSend: { ...SEND, message },
  };
}
function runningBot() {
  const opened = openStore(CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR);
  onTestFinished(() => opened.handle.dispose());
  const callbacks = opened.callbacks();
  const get = opened.handle.store.getState;
  const address = {
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
  } as const;
  function publish(count: number, rev: number | null, messages: Message[]) {
    const activeTurn = get().activeTurn;
    const projected = projectTranscriptRows({
      chatId: CHAT_ID,
      messages,
      events: [],
      activeTurnId: activeTurn?.turnId ?? null,
    });
    const { rowIds } = sliceTranscriptTail(
      projected,
      buildTranscriptRecordLookup(messages, []),
      TRANSCRIPT_TAIL_MAX_BYTES,
      null,
    );
    const f = snapshot({
      rowCount: count,
      tailFromOrdinal: count - rowIds.length,
      tail: messages,
    });
    callbacks.onWindowedSnapshot({
      ...f,
      snapshot: {
        ...f.snapshot,
        activeTurn,
        runStatus: activeTurn ? "running" : "idle",
        indexRevision: rev,
        focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION },
        tail: { ...f.snapshot.tail, rowIds: [...rowIds] },
      },
    });
  }
  callbacks.onConnectionStatus("open", null, null, null);
  publish(1, null, [person("p-1", 2)]);
  callbacks.onSkeletonChunk(skeletonChunk([personEntry("p-1", 2, {})]));
  startSilentTurn(callbacks, "t");
  const queueNext = () =>
    opened.pending.push({
      clientActionId: "action-next",
      messageId: "next-send",
      content: doc("Next"),
      attachments: [],
      sender: { type: "user", userId: OWNER_ID },
      settings: {
        ultracode: false,
        harnessId: "claude",
        model: "claude-sonnet",
        permissionMode: "supervised",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      },
      accountContext: { type: "PERSONAL" },
      deliveryPolicy: null,
      timestamp: 19,
      restore: { content: doc("Next"), browserAnnotations: [] },
      restoreWorktreeIntent: null,
      hostAcknowledged: false,
    });
  const refresh = mountOverStore(opened, true);
  const index = (
    rowCount: number,
    indexRevision: number,
    changes: ChatIndexChange[],
  ) =>
    callbacks.onIndexChanged({
      ...address,
      kind: "indexChanged",
      epoch: 1,
      rowCount,
      indexRevision,
      changes,
    });
  const delta = (
    event: Parameters<ChatStreamCallbacks["onBlockDelta"]>[0]["event"],
  ) => callbacks.onBlockDelta({ ...address, kind: "blockDelta", event });
  const complete = (blockId: string, message: string, timestamp: number) =>
    delta({
      type: "tool_call.completed",
      timestamp,
      blockId,
      toolName: "mcp__traycer_a2a__traycer_send_message",
      agentMessageSend: { ...SEND, message },
      imageResults: [],
    });
  const accept = (message: Extract<Message, { role: "user" }>) =>
    callbacks.onMessageAccepted({
      ...address,
      kind: "messageAccepted",
      message,
    });
  const idle = () =>
    callbacks.onTurnStateChanged({
      ...address,
      kind: "turnStateChanged",
      runStatus: "idle",
      activeTurn: null,
      turnInProgress: false,
      sendWouldQueue: false,
    });
  async function shown() {
    await refresh();
    expect(screen.queryAllByText(SEND.message)).toHaveLength(1);
  }
  function streamReply(blockId: string, message: string) {
    const fields = {
      blockId,
      toolName: "mcp__traycer_a2a__traycer_send_message",
      agentMessageSend: { ...SEND, message },
    };
    delta({
      ...fields,
      type: "tool_call.started",
      timestamp: 10,
      input: fields.agentMessageSend,
    });
    complete(blockId, message, 11);
  }
  async function send() {
    streamReply("send-t", SEND.message);
    await shown();
  }
  function request() {
    const last = opened.requests.at(-1);
    if (!last) throw new Error("Expected a range request");
    return last;
  }
  return {
    opened,
    accept,
    idle,
    complete,
    get,
    publish,
    queueNext,
    index,
    delta,
    send,
    shown,
    refresh,
    request,
    streamReply,
  };
}

describe("a delivered reply during a running Focused turn", () => {
  // Reduced C6. Keep its UUIDs, counters and two steer boundaries.
  const one = "103ec2d7-5f72-4e73-be33-1e522fca802b";
  const two = "1ef9f46d-6486-4023-a935-d0964111cfc6";
  const three = "7a0577aa-3573-4363-b24c-2c1e793ab289";
  const id = "traycer_reply:goes_on:9ffd776a-8c11-4eb4-9a21-2fa472a39c7c";
  const slice = (part: number, at: number) => ({
    ...turnEntry("t:part:" + part, at, "d" + part),
    focusedClass: "pending" as const,
  });
  const steer = (user: Extract<Message, { role: "user" }>) =>
    personEntry(user.messageId, user.timestamp, { focusedClass: "drawn" });
  const read = { toolName: "Read", agentMessageSend: null };
  const post = {
    type: "text" as const,
    blockId: "post",
    timestamp: 14,
    text: "thinking",
    providerNotice: null,
    status: "streaming" as const,
  };

  async function steeredTurn() {
    const bot = runningBot();
    const { get, index, publish, refresh, delta, accept, complete } = bot;
    const head = {
      ...runningReply(),
      messageId: "e1637d83-8cbc-4754-9365-ac82aef44f69",
      blocksVersion: 67,
      startedAt: 6,
      timestamp: 6,
      blocks: [reply("a", "Update 12", 6)],
    };
    const mid = {
      ...head,
      messageId: "b06289b0-3252-4666-ad37-95e49e03d036",
      blocksVersion: 48,
      startedAt: 7,
      timestamp: 8,
      blocks: [steerBlock(one, 7), reply("b", "Update 21", 8)],
    };
    const u1 = person(one, 7);
    const u2 = person(two, 13);
    const held = () => {
      const row = messageSchema.parse(
        get().messages.find((m) => m.messageId === mid.messageId),
      );
      if (row.role !== "assistant") throw new Error("Expected an assistant");
      return row;
    };
    index(4, 1, [
      { type: "appended", entries: [slice(0, 6), steer(u1), slice(1, 7)] },
    ]);
    publish(4, 1, [head, mid, u1]);
    await refresh();
    index(4, 2, [
      {
        type: "updated",
        entries: [{ ordinal: 3, entry: { ...slice(1, 7), bodyDigest: "new" } }],
      },
    ]);
    const tool = { ...read, blockId: "call_bench_188_0" };
    delta({
      type: "text.delta",
      blockId: "pre",
      timestamp: 9,
      delta: "thinking",
    });
    delta({ ...tool, type: "tool_call.started", timestamp: 10, input: {} });
    delta({ type: "text.completed", blockId: "pre", timestamp: 11 });
    delta({
      ...tool,
      type: "tool_call.completed",
      timestamp: 12,
      imageResults: [],
    });
    const frozen = held();
    expect(frozen.blocksVersion).toBe(52);
    accept(u2);
    delta({
      type: "text.delta",
      blockId: "post",
      timestamp: 14,
      delta: "thinking",
    });
    complete(id, "Update 23", 15);
    expect(held().blocksVersion).toBe(54);
    const last = {
      ...head,
      messageId: "5c471a09-c24d-43b6-9d89-c645bf97635f",
      blocksVersion: 3,
      startedAt: 13,
      timestamp: 15,
      blocks: [steerBlock(two, 13), post, reply(id, "Update 23", 15)],
    };
    const entries = [steer(u2), slice(2, 13)];
    return { ...bot, head, u1, u2, last, frozen, held, entries };
  }

  it.each([
    "newer predecessor",
    "two new slices",
    "last slice silent",
    "pending removed",
    "turn goes idle",
  ])("shows the new slices while the index is short (%s)", async (mode) => {
    const bot = await steeredTurn();
    const { head, u1, u2, last, frozen, entries } = bot;
    const several = mode === "two new slices" || mode === "last slice silent";
    const missed = {
      ...runningPrefix().blocks[0],
      blockId: "missed",
      timestamp: 12,
    };
    const prior =
      mode === "newer predecessor"
        ? {
            ...frozen,
            blocksVersion: 55,
            blocks: [...frozen.blocks, missed],
          }
        : frozen;
    const records: Message[] = [head, prior, last];
    const users = [u1, u2];
    if (several) {
      const u3 = person(three, 16);
      bot.accept(u3);
      if (mode === "two new slices") bot.complete("next", "Update 24", 17);
      users.push(u3);
      entries.push(steer(u3), slice(3, 16));
      const extra =
        mode === "two new slices"
          ? reply("next", "Update 24", 17)
          : { ...post, blockId: "quiet", timestamp: 17 };
      records.push({
        ...last,
        messageId: "761aa67f-18a5-4161-99f3-e9044d8459e0",
        startedAt: 16,
        timestamp: 17,
        blocksVersion: 2,
        blocks: [steerBlock(three, 16), extra],
      });
    }
    bot.queueNext();
    await bot.refresh();
    expect(rowTop("Update 23")).toBeLessThan(rowTop("Next"));
    const count = 4 + entries.length;
    bot.publish(count, 2, [...records, ...users]);
    async function check() {
      await bot.refresh();
      expect(rowTop(two)).toBeLessThan(rowTop("Update 23"));
      if (several) expect(rowTop("Update 23")).toBeLessThan(rowTop(three));
      if (mode === "two new slices")
        expect(rowTop(three)).toBeLessThan(rowTop("Update 24"));
      if (bot.opened.pending.length) {
        const lastReply = mode === "two new slices" ? "Update 24" : "Update 23";
        expect(rowTop(lastReply)).toBeLessThan(rowTop("Next"));
      }
    }
    await check();
    if (mode === "pending removed") {
      bot.opened.pending.length = 0;
      bot.delta({
        type: "text.delta",
        blockId: "post",
        timestamp: 18,
        delta: ".",
      });
      await check();
    }
    if (mode === "turn goes idle") {
      bot.idle();
      await check();
    }
    expect(bot.get().transcriptWindow.skeletonComplete).toBe(false);
    bot.index(count, 3, [{ type: "appended", entries }]);
    await check();
  });

  it.each(["confirmed", "following reply", "missing", "started"])(
    "places each delivered reply once after its steer (%s)",
    async (mode) => {
      const bot = await steeredTurn();
      const { head, u1, u2, last, frozen, entries, held } = bot;
      const next = reply("next", "Update 24", 16),
        third = reply("third", "Update 25", 17);
      if (mode === "following reply") {
        bot.complete("next", "Update 24", 16);
        bot.complete("third", "Update 25", 17);
      }
      const started = {
        ...reply(id, "Update 23", 15),
        status: "streaming" as const,
        endedAt: null,
      };
      const partial =
        mode === "missing" || mode === "started"
          ? {
              ...last,
              blocksVersion: mode === "missing" ? 2 : 3,
              blocks: [
                steerBlock(two, 13),
                post,
                ...(mode === "started" ? [started] : []),
              ],
            }
          : last;
      const before = held();
      await bot.refresh();
      expect(screen.queryAllByText("Update 23")).toHaveLength(1);
      async function check() {
        await bot.refresh();
        expect(rowTop(two)).toBeLessThan(rowTop("Update 23"));
        if (mode === "following reply") {
          expect(rowTop("Update 23")).toBeLessThan(rowTop("Update 24"));
          expect(rowTop("Update 24")).toBeLessThan(rowTop("Update 25"));
        }
      }
      bot.publish(6, 2, [head, frozen, partial, u1, u2]);
      await check();
      bot.index(6, 3, [{ type: "appended", entries }]);
      await check();
      expect(held().blocksVersion).toBe(before.blocksVersion);
      expect(held().blocks).toEqual(
        before.blocks.filter((b) => ![id, "next", "third"].includes(b.blockId)),
      );
      const current =
        mode === "following reply"
          ? {
              ...last,
              blocksVersion: 5,
              timestamp: 17,
              blocks: [...last.blocks, next, third],
            }
          : last;
      bot.publish(6, 3, [head, frozen, current, u1, u2]);
      await check();
      if (mode === "following reply") {
        bot.complete(id, "Update 23", 15);
        await check();
      }
    },
  );

  it("keeps the newer text and finished Read when a reply moves", async () => {
    const { head, u1, u2, last, frozen, held, delta, publish, refresh } =
      await steeredTurn();
    const tool = { ...read, blockId: "read" };
    delta({ ...tool, type: "tool_call.started", timestamp: 16, input: {} });
    const partial = {
      ...last,
      blocksVersion: 4,
      blocks: [
        ...last.blocks,
        ...held().blocks.filter((b) => b.blockId === "read"),
      ],
    };
    delta({
      type: "text.delta",
      blockId: "post",
      timestamp: 17,
      delta: " again",
    });
    delta({
      ...tool,
      type: "tool_call.completed",
      timestamp: 18,
      imageResults: [],
    });
    publish(6, 2, [head, frozen, partial, u1, u2]);
    await refresh();
    expect(held().blocks.find((b) => b.blockId === "read")).toMatchObject({
      status: "completed",
    });
    expect(held().blocks.find((b) => b.blockId === "post")).toMatchObject({
      text: "thinking again",
    });
  });

  it("hands a live reply to a new slice before the index catches up with a pending send", async () => {
    const { get, send, refresh, index, publish, queueNext, accept } =
      runningBot();

    const u = person("steer", 7);
    accept(u);
    queueNext();
    await send();
    expect(get().liveAssistantMessage).not.toBeNull();
    expect(screen.getByText("Next")).toBeDefined();
    const reply = runningReply();
    const messages = [
      runningPrefix(),
      {
        ...reply,
        messageId: "last",
        blocks: [steerBlock("steer", 7), ...reply.blocks],
      },
      u,
    ];
    publish(4, 0, messages);
    await refresh();
    expect(get().liveAssistantMessage).toBeNull();
    expect(get().transcriptWindow.skeletonComplete).toBe(false);
    expect(screen.queryAllByText(SEND.message)).toHaveLength(1);
    index(4, 1, [
      {
        type: "appended",
        entries: [slice(0, 5), steer(u), slice(1, 7)],
      },
    ]);
    await refresh();
    expect(screen.queryAllByText(SEND.message)).toHaveLength(1);
  });

  it("keeps the skill card above the reply when a range confirms both", async () => {
    const bot = runningBot();
    const skill = {
      blockId: "skill",
      toolName: "mcp__traycer_a2a__traycer_save_skill",
      agentMessageSend: null,
    };
    bot.delta({ ...skill, type: "tool_call.started", timestamp: 7, input: {} });
    bot.delta({
      ...skill,
      type: "tool_call.completed",
      timestamp: 8,
      imageResults: [],
      skillChange: {
        operation: "update",
        environmentId: "env-1",
        skillId: "example",
        version: "v2",
        name: "SkillShown",
        waiting: false,
      },
    });
    await bot.send();
    const live = bot.get().liveAssistantMessage;
    if (!live) throw new Error("Expected a live turn");
    const record = messageSchema.parse({
      ...runningPrefix(),
      timestamp: 11,
      blocksVersion: live.blocksVersion,
      blocks: live.blocks,
    });
    const entry = { ...turnEntry("t", 5, "d"), focusedClass: "drawn" as const };
    bot.index(2, 1, [{ type: "appended", entries: [entry] }]);

    async function checkOrder() {
      await bot.refresh();
      // The list positions rows independently. Within one row the DOM gives the order.
      expect(rowTop("SkillShown")).toBe(rowTop(SEND.message));
      const card = screen.getByText("SkillShown");
      const reply = screen.getByText(SEND.message);
      expect(
        card.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    await checkOrder();
    answer(bot.opened, bot.request(), [entry.rowId], [record]);
    await checkOrder();
    bot.publish(2, 1, [record]);
    await checkOrder();
    bot.delta({
      type: "text.delta",
      blockId: "later",
      timestamp: 12,
      delta: ".",
    });
    await checkOrder();
  });

  it("keeps one live reply through an inline snapshot until confirmation", async () => {
    const { get, publish, index, send, shown } = runningBot();

    await send();
    publish(2, 0, [runningPrefix()]);
    await shown();
    index(2, 1, [
      {
        type: "appended",
        entries: [{ ...turnEntry("t", 5, "d"), focusedClass: "pending" }],
      },
    ]);
    await shown();
    publish(2, 1, [runningReply()]);
    await shown();
    expect(get().liveAssistantMessage).toBeNull();
  });

  it.each(["absent", "streaming"])(
    "keeps an overtaking completion after missed replies on reconnect (%s)",
    async (mode) => {
      const { opened, get, publish, index, complete, shown, refresh } =
        runningBot();

      const prefix = { ...runningPrefix(), blocksVersion: 48 };
      const entry = {
        ...turnEntry("t", 5, "d"),
        focusedClass: "pending" as const,
      };
      publish(2, 0, [prefix]);
      index(2, 1, [{ type: "appended", entries: [entry] }]);
      await refresh();
      const callbacks = opened.callbacks();
      callbacks.onConnectionStatus("reconnecting", null, null, null);
      callbacks.onConnectionStatus("open", null, null, null);
      // The opening precedes deltas. A subsequent publication pass can
      // serve the state it read while the next completion was in flight.
      publish(2, null, []);
      callbacks.onSkeletonChunk(
        skeletonChunk([personEntry("p-1", 2, {}), entry]),
      );
      complete("send-t", SEND.message, 11);
      await shown();
      const stored = () =>
        get().messages.find((m) => m.messageId === prefix.messageId);
      expect(stored()).toMatchObject({ blocksVersion: 49 });
      const first = runningReply().blocks[0];
      if (first.type !== "tool_call") throw new Error("Expected a send");
      const missed = reply("earlier", "Earlier.", 9);
      const delayed = {
        ...prefix,
        blocksVersion: 52,
        blocks: [
          ...prefix.blocks,
          missed,
          ...(mode === "streaming"
            ? [{ ...first, status: "streaming" as const, endedAt: null }]
            : []),
        ],
      };
      publish(2, 1, [delayed]);
      await shown();
      expect(rowTop("Earlier.")).toBeLessThan(rowTop(SEND.message));
      complete("later", "Later.", 13);
      await shown();
      expect(screen.queryAllByText("Later.")).toHaveLength(1);
      const last = reply("later", "Later.", 13);
      const current = {
        ...delayed,
        blocksVersion: 54,
        blocks: [...prefix.blocks, missed, first, last],
      };
      publish(2, 1, [current]);
      await shown();
      expect(screen.queryAllByText("Later.")).toHaveLength(1);
      expect(stored()).toEqual(current);
    },
  );

  it("renames the stored reply on a same-stream steer restart", async () => {
    const { opened, send, shown, publish, get } = runningBot();

    await send();
    publish(2, 0, [runningPrefix()]);
    await shown();
    startSilentTurn(opened.callbacks(), "t2");
    expect(get().activeTurn?.turnId).toBe("t2");
    expect(
      get().messages.some(
        (m) =>
          m.role === "assistant" &&
          m.turnId === "t2" &&
          m.blocks.some((b) => b.blockId === "send-t"),
      ),
    ).toBe(true);
    await shown();
  });

  it("resolves the stored interview once after a short snapshot", async () => {
    const { send, shown, get, publish, delta } = runningBot();

    delta({
      type: "interview.requested",
      timestamp: 7,
      blockId: "ask",
      toolName: "AskUserQuestion",
      questions: [],
    });
    const before = runningPrefix();
    const blocks = messageSchema.parse({
      ...before,
      blocks: get().liveAssistantMessage?.blocks ?? [],
    });
    if (blocks.role !== "assistant") throw new Error("Expected an interview");
    await send();
    publish(2, 0, [{ ...blocks, blocksVersion: 2 }]);
    await shown();
    delta({
      type: "interview.resolved",
      timestamp: 14,
      blockId: "ask",
      answers: [],
    });
    await shown();
    const all = [
      ...get().messages.flatMap((m) =>
        m.role === "assistant" ? m.blocks : [],
      ),
      ...(get().liveAssistantMessage?.blocks ?? []),
    ];
    expect(all.filter((b) => b.blockId === "ask").map((b) => b.status)).toEqual(
      ["completed"],
    );
  });

  it("keeps the chosen owner’s newer send until a higher version reports failure", async () => {
    const { get, shown, publish, streamReply, refresh } = runningBot();

    const msg = runningReply();
    publish(2, 0, [msg]);
    streamReply("send-second", "Second reply.");
    await shown();
    expect(
      get().messages.find((m) => m.messageId === msg.messageId),
    ).toMatchObject({ blocksVersion: 5 });
    const failed = {
      ...msg,
      blocksVersion: 4,
      blocks: msg.blocks.map((b) => ({
        ...b,
        status: "errored" as const,
        error: "failed",
      })),
    };
    publish(2, 0, [failed]);
    await shown();
    publish(2, 0, [{ ...failed, blocksVersion: 6 }]);
    await refresh();
    expect(screen.queryAllByText("Second reply.")).toHaveLength(1);
    expect(screen.queryAllByText(SEND.message)).toHaveLength(0);
  });

  it("keeps a newer failure, edit and refusal on the same record", async () => {
    const { get, publish, delta, refresh, complete } = runningBot();
    const queued = {
      ...runningReply(),
      blocks: [
        reply("failed", "First", 10),
        reply("edit", "Original", 11),
        {
          ...reply("out", "Third", 12),
          externalReply: { sendId: "out", status: "queued" as const },
        },
      ],
    };
    publish(2, 0, [queued]);
    await refresh();
    const toolName = queued.blocks[0].toolName;
    delta({
      type: "tool_call.errored",
      timestamp: 13,
      blockId: "failed",
      toolName,
      agentMessageSend: { ...SEND, message: "First" },
      terminationReason: "error",
      error: "failed",
    });
    complete("edit", "Corrected.", 14);
    delta({
      type: "tool_call.completed",
      timestamp: 15,
      blockId: "out",
      toolName,
      agentMessageSend: { ...SEND, message: "Third" },
      imageResults: [],
      externalReply: { sendId: "out", status: "refused" },
    });
    await refresh();
    const held = () =>
      get().messages.find((m) => m.messageId === queued.messageId);
    const after = held();
    expect(after).toMatchObject({ blocksVersion: 6 });
    publish(2, 0, [queued]);
    await refresh();
    expect(held()).toEqual(after);
    expect(screen.queryAllByText("Corrected.")).toHaveLength(1);
    expect(screen.queryByText("First")).toBeNull();
  });

  it("inserts a missing interior reply before its next surviving neighbor", async () => {
    const { publish, shown } = runningBot();

    const msg = runningReply();
    const send = msg.blocks[0],
      later = reply("later", "Later.", 13);
    const prefix = runningPrefix().blocks;
    publish(2, 0, [{ ...msg, blocks: [...prefix, send, later] }]);
    await shown();
    publish(2, 0, [{ ...msg, blocksVersion: 6, blocks: [...prefix, later] }]);
    await shown();
    expect(rowTop(SEND.message)).toBeLessThan(rowTop("Later."));
  });

  it("keeps the completed send over repeated streaming copies without charging twice", async () => {
    const { send, publish, shown, get } = runningBot();

    await send();
    const msg = runningReply();

    const started = {
      ...msg,
      blocksVersion: 2,
      blocks: msg.blocks.map((b) => ({
        ...b,
        status: "streaming" as const,
        endedAt: null,
      })),
    };
    const entry = () =>
      get().transcriptWindow.records.messages.get(msg.messageId);
    publish(2, 0, [started]);
    await shown();
    expect(entry()?.record).toMatchObject({
      blocks: [{ blockId: "send-t", status: "completed" }],
    });
    const bytes = entry()?.bytes;
    const carried = entry()?.record;
    if (!carried) throw new Error("Expected a stored reply");
    expect(bytes).toBe(recordByteLength(carried));
    publish(2, 0, [started]);
    await shown();
    expect(entry()?.bytes).toBe(bytes);
    publish(2, 0, [msg]);
    await shown();
    expect(entry()?.bytes).toBe(recordByteLength(msg));
  });
});
