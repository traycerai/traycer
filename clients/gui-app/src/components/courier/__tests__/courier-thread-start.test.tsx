import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  BOT_CHAT_ID,
  EPIC_ID,
  HOST_ID,
} from "@/components/courier/__tests__/courier-bot-session-fixture";
import { CourierThreadStart } from "@/components/courier/courier-thread-start";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getChatSessionRegistryForTests } from "@/lib/registries/chat-session-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

const THREAD_ID = "thread-1";
const ANCHOR_BLOCK_ID = "anchor-block";
const ANCHOR_AT = 1_700_000_000_000;
const SCOPE_KEY = "courier-thread-start-test-scope";

type WindowedSnapshotFrame = Parameters<
  ChatStreamCallbacks["onWindowedSnapshot"]
>[0];

function botReply(messageId: string, blockId: string): OpenMessage {
  return {
    role: "assistant",
    messageId,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Bot",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: [
      {
        type: "text",
        blockId,
        status: "completed",
        timestamp: 1,
        text: "The deploy is green.",
        providerNotice: null,
      },
    ],
    startedAt: 1,
    timestamp: 1,
    turnId: null,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

/**
 * The bot's own chat, open in this window through the real registry and
 * loaded from a windowed snapshot whose last rows are `messages`, of
 * `rowCount` rows in all.
 */
function openBotChatSession(input: {
  readonly rowCount: number;
  readonly messages: ReadonlyArray<OpenMessage>;
}): void {
  const captured: { current: ChatStreamCallbacks | null } = { current: null };
  __getChatSessionRegistryForTests().acquire(
    {
      epicId: EPIC_ID,
      chatId: BOT_CHAT_ID,
      hostId: HOST_ID,
      scopeKey: SCOPE_KEY,
    },
    (epicId, chatId) =>
      createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: HOST_ID,
        epicId,
        chatId,
        userId: null,
        streamClientFactory: (_epicId, _chatId, callbacks) => {
          captured.current = callbacks;
          return {
            sendAction: () => undefined,
            close: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
          };
        },
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
      }),
  );
  const callbacks = captured.current;
  if (callbacks === null) throw new Error("chat stream callbacks not wired");
  const firstTailOrdinal = input.rowCount - input.messages.length;
  const frame: WindowedSnapshotFrame = {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: BOT_CHAT_ID,
    snapshot: {
      chat: {
        id: BOT_CHAT_ID,
        parentId: null,
        userId: "owner-1",
        hostId: HOST_ID,
        title: "Deploy bot",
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
      access: { role: "owner", ownerUserId: "owner-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      pendingRequests: [],
      transcriptEpoch: 0,
      rowCount: input.rowCount,
      indexRevision: null,
      tail: {
        fromOrdinal: firstTailOrdinal,
        rowIds: input.messages.map((_message, index) => `row-${index}`),
        messages: [...input.messages],
        events: [],
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  };
  act(() => {
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(frame);
  });
}

/** What the thread's chat record says of its start, and the title it carries. */
interface ThreadStartCase {
  readonly anchorMessageId: string | null;
  readonly anchorRemovedAt: number | undefined;
  readonly title: string;
}

const FRESH: ThreadStartCase = {
  anchorMessageId: null,
  anchorRemovedAt: undefined,
  title: "Thread",
};

/** The thread's first row, over a task holding the bot and the thread. */
function renderThreadStart(start: ThreadStartCase): void {
  renderStartOf(start, true);
}

/** The thread's start before it holds a message, over the same task. */
function renderEmptyThreadStart(): void {
  renderStartOf(FRESH, false);
}

function renderStartOf(start: ThreadStartCase, hasMessages: boolean): void {
  warmEpic(EPIC_ID, [
    chatProjection(BOT_CHAT_ID, {
      title: "Deploy bot",
      userId: "owner-1",
      hostId: HOST_ID,
      chatKind: "bot",
    }),
    chatProjection(THREAD_ID, {
      title: start.title,
      userId: "owner-1",
      hostId: HOST_ID,
      chatKind: "thread",
      threadOf: BOT_CHAT_ID,
      createdAt: ANCHOR_AT,
      anchorRemovedAt: start.anchorRemovedAt,
      ...(start.anchorMessageId === null
        ? {}
        : { anchorMessageId: start.anchorMessageId, anchorAt: ANCHOR_AT }),
    }),
  ]);
  const session = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (session === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(session, HOST_ID);
  render(
    <EpicSessionContext value={session}>
      <CourierThreadStart
        taskId={EPIC_ID}
        chatId={THREAD_ID}
        sessionHostId={HOST_ID}
        hasMessages={hasMessages}
      />
    </EpicSessionContext>,
  );
}

afterEach(() => {
  cleanup();
  __getChatSessionRegistryForTests().disposeAll();
  coolAllEpics();
});

const KEPT: ThreadStartCase = {
  anchorMessageId: ANCHOR_BLOCK_ID,
  anchorRemovedAt: undefined,
  title: "Thread",
};

const REMOVED: ThreadStartCase = {
  ...KEPT,
  anchorRemovedAt: 1_700_000_100_000,
};

const STARTED_AT_MESSAGE = `Started by you from a message at ${courierClockLabel(ANCHOR_AT)}`;

describe("how a thread's first row says it started", () => {
  it("says the message was deleted from the thread's record, with the bot's chat not open", () => {
    renderThreadStart(REMOVED);
    expect(screen.getByText(/Started by/).textContent).toBe(
      "Started by you from a deleted message",
    );
  });

  it("says it from the record alone when the bot's chat is open and now holds a message under the same id", () => {
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    renderThreadStart(REMOVED);
    expect(screen.getByText(/Started by/).textContent).toBe(
      "Started by you from a deleted message",
    );
  });

  it("titles a removed untitled thread as new, never from the replacement message", () => {
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    renderThreadStart({ ...REMOVED, title: "" });
    expect(screen.getByRole("heading").textContent).toBe("New thread");
  });

  it("titles a live untitled thread from the message it started from", () => {
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    renderThreadStart({ ...KEPT, title: "" });
    expect(screen.getByRole("heading").textContent).toBe("The deploy is green");
  });

  it("says it from the record alone when the bot's chat is only partly loaded", () => {
    openBotChatSession({
      rowCount: 9,
      messages: [botReply("other", "other-block")],
    });
    renderThreadStart(REMOVED);
    expect(screen.getByText(/Started by/).textContent).toBe(
      "Started by you from a deleted message",
    );
  });

  it("does not infer a removal from the bot's chat being partly loaded and missing the message", () => {
    openBotChatSession({
      rowCount: 9,
      messages: [botReply("other", "other-block")],
    });
    renderThreadStart(KEPT);
    expect(screen.getByText(/Started by/).textContent).toBe(STARTED_AT_MESSAGE);
  });

  it("does not infer a removal from the bot's chat being open, whole, and missing the message", () => {
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("other", "other-block")],
    });
    renderThreadStart(KEPT);
    expect(screen.getByText(/Started by/).textContent).toBe(STARTED_AT_MESSAGE);
  });

  it("says from a message, with its time, while the bot's chat still holds it", () => {
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("reply", ANCHOR_BLOCK_ID)],
    });
    renderThreadStart(KEPT);
    expect(screen.getByText(/Started by/).textContent).toBe(STARTED_AT_MESSAGE);
  });

  it("says from a message when the bot's chat is not open in this window", () => {
    renderThreadStart(KEPT);
    expect(screen.getByText(/Started by/).textContent).toBe(STARTED_AT_MESSAGE);
  });

  it("says when a fresh thread started, even with the bot's chat open and whole", () => {
    openBotChatSession({
      rowCount: 1,
      messages: [botReply("other", "other-block")],
    });
    renderThreadStart(FRESH);
    expect(screen.getByText(/Started by/).textContent).toBe(
      `Started by you at ${courierClockLabel(ANCHOR_AT)}`,
    );
  });
});

describe("the empty start of a new thread", () => {
  it("says it is the same bot in a side conversation that starts without the messages of the other threads", () => {
    renderEmptyThreadStart();

    expect(screen.getByText("New thread with Deploy bot")).not.toBeNull();
    expect(
      screen.getByText(
        "The same bot, in a side conversation. It starts without the messages from your other threads.",
      ),
    ).not.toBeNull();
  });

  it("says nothing of what the bot has learned or remembers", () => {
    renderEmptyThreadStart();

    expect(document.body.textContent).not.toMatch(/learned|memory|remember/i);
  });

  it("draws no start-of-thread header, which is for a thread that holds a message", () => {
    renderEmptyThreadStart();

    expect(screen.queryByText(/Started by/)).toBeNull();
  });
});
