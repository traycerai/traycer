import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  mountEpicSession,
  openLoadedEpicSession,
  replaceMountedEpicSession,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  rowFromHostEntry,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";

interface RowState {
  row: MergedNotificationRow | null;
}

const mocks = vi.hoisted(() => {
  const state: RowState = { row: null };
  return { state };
});

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return {
    ...actual,
    useMergedNotificationRow: () => mocks.state.row,
  };
});
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-entry", () => ({
  useReactiveLocalHostEntry: () => null,
}));
vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useRemoteSessionPollReadiness: () => false,
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

import { NotificationRow } from "@/components/notifications/notification-row";

const EPIC_ID = "epic-marks";

function buildRow(
  overrides: Partial<MergedNotificationRow>,
): MergedNotificationRow {
  return {
    feedId: "host:approval-1",
    source: "host",
    sourceId: "approval-1",
    createdAt: 1_000,
    readAt: null,
    title: "Approval requested",
    body: "Agent • Waiting for approval",
    payload: { kind: "chat", epicId: EPIC_ID, chatId: "bot" },
    hostKind: "approval.requested",
    appLocalKind: null,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    sourceRef: "approval-1",
    originHostId: null,
    category: "task",
    ...overrides,
  };
}

function renderRow(row: MergedNotificationRow): HTMLElement {
  mocks.state.row = row;
  render(
    <ul>
      <NotificationRow
        feedId={row.feedId}
        highlightRelocation={false}
        onActivate={vi.fn()}
        onAcknowledge={vi.fn()}
        virtual={undefined}
      />
    </ul>,
  );
  return screen.getByTestId("notification-entry");
}

const CHATS = [
  chatProjection("bot", { chatKind: "bot" }),
  chatProjection("worker", { chatKind: "agent" }),
  chatProjection("thread", { chatKind: "thread", parentId: "bot" }),
];

beforeEach(() => {
  mocks.state.row = null;
});
afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe("<NotificationRow /> chat mark", () => {
  it("leads an open approval row with its mascot and a needs-you dot", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(buildRow({}));

    const mark = within(entry).getByTestId("notification-chat-mark");
    expect(mark.getAttribute("data-chat-mark")).toBe("bot");
    expect(within(mark).queryByTestId("bot-mascot-bot")).not.toBeNull();
    expect(
      within(mark)
        .getByTestId("notification-mark-dot")
        .getAttribute("data-tone"),
    ).toBe("needs-you");
  });

  it("gives a failure row a failed dot", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({ hostKind: "agent.stalled", severity: "failure" }),
    );

    expect(
      within(entry)
        .getByTestId("notification-mark-dot")
        .getAttribute("data-tone"),
    ).toBe("failed");
  });

  it.each([
    { state: "open", resolvedAt: null, tone: "failed" },
    { state: "settled", resolvedAt: 2_000, tone: null },
  ])(
    "marks the chat of an $state failed post: $tone",
    ({ resolvedAt, tone }) => {
      warmEpic(EPIC_ID, CHATS);
      const entry = renderRow({
        ...rowFromHostEntry({
          ...botServiceEntry({
            epicId: EPIC_ID,
            chatId: "bot",
            updatedAt: 1_000,
            stop: { cause: "post_failed", account: null },
          }),
          readAt: 1_000,
        }),
        resolvedAt,
      });

      const mark = within(entry).getByTestId("notification-chat-mark");
      expect(
        within(mark)
          .queryByTestId("notification-mark-dot")
          ?.getAttribute("data-tone") ?? null,
      ).toBe(tone);
    },
  );

  it("omits the dot when an approval has been resolved", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(buildRow({ resolvedAt: 2_000 }));

    expect(within(entry).queryByTestId("notification-mark-dot")).toBeNull();
  });

  it("shows a needs-you dot for an open feedback draft and omits it when resolved", () => {
    warmEpic(EPIC_ID, CHATS);
    const row = buildRow({
      hostKind: "feedback.drafted",
      payload: {
        kind: "feedbackDraft",
        epicId: EPIC_ID,
        chatId: "bot",
        blockId: "block-1",
      },
      severity: "needs_action",
      resolvedAt: null,
    });
    const openEntry = renderRow(row);

    expect(
      within(openEntry)
        .getByTestId("notification-mark-dot")
        .getAttribute("data-tone"),
    ).toBe("needs-you");

    cleanup();
    const resolvedEntry = renderRow({ ...row, resolvedAt: 2_000 });
    expect(
      within(resolvedEntry).queryByTestId("notification-mark-dot"),
    ).toBeNull();
  });

  it("omits the dot for a resolved browser request about a chat", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({
        hostKind: "browser.human.needed",
        payload: {
          kind: "browserSession",
          epicId: EPIC_ID,
          sessionId: "session-1",
          tabId: "tab-1",
          requestingChatId: "bot",
        },
        chatSender: {
          chatKind: "bot",
          hostId: "host-a",
          bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
        },
        resolvedAt: 2_000,
      }),
    );

    expect(within(entry).queryByTestId("bot-mascot-bot")).not.toBeNull();
    expect(within(entry).queryByTestId("notification-mark-dot")).toBeNull();
  });

  it("omits the dot for a done row", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({
        hostKind: "agent.stopped",
        severity: "done",
        outcome: "completed",
      }),
    );

    expect(within(entry).queryByTestId("notification-mark-dot")).toBeNull();
  });

  it("leads an agent's row with the worker mark", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({
        payload: { kind: "chat", epicId: EPIC_ID, chatId: "worker" },
      }),
    );

    expect(
      within(entry)
        .getByTestId("notification-chat-mark")
        .getAttribute("data-chat-mark"),
    ).toBe("agent");
    expect(within(entry).queryByTestId("worker-mark")).not.toBeNull();
  });

  it("leads a thread's row with the thread mark", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({
        payload: { kind: "chat", epicId: EPIC_ID, chatId: "thread" },
      }),
    );

    expect(
      within(entry)
        .getByTestId("notification-chat-mark")
        .getAttribute("data-chat-mark"),
    ).toBe("thread");
    expect(within(entry).queryByTestId("thread-mark")).not.toBeNull();
  });

  it("marks an approval payload's chat too", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({
        payload: {
          kind: "approval",
          epicId: EPIC_ID,
          chatId: "bot",
          approvalId: "approval-1",
          sessionId: undefined,
          artifactId: undefined,
        },
      }),
    );

    expect(within(entry).queryByTestId("bot-mascot-bot")).not.toBeNull();
  });

  it("marks a chat notification whose host is the chat record's host", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({
        payload: {
          kind: "chat",
          epicId: EPIC_ID,
          chatId: "bot",
          hostId: "host-a",
        },
      }),
    );

    expect(within(entry).queryByTestId("bot-mascot-bot")).not.toBeNull();
  });

  it("keeps the plain glyph for a chat notification of another host's chat", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({
        payload: {
          kind: "chat",
          epicId: EPIC_ID,
          chatId: "bot",
          hostId: "host-b",
        },
      }),
    );

    expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
    expect(within(entry).queryByTestId("notification-mark-dot")).toBeNull();
  });

  it("does not read the row's origin host as the chat's host", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({
        originHostId: "host-b",
        payload: {
          kind: "approval",
          epicId: EPIC_ID,
          chatId: "bot",
          approvalId: "approval-1",
          sessionId: undefined,
          artifactId: undefined,
        },
      }),
    );

    expect(within(entry).queryByTestId("bot-mascot-bot")).not.toBeNull();
  });

  it("shows the plain glyph when the chat's task is not open", () => {
    const entry = renderRow(buildRow({}));

    expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
    expect(within(entry).queryByTestId("notification-mark-dot")).toBeNull();
    expect(entry.querySelector("svg")?.getAttribute("class")).toContain(
      "size-4",
    );
  });

  it("shows the plain glyph when the open task does not hold the chat", () => {
    warmEpic(EPIC_ID, CHATS);
    const entry = renderRow(
      buildRow({ payload: { kind: "chat", epicId: EPIC_ID, chatId: "gone" } }),
    );

    expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
    expect(within(entry).queryByTestId("notification-mark-dot")).toBeNull();
  });

  it("leaves a terminal row and a task row unmarked in an open task", () => {
    warmEpic(EPIC_ID, CHATS);
    for (const payload of [
      {
        kind: "terminal",
        epicId: EPIC_ID,
        terminalId: "terminal-1",
        tabId: "tab-1",
        paneId: "pane-1",
        tileInstanceId: "tile-1",
      },
      { kind: "epic", epicId: EPIC_ID },
    ] as const) {
      const entry = renderRow(buildRow({ payload }));
      expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
      cleanup();
    }
  });

  it("draws the mark once the chat's task opens after the row mounted", () => {
    const entry = renderRow(buildRow({}));
    expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();

    act(() => {
      warmEpic(EPIC_ID, CHATS);
    });

    expect(within(entry).queryByTestId("bot-mascot-bot")).not.toBeNull();
  });

  describe("with a sender, in a task that is not open", () => {
    const botSender = {
      chatKind: "bot",
      hostId: "host-a",
      bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
    } as const;
    const markOf = (entry: HTMLElement) =>
      within(entry).getByTestId("notification-chat-mark");

    it("leads a bot's row with the sender's mascot and a needs-you dot", () => {
      const entry = renderRow(buildRow({ chatSender: botSender }));

      expect(markOf(entry).getAttribute("data-chat-mark")).toBe("bot");
      expect(
        within(markOf(entry)).queryByTestId("bot-mascot-docs-bot"),
      ).not.toBeNull();
      expect(
        within(markOf(entry))
          .getByTestId("notification-mark-dot")
          .getAttribute("data-tone"),
      ).toBe("needs-you");
    });

    it("leads a thread's row with the thread mark", () => {
      const entry = renderRow(
        buildRow({ chatSender: { ...botSender, chatKind: "thread" } }),
      );

      expect(markOf(entry).getAttribute("data-chat-mark")).toBe("thread");
      expect(within(entry).queryByTestId("thread-mark")).not.toBeNull();
    });

    it("leads a worker's row with the worker mark", () => {
      const entry = renderRow(
        buildRow({
          chatSender: { chatKind: "agent", hostId: "host-a", bot: null },
        }),
      );

      expect(markOf(entry).getAttribute("data-chat-mark")).toBe("agent");
      expect(within(entry).queryByTestId("worker-mark")).not.toBeNull();
    });

    it("keeps the plain glyph for a bot sender with no bot to draw", () => {
      const entry = renderRow(
        buildRow({
          chatSender: { chatKind: "bot", hostId: "host-a", bot: null },
        }),
      );

      expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
    });
  });

  describe("with a sender, in an open task", () => {
    const approvalOfBot = {
      kind: "approval",
      epicId: EPIC_ID,
      chatId: "bot",
      approvalId: "approval-1",
      sessionId: undefined,
      artifactId: undefined,
    } as const;

    it("lets the live record win over a sender that disagrees on the kind", () => {
      warmEpic(EPIC_ID, CHATS);
      const entry = renderRow(
        buildRow({
          chatSender: { chatKind: "agent", hostId: "host-a", bot: null },
        }),
      );

      expect(
        within(entry)
          .getByTestId("notification-chat-mark")
          .getAttribute("data-chat-mark"),
      ).toBe("bot");
      expect(within(entry).queryByTestId("worker-mark")).toBeNull();
    });

    it("lets the live record win when the sender names the chat's own host", () => {
      warmEpic(EPIC_ID, CHATS);
      const entry = renderRow(
        buildRow({
          payload: approvalOfBot,
          chatSender: { chatKind: "thread", hostId: "host-a", bot: null },
        }),
      );

      expect(within(entry).queryByTestId("bot-mascot-bot")).not.toBeNull();
    });

    it("does not dress an approval of another host's chat in the open task's chat of that id", () => {
      warmEpic(EPIC_ID, CHATS);
      const entry = renderRow(
        buildRow({
          payload: approvalOfBot,
          chatSender: { chatKind: "thread", hostId: "host-b", bot: null },
        }),
      );

      expect(within(entry).queryByTestId("bot-mascot-bot")).toBeNull();
      expect(
        within(entry)
          .getByTestId("notification-chat-mark")
          .getAttribute("data-chat-mark"),
      ).toBe("thread");
    });

    it("falls back to the plain glyph when that sender draws no mark", () => {
      warmEpic(EPIC_ID, CHATS);
      const entry = renderRow(
        buildRow({
          payload: approvalOfBot,
          chatSender: { chatKind: "bot", hostId: "host-b", bot: null },
        }),
      );

      expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
    });
  });

  describe("when the route and the sender name different hosts", () => {
    const senderOnHostB = {
      chatKind: "bot",
      hostId: "host-b",
      bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
    } as const;

    it("keeps the plain glyph for a chat bound to host A when its task is not open", () => {
      const entry = renderRow(
        buildRow({
          payload: {
            kind: "chat",
            epicId: EPIC_ID,
            chatId: "bot",
            hostId: "host-a",
          },
          chatSender: senderOnHostB,
        }),
      );

      expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
    });
  });

  describe("for a browser request", () => {
    const sender = {
      chatKind: "bot",
      hostId: "host-a",
      bot: { chatId: "docs-bot", title: "Docs bot", appearance: null },
    } as const;
    const requestFrom = (requestingChatId: string) =>
      ({
        kind: "browserSession",
        epicId: EPIC_ID,
        sessionId: "session-1",
        tabId: "tab-1",
        requestingChatId,
      }) as const;

    it("wears the sender's mark when the task is not open", () => {
      const entry = renderRow(
        buildRow({
          hostKind: "browser.human.needed",
          payload: requestFrom("bot"),
          chatSender: sender,
        }),
      );

      expect(within(entry).queryByTestId("bot-mascot-docs-bot")).not.toBeNull();
    });

    it("wears the sender's mark when the task is open and holds no such chat", () => {
      warmEpic(EPIC_ID, CHATS);
      const entry = renderRow(
        buildRow({
          hostKind: "browser.human.needed",
          payload: requestFrom("gone"),
          chatSender: sender,
        }),
      );

      expect(within(entry).queryByTestId("bot-mascot-docs-bot")).not.toBeNull();
    });

    it("keeps the plain glyph when the row carries no sender, even where an open task holds a same-id chat", () => {
      warmEpic(EPIC_ID, CHATS);
      const entry = renderRow(
        buildRow({
          hostKind: "browser.human.needed",
          payload: requestFrom("bot"),
        }),
      );

      expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
    });

    it("keeps the plain glyph when the sender's kind is unknown to this build", () => {
      warmEpic(EPIC_ID, CHATS);
      const entry = renderRow(
        rowFromHostEntry({
          id: "browser-unknown-sender",
          updatedAt: 10,
          readAt: null,
          kind: "browser.human.needed",
          sourceRef: "session-1",
          severity: "needs_action",
          outcome: null,
          resolvedAt: null,
          epicId: EPIC_ID,
          chatId: "bot",
          payload: {
            kind: "browser_human_needed",
            epicId: EPIC_ID,
            chatId: "bot",
            sessionId: "session-1",
            tabId: "tab-1",
            reason: "sign in",
            sender: { chatKind: "channel", hostId: "host-a", bot: null },
          },
        }),
      );

      expect(within(entry).queryByTestId("notification-chat-mark")).toBeNull();
    });
  });

  describe("when the task's session is replaced", () => {
    const handles: OpenedStoreForTest[] = [];

    afterEach(() => {
      handles.length = 0;
    });

    function sessionWithBot(color: string): OpenedStoreForTest {
      const handle = openLoadedEpicSession(EPIC_ID);
      handles.push(handle);
      setBotColor(handle, color);
      return handle;
    }

    function setBotColor(handle: OpenedStoreForTest, color: string): void {
      const bot = chatProjection("bot", {
        chatKind: "bot",
        appearance: { mark: null, color },
      });
      act(() => {
        handle.store.setState({
          chats: { allIds: [bot.id], byId: { [bot.id]: bot } },
        });
      });
    }

    function mascotMarkup(entry: HTMLElement): string {
      return within(entry).getByTestId("bot-mascot-bot").outerHTML;
    }

    it("redraws the mascot in the new session's look, and in its later changes", () => {
      const outgoing = sessionWithBot("#2563eb");
      act(() => {
        mountEpicSession(outgoing);
      });
      const entry = renderRow(buildRow({}));
      const blue = mascotMarkup(entry);

      const successor = sessionWithBot("#f59e0b");
      act(() => {
        replaceMountedEpicSession(outgoing, successor);
      });
      const amber = mascotMarkup(entry);
      expect(amber).not.toBe(blue);

      setBotColor(successor, "#ec4899");
      const pink = mascotMarkup(entry);
      expect(pink).not.toBe(amber);
      expect(pink).not.toBe(blue);
    });
  });
});
