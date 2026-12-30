import {
  localSendHiddenPromptIds,
  splitWaitingPersonSends,
} from "../chat-queue-utils";
import {
  transcriptQueue,
  transcriptPendingRows,
  transcriptSendSource,
} from "../transcript-queue";
import { messageSchema } from "@traycer/protocol/persistence/epic/schemas";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptTail,
  TRANSCRIPT_TAIL_MAX_BYTES,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import { CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { BOTS_VIEW_RULE_VERSION } from "@traycer/protocol/persistence/chat-transcript/bots-view";
import { act, cleanup, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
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
  recordProjection,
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

// Test files take this from here. Importing the old-history helper first
// would load the chat before the mock above is registered.
export { EPIC_ID };
export const CHAT_ID = BOT;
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

export function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

export function person(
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
export function reactionRecord(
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

export const SEND = {
  receiverAgentId: COURIER_PERSON_RECIPIENT,
  message: "All done.",
  responseId: null,
  expectReply: false,
};

/** A finished bot turn whose one tool call sends the person a message. */
export function sendTurn(turnId: string, timestamp: number): Message {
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
export function silentTurn(turnId: string, timestamp: number): Message {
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

export function personEntry(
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

export function turnEntry(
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

export interface Opened {
  readonly pending: PendingUserMessage[];
  readonly handle: ChatSessionStoreHandle;
  readonly requests: ChatLoadRangeRequest[];
  callbacks(): ChatStreamCallbacks;
}

export function openStore(minor: number | null): Opened {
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

export function snapshot(input: {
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

export function skeletonChunk(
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
export function mountOverStore(
  opened: Pick<Opened, "pending"> & {
    readonly primary?: Pick<ChatSessionStoreHandle["store"], "getState">;
    readonly handle: {
      readonly store: Pick<
        ChatSessionStoreHandle["store"],
        "getState" | "subscribe"
      >;
    };
  },
  botView: boolean,
): () => Promise<void> {
  const store = opened.handle.store;
  const rendered = (): readonly ChatMessage[] => {
    const state = store.getState();
    const { messages, events, rowContext } = hydratedRecords(
      state.transcriptWindow,
    );
    const primary = opened.primary?.getState() ?? state;
    const sends = transcriptSendSource(
      primary,
      state,
      !!state.transcriptWindow.turns,
    );
    const queue = transcriptQueue(sends, sends.messages);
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
          ...recordProjection(state.transcriptWindow, botView),
          skeleton: state.transcriptWindow.skeleton,
          pendingUserMessages: state.transcriptWindow.turns
            ? transcriptPendingRows(sends)
            : opened.pending,
          queuedPromptMessageIds: localSendHiddenPromptIds(sends),
          queueItems: queue.items,
          waitingPersonSends: splitWaitingPersonSends(queue, botView).waiting,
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

export function answer(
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
export function requestsSince(
  opened: Opened,
  since: number,
): readonly ChatLoadRangeRequest[] {
  return opened.requests.slice(since);
}

export function asksFor(
  opened: Opened,
  since: number,
  ordinal: number,
): boolean {
  return requestsSince(opened, since).some(
    (request) => request.fromOrdinal <= ordinal && ordinal <= request.toOrdinal,
  );
}

/** A turn starts after `p-1` and writes only to itself. */
export function startSilentTurn(
  callbacks: ChatStreamCallbacks,
  turnId: string,
): void {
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

export const steerBlock = (messageId: string, timestamp: number) =>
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

export function runningPrefix() {
  const record = silentTurn("t", 5);
  if (record.role !== "assistant") throw new Error("Expected an assistant");
  return { ...record, blocksVersion: 1 };
}
export function runningReply() {
  const record = sendTurn("t", 10);
  if (record.role !== "assistant") throw new Error("Expected an assistant");
  return { ...record, blocksVersion: 3 };
}

export function rowTop(text: string) {
  let node: HTMLElement | null = screen.getByText(text);
  while (node && node.style.position !== "absolute") node = node.parentElement;
  if (!node?.style.top) throw new Error("Expected a positioned row");
  return Number.parseFloat(node.style.top);
}

export function reply(blockId: string, message: string, timestamp: number) {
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
export function runningBot() {
  return runningChat(true);
}
export function runningChat(focused: boolean) {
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
        queue: get().queue,
        ...(focused
          ? { focusedIndex: { ruleVersion: BOTS_VIEW_RULE_VERSION } }
          : {}),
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
  const refresh = mountOverStore(opened, focused);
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

/**
 * A person's message sent into a running reply splits that reply's row in
 * two, and the host answers by rebuilding the index. The steer reaches the
 * client before the rebuild (`live`) or only after it (`late`), and the
 * reply's own body can be loaded, loaded in part, or never loaded.
 */
export function checkSteerSplit(steer: "live" | "late") {
  const cases = (["silent", "bubble"] as const).flatMap((reply) =>
    (["never", "whole", "in part"] as const).flatMap((loaded) =>
      [true, false].map((botView) => ({ steer, reply, loaded, botView })),
    ),
  );

  it.each(cases)(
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
}

// Reduced C6. Keep its UUIDs, counters and two steer boundaries.
const one = "103ec2d7-5f72-4e73-be33-1e522fca802b";
const two = "1ef9f46d-6486-4023-a935-d0964111cfc6";
const id = "traycer_reply:goes_on:9ffd776a-8c11-4eb4-9a21-2fa472a39c7c";
export const slice = (part: number, at: number) => ({
  ...turnEntry("t:part:" + part, at, "d" + part),
  focusedClass: "pending" as const,
});
export const steer = (user: Extract<Message, { role: "user" }>) =>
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

export async function steeredTurn() {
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
  return {
    ...bot,
    head,
    u1,
    u2,
    last,
    frozen,
    held,
    entries,
    two,
    id,
    post,
    read,
  };
}
