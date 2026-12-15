import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type {
  AgentSender,
  Message,
} from "@traycer/protocol/persistence/epic/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatActiveTurn,
  ChatQueuedItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  queuedPromptMessageIds,
  splitWaitingPersonSends,
} from "@/components/chat/chat-queue-utils";
import type { PendingUserMessage } from "@/stores/chats/chat-session-store";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";
import {
  useRenderedMessages,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";
import { createWaitingSendHarness } from "./waiting-send-harness";

/**
 * In a bot's or a thread's chat the person's messages sent while a turn ran
 * and not delivered yet are drawn as sent rows at the end of the transcript,
 * with "Sent" under them (the row model's label for "waiting for the bot"),
 * where the queue panel used to list them; "Sending" only until the host has
 * the message.
 */

const BINDING = {
  epicId: "epic-1",
  ownerId: "owner-1",
  ownerKind: "chat" as const,
  viewTabId: "tab-1",
};

const ASSISTANT_SENDER: AgentSender = {
  type: "agent",
  harnessId: "claude",
  agentId: "claude-sonnet-4",
  displayName: "Claude Sonnet 4",
  reply: { expectsReply: false },
  inReplyTo: null,
};

const displayContext: RenderedMessagesDisplayContext = {
  resolveUserSenderLabel: () => "You",
  resolveUserSenderAvatarUrl: () => null,
  resolveAgentSenderDisplay: () => ({
    senderLabel: "Claude",
    providerLabel: "Claude Code",
    modelLabel: null,
  }),
  resolveAgentReasoningLabel: () => null,
  resolveAgentServiceTierLabel: () => null,
  contentBlocksPreview: () => "",
};

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

type WaitingItem = Extract<ChatQueuedItem, { kind: "prompt" }>;

function waiting(
  messageId: string,
  text: string,
  createdAt: number,
  changes: Partial<WaitingItem>,
): WaitingItem {
  return {
    kind: "prompt",
    queueItemId: `queue-${messageId}`,
    messageId,
    message: { kind: "user", content: content(text), browserAnnotations: [] },
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "same_turn",
    status: "steer_requested",
    targetTurnId: "turn-1",
    steerRequest: null,
    fallbackReason: null,
    createdAt,
    updatedAt: createdAt,
    ...changes,
  };
}

function userMessage(
  messageId: string,
  text: string,
  timestamp: number,
): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: { type: "user", userId: "owner-1" },
    message: { kind: "user", content: content(text), browserAnnotations: [] },
    timestamp,
    sessionAnchor: null,
  };
}

/** The running turn's assistant row, with some output so far. */
function runningTurn(
  timestamp: number,
): Extract<Message, { role: "assistant" }> {
  return {
    role: "assistant",
    messageId: "assistant-1",
    sender: ASSISTANT_SENDER,
    blocks: [
      {
        type: "text",
        blockId: "text-1",
        status: "completed",
        timestamp,
        text: "working on it",
        providerNotice: null,
      },
    ],
    startedAt: timestamp,
    timestamp,
    turnId: "turn-1",
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    envCredentialVar: null,
    imageResolutions: [],
  };
}

function inputWith(
  patch: Partial<RenderedMessagesInput>,
): RenderedMessagesInput {
  return {
    messages: [
      userMessage("message-first", "Start the migration", 1000),
      runningTurn(2000),
    ],
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "running",
    setupCardWindows: [],
    ...BINDING,
    ...patch,
  };
}

/** The ids the cases name, in the order the transcript draws them. */
function shown(ids: ReadonlyArray<string>): ReadonlyArray<string> {
  const named = new Set([
    "message-first",
    "assistant:turn-1",
    "message-sooner",
    "message-later",
  ]);
  return ids.filter((id) => named.has(id));
}

function render(initial: RenderedMessagesInput) {
  return renderHook(
    ({ current }: { current: RenderedMessagesInput }) =>
      useRenderedMessages(current, displayContext),
    { initialProps: { current: initial } },
  );
}

describe("a person's waiting message, in a bot's or a thread's chat", () => {
  it("is drawn as a sent user row with the status Sent and the message's id", () => {
    const { result } = render(
      inputWith({
        waitingPersonSends: [
          waiting("message-waiting", "and add a test", 3000, {}),
        ],
      }),
    );

    const row = result.current.find(
      (message) => message.id === "message-waiting",
    );
    expect(row?.role).toBe("user");
    expect(row?.statusLabel).toBe("Sent");
    expect(row?.content).toBe("and add a test");
  });

  it("follows the running turn's row, and keeps the order of the sends", () => {
    const { result } = render(
      inputWith({
        waitingPersonSends: [
          waiting("message-later", "second", 4000, {}),
          waiting("message-sooner", "first", 3000, {
            status: "pending",
            delivery: "next_turn",
          }),
        ],
      }),
    );

    // Any other row the running turn draws sits among these, not between
    // them: the waiting messages come last, in the order they were sent.
    expect(shown(result.current.map((message) => message.id))).toEqual([
      "message-first",
      "assistant:turn-1",
      "message-sooner",
      "message-later",
    ]);
  });

  it("is one row once the host's stored message with the same id arrives, and that row has no status", () => {
    const item = waiting("message-waiting", "and add a test", 3000, {});
    const view = render(inputWith({ waitingPersonSends: [item] }));
    expect(
      view.result.current.filter((message) => message.id === "message-waiting"),
    ).toHaveLength(1);

    view.rerender({
      current: inputWith({
        messages: [
          userMessage("message-first", "Start the migration", 1000),
          runningTurn(2000),
          userMessage("message-waiting", "and add a test", 3000),
        ],
        // The queue item can outlive its stored row by a frame.
        waitingPersonSends: [item],
      }),
    });

    const rows = view.result.current.filter(
      (message) => message.id === "message-waiting",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.statusLabel ?? null).toBeNull();
  });

  it("is not drawn once its delivery is withdrawn", () => {
    const { result } = render(
      inputWith({
        waitingPersonSends: [
          waiting("message-waiting", "never mind", 3000, {}),
        ],
        withdrawnMessageId: "message-waiting",
      }),
    );

    expect(
      result.current.some((message) => message.id === "message-waiting"),
    ).toBe(false);
  });

  it("says exactly Sent for a message the host downgraded to run next, and says the reason nowhere", () => {
    const reason = "this agent cannot take a message mid-turn";
    const { result } = render(
      inputWith({
        waitingPersonSends: [
          waiting("message-fallback", "after this", 3000, {
            status: "fallback",
            delivery: "next_turn",
            fallbackReason: reason,
          }),
        ],
      }),
    );

    const row = result.current.find(
      (message) => message.id === "message-fallback",
    );
    expect(row?.statusLabel).toBe("Sent");
    expect(JSON.stringify(result.current)).not.toContain(reason);
  });

  it("draws nothing for a queue item that carries a command or another agent's text", () => {
    const { result } = render(
      inputWith({
        waitingPersonSends: [
          waiting("message-agent", "ping", 3000, {
            message: {
              kind: "agent",
              content: content("ping"),
              fromAgentId: "agent-1",
              senderTitle: null,
              senderHarnessId: null,
              reply: { expectsReply: false },
            },
          }),
        ],
      }),
    );

    expect(
      result.current.some((message) => message.id === "message-agent"),
    ).toBe(false);
  });

  it("draws no row when nothing waits, and the transcript is as it was", () => {
    const bare = render(inputWith({}));
    const empty = render(inputWith({ waitingPersonSends: [] }));

    expect(empty.result.current.map((message) => message.id)).toEqual(
      bare.result.current.map((message) => message.id),
    );
    expect(shown(bare.result.current.map((message) => message.id))).toEqual([
      "message-first",
      "assistant:turn-1",
    ]);
  });
});

function pendingSend(
  clientActionId: string,
  messageId: string,
  text: string,
  hostAcknowledged: boolean,
) {
  const pending: PendingUserMessage = {
    clientActionId,
    messageId,
    content: content(text),
    attachments: [],
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: null,
    timestamp: 3000,
    restore: { content: content(text), browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged,
  };
  return pending;
}

function statusOf(
  rows: ReadonlyArray<{
    readonly id: string;
    readonly statusLabel: string | null;
  }>,
  id: string,
): string | null {
  const row = rows.find((message) => message.id === id);
  expect(row).toBeDefined();
  return row?.statusLabel ?? null;
}

describe("a person's own send, from this device to the host to the bot", () => {
  const ECHO = waiting("message-waiting", "and add a test", 3000, {
    queueItemId: optimisticQueuedItemId("action-1"),
  });

  it("reads Sending as this device's queue echo while its action is unanswered, then Sent", () => {
    const view = render(
      inputWith({
        waitingPersonSends: [ECHO],
        unansweredSendIds: new Set(["action-1"]),
      }),
    );
    expect(statusOf(view.result.current, "message-waiting")).toBe("Sending");

    view.rerender({
      current: inputWith({
        waitingPersonSends: [ECHO],
        unansweredSendIds: new Set(),
      }),
    });
    expect(statusOf(view.result.current, "message-waiting")).toBe("Sent");
  });

  it("reads Sent for the host's own queue item whether or not an acknowledgement is known", () => {
    const view = render(
      inputWith({
        waitingPersonSends: [
          waiting("message-waiting", "and add a test", 3000, {}),
        ],
      }),
    );
    expect(statusOf(view.result.current, "message-waiting")).toBe("Sent");
  });

  it("reads Sending as the local copy until the host has acknowledged it, then Sent", () => {
    const pending = pendingSend(
      "action-1",
      "message-pending",
      "on its way",
      false,
    );
    const view = render(inputWith({ pendingUserMessages: [pending] }));
    expect(statusOf(view.result.current, "message-pending")).toBe("Sending");

    view.rerender({
      current: inputWith({
        pendingUserMessages: [{ ...pending, hostAcknowledged: true }],
      }),
    });
    expect(statusOf(view.result.current, "message-pending")).toBe("Sent");
  });

  it("never goes back to Sending between the host's queue letting the message go and its transcript storing it", () => {
    const pending = pendingSend(
      "action-1",
      "message-pending",
      "on its way",
      true,
    );
    const queued = waiting("message-pending", "on its way", 3000, {});
    const view = render(
      inputWith({
        pendingUserMessages: [pending],
        waitingPersonSends: [queued],
        queuedPromptMessageIds: new Set(["message-pending"]),
      }),
    );
    const rowsOf = () =>
      view.result.current.filter((message) => message.id === "message-pending");
    expect(rowsOf()).toHaveLength(1);
    expect(statusOf(view.result.current, "message-pending")).toBe("Sent");

    // The queue item is gone; the transcript has no message yet.
    view.rerender({
      current: inputWith({
        pendingUserMessages: [pending],
      }),
    });
    expect(rowsOf()).toHaveLength(1);
    expect(statusOf(view.result.current, "message-pending")).toBe("Sent");

    // The transcript stores it: the one row is the stored message.
    view.rerender({
      current: inputWith({
        messages: [
          userMessage("message-first", "Start the migration", 1000),
          runningTurn(2000),
          userMessage("message-pending", "on its way", 3000),
        ],
        pendingUserMessages: [pending],
      }),
    });
    expect(rowsOf()).toHaveLength(1);
    expect(rowsOf()[0]?.statusLabel ?? null).toBeNull();
  });
});

describe("the same waiting message as the view of its chat switches", () => {
  const ITEM = waiting("message-waiting", "and add a test", 3000, {});
  const QUEUE = { status: "idle" as const, items: [ITEM] };

  /** The transcript's rows and the panel's items for the message, as the tile hands them on. */
  function drawn(steerByDefault: boolean): {
    readonly transcript: number;
    readonly panel: number;
  } {
    const split = splitWaitingPersonSends(QUEUE, steerByDefault);
    const { result } = render(
      inputWith({
        waitingPersonSends: split.waiting,
        queuedPromptMessageIds: queuedPromptMessageIds(QUEUE.items),
        pendingUserMessages: [],
      }),
    );
    return {
      transcript: result.current.filter(
        (message) => message.id === "message-waiting",
      ).length,
      panel: split.panel.items.length,
    };
  }

  it("is one waiting row in the conversation view and one queue row in the Detailed view, never both and never neither", () => {
    expect(drawn(true)).toEqual({ transcript: 1, panel: 0 });
    expect(drawn(false)).toEqual({ transcript: 0, panel: 1 });
    expect(drawn(true)).toEqual({ transcript: 1, panel: 0 });
  });
});

describe("waitingForTurn on a message held for the next turn", () => {
  const ACTIVE_TURN: ChatActiveTurn = {
    agentMode: "regular",
    sameTurnSteeringSupported: true,
    turnId: "turn-1",
    status: "running",
    harnessId: "claude",
    model: "claude-sonnet",
    profileId: null,
    userMessageId: "message-first",
    startedAt: 2000,
    updatedAt: 2000,
    reasoningEffort: null,
    serviceTier: null,
  };

  it.each(["pending", "fallback"] as const)(
    "sets waitingForTurn for a host next_turn %s item while a turn runs",
    (status) => {
      const { result } = render(
        inputWith({
          activeTurn: ACTIVE_TURN,
          waitingPersonSends: [
            waiting("message-waiting", "after this", 3000, {
              delivery: "next_turn",
              status,
            }),
          ],
        }),
      );

      const row = result.current.find(
        (message) => message.id === "message-waiting",
      );
      expect(row?.waitingForTurn).toEqual({
        queueItemId: "queue-message-waiting",
      });
    },
  );

  it("keeps statusLabel Sent without waitingForTurn for a same_turn steer_requested item", () => {
    const { result } = render(
      inputWith({
        activeTurn: ACTIVE_TURN,
        waitingPersonSends: [
          waiting("message-steer", "steer this", 3000, {
            delivery: "same_turn",
            status: "steer_requested",
          }),
        ],
      }),
    );

    const row = result.current.find(
      (message) => message.id === "message-steer",
    );
    expect(row?.statusLabel).toBe("Sent");
    expect(row?.waitingForTurn).toBeUndefined();
  });

  it("omits waitingForTurn for an optimistic queue echo", () => {
    const { result } = render(
      inputWith({
        activeTurn: ACTIVE_TURN,
        waitingPersonSends: [
          waiting("message-echo", "local echo", 3000, {
            queueItemId: optimisticQueuedItemId("action-1"),
            delivery: "next_turn",
            status: "pending",
          }),
        ],
      }),
    );

    const row = result.current.find((message) => message.id === "message-echo");
    expect(row?.waitingForTurn).toBeUndefined();
  });

  it("keeps statusLabel Sent without waitingForTurn when no turn is running", () => {
    const { result } = render(
      inputWith({
        activeTurn: null,
        waitingPersonSends: [
          waiting("message-idle", "when idle", 3000, {
            delivery: "next_turn",
            status: "pending",
          }),
        ],
      }),
    );

    const row = result.current.find((message) => message.id === "message-idle");
    expect(row?.statusLabel).toBe("Sent");
    expect(row?.waitingForTurn).toBeUndefined();
  });

  it("keeps statusLabel Sent without waitingForTurn on a draining copy after the host removes the item from the queue", () => {
    const harness = createWaitingSendHarness();
    harness.open(true);
    harness.queueAdd("message-waiting", 3000);

    const waitingRow = harness
      .rows()
      .find((row) => row.id === "message-waiting");
    expect(waitingRow?.waitingForTurn).toEqual({
      queueItemId: "queue-message-waiting",
    });

    // The host removes the item from its queue before storing the message:
    // queueWithDrainingPrompts keeps the row on screen as a draining copy,
    // which still carries statusLabel Sent (plain "Waiting") without waitingForTurn.
    harness.queueRemove("message-waiting");
    const drainingRow = harness
      .rows()
      .find((row) => row.id === "message-waiting");
    expect(drainingRow?.statusLabel).toBe("Sent");
    expect(drainingRow?.waitingForTurn).toBeUndefined();
  });

  it("draws exactly one row with the edited remote text while a reconnected queued prompt drains before storage", () => {
    const harness = createWaitingSendHarness();
    harness.open(false);
    const sent = harness.send("original local text");
    harness.ack(sent.clientActionId, "accepted");

    harness.disconnect();
    harness.reconnectWithQueued(sent.messageId, "edited remote text", 3000);

    // Host removes the queue item (now draining) one frame before storing it.
    harness.queueRemove(sent.messageId);
    const drainingRows = harness
      .rows()
      .filter((row) => row.id === sent.messageId);
    expect(drainingRows).toHaveLength(1);
    expect(drainingRows[0]?.content).toBe("edited remote text");

    harness.accept(sent.messageId, 4000);
    const storedRows = harness
      .rows()
      .filter((row) => row.id === sent.messageId);
    expect(storedRows).toHaveLength(1);
    expect(storedRows[0]?.content).toBe("edited remote text");
  });
});
