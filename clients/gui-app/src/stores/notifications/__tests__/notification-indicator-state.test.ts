import { taskAttention } from "@/components/task-bots/task-panel/task-attention-items";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type {
  HostNotificationsCloudFeedRow,
  HostNotificationsCloudFeedRowV17,
  HostNotificationsCloudFeedRowV111,
  HostNotificationsCloudFeedRowV117,
  HostNotificationsIndicatorState,
  HostNotificationsIndicatorStateResponse,
} from "@traycer/protocol/host/notifications/contracts";
import {
  indicatorHasUnread,
  mergeIndicatorStateResponses,
  mergeLocalPartitionIntoCloudIndicators,
  NotificationIndicatorAccumulator,
  notificationIndicatorStateOf,
  selectCloudNotificationIndicatorProjection,
  selectCloudNotificationIndicators,
  selectNotificationIndicatorState,
  selectUnreadLocalChatFailures,
  selectUnreadLocalFailures,
  type NotificationIndicatorRecords,
  type RequestedIndicatorIds,
} from "@/stores/notifications/notification-indicator-state";
import type { AppLocalNotificationEntry } from "@/stores/notifications/app-local-notifications-store";

/** An entity whose unread rows light no glyph: they are counted and nothing
 * else. `null` is a host that does not count. */
function counted(unreadCount: number | null): HostNotificationsIndicatorState {
  return {
    pendingApproval: false,
    pendingInterview: false,
    pendingFork: false,
    unreadFailure: false,
    unreadDone: false,
    unreadCount,
    unreadWorthReading: false,
  };
}

describe("notification indicator state", () => {
  it("merges an unread app-local failure into host indicator flags", () => {
    const state = selectNotificationIndicatorState(
      {
        byId: {
          terminal: {
            id: "terminal",
            updatedAt: 1,
            readAt: null,
            kind: "terminal.closed",
            sourceRef: "terminal",
            payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
            message: "Terminal closed",
            detail: null,
            displayedUpdatedAt: null,
          },
        },
      },
      { epicId: "epic-1", chatId: "chat-1" },
      null,
      {
        indicators: {
          epics: {},
          chats: {
            "chat-1": {
              unreadFailure: false,
              pendingFork: false,
              pendingApproval: true,
              pendingInterview: false,
              unreadDone: true,
              unreadCount: 1,
              unreadWorthReading: true,
            },
          },
        },
        highlightUnread: "all",
      },
    );

    expect(state).toEqual({
      unreadFailure: true,
      unreadNonTerminalFailure: false,
      unreadTerminalFailure: true,
      pendingApproval: true,
      pendingInterview: false,
      unreadDone: true,
    });
  });

  it("keeps the epic indicator lit for unread chat-local failures", () => {
    const state = selectNotificationIndicatorState(
      {
        byId: {
          terminal: {
            id: "terminal",
            updatedAt: 1,
            readAt: null,
            kind: "terminal.closed",
            sourceRef: "terminal",
            payload: { kind: "chat", epicId: "epic-1", chatId: "chat-1" },
            message: "Terminal closed",
            detail: null,
            displayedUpdatedAt: null,
          },
        },
      },
      { epicId: "epic-1" },
      null,
      { indicators: { epics: {}, chats: {} }, highlightUnread: "all" },
    );

    expect(state.unreadFailure).toBe(true);
    expect(state.unreadNonTerminalFailure).toBe(false);
    expect(state.unreadTerminalFailure).toBe(true);
  });

  it("keeps a host-bound tab free of another host's local failure", () => {
    const state = {
      byId: {
        failure: {
          id: "failure",
          originHostId: "host-a",
          updatedAt: 1,
          readAt: null,
          kind: "stream.transport.error" as const,
          sourceRef: "chat-1",
          payload: {
            kind: "chat" as const,
            epicId: "epic-1",
            chatId: "chat-1",
          },
          message: "Connection lost",
          detail: null,
          displayedUpdatedAt: null,
        },
      },
    };
    const entity = { epicId: "epic-1", chatId: "chat-1" };
    const indicators = { epics: {}, chats: {} };

    expect(
      selectNotificationIndicatorState(state, entity, "host-b", {
        indicators,
        highlightUnread: "all",
      }).unreadFailure,
    ).toBe(false);
    expect(
      selectNotificationIndicatorState(state, entity, "host-a", {
        indicators,
        highlightUnread: "all",
      }).unreadFailure,
    ).toBe(true);
  });
});

/** The cloud predicates mirror the host's `indicatorState` SQL, so these pin
 * prompt aggregation, terminal chronology, and the entity join against that
 * source rather than against the shape of the code under them. */
describe("what stands out under each Highlight unread messages choice", () => {
  const noLocalFailure = { terminal: false, nonTerminal: false };
  const entity = { epicId: "epic-1", chatId: "chat-1" };
  const quiet = counted(0);

  function stateOf(
    host: HostNotificationsIndicatorState,
    highlightUnread: "all" | "worth-reading",
  ) {
    return notificationIndicatorStateOf(noLocalFailure, entity, null, {
      indicators: { epics: {}, chats: { "chat-1": host } },
      highlightUnread,
    });
  }

  it.each([
    {
      message: "a skippable message",
      unreadDone: true,
      unreadWorthReading: false,
      all: true,
      worthReading: false,
    },
    {
      message: "a must-read message",
      unreadDone: true,
      unreadWorthReading: true,
      all: true,
      worthReading: true,
    },
    {
      message: "a message nobody marked",
      unreadDone: true,
      unreadWorthReading: null,
      all: true,
      worthReading: true,
    },
    {
      message: "nothing unread",
      unreadDone: false,
      unreadWorthReading: false,
      all: false,
      worthReading: false,
    },
  ])(
    "answers $message under each choice",
    ({ unreadDone, unreadWorthReading, all, worthReading }) => {
      const host = { ...quiet, unreadDone, unreadWorthReading };

      expect(stateOf(host, "all").unreadDone).toBe(all);
      expect(stateOf(host, "worth-reading").unreadDone).toBe(worthReading);
    },
  );

  it.each(["all", "worth-reading"] as const)(
    "keeps a question, an approval and a failure beside a skippable message under %s",
    (highlightUnread) => {
      const host = {
        ...quiet,
        pendingInterview: true,
        pendingApproval: true,
        unreadFailure: true,
        unreadDone: true,
      };

      expect(stateOf(host, highlightUnread)).toMatchObject({
        pendingInterview: true,
        pendingApproval: true,
        unreadFailure: true,
      });
    },
  );
});

describe("cloud notification indicator derivation", () => {
  function wrap(
    entryId: string,
    entry: HostNotificationsCloudFeedRow["entry"],
  ): HostNotificationsCloudFeedRow {
    return {
      entryId,
      originHostId: "host-b",
      coalesceKey: `${entry.kind}:chat-1`,
      entry,
      presentation: { epicTitle: null, chatTitle: null },
    };
  }

  /** An `agent.stopped` occurrence, the arm every terminal severity rides. */
  function stopped(
    entryId: string,
    severity: "done" | "failure" | "info",
    readAt: number | null,
  ): HostNotificationsCloudFeedRow {
    return stoppedAt({
      entryId,
      severity,
      readAt,
      updatedAt: 1,
      chatId: "chat-1",
    });
  }

  function stoppedAt(input: {
    readonly entryId: string;
    readonly severity: "done" | "failure" | "info";
    readonly readAt: number | null;
    readonly updatedAt: number;
    readonly chatId: string;
  }): HostNotificationsCloudFeedRow {
    return wrap(input.entryId, {
      id: input.entryId,
      updatedAt: input.updatedAt,
      readAt: input.readAt,
      kind: "agent.stopped",
      sourceRef: null,
      severity: input.severity,
      outcome: "completed",
      epicId: "epic-1",
      chatId: input.chatId,
      payload: {
        kind: "chat",
        epicId: "epic-1",
        chatId: input.chatId,
        outcome: "completed",
      },
    });
  }

  /** A bot's answer: the `done` row the host mints once per participant, on
   * the bot's epic and the thread's chat. */
  function botAnswer(
    entryId: string,
    threadId: string,
    readAt: number | null,
  ): HostNotificationsCloudFeedRowV17 {
    return {
      entryId,
      originHostId: "host-b",
      coalesceKey: `host.operation.finished:${entryId}`,
      entry: {
        id: entryId,
        updatedAt: 1,
        readAt,
        kind: "host.operation.finished",
        sourceRef: null,
        severity: "done",
        outcome: "completed",
        epicId: "bot-1",
        chatId: threadId,
        payload: {
          kind: "bot_thread_verdict",
          operation: "bot.thread.verdict",
          title: "Tracy answered",
          message: "Your question about the release",
          botId: "bot-1",
          threadId,
          replyMessageId: entryId,
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    };
  }

  /** The payload is inert for indicator derivation (only kind, severity and
   * the markers are read), but it is still shaped the way its entry kind's
   * producer shapes it, so the fixture is not a misleading example of a
   * legal-looking pairing production never emits. */
  function prompt(
    entryId: string,
    kind: "approval.requested" | "interview.requested",
    resolvedAt: number | null,
    readAt: number | null,
  ): HostNotificationsCloudFeedRow {
    const shared = {
      epicId: "epic-1",
      chatId: "chat-1",
      chatTitle: "Chat",
      taskTitle: "Epic",
    };
    return wrap(entryId, {
      id: entryId,
      updatedAt: 1,
      readAt,
      kind,
      sourceRef: null,
      severity: "needs_action",
      outcome: null,
      resolvedAt,
      epicId: "epic-1",
      chatId: "chat-1",
      payload:
        kind === "approval.requested"
          ? { kind: "approval", ...shared, approvalId: entryId }
          : { kind: "interview", ...shared, interviewBlockId: entryId },
    });
  }

  function rowsById(
    rows: ReadonlyArray<HostNotificationsCloudFeedRowV17>,
  ): Record<string, HostNotificationsCloudFeedRowV17> {
    return Object.fromEntries(rows.map((entry) => [entry.entryId, entry]));
  }

  it.each([
    {
      state: "an open credits",
      cause: "credits" as const,
      resolvedAt: null,
      approval: true,
      failure: false,
    },
    {
      state: "a resolved credits",
      cause: "credits" as const,
      resolvedAt: 2,
      approval: false,
      failure: false,
    },
    {
      state: "an open, read failed-post",
      cause: "post_failed" as const,
      resolvedAt: null,
      approval: false,
      failure: true,
    },
    {
      state: "a resolved failed-post",
      cause: "post_failed" as const,
      resolvedAt: 2,
      approval: false,
      failure: false,
    },
  ])(
    "lights pendingApproval ($approval) and unreadFailure ($failure) for $state bot.service row",
    ({ cause, resolvedAt, approval, failure }) => {
      const row: HostNotificationsCloudFeedRowV117 = {
        entryId: "bot-service-1",
        originHostId: "host-b",
        coalesceKey: "bot.service:chat-1",
        entry: {
          id: "bot-service-1",
          updatedAt: 1,
          readAt: 1,
          kind: "bot.service",
          sourceRef: null,
          severity: "needs_action",
          outcome: null,
          resolvedAt,
          epicId: "epic-1",
          chatId: "chat-1",
          payload: {
            kind: "bot_service",
            epicId: "epic-1",
            chatId: "chat-1",
            chatTitle: "Chat",
            taskTitle: "Epic",
            service: "slack",
            cause,
            account: null,
          },
        },
        presentation: { epicTitle: null, chatTitle: null },
      };

      const result = selectCloudNotificationIndicators(
        { [row.entryId]: row },
        ["epic-1"],
        ["chat-1"],
      );

      for (const states of [result.epics, result.chats]) {
        expect(
          Object.values(states).some((state) => state.pendingApproval),
        ).toBe(approval);
        expect(Object.values(states).some((state) => state.unreadFailure)).toBe(
          failure,
        );
      }
    },
  );

  it("lights the question glyph for an agent's question request and approval for its permission request", () => {
    const opened = (
      chatId: string,
      requestKind: "input" | "permission",
    ): HostNotificationsCloudFeedRowV111 => ({
      entryId: `request-${chatId}`,
      originHostId: "host-b",
      coalesceKey: `request.opened:${chatId}`,
      entry: {
        id: `request-${chatId}`,
        updatedAt: 1,
        readAt: null,
        kind: "request.opened",
        sourceRef: null,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "epic-1",
        chatId,
        payload: {
          kind: "agent_request",
          epicId: "epic-1",
          chatId,
          chatTitle: "Chat",
          taskTitle: "Epic",
          requestId: `request-${chatId}`,
          requestKind,
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    });
    const rows = [opened("chat-q", "input"), opened("chat-p", "permission")];

    const result = selectCloudNotificationIndicators(
      Object.fromEntries(rows.map((row) => [row.entryId, row])),
      [],
      ["chat-q", "chat-p"],
    );

    expect(result.chats["chat-q"]).toMatchObject({
      pendingApproval: false,
      pendingInterview: true,
    });
    expect(result.chats["chat-p"]).toMatchObject({
      pendingApproval: true,
      pendingInterview: false,
    });
  });

  it("keeps an unread review decision out of task and chat indicators and counts", () => {
    const decided: HostNotificationsCloudFeedRowV111 = {
      entryId: "review-decided-1",
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "a2a-review:review-1",
      entry: {
        id: "review-decided-1",
        updatedAt: 1,
        readAt: null,
        kind: "a2a.review.decided",
        sourceRef: null,
        severity: "info",
        outcome: "completed",
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "a2a_review_decided",
          reviewId: "review-1",
          decision: "approved",
          epicId: "epic-1",
          chatId: "chat-1",
          hostId: "host-1",
          surface: "chat",
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    };

    const result = selectCloudNotificationIndicators(
      { [decided.entryId]: decided },
      ["epic-1"],
      ["chat-1"],
    );

    expect(result.chats).toEqual({});
    expect(result.epics).toEqual({});
  });

  it("keeps an unread waiting review count out of task and chat indicators", () => {
    const pending: HostNotificationsCloudFeedRowV117 = {
      entryId: "review-pending-1",
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "a2a-review-queue:env-1",
      entry: {
        id: "review-pending-1",
        updatedAt: 1,
        readAt: null,
        kind: "a2a.review.pending",
        sourceRef: null,
        severity: "needs_action",
        outcome: "completed",
        epicId: null,
        chatId: null,
        payload: {
          kind: "a2a_review_pending",
          environmentId: "env-1",
          pendingCount: 2,
          revision: 1,
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    };

    const result = selectCloudNotificationIndicators(
      { [pending.entryId]: pending },
      ["epic-1"],
      ["chat-1"],
    );

    expect(result.chats).toEqual({});
    expect(result.epics).toEqual({});
  });

  it("keeps a feedback draft out of task and chat indicators", () => {
    const row: HostNotificationsCloudFeedRowV17 = {
      entryId: "draft-1",
      originHostId: "host-b",
      coalesceKey: "feedback.drafted:chat-1",
      entry: {
        id: "draft-1",
        updatedAt: 1,
        readAt: null,
        kind: "feedback.drafted",
        sourceRef: "draft-1",
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "feedback_draft",
          epicId: "epic-1",
          chatId: "chat-1",
          chatTitle: "Chat",
          taskTitle: "Epic",
          blockId: "draft-1",
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    };
    expect(
      selectCloudNotificationIndicators(
        rowsById([row]),
        ["epic-1"],
        ["chat-1"],
      ),
    ).toEqual({
      epics: {},
      chats: {},
    });
  });

  it("does not light the chat's approval glyph for an unresolved browser prompt, though its unread row is counted", () => {
    const browserRow: HostNotificationsCloudFeedRowV17 = {
      entryId: "browser-1",
      originHostId: "host-b",
      coalesceKey: "browser.human.needed:chat-1",
      entry: {
        id: "browser-1",
        updatedAt: 1,
        readAt: null,
        kind: "browser.human.needed",
        sourceRef: null,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "browser_human_needed",
          epicId: "epic-1",
          chatId: "chat-1",
          sessionId: "session-1",
          tabId: "tab-1",
          reason: "sign in",
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    };
    const result = selectCloudNotificationIndicators(
      { "browser-1": browserRow },
      ["epic-1"],
      ["chat-1"],
    );

    expect(result.chats).toEqual({ "chat-1": counted(1) });
    expect(result.epics).toEqual({ "epic-1": counted(1) });
  });

  it("excludes unread collab.invited cloud rows from epic unread counts and approval glyphs", () => {
    const inviteRow: HostNotificationsCloudFeedRowV111 = {
      entryId: "collab-invite-1",
      originHostId: "00000000-0000-0000-0000-000000000000",
      coalesceKey: "collab:access:epic-1",
      entry: {
        id: "collab-invite-1",
        updatedAt: 1,
        readAt: null,
        kind: "collab.invited",
        sourceRef: null,
        severity: "needs_action",
        outcome: "completed",
        epicId: "epic-1",
        chatId: null,
        payload: {
          kind: "collab_invited",
          epicId: "epic-1",
          actorName: "Alice",
        },
      },
      presentation: { epicTitle: "Roadmap", chatTitle: null },
    };
    const countedRow: HostNotificationsCloudFeedRowV111 = {
      entryId: "browser-2",
      originHostId: "host-b",
      coalesceKey: "browser.human.needed:chat-2",
      entry: {
        id: "browser-2",
        updatedAt: 2,
        readAt: null,
        kind: "browser.human.needed",
        sourceRef: null,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "epic-2",
        chatId: "chat-2",
        payload: {
          kind: "browser_human_needed",
          epicId: "epic-2",
          chatId: "chat-2",
          sessionId: "session-2",
          tabId: "tab-2",
          reason: "sign in",
        },
      },
      presentation: { epicTitle: null, chatTitle: null },
    };

    const result = selectCloudNotificationIndicators(
      { "collab-invite-1": inviteRow, "browser-2": countedRow },
      ["epic-1", "epic-2"],
      [],
    );

    expect(result.epics).toEqual({ "epic-2": counted(1) });
    expect(result.chats).toEqual({});
  });

  it("uses the origin's durable terminal ordering cursor", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([
        stoppedAt({
          entryId: "0001-failure-unread",
          severity: "failure",
          readAt: null,
          updatedAt: 1,
          chatId: "chat-1",
        }),
        stoppedAt({
          entryId: "0002-done-unread",
          severity: "done",
          readAt: null,
          updatedAt: 2,
          chatId: "chat-1",
        }),
      ]),
      [],
      ["chat-1"],
    );

    expect(result.chats["chat-1"]).toEqual({
      pendingApproval: false,
      pendingInterview: false,
      pendingFork: false,
      unreadFailure: false,
      unreadDone: true,
      unreadCount: 2,
      unreadWorthReading: true,
    });
  });

  it("keeps a newer failure above an older completion", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([
        stoppedAt({
          entryId: "0001-done-unread",
          severity: "done",
          readAt: null,
          updatedAt: 1,
          chatId: "chat-1",
        }),
        stoppedAt({
          entryId: "0002-failure-unread",
          severity: "failure",
          readAt: null,
          updatedAt: 2,
          chatId: "chat-1",
        }),
      ]),
      [],
      ["chat-1"],
    );

    expect(result.chats["chat-1"]).toEqual({
      pendingApproval: false,
      pendingInterview: false,
      pendingFork: false,
      unreadFailure: true,
      unreadDone: false,
      unreadCount: 2,
      unreadWorthReading: false,
    });
  });

  /** An `agent.stalled` row. Its `reason` is open text and decides nothing here. */
  function stalled(input: {
    readonly entryId: string;
    readonly reason: string;
    readonly readAt: number | null;
    readonly updatedAt: number;
  }): HostNotificationsCloudFeedRow {
    return wrap(input.entryId, {
      id: input.entryId,
      updatedAt: input.updatedAt,
      readAt: input.readAt,
      kind: "agent.stalled",
      sourceRef: null,
      severity: "failure",
      outcome: "errored",
      epicId: "epic-1",
      chatId: "chat-1",
      payload: {
        kind: "agent_stalled",
        epicId: "epic-1",
        chatId: "chat-1",
        agentId: "chat-1",
        agentName: "Chat",
        taskTitle: "Epic",
        reason: input.reason,
        title: "Slow",
        outcome: "errored",
      },
    });
  }

  // A stall's reason is open text: a `long_turn` row (written by hosts that
  // once alerted on long turns) is an ordinary stalled failure.
  describe.each(["provider_buffering", "long_turn"])(
    "an unread stall with reason %s",
    (reason) => {
      it("lights the failure glyph on its own and counts as unread", () => {
        const result = selectCloudNotificationIndicators(
          rowsById([
            stalled({
              entryId: "0001-stall",
              reason,
              readAt: null,
              updatedAt: 1,
            }),
          ]),
          [],
          ["chat-1"],
        );

        expect(result.chats["chat-1"]).toEqual({
          pendingApproval: false,
          pendingInterview: false,
          pendingFork: false,
          unreadFailure: true,
          unreadDone: false,
          unreadCount: 1,
          unreadWorthReading: false,
        });
      });

      it("ends an older unread completion", () => {
        const result = selectCloudNotificationIndicators(
          rowsById([
            stoppedAt({
              entryId: "0001-done-unread",
              severity: "done",
              readAt: null,
              updatedAt: 1,
              chatId: "chat-1",
            }),
            stalled({
              entryId: "0002-stall",
              reason,
              readAt: null,
              updatedAt: 2,
            }),
          ]),
          [],
          ["chat-1"],
        );

        expect(result.chats["chat-1"]).toMatchObject({
          unreadDone: false,
          unreadFailure: true,
        });
      });

      it("keeps an older unread failure lit", () => {
        const result = selectCloudNotificationIndicators(
          rowsById([
            stoppedAt({
              entryId: "0001-failure-unread",
              severity: "failure",
              readAt: null,
              updatedAt: 1,
              chatId: "chat-1",
            }),
            stalled({
              entryId: "0002-stall",
              reason,
              readAt: null,
              updatedAt: 2,
            }),
          ]),
          [],
          ["chat-1"],
        );

        expect(result.chats["chat-1"]).toMatchObject({
          unreadFailure: true,
          unreadDone: false,
        });
      });
    },
  );

  it("treats a read long_turn stall exactly like a read ordinary stall", () => {
    const resultFor = (reason: string) =>
      selectCloudNotificationIndicators(
        rowsById([
          stoppedAt({
            entryId: "0001-done-unread",
            severity: "done",
            readAt: null,
            updatedAt: 1,
            chatId: "chat-1",
          }),
          stalled({ entryId: "0002-stall", reason, readAt: 5, updatedAt: 2 }),
        ]),
        [],
        ["chat-1"],
      ).chats["chat-1"];

    expect(resultFor("long_turn")).toEqual(resultFor("provider_buffering"));
  });

  it("keeps an unread task reachable even when only an archived worker replied", () => {
    const chat = {
      id: "worker",
      hostId: "host-b",
      updatedAt: 2,
      archivedAt: 3,
      chatKind: "agent",
    };
    const result = selectCloudNotificationIndicators(
      rowsById([
        stoppedAt({
          entryId: "worker-done",
          severity: "done",
          readAt: null,
          updatedAt: 2,
          chatId: chat.id,
        }),
      ]),
      ["epic-1"],
      [chat.id],
    );
    expect(result.epics["epic-1"].unreadDone).toBe(true);
    const unread = new Map([
      [chatFailureKey(chat.hostId, chat.id), result.chats[chat.id].unreadDone],
    ]);
    expect(
      taskAttention({
        chats: [chat],
        needsYou: new Map(),
        failures: new Map(),
        unread,
        artifacts: [],
      }),
    ).toEqual([{ kind: "chat", id: "worker", tone: "unread", updatedAt: 2 }]);
  });

  it("lets a later completion own the glyph while retaining the failure row", () => {
    const failure = stoppedAt({
      entryId: "0001-workspace-failure",
      severity: "failure",
      readAt: null,
      updatedAt: 1,
      chatId: "chat-1",
    });
    const done = stoppedAt({
      entryId: "0002-agent-done",
      severity: "done",
      readAt: null,
      updatedAt: 2,
      chatId: "chat-1",
    });
    const result = selectCloudNotificationIndicators(
      rowsById([
        { ...failure, coalesceKey: "workspace.operation.failed:event-1" },
        { ...done, coalesceKey: "agent.stopped:chat-1" },
      ]),
      ["epic-1"],
      ["chat-1"],
    );

    expect(result.epics["epic-1"]).toMatchObject({
      unreadFailure: false,
      unreadDone: true,
    });
    expect(result.chats["chat-1"]).toMatchObject({
      unreadFailure: false,
      unreadDone: true,
    });
  });

  it("lets a silent automatic recovery clear Error without replacing it with Done, the failure row still counted", () => {
    const failure = stoppedAt({
      entryId: "0001-agent-failure",
      severity: "failure",
      readAt: null,
      updatedAt: 1,
      chatId: "chat-1",
    });
    const recovery = stoppedAt({
      entryId: "0002-agent-recovery",
      severity: "done",
      readAt: 2,
      updatedAt: 2,
      chatId: "chat-1",
    });
    const result = selectCloudNotificationIndicators(
      rowsById([
        failure,
        {
          ...recovery,
          entry: {
            ...recovery.entry,
            payload: {
              outcome: "completed",
              automaticRecovery: true,
            },
          },
        },
      ]),
      ["epic-1"],
      ["chat-1"],
    );

    expect(result).toEqual({
      epics: { "epic-1": counted(1) },
      chats: { "chat-1": counted(1) },
    });
  });

  it("never revives a previous Done when the later failure recovers, in any feed order", () => {
    const done = stoppedAt({
      entryId: "done",
      severity: "done",
      readAt: null,
      updatedAt: 1,
      chatId: "chat-1",
    });
    const failure = stoppedAt({
      entryId: "failure",
      severity: "failure",
      readAt: null,
      updatedAt: 2,
      chatId: "chat-1",
    });
    const recovered = stoppedAt({
      entryId: "recovered",
      severity: "done",
      readAt: 3,
      updatedAt: 3,
      chatId: "chat-1",
    });
    const recovery = {
      ...recovered,
      entry: {
        ...recovered.entry,
        payload: { outcome: "completed", automaticRecovery: true } as const,
      },
    };
    const expected = {
      epics: { "epic-1": counted(2) },
      chats: { "chat-1": counted(2) },
    };
    for (const rows of [
      [done, failure, recovery],
      [done, recovery, failure],
      [failure, done, recovery],
      [failure, recovery, done],
      [recovery, done, failure],
      [recovery, failure, done],
    ]) {
      const projection = selectCloudNotificationIndicatorProjection(
        rowsById(rows),
        ["epic-1"],
        ["chat-1"],
      );
      expect(projection.aggregate).toEqual(expected);
      expect(projection.byOriginHostId[done.originHostId]).toEqual(expected);
    }
  });

  it("does not let automatic recovery erase an unread Done", () => {
    const done = stoppedAt({
      entryId: "0001-agent-done",
      severity: "done",
      readAt: null,
      updatedAt: 1,
      chatId: "chat-1",
    });
    const recovery = stoppedAt({
      entryId: "0002-agent-recovery",
      severity: "done",
      readAt: 2,
      updatedAt: 2,
      chatId: "chat-1",
    });
    const result = selectCloudNotificationIndicators(
      rowsById([
        done,
        {
          ...recovery,
          entry: {
            ...recovery.entry,
            payload: {
              outcome: "completed",
              automaticRecovery: true,
            },
          },
        },
      ]),
      ["epic-1"],
      ["chat-1"],
    );

    expect(result.epics["epic-1"].unreadDone).toBe(true);
    expect(result.chats["chat-1"].unreadDone).toBe(true);
  });

  it("uses entry identity to break tied terminal timestamps", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([
        stoppedAt({
          entryId: "a-failure-unread",
          severity: "failure",
          readAt: null,
          updatedAt: 1,
          chatId: "chat-1",
        }),
        stoppedAt({
          entryId: "z-done-unread",
          severity: "done",
          readAt: null,
          updatedAt: 1,
          chatId: "chat-1",
        }),
      ]),
      [],
      ["chat-1"],
    );

    expect(result.chats["chat-1"]).toEqual({
      pendingApproval: false,
      pendingInterview: false,
      pendingFork: false,
      unreadFailure: false,
      unreadDone: true,
      unreadCount: 2,
      unreadWorthReading: true,
    });
  });

  it("does not compare terminal timestamps across origin hosts", () => {
    const failure = stoppedAt({
      entryId: "failure-unread",
      severity: "failure",
      readAt: null,
      updatedAt: 100,
      chatId: "chat-1",
    });
    const done = stoppedAt({
      entryId: "done-unread",
      severity: "done",
      readAt: null,
      updatedAt: 1_000,
      chatId: "chat-1",
    });
    const result = selectCloudNotificationIndicators(
      rowsById([
        { ...failure, originHostId: "host-a" },
        { ...done, originHostId: "host-b" },
      ]),
      [],
      ["chat-1"],
    );

    expect(result.chats["chat-1"]).toEqual({
      pendingApproval: false,
      pendingInterview: false,
      pendingFork: false,
      unreadFailure: true,
      unreadDone: true,
      unreadCount: 2,
      unreadWorthReading: true,
    });
  });

  it("keeps per-origin feed indicators separate for host-bound tabs", () => {
    const failure = stoppedAt({
      entryId: "failure-unread",
      severity: "failure",
      readAt: null,
      updatedAt: 100,
      chatId: "chat-1",
    });
    const done = stoppedAt({
      entryId: "done-unread",
      severity: "done",
      readAt: null,
      updatedAt: 200,
      chatId: "chat-1",
    });
    const projection = selectCloudNotificationIndicatorProjection(
      rowsById([
        { ...failure, originHostId: "host-a" },
        { ...done, originHostId: "host-b" },
      ]),
      [],
      ["chat-1"],
    );
    const indicators = {
      ...projection.aggregate,
      byOriginHostId: projection.byOriginHostId,
    };
    const local = { byId: {} };
    const entity = { epicId: "epic-1", chatId: "chat-1" };

    expect(
      selectNotificationIndicatorState(local, entity, null, {
        indicators,
        highlightUnread: "all",
      }),
    ).toMatchObject({ unreadFailure: true, unreadDone: true });
    expect(
      selectNotificationIndicatorState(local, entity, "host-a", {
        indicators,
        highlightUnread: "all",
      }),
    ).toMatchObject({ unreadFailure: true, unreadDone: false });
    expect(
      selectNotificationIndicatorState(local, entity, "host-b", {
        indicators,
        highlightUnread: "all",
      }),
    ).toMatchObject({ unreadFailure: false, unreadDone: true });
    expect(
      selectNotificationIndicatorState(local, entity, "host-c", {
        indicators,
        highlightUnread: "all",
      }),
    ).toEqual({
      pendingApproval: false,
      pendingInterview: false,
      unreadDone: false,
      unreadFailure: false,
      unreadNonTerminalFailure: false,
      unreadTerminalFailure: false,
    });
  });

  it("answers for the rows it is given, not those a held id list was last asked with", () => {
    // The caller's lists, held across feed changes, one naming a chat twice.
    const epicIds: ReadonlyArray<string> = [];
    const chatIds: ReadonlyArray<string> = ["chat-1", "chat-1"];
    const failure = stoppedAt({
      entryId: "failure-unread",
      severity: "failure",
      readAt: null,
      updatedAt: 100,
      chatId: "chat-1",
    });
    const done = stoppedAt({
      entryId: "done-unread",
      severity: "done",
      readAt: null,
      updatedAt: 200,
      chatId: "chat-1",
    });
    const answered = (rows: ReadonlyArray<HostNotificationsCloudFeedRow>) => {
      const held = selectCloudNotificationIndicatorProjection(
        rowsById(rows),
        epicIds,
        chatIds,
      );
      expect(held).toEqual(
        selectCloudNotificationIndicatorProjection(
          rowsById(rows),
          [...epicIds],
          [...chatIds],
        ),
      );
      return held;
    };

    const oneComputer = answered([{ ...failure, originHostId: "host-a" }]);
    expect(oneComputer.aggregate.chats["chat-1"]).toMatchObject({
      unreadFailure: true,
      unreadDone: false,
      unreadCount: 1,
    });

    const twoComputers = answered([
      { ...failure, originHostId: "host-a" },
      { ...done, originHostId: "host-b" },
    ]);
    expect(Object.keys(twoComputers.byOriginHostId).sort()).toEqual([
      "host-a",
      "host-b",
    ]);
    expect(twoComputers.aggregate.chats["chat-1"]).toMatchObject({
      unreadFailure: true,
      unreadDone: true,
      unreadCount: 2,
    });

    const none = answered([]);
    expect(none.aggregate.chats).toEqual({});
    expect(none.byOriginHostId).toEqual({});
  });

  it("does not let one chat's completion hide a sibling failure", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([
        stoppedAt({
          entryId: "done-unread",
          severity: "done",
          readAt: null,
          updatedAt: 2,
          chatId: "chat-1",
        }),
        stoppedAt({
          entryId: "0001-failure-unread",
          severity: "failure",
          readAt: null,
          updatedAt: 1,
          chatId: "chat-2",
        }),
      ]),
      ["epic-1"],
      ["chat-1", "chat-2"],
    );

    expect(result.epics["epic-1"]).toEqual({
      pendingApproval: false,
      pendingInterview: false,
      pendingFork: false,
      unreadFailure: true,
      unreadDone: true,
      unreadCount: 2,
      unreadWorthReading: true,
    });
  });

  it("promotes a host terminal failure to attention on an epic aggregate", () => {
    const result = selectNotificationIndicatorState(
      { byId: {} },
      { epicId: "epic-1" },
      null,
      {
        indicators: {
          epics: {
            "epic-1": {
              pendingApproval: false,
              pendingInterview: false,
              pendingFork: false,
              unreadFailure: true,
              unreadDone: true,
              unreadCount: 1,
              unreadWorthReading: true,
            },
          },
          chats: {},
        },
        highlightUnread: "all",
      },
    );

    expect(result).toMatchObject({
      unreadFailure: true,
      unreadNonTerminalFailure: true,
      unreadTerminalFailure: false,
      unreadDone: true,
    });
  });

  it("rolls a retained unread chat completion into its epic without a chat projection", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([
        stoppedAt({
          entryId: "done-unread",
          severity: "done",
          readAt: null,
          updatedAt: 1,
          chatId: "chat-not-loaded",
        }),
      ]),
      ["epic-1"],
      [],
    );

    expect(result.epics["epic-1"].unreadDone).toBe(true);
    expect(result.chats).toEqual({});
  });

  it("counts a chat-scoped row toward its epic as well", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([stopped("done-unread", "done", null)]),
      ["epic-1"],
      ["chat-1"],
    );

    expect(result.epics["epic-1"].unreadDone).toBe(true);
    expect(result.chats["chat-1"].unreadDone).toBe(true);
  });

  it("rolls a retained unread prompt into its epic without a chat projection", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([prompt("approval", "approval.requested", null, null)]),
      ["epic-1"],
      [],
    );

    expect(result.epics["epic-1"].pendingApproval).toBe(true);
    expect(result.chats).toEqual({});
  });

  it("treats a read marker as clearing the unread arms", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([
        stopped("done-read", "done", 5),
        stopped("failure-read", "failure", 5),
      ]),
      [],
      ["chat-1"],
    );

    expect(result.chats["chat-1"]).toBeUndefined();
  });

  it("keeps a read completion as the quiet winner over an older failure, which stays counted", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([
        stoppedAt({
          entryId: "0001-failure-unread",
          severity: "failure",
          readAt: null,
          updatedAt: 1,
          chatId: "chat-1",
        }),
        stoppedAt({
          entryId: "0002-done-read",
          severity: "done",
          readAt: 3,
          updatedAt: 2,
          chatId: "chat-1",
        }),
      ]),
      ["epic-1"],
      ["chat-1"],
    );

    expect(result).toEqual({
      epics: { "epic-1": counted(1) },
      chats: { "chat-1": counted(1) },
    });
  });

  it("lights an approval while it is unresolved, including after it is read", () => {
    const unresolved = selectCloudNotificationIndicators(
      rowsById([prompt("approval", "approval.requested", null, null)]),
      [],
      ["chat-1"],
    );
    const resolvedButUnread = selectCloudNotificationIndicators(
      rowsById([prompt("approval", "approval.requested", 9, null)]),
      [],
      ["chat-1"],
    );
    const unresolvedButRead = selectCloudNotificationIndicators(
      rowsById([prompt("approval", "approval.requested", null, 10)]),
      [],
      ["chat-1"],
    );

    expect(unresolved.chats["chat-1"].pendingApproval).toBe(true);
    expect(resolvedButUnread.chats["chat-1"]).toEqual(counted(1));
    expect(unresolvedButRead.chats["chat-1"].pendingApproval).toBe(true);
  });

  it("lights a read-but-unresolved interview and clears it once resolved", () => {
    const unresolvedButRead = selectCloudNotificationIndicators(
      rowsById([prompt("interview", "interview.requested", null, 10)]),
      [],
      ["chat-1"],
    );
    const resolved = selectCloudNotificationIndicators(
      rowsById([prompt("interview", "interview.requested", 11, 10)]),
      [],
      ["chat-1"],
    );

    expect(unresolvedButRead.chats["chat-1"].pendingInterview).toBe(true);
    expect(resolved.chats["chat-1"]).toBeUndefined();
  });

  it("pends an interview independently of the approval arm", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([prompt("interview", "interview.requested", null, null)]),
      [],
      ["chat-1"],
    );

    expect(result.chats["chat-1"]).toEqual({
      pendingApproval: false,
      pendingInterview: true,
      pendingFork: false,
      unreadFailure: false,
      unreadDone: false,
      unreadCount: 1,
      unreadWorthReading: false,
    });
  });

  it("neither counts nor lights an unread info row, so the entity cannot read as unread", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([stopped("info", "info", null)]),
      ["epic-1"],
      ["chat-1"],
    );
    const resolved = selectNotificationIndicatorState(
      { byId: {} },
      { epicId: "epic-1", chatId: "chat-1" },
      null,
      { indicators: result, highlightUnread: "all" },
    );

    expect(result).toEqual({ epics: {}, chats: {} });
    expect(resolved).toEqual({
      unreadFailure: false,
      unreadNonTerminalFailure: false,
      unreadTerminalFailure: false,
      pendingApproval: false,
      pendingInterview: false,
      unreadDone: false,
    });
  });

  it("counts only the rows reading the entity clears when an info row sits beside them", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([stopped("info", "info", null), stopped("done", "done", null)]),
      ["epic-1"],
      ["chat-1"],
    );

    expect(result.chats["chat-1"].unreadCount).toBe(1);
    expect(result.epics["epic-1"].unreadCount).toBe(1);
  });

  it("counts each unread row on its epic and its chat, and gives a thread with only read rows no entry", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([
        botAnswer("answer-1", "thread-1", null),
        botAnswer("answer-2", "thread-1", null),
        botAnswer("answer-3", "thread-1", 5),
        botAnswer("answer-4", "thread-2", 5),
      ]),
      ["bot-1"],
      ["thread-1", "thread-2"],
    );

    expect(result).toEqual({
      epics: { "bot-1": counted(2) },
      chats: { "thread-1": counted(2) },
    });
  });

  it("ignores entities the surface did not ask about", () => {
    const result = selectCloudNotificationIndicators(
      rowsById([stopped("done-unread", "done", null)]),
      [],
      ["chat-2"],
    );

    expect(result.chats).toEqual({});
  });

  describe("whether an unread completion is worth reading", () => {
    /** An unread reply, carrying the sender's mark where it has one. */
    function replied(input: {
      readonly entryId: string;
      readonly chatId: string;
      readonly reading: string | undefined;
      readonly readAt: number | null;
    }): HostNotificationsCloudFeedRow {
      const row = stoppedAt({
        entryId: input.entryId,
        severity: "done",
        readAt: input.readAt,
        updatedAt: 1,
        chatId: input.chatId,
      });
      return {
        ...row,
        entry: {
          ...row.entry,
          payload: {
            kind: "chat",
            epicId: "epic-1",
            chatId: input.chatId,
            outcome: "completed",
            // A mark is read only from a payload that parses as a chat's.
            agentName: "Release bot",
            taskTitle: "Release",
            personReply: {
              preview: "Done",
              count: 1,
              reading: input.reading,
            },
          },
        },
      };
    }

    const skippable = replied({
      entryId: "skippable",
      chatId: "chat-1",
      reading: "skippable",
      readAt: null,
    });

    it.each([
      { name: "marked skippable", reading: "skippable", worth: false },
      { name: "marked must_read", reading: "must_read", worth: true },
      { name: "with no mark", reading: undefined, worth: true },
      { name: "with an unknown mark", reading: "read_later", worth: true },
    ])("reads an unread reply $name as $worth", ({ reading, worth }) => {
      const result = selectCloudNotificationIndicatorProjection(
        rowsById([
          replied({
            entryId: "reply",
            chatId: "chat-1",
            reading,
            readAt: null,
          }),
        ]),
        [],
        ["chat-1"],
      );

      expect(result.aggregate.chats["chat-1"]).toMatchObject({
        unreadDone: true,
        unreadWorthReading: worth,
      });
    });

    it("does not count a reply already read on another computer", () => {
      const read = replied({
        entryId: "read",
        chatId: "chat-1",
        reading: "must_read",
        readAt: 5,
      });
      const result = selectCloudNotificationIndicators(
        rowsById([{ ...read, originHostId: "host-a" }, skippable]),
        [],
        ["chat-1"],
      );

      expect(result.chats["chat-1"]).toMatchObject({
        unreadDone: true,
        unreadWorthReading: false,
      });
    });

    it("lights the task when one of its chats holds a reply worth reading, and each chat by its own", () => {
      const result = selectCloudNotificationIndicators(
        rowsById([
          skippable,
          replied({
            entryId: "must-read",
            chatId: "chat-2",
            reading: "must_read",
            readAt: null,
          }),
        ]),
        ["epic-1"],
        ["chat-1", "chat-2"],
      );

      expect(result.epics["epic-1"].unreadWorthReading).toBe(true);
      expect(result.chats["chat-1"].unreadWorthReading).toBe(false);
      expect(result.chats["chat-2"].unreadWorthReading).toBe(true);
    });

    const lit = (
      unreadWorthReading: boolean | null,
    ): HostNotificationsIndicatorState => ({
      ...counted(1),
      unreadDone: true,
      unreadWorthReading,
    });
    const unlit = (
      unreadWorthReading: boolean | null,
    ): HostNotificationsIndicatorState => ({
      ...counted(0),
      unreadWorthReading,
    });

    it.each([
      {
        name: "worth and skippable",
        left: lit(true),
        right: lit(false),
        joined: true,
      },
      {
        name: "unknown and skippable",
        left: lit(null),
        right: lit(false),
        joined: null,
      },
      {
        name: "unknown and worth",
        left: lit(null),
        right: lit(true),
        joined: true,
      },
      {
        name: "skippable and skippable",
        left: lit(false),
        right: lit(false),
        joined: false,
      },
      {
        name: "unlit unknown and skippable",
        left: unlit(null),
        right: lit(false),
        joined: false,
      },
      {
        name: "unlit worth and skippable",
        left: unlit(true),
        right: lit(false),
        joined: false,
      },
    ])(
      "joins two computers' answers, $name, to $joined in either order",
      ({ left, right, joined }) => {
        for (const [first, second] of [
          [left, right],
          [right, left],
        ]) {
          const firstAnswer = { epics: {}, chats: { "chat-1": first } };
          const secondAnswer = { epics: {}, chats: { "chat-1": second } };
          const accumulator = new NotificationIndicatorAccumulator({
            epics: {},
            chats: {},
          });
          accumulator.merge("host-a", firstAnswer);
          accumulator.merge("host-b", secondAnswer);

          expect(
            mergeIndicatorStateResponses(firstAnswer, secondAnswer).chats[
              "chat-1"
            ].unreadWorthReading,
          ).toBe(joined);
          expect(
            accumulator.snapshot().chats["chat-1"].unreadWorthReading,
          ).toBe(joined);
        }
      },
    );

    it.each([
      { name: "worth reading", fromHost: lit(true), joined: true },
      { name: "unknown", fromHost: lit(null), joined: null },
      { name: "unlit", fromHost: unlit(null), joined: false },
    ])(
      "joins a skippable cloud row with a host answer that is $name",
      ({ fromHost, joined }) => {
        const projection = selectCloudNotificationIndicatorProjection(
          rowsById([skippable]),
          [],
          ["chat-1"],
        );

        const merged = mergeLocalPartitionIntoCloudIndicators(
          {
            ...projection.aggregate,
            byOriginHostId: projection.byOriginHostId,
          },
          { epics: {}, chats: { "chat-1": fromHost }, complete: true },
          "host-b",
          { epicIds: [], chatIds: ["chat-1"] },
        );

        expect(merged.chats["chat-1"].unreadWorthReading).toBe(joined);
        expect(
          merged.byOriginHostId?.["host-b"].chats["chat-1"].unreadWorthReading,
        ).toBe(joined);
      },
    );
  });
});

describe("an entity's unread count", () => {
  const BOTH: RequestedIndicatorIds = {
    epicIds: ["epic-1"],
    chatIds: ["chat-1"],
  };

  /** One origin's rows as the cloud holds them, on an epic and a chat. */
  function partition(count: number | null): NotificationIndicatorRecords {
    return {
      epics: { "epic-1": counted(count) },
      chats: { "chat-1": counted(count) },
    };
  }

  /** A host's `home: "local"` answer. */
  function answer(
    records: NotificationIndicatorRecords,
    complete: boolean | null,
  ): HostNotificationsIndicatorStateResponse {
    return { ...records, complete };
  }

  it("counts a notification once when the cloud snapshot and the host's whole-origin answer both hold it", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      { ...partition(1), byOriginHostId: { "host-a": partition(1) } },
      answer(partition(1), true),
      "host-a",
      BOTH,
    );

    expect(merged.epics).toEqual({ "epic-1": counted(1) });
    expect(merged.chats).toEqual({ "chat-1": counted(1) });
    expect(merged.byOriginHostId).toEqual({ "host-a": partition(1) });
  });

  it.each([
    { name: "the empty partition", complete: false },
    { name: "an answer that does not say", complete: null },
  ])(
    "keeps a thread's count from the cloud when the bound host answers $name",
    ({ complete }) => {
      const merged = mergeLocalPartitionIntoCloudIndicators(
        {
          epics: {},
          chats: { "thread-1": counted(1) },
          byOriginHostId: {
            "host-b": { epics: {}, chats: { "thread-1": counted(1) } },
          },
        },
        { epics: {}, chats: {}, complete },
        "host-b",
        { epicIds: [], chatIds: ["thread-1"] },
      );

      expect(merged.chats).toEqual({ "thread-1": counted(1) });
      expect(merged.byOriginHostId?.["host-b"].chats).toEqual({
        "thread-1": counted(1),
      });
    },
  );

  it("keeps the cloud's count, and takes the host's flags, when the answer does not say it is the whole origin", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      {
        epics: { "epic-1": counted(2) },
        chats: {},
        byOriginHostId: {
          "host-a": { epics: { "epic-1": counted(2) }, chats: {} },
        },
      },
      answer(
        {
          epics: {
            "epic-1": counted(5),
            "epic-2": { ...counted(4), pendingApproval: true },
          },
          chats: {},
        },
        null,
      ),
      "host-a",
      { epicIds: ["epic-1", "epic-2"], chatIds: [] },
    );

    // `epic-2` has no cloud record, so the host's own count stands for it.
    expect(merged.epics).toEqual({
      "epic-1": counted(2),
      "epic-2": { ...counted(4), pendingApproval: true },
    });
    expect(merged.byOriginHostId?.["host-a"].epics["epic-1"]).toEqual(
      counted(2),
    );
  });

  it("lets the host's whole-origin answer replace the bound origin's cloud count but keeps every other origin's rows", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      {
        ...partition(3),
        byOriginHostId: { "host-a": partition(1), "host-b": partition(2) },
      },
      answer(partition(1), true),
      "host-a",
      BOTH,
    );

    expect(merged.epics).toEqual({ "epic-1": counted(3) });
    expect(merged.byOriginHostId?.["host-a"]).toEqual(partition(1));
    expect(merged.byOriginHostId?.["host-b"]).toEqual(partition(2));
  });

  it("drops the bound origin's cloud rows from the count once the host has read them", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      {
        ...partition(3),
        byOriginHostId: { "host-a": partition(1), "host-b": partition(2) },
      },
      answer({ epics: {}, chats: {} }, true),
      "host-a",
      BOTH,
    );

    expect(merged.epics).toEqual({ "epic-1": counted(2) });
    expect(merged.byOriginHostId?.["host-a"]).toEqual(partition(0));
  });

  it("counts an asked id the whole-origin answer omits as zero in the bound origin's bucket", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      { epics: {}, chats: {}, byOriginHostId: { "host-a": partition(1) } },
      answer({ epics: {}, chats: {} }, true),
      "host-a",
      BOTH,
    );

    expect(merged.byOriginHostId?.["host-a"]).toEqual(partition(0));
  });

  it("leaves a host that does not count unknown where the cloud holds nothing", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      { epics: {}, chats: {}, byOriginHostId: { "host-a": partition(1) } },
      answer({ epics: { "epic-9": counted(null) }, chats: {} }, true),
      "host-a",
      { epicIds: ["epic-9"], chatIds: [] },
    );

    expect(merged.epics).toEqual({ "epic-9": counted(null) });
    expect(merged.byOriginHostId?.["host-a"].epics["epic-9"]).toEqual(
      counted(null),
    );
  });

  it("lights an unread thread from a v1.1 host as unknown, never as a counted zero, where the cloud holds no record", () => {
    // The answer a v1.1 host actually yields after the protocol bridge: no
    // counts and no word on completeness. Hand-building `complete: true` with
    // null counts describes no host that exists.
    const { versions } =
      hostRpcRegistry["host.notifications.indicatorState"][1];
    const bridged = versions[3].upgradeFromPreviousVersion.upgradeResponse(
      versions[2].upgradeFromPreviousVersion.upgradeResponse({
        epics: {},
        chats: {
          "thread-1": {
            pendingApproval: false,
            pendingInterview: false,
            pendingFork: false,
            unreadFailure: false,
            unreadDone: true,
          },
        },
      }),
    );
    expect(bridged.complete).toBeNull();

    const merged = mergeLocalPartitionIntoCloudIndicators(
      { epics: {}, chats: {}, byOriginHostId: {} },
      bridged,
      "host-b",
      { epicIds: [], chatIds: ["thread-1"] },
    );

    const unknown = {
      ...counted(null),
      unreadDone: true,
      unreadWorthReading: null,
    };
    expect(merged.chats).toEqual({ "thread-1": unknown });
    expect(merged.byOriginHostId?.["host-b"].chats).toEqual({
      "thread-1": unknown,
    });
    expect(indicatorHasUnread(merged.chats["thread-1"])).toBe(true);
  });

  it("leaves an entity unknown when a host that does not count overlaps the cloud rows it would replace", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      { ...partition(1), byOriginHostId: { "host-a": partition(1) } },
      answer(partition(null), true),
      "host-a",
      BOTH,
    );

    expect(merged.epics).toEqual({ "epic-1": counted(null) });
    expect(merged.byOriginHostId?.["host-a"]).toEqual(partition(null));
  });

  it("keeps another origin's count for an entity whose host cannot count", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      {
        ...partition(3),
        byOriginHostId: { "host-a": partition(1), "host-b": partition(2) },
      },
      answer(partition(null), true),
      "host-a",
      BOTH,
    );

    expect(merged.epics).toEqual({ "epic-1": counted(2) });
    expect(merged.byOriginHostId?.["host-a"]).toEqual(partition(null));
  });

  it("leaves an id the answer was not asked about at the cloud's count", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      {
        epics: { "epic-1": counted(2) },
        chats: { "chat-1": counted(3) },
        byOriginHostId: {
          "host-a": {
            epics: { "epic-1": counted(2) },
            chats: { "chat-1": counted(3) },
          },
        },
      },
      answer({ epics: {}, chats: { "chat-1": counted(1) } }, true),
      "host-a",
      { epicIds: [], chatIds: ["chat-1"] },
    );

    expect(merged.chats).toEqual({ "chat-1": counted(1) });
    expect(merged.epics).toEqual({ "epic-1": counted(2) });
    expect(merged.byOriginHostId?.["host-a"]).toEqual({
      epics: { "epic-1": counted(2) },
      chats: { "chat-1": counted(1) },
    });
  });

  it("counts from the cloud alone when the host answers with no origin to attribute it to", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      partition(2),
      answer(partition(1), true),
      null,
      BOTH,
    );

    expect(merged.epics).toEqual({ "epic-1": counted(2) });
    expect(merged.chats).toEqual({ "chat-1": counted(2) });
  });

  it.each([true, false, null])(
    "ORs the flags across planes when the answer's completeness is %s",
    (complete) => {
      const merged = mergeLocalPartitionIntoCloudIndicators(
        {
          epics: { "epic-1": { ...counted(1), unreadFailure: true } },
          chats: {},
          byOriginHostId: {
            "host-a": {
              epics: { "epic-1": { ...counted(1), unreadFailure: true } },
              chats: {},
            },
          },
        },
        answer(
          {
            epics: { "epic-1": { ...counted(1), pendingApproval: true } },
            chats: {},
          },
          complete,
        ),
        "host-a",
        BOTH,
      );

      expect(merged.epics["epic-1"]).toMatchObject({
        pendingApproval: true,
        unreadFailure: true,
        unreadCount: 1,
      });
    },
  );

  it.each([
    { name: "a count above zero", state: counted(1), unread: true },
    { name: "a count of zero", state: counted(0), unread: false },
    { name: "no count and nothing lit", state: counted(null), unread: false },
    {
      name: "no count and an unread done",
      state: { ...counted(null), unreadDone: true },
      unread: true,
    },
    {
      name: "no count and an unread failure",
      state: { ...counted(null), unreadFailure: true },
      unread: true,
    },
  ])("reads $name as unread: $unread", ({ state, unread }) => {
    expect(indicatorHasUnread(state)).toBe(unread);
  });
});

describe("cloud notification indicator authority", () => {
  const CHAT: RequestedIndicatorIds = { epicIds: [], chatIds: ["chat-1"] };
  const cloudRead: NotificationIndicatorRecords = {
    epics: {},
    chats: { "chat-1": counted(0) },
  };
  const hostStale: HostNotificationsIndicatorStateResponse = {
    epics: {},
    chats: {
      "chat-1": {
        ...counted(3),
        unreadDone: true,
      },
    },
    complete: true,
  };

  it("folds the host's unread flag and count when folding its whole partition", () => {
    const merged = mergeLocalPartitionIntoCloudIndicators(
      { ...cloudRead, byOriginHostId: { "host-b": cloudRead } },
      hostStale,
      "host-b",
      CHAT,
    );

    const expected = { ...counted(3), unreadDone: true };
    expect(merged.chats).toEqual({ "chat-1": expected });
    expect(merged.byOriginHostId?.["host-b"].chats).toEqual({
      "chat-1": expected,
    });
  });
});

describe("selectUnreadLocalChatFailures", () => {
  function notice(input: {
    readonly id: string;
    readonly originHostId: string | null;
    readonly readAt: number | null;
    readonly kind: AppLocalNotificationEntry["kind"];
    readonly epicId: string;
    readonly chatId: string | null;
  }): AppLocalNotificationEntry {
    return {
      id: input.id,
      originHostId: input.originHostId,
      updatedAt: 1,
      readAt: input.readAt,
      kind: input.kind,
      sourceRef: null,
      payload:
        input.chatId === null
          ? { kind: "epic", epicId: input.epicId }
          : { kind: "chat", epicId: input.epicId, chatId: input.chatId },
      message: "Failed",
      detail: null,
      displayedUpdatedAt: 1,
    };
  }

  it("answers each chat under its host as the per-chat selector does, from one pass", () => {
    const notices = [
      notice({
        id: "a1",
        originHostId: "host-a",
        readAt: null,
        kind: "stream.transport.error",
        epicId: "epic-1",
        chatId: "chat-1",
      }),
      notice({
        id: "a1-read",
        originHostId: "host-a",
        readAt: 5,
        kind: "terminal.crashed",
        epicId: "epic-1",
        chatId: "chat-1",
      }),
      notice({
        id: "b1",
        originHostId: "host-b",
        readAt: null,
        kind: "terminal.closed",
        epicId: "epic-1",
        chatId: "chat-1",
      }),
      notice({
        id: "b1-also",
        originHostId: "host-b",
        readAt: null,
        kind: "host.error",
        epicId: "epic-1",
        chatId: "chat-1",
      }),
      notice({
        id: "a-task",
        originHostId: "host-a",
        readAt: null,
        kind: "host.error",
        epicId: "epic-1",
        chatId: null,
      }),
      notice({
        id: "no-host",
        originHostId: null,
        readAt: null,
        kind: "host.error",
        epicId: "epic-1",
        chatId: "chat-2",
      }),
      notice({
        id: "other-task",
        originHostId: "host-a",
        readAt: null,
        kind: "host.error",
        epicId: "epic-2",
        chatId: "chat-3",
      }),
    ];
    const state = {
      byId: Object.fromEntries(notices.map((entry) => [entry.id, entry])),
    };
    const entities = [
      { epicId: "epic-1", chatId: "chat-1", originHostId: "host-a" },
      { epicId: "epic-1", chatId: "chat-1", originHostId: "host-b" },
      { epicId: "epic-1", chatId: "chat-2", originHostId: "host-a" },
      { epicId: "epic-2", chatId: "chat-1", originHostId: "host-a" },
      { epicId: "epic-2", chatId: "chat-3", originHostId: "host-a" },
    ];

    const indexed = selectUnreadLocalChatFailures(state, entities);

    expect(indexed).toHaveLength(entities.length);
    expect(selectUnreadLocalChatFailures(state, entities)).toBe(indexed);
    entities.forEach((entity, index) => {
      // The same shared answer, so a shallow compare of the list holds.
      expect(indexed[index]).toBe(
        selectUnreadLocalFailures(
          state,
          { epicId: entity.epicId, chatId: entity.chatId },
          entity.originHostId,
        ),
      );
    });
    expect(
      indexed.map((answer) => [answer.terminal, answer.nonTerminal]),
    ).toEqual([
      [false, true],
      [true, true],
      [false, false],
      [false, false],
      [false, true],
    ]);
  });

  it("does no notice work for cached references and walks again when byId changes", () => {
    let payloadReads = 0;
    const entry = notice({
      id: "counted",
      originHostId: "host-a",
      readAt: null,
      kind: "host.error",
      epicId: "epic-1",
      chatId: "chat-1",
    });
    const payload = entry.payload;
    Object.defineProperty(entry, "payload", {
      get: () => {
        payloadReads += 1;
        return payload;
      },
    });
    const byId = { counted: entry };
    const state = { byId };
    const entities = [
      { epicId: "epic-1", chatId: "chat-1", originHostId: "host-a" },
    ];

    const first = selectUnreadLocalChatFailures(state, entities);
    expect(payloadReads).toBe(1);
    expect(selectUnreadLocalChatFailures(state, entities)).toBe(first);
    expect(payloadReads).toBe(1);

    const changedById = { ...byId };
    expect(selectUnreadLocalChatFailures({ byId: changedById }, entities)).toBe(
      first,
    );
    expect(payloadReads).toBe(2);
  });
});
