import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatQueuedItem,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { PendingUserMessage } from "@/stores/chats/chat-session-store";
import {
  useRenderedMessages,
  type OpeningRows,
  type OpeningUserRow,
  type RenderedMessagesDisplayContext,
  type RenderedMessagesInput,
} from "@/stores/chats/rendered-messages";

/**
 * A new task's first message is drawn from its handoff before the chat has any
 * copy of it: as sent (no status) and keyed by its message id, so the copy
 * that arrives replaces it in place.
 */

const BINDING = {
  epicId: "epic-1",
  ownerId: "owner-1",
  ownerKind: "chat" as const,
  viewTabId: "tab-1",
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

const SENDER = { type: "user", userId: "owner-1" } as const;

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function openingRow(messageId: string, text: string, timestamp: number) {
  const row: OpeningUserRow = {
    messageId,
    content: content(text),
    attachments: [],
    settings: SETTINGS,
    timestamp,
    sender: SENDER,
  };
  return row;
}

const OPENING: OpeningRows = {
  message: openingRow("message-first", "Fix the build", 1000),
  followUps: [
    openingRow("message-follow-1", "Then list open PRs", 1001),
    openingRow("message-follow-2", "And close the stale ones", 1002),
  ],
};

function pendingCopy(messageId: string, text: string): PendingUserMessage {
  return {
    clientActionId: `action-${messageId}`,
    messageId,
    content: content(text),
    attachments: [],
    sender: SENDER,
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    deliveryPolicy: null,
    timestamp: 1000,
    restore: { content: content(text), browserAnnotations: [] },
    restoreWorktreeIntent: null,
    hostAcknowledged: false,
  };
}

function storedMessage(
  messageId: string,
  text: string,
): Extract<Message, { role: "user" }> {
  return {
    role: "user",
    messageId,
    sender: SENDER,
    message: { kind: "user", content: content(text), browserAnnotations: [] },
    timestamp: 1000,
    sessionAnchor: null,
  };
}

function waitingItem(
  messageId: string,
  text: string,
): Extract<ChatQueuedItem, { kind: "prompt" }> {
  return {
    kind: "prompt",
    queueItemId: `queue-${messageId}`,
    messageId,
    message: { kind: "user", content: content(text), browserAnnotations: [] },
    sender: SENDER,
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "same_turn",
    status: "steer_requested",
    targetTurnId: "turn-1",
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

function inputWith(
  patch: Partial<RenderedMessagesInput>,
): RenderedMessagesInput {
  return {
    messages: [],
    events: [],
    rowContext: {},
    pendingUserMessages: [],
    withdrawnMessageId: null,
    opening: OPENING,
    liveAssistantMessage: null,
    activeTurn: null,
    runStatus: "running",
    setupCardWindows: [],
    ...BINDING,
    ...patch,
  };
}

function render(initial: RenderedMessagesInput) {
  return renderHook(
    ({ current }: { current: RenderedMessagesInput }) =>
      useRenderedMessages(current, displayContext),
    { initialProps: { current: initial } },
  );
}

describe("a new task's opening rows", () => {
  it("draws the first message as a sent user row, then the local follow-ups as Sending in queue order", () => {
    const { result } = render(inputWith({}));

    const userRows = result.current.filter((row) => row.role === "user");
    expect(userRows.map((row) => [row.id, row.statusLabel ?? null])).toEqual([
      ["message-first", null],
      ["message-follow-1", "Sending"],
      ["message-follow-2", "Sending"],
    ]);
    expect(userRows[0]?.content).toBe("Fix the build");
  });

  it("keeps the first row sent after acceptance until its pending copy leaves", () => {
    const first = pendingCopy("message-first", "Fix the build");
    const other = pendingCopy("message-other", "Another message");
    const view = render(inputWith({ pendingUserMessages: [first] }));
    const statuses = () =>
      view.result.current
        .filter(
          (row) => row.id === first.messageId || row.id === other.messageId,
        )
        .map((row) => [row.id, row.statusLabel ?? null]);

    expect(statuses()).toEqual([["message-first", null]]);
    view.rerender({
      current: inputWith({
        pendingUserMessages: [first, other],
        opening: null,
      }),
    });
    expect(statuses()).toEqual([
      ["message-first", null],
      ["message-other", "Sending"],
    ]);
    view.rerender({
      current: inputWith({ pendingUserMessages: [other], opening: null }),
    });
    expect(statuses()).toEqual([["message-other", "Sending"]]);
  });

  it("keeps the opening's place when its pending copy was made after the follow-ups", () => {
    const first = {
      ...pendingCopy("message-first", "Fix the build"),
      timestamp: 2000,
    };
    const { result } = render(inputWith({ pendingUserMessages: [first] }));

    const userRows = result.current.filter((row) => row.role === "user");
    expect(userRows.map((row) => [row.id, row.createdAt])).toEqual([
      ["message-first", 1000],
      ["message-follow-1", 1001],
      ["message-follow-2", 1002],
    ]);
  });

  it("keeps a follow-up before the next one when its pending copy was made later", () => {
    const second = {
      ...pendingCopy("message-follow-1", "Then list open PRs"),
      timestamp: 2000,
    };
    const { result } = render(inputWith({ pendingUserMessages: [second] }));

    const userRows = result.current.filter((row) => row.role === "user");
    expect(userRows.map((row) => [row.id, row.createdAt])).toEqual([
      ["message-first", 1000],
      ["message-follow-1", 1001],
      ["message-follow-2", 1002],
    ]);
  });

  describe("when the stored first message was written after its follow-ups were queued", () => {
    // The follow-ups' times are drawn after the stored row's, so they stay
    // below it: only A's own time is the host's.
    const storedLater = {
      ...storedMessage("message-first", "Fix the build"),
      timestamp: 2000,
    };

    it.each<[string, PendingUserMessage[], string]>([
      ["before either follow-up has reached the host", [], "Sending"],
      [
        "with the first follow-up pending in the session",
        [
          {
            ...pendingCopy("message-follow-1", "Then list open PRs"),
            timestamp: 3000,
          },
        ],
        "Sending",
      ],
    ])(
      "draws the first message, then the follow-ups, once each, %s",
      (_name, pendingUserMessages, secondStatus) => {
        const { result } = render(
          inputWith({ messages: [storedLater], pendingUserMessages }),
        );

        const userRows = result.current.filter((row) => row.role === "user");
        expect(
          userRows.map((row) => [
            row.id,
            row.createdAt,
            row.statusLabel ?? null,
          ]),
        ).toEqual([
          ["message-first", 2000, null],
          ["message-follow-1", 2001, secondStatus],
          ["message-follow-2", 2002, "Sending"],
        ]);
      },
    );
  });

  it("is replaced by the stored message with the same id, in one row", () => {
    const view = render(inputWith({}));
    view.rerender({
      current: inputWith({
        messages: [storedMessage("message-first", "Fix the build")],
      }),
    });

    const rows = view.result.current.filter(
      (row) => row.id === "message-first",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.statusLabel ?? null).toBeNull();
    expect(
      view.result.current.filter((row) => row.id === "message-follow-1"),
    ).toHaveLength(1);
  });

  it("draws nothing of an opening when there is none", () => {
    const { result } = render(inputWith({ opening: null }));

    expect(result.current.some((row) => row.role === "user")).toBe(false);
  });

  it("draws the stored copy's text, not the opening's, once the stored message arrives", () => {
    const view = render(inputWith({}));
    view.rerender({
      current: inputWith({
        messages: [storedMessage("message-first", "Fix the build, edited")],
      }),
    });

    const rows = view.result.current.filter(
      (row) => row.id === "message-first",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.content).toBe("Fix the build, edited");
  });

  describe("when the host holds the first message in its queue", () => {
    const queued = new Set(["message-first"]);

    function firstRows<Row extends { readonly id: string }>(
      rows: ReadonlyArray<Row>,
    ): ReadonlyArray<Row> {
      return rows.filter((row) => row.id === "message-first");
    }

    it("draws one row for it, keeps it after the handoff is consumed, and yields to the stored message", () => {
      const view = render(
        inputWith({ queuedPromptMessageIds: queued, opening: OPENING }),
      );
      expect(firstRows(view.result.current)).toHaveLength(1);

      const queueItems = [waitingItem("message-first", "Fix the build")];
      view.rerender({
        current: inputWith({
          queuedPromptMessageIds: queued,
          queueItems,
          opening: null,
        }),
      });
      expect(firstRows(view.result.current)).toHaveLength(1);
      expect(firstRows(view.result.current)[0]?.content).toBe("Fix the build");

      view.rerender({
        current: inputWith({
          queuedPromptMessageIds: queued,
          queueItems,
          opening: null,
          messages: [storedMessage("message-first", "Fix the build, stored")],
        }),
      });
      const rows = firstRows(view.result.current);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.content).toBe("Fix the build, stored");
    });

    it("shows the queue item's text, edits included, once the handoff is over", () => {
      const view = render(
        inputWith({ queuedPromptMessageIds: queued, opening: OPENING }),
      );
      view.rerender({
        current: inputWith({
          queuedPromptMessageIds: queued,
          queueItems: [waitingItem("message-first", "Fix the build, queued")],
          opening: null,
        }),
      });
      expect(firstRows(view.result.current)[0]?.content).toBe(
        "Fix the build, queued",
      );

      view.rerender({
        current: inputWith({
          queuedPromptMessageIds: queued,
          queueItems: [waitingItem("message-first", "Fix the build, edited")],
          opening: null,
        }),
      });

      const rows = firstRows(view.result.current);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.content).toBe("Fix the build, edited");
    });

    it("shows an edited queue item's text while the handoff is still handed, with its follow-ups kept", () => {
      const { result } = render(
        inputWith({
          queuedPromptMessageIds: queued,
          queueItems: [waitingItem("message-first", "Fix the build, edited")],
          opening: OPENING,
        }),
      );

      const userRows = result.current.filter((row) => row.role === "user");
      expect(userRows.map((row) => [row.id, row.content])).toEqual([
        ["message-first", "Fix the build, edited"],
        ["message-follow-1", "Then list open PRs"],
        ["message-follow-2", "And close the stale ones"],
      ]);
    });

    it("shows the queue item's edit on the opening row while a pending copy holds the original and the item is not drawn as a row", () => {
      const original = {
        ...pendingCopy("message-first", "Fix the build"),
        timestamp: 2000,
      };
      const { result } = render(
        inputWith({
          queuedPromptMessageIds: queued,
          queueItems: [waitingItem("message-first", "Fix the build, edited")],
          pendingUserMessages: [original],
          opening: OPENING,
        }),
      );

      const rows = firstRows(result.current);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.content).toBe("Fix the build, edited");
      expect(rows[0]?.createdAt).toBe(1000);
      expect(rows[0]?.statusLabel ?? null).toBeNull();
    });

    it("does not keep a refused first message as sent", () => {
      const view = render(
        inputWith({ queuedPromptMessageIds: queued, opening: OPENING }),
      );
      expect(firstRows(view.result.current)).toHaveLength(1);

      view.rerender({
        current: inputWith({ queuedPromptMessageIds: queued, opening: null }),
      });

      expect(firstRows(view.result.current)).toHaveLength(0);
    });

    it("releases the kept opening when its message is withdrawn", () => {
      const view = render(inputWith({ opening: OPENING }));
      view.rerender({
        current: inputWith({
          opening: null,
          withdrawnMessageId: "message-first",
        }),
      });

      expect(firstRows(view.result.current)).toHaveLength(0);
    });

    it("draws the waiting row alone when the queue item is drawn as a row", () => {
      const { result } = render(
        inputWith({
          queuedPromptMessageIds: queued,
          waitingPersonSends: [waitingItem("message-first", "Fix the build")],
        }),
      );

      const rows = firstRows(result.current);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.statusLabel).toBe("Sent");
    });
  });

  describe("when the host's delivery view reports the first message started", () => {
    const userIds = (rows: ReadonlyArray<{ role: string; id: string }>) =>
      rows.filter((row) => row.role === "user").map((row) => row.id);

    it("does not redraw the first message once its stored row is gone, and keeps the follow-ups", () => {
      const { result } = render(
        inputWith({ startedMessageId: "message-first" }),
      );

      expect(userIds(result.current)).toEqual([
        "message-follow-1",
        "message-follow-2",
      ]);
    });

    it("keeps a stored row while present and does not resurrect the opening copy once removed", () => {
      const { result, rerender } = render(
        inputWith({
          startedMessageId: "message-first",
          messages: [storedMessage("message-first", "Stored server text")],
        }),
      );

      expect(userIds(result.current)).toEqual([
        "message-first",
        "message-follow-1",
        "message-follow-2",
      ]);
      expect(
        result.current.find((row) => row.id === "message-first")?.content,
      ).toBe("Stored server text");

      rerender({
        current: inputWith({
          startedMessageId: "message-first",
          messages: [],
        }),
      });

      expect(userIds(result.current)).toEqual([
        "message-follow-1",
        "message-follow-2",
      ]);
    });

    it.each<[string, string | null]>([
      ["nothing started", null],
      ["another message started", "message-other"],
    ])("still draws the first message when %s", (_name, startedMessageId) => {
      const { result } = render(inputWith({ startedMessageId }));

      expect(userIds(result.current)).toEqual([
        "message-first",
        "message-follow-1",
        "message-follow-2",
      ]);
    });
  });
});

describe("press order during a reconnect", () => {
  const reconnectOrder = ["a", "removed", "b", "c"];
  const first = { ...storedMessage("a", "first"), timestamp: 3000 };
  const second = waitingItem("b", "second");
  const echo = { ...second, queueItemId: "optimistic-send:action-b" };
  const third = pendingCopy("c", "third");
  const other = { ...storedMessage("other", "unrelated"), timestamp: 2000 };

  it("keeps the local queue echo and pending row behind their predecessor without restamping any row", () => {
    const { result } = render(
      inputWith({
        opening: null,
        reconnectOrder,
        messages: [other, first],
        waitingPersonSends: [echo],
        pendingUserMessages: [third],
      }),
    );
    expect(
      result.current
        .filter((row) => row.role === "user")
        .map((row) => [row.id, row.createdAt]),
    ).toEqual([
      ["other", 2000],
      ["a", 3000],
      ["b", 1000],
      ["c", 1000],
    ]);
  });

  it("respects host order even while a local copy is still present", () => {
    for (const host of [
      { messages: [first], waitingPersonSends: [second] },
      {
        messages: [storedMessage("b", "second"), first],
        waitingPersonSends: [echo],
      },
    ]) {
      const { result } = render(
        inputWith({
          opening: null,
          reconnectOrder,
          ...host,
          queuedPromptMessageIds: new Set(["b"]),
          pendingUserMessages: [pendingCopy("b", "second"), third],
        }),
      );
      expect(
        result.current
          .filter((row) => row.role === "user")
          .map((row) => row.id),
      ).toEqual(["b", "a", "c"]);
    }
  });
});
