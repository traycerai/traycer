import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import { UsageChatBreakdown } from "@/components/usage-analytics/usage-chat-breakdown";
import type { UsageSummaryResponse } from "@/hooks/usage-analytics/use-usage-summary-query";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ChatProjection, TreeNode } from "@/stores/epics/open-epic/types";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

const handles: OpenedStoreForTest[] = [];

afterEach(() => {
  cleanup();
  coolAllEpics();
  for (const handle of handles) handle.dispose();
  handles.length = 0;
});

type UsageChatBucket = UsageSummaryResponse["summary"]["chatBuckets"][number];

const treeTitles: Record<string, string> = {
  "chat-1": "Fix the flaky test",
  "chat-2": "Subagent: verify the fix",
  "chat-untitled": "",
};

/** A real open-epic store whose tree holds {@link treeTitles}. */
function openSession(): OpenedStoreForTest {
  const handle = openStoreForTest({
    epicId: "epic-1",
    userId: null,
    factories: silentLaneFactories(),
    writeCommand: null,
  });
  handles.push(handle);
  const nodeById: Record<string, TreeNode> = {};
  for (const [id, title] of Object.entries(treeTitles)) {
    nodeById[id] = {
      id,
      parentId: null,
      title,
      type: "chat",
      status: null,
      createdAt: 0,
      updatedAt: 0,
    };
  }
  handle.store.setState({
    tree: {
      rootIds: Object.keys(nodeById),
      childrenByParent: {},
      nodeById,
    },
  });
  return handle;
}

/** {@link openSession}'s store, provided as the epic session. */
function withEpicSession(children: ReactNode): ReactNode {
  return (
    <EpicSessionContext.Provider value={openSession()}>
      {children}
    </EpicSessionContext.Provider>
  );
}

function setChats(
  handle: OpenedStoreForTest,
  chats: ReadonlyArray<ChatProjection>,
): void {
  act(() => {
    handle.store.setState({
      chats: {
        allIds: chats.map((chat) => chat.id),
        byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
      },
    });
  });
}

const LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "ghost" },
  color: "#ee7fb6",
  eyewear: "shades",
  accessory: "halo",
};
const OTHER_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#63c58e",
  eyewear: "none",
  accessory: "horns",
};

/** Mascot markup with React's per-instance clip-path id removed. */
function drawn(element: HTMLElement): string {
  return element.outerHTML.replace(/_r_[a-z0-9]+_/g, "id");
}

/** The markup `BotMascot` draws for a chat in a look, rendered on its own. */
function standaloneMascot(
  chatId: string,
  appearance: ChatAppearance | null,
): string {
  const { container, unmount } = render(
    <BotMascot chatId={chatId} appearance={appearance} taskId={null} />,
  );
  const html = drawn(within(container).getByTestId(`bot-mascot-${chatId}`));
  unmount();
  return html;
}

function bucket(overrides: Partial<UsageChatBucket>): UsageChatBucket {
  return {
    chatId: "chat-1",
    epicId: "epic-1",
    factCount: 2,
    tokens: {
      uncachedInputTokens: 100,
      cacheReadInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 50,
    },
    knownCostUsd: 1.5,
    knownCacheSavingsUsd: 0,
    knownReasoningTokens: 0,
    costProvenance: "providerReported",
    ...overrides,
  };
}

describe("UsageChatBreakdown", () => {
  it("joins each chat's title from the open epic's tree - including an A2A child chat, doubling as by-agent", () => {
    render(
      withEpicSession(
        <UsageChatBreakdown
          rows={[
            bucket({ chatId: "chat-1", knownCostUsd: 3 }),
            bucket({ chatId: "chat-2", knownCostUsd: 1 }),
          ]}
          chatTitles={null}
        />,
      ),
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Fix the flaky test"),
      expect.stringContaining("Subagent: verify the fix"),
    ]);
  });

  it("uses a generic title when a chat is absent from the open tree", () => {
    render(
      withEpicSession(
        <UsageChatBreakdown
          rows={[bucket({ chatId: "chat-unknown" })]}
          chatTitles={null}
        />,
      ),
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Untitled agent"),
    ]);
    expect(rows[0].textContent).not.toContain("chat-unknown");
  });

  it("uses a generic title when the tree node has no title", () => {
    render(
      withEpicSession(
        <UsageChatBreakdown
          rows={[bucket({ chatId: "chat-untitled" })]}
          chatTitles={null}
        />,
      ),
    );
    const row = screen.getAllByRole("row")[1];
    expect(row.textContent).toContain("Untitled agent");
    expect(row.textContent).not.toContain("chat-untitled");
  });

  it("sorts rows by cost descending", () => {
    render(
      withEpicSession(
        <UsageChatBreakdown
          rows={[
            bucket({ chatId: "chat-2", knownCostUsd: 1 }),
            bucket({ chatId: "chat-1", knownCostUsd: 5 }),
          ]}
          chatTitles={null}
        />,
      ),
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Fix the flaky test"),
      expect.stringContaining("Subagent: verify the fix"),
    ]);
  });

  it("shows an explicit empty state rather than a bare empty table", () => {
    render(<UsageChatBreakdown rows={[]} chatTitles={null} />);
    expect(screen.getByTestId("usage-chat-breakdown-empty")).not.toBeNull();
  });

  it("renders as a real table with named columns", () => {
    render(
      <UsageChatBreakdown
        rows={[bucket({ chatId: "chat-1" })]}
        chatTitles={null}
      />,
    );
    const table = screen.getByRole("table");
    expect(table.getAttribute("data-testid")).toBe("usage-chat-breakdown");
    expect(
      screen.getAllByRole("columnheader").map((header) => header.textContent),
    ).toEqual(["Agent", "Tokens", "Cost"]);
  });

  describe("outside an epic session (a bot's tab)", () => {
    it("renders without throwing and names chats from chatTitles, else a generic title", () => {
      render(
        <UsageChatBreakdown
          rows={[
            bucket({ chatId: "trunk-chat", knownCostUsd: 3 }),
            bucket({ chatId: "other-chat", knownCostUsd: 1 }),
          ]}
          chatTitles={new Map([["trunk-chat", "Tracy"]])}
        />,
      );
      const rows = screen.getAllByRole("row").slice(1);
      expect(rows.map((row) => row.textContent)).toEqual([
        expect.stringContaining("Tracy"),
        expect.stringContaining("Untitled agent"),
      ]);
    });
  });

  it("prefers the open epic's tree title over chatTitles", () => {
    render(
      withEpicSession(
        <UsageChatBreakdown
          rows={[
            bucket({ chatId: "chat-1", knownCostUsd: 3 }),
            bucket({ chatId: "chat-untitled", knownCostUsd: 2 }),
            bucket({ chatId: "chat-fallback", knownCostUsd: 1 }),
          ]}
          chatTitles={
            new Map([
              ["chat-1", "Ignored"],
              ["chat-untitled", "Ignored too"],
              ["chat-fallback", "From titles"],
            ])
          }
        />,
      ),
    );
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Fix the flaky test"),
      expect.stringContaining("Untitled agent"),
      expect.stringContaining("From titles"),
    ]);
  });

  describe("bot mascots", () => {
    function renderRows(
      chats: ReadonlyArray<ChatProjection>,
      chatIds: readonly string[],
    ): OpenedStoreForTest {
      const handle = openSession();
      setChats(handle, chats);
      render(
        <EpicSessionContext.Provider value={handle}>
          <UsageChatBreakdown
            rows={chatIds.map((chatId) => bucket({ chatId }))}
            chatTitles={null}
          />
        </EpicSessionContext.Provider>,
      );
      return handle;
    }

    function rowMascot(chatId: string): string {
      const row = screen.getByTestId(`usage-chat-breakdown-row-${chatId}`);
      return drawn(within(row).getByTestId(`bot-mascot-${chatId}`));
    }

    it("draws a bot in its own look beside its title", () => {
      renderRows(
        [chatProjection("chat-1", { chatKind: "bot", appearance: LOOK })],
        ["chat-1"],
      );
      expect(rowMascot("chat-1")).toBe(standaloneMascot("chat-1", LOOK));
      expect(rowMascot("chat-1")).not.toBe(
        standaloneMascot("chat-1", OTHER_LOOK),
      );
      expect(
        screen.getByTestId("usage-chat-breakdown-row-chat-1").textContent,
      ).toContain("Fix the flaky test");
    });

    it("draws the figure its id gives a bot that saved no look", () => {
      renderRows([chatProjection("chat-1", { chatKind: "bot" })], ["chat-1"]);
      expect(rowMascot("chat-1")).toBe(standaloneMascot("chat-1", null));
    });

    it("keeps the mascot on an archived bot", () => {
      renderRows(
        [
          chatProjection("chat-1", {
            chatKind: "bot",
            appearance: LOOK,
            archivedAt: 5,
          }),
        ],
        ["chat-1"],
      );
      expect(rowMascot("chat-1")).toBe(standaloneMascot("chat-1", LOOK));
    });

    it("redraws the mascot when the bot's look changes", () => {
      const handle = renderRows(
        [chatProjection("chat-1", { chatKind: "bot", appearance: LOOK })],
        ["chat-1"],
      );
      setChats(handle, [
        chatProjection("chat-1", { chatKind: "bot", appearance: OTHER_LOOK }),
      ]);
      expect(rowMascot("chat-1")).toBe(standaloneMascot("chat-1", OTHER_LOOK));
    });

    it("gives every row a lead slot that holds its chat's mark, empty when the task has no record, and keeps titles", () => {
      renderRows(
        [
          chatProjection("chat-1", { chatKind: "bot" }),
          chatProjection("chat-2", { chatKind: "thread", threadOf: "chat-1" }),
          chatProjection("thread-by-parent", { threadOf: "chat-1" }),
          chatProjection("agent-row", { parentId: "chat-1" }),
        ],
        ["chat-1", "chat-2", "thread-by-parent", "agent-row", "unrecorded"],
      );
      for (const chatId of [
        "chat-1",
        "chat-2",
        "thread-by-parent",
        "agent-row",
        "unrecorded",
      ]) {
        expect(
          screen
            .getByTestId(`usage-chat-breakdown-lead-${chatId}`)
            .getAttribute("aria-hidden"),
        ).toBe("true");
      }
      const lead = (chatId: string): HTMLElement =>
        screen.getByTestId(`usage-chat-breakdown-lead-${chatId}`);
      expect(
        within(lead("chat-1")).getByTestId("bot-mascot-chat-1"),
      ).not.toBeNull();
      expect(within(lead("chat-2")).getByTestId("thread-mark")).not.toBeNull();
      expect(
        within(lead("thread-by-parent")).getByTestId("thread-mark"),
      ).not.toBeNull();
      expect(
        within(lead("agent-row")).getByTestId("worker-mark"),
      ).not.toBeNull();
      expect(lead("unrecorded").children).toHaveLength(0);
      expect(screen.queryByTestId("bot-mascot-chat-2")).toBeNull();
      expect(screen.queryByTestId("bot-mascot-agent-row")).toBeNull();
      expect(
        screen.getByTestId("usage-chat-breakdown-row-chat-2").textContent,
      ).toContain("Subagent: verify the fix");
    });

    describe("with an epicId outside the task's session", () => {
      function renderOutsideSession(): void {
        render(
          <UsageChatBreakdown
            epicId="epic-reg"
            rows={["bot-r", "thread-r", "worker-r", "unrecorded"].map(
              (chatId) => bucket({ chatId }),
            )}
            chatTitles={new Map([["bot-r", "Registered bot"]])}
          />,
        );
      }

      it("resolves each row's mark from the open registry when the task is open", () => {
        warmEpic("epic-reg", [
          chatProjection("bot-r", { chatKind: "bot", appearance: LOOK }),
          chatProjection("thread-r", { chatKind: "thread", threadOf: "bot-r" }),
          chatProjection("worker-r", { chatKind: "agent", parentId: "bot-r" }),
        ]);
        renderOutsideSession();
        const lead = (chatId: string): HTMLElement =>
          screen.getByTestId(`usage-chat-breakdown-lead-${chatId}`);
        expect(
          drawn(within(lead("bot-r")).getByTestId("bot-mascot-bot-r")),
        ).toBe(standaloneMascot("bot-r", LOOK));
        expect(
          within(lead("thread-r")).getByTestId("thread-mark"),
        ).not.toBeNull();
        expect(
          within(lead("worker-r")).getByTestId("worker-mark"),
        ).not.toBeNull();
        expect(lead("unrecorded").children).toHaveLength(0);
      });

      it("leaves every lead slot empty when the task is closed", () => {
        renderOutsideSession();
        for (const chatId of ["bot-r", "thread-r", "worker-r", "unrecorded"]) {
          expect(
            screen.getByTestId(`usage-chat-breakdown-lead-${chatId}`).children,
          ).toHaveLength(0);
        }
        expect(
          screen.getByTestId("usage-chat-breakdown-row-bot-r").textContent,
        ).toContain("Registered bot");
      });
    });

    it("draws no mascot for a chat the task holds no record of", () => {
      renderRows([], ["chat-1"]);
      expect(screen.queryByTestId("bot-mascot-chat-1")).toBeNull();
      expect(
        screen.getByTestId("usage-chat-breakdown-row-chat-1").textContent,
      ).toContain("Fix the flaky test");
    });

    it("draws no mascot outside an epic session", () => {
      render(
        <UsageChatBreakdown
          rows={[bucket({ chatId: "trunk-chat" })]}
          chatTitles={new Map([["trunk-chat", "Tracy"]])}
        />,
      );
      expect(screen.queryByTestId("bot-mascot-trunk-chat")).toBeNull();
      expect(
        screen.getByTestId("usage-chat-breakdown-row-trunk-chat").textContent,
      ).toContain("Tracy");
    });
  });

  describe("rows carrying lineage", () => {
    function firstCell(chatId: string): string | null {
      const row = screen.getByTestId(`usage-chat-breakdown-row-${chatId}`);
      return within(row).getAllByRole("cell")[0].textContent;
    }

    const botAndThread = (botChatId: string, threadChatId: string) => [
      bucket({
        chatId: botChatId,
        lineage: { kind: "bot", workerCount: 0 },
      }),
      bucket({
        chatId: threadChatId,
        lineage: { kind: "thread", botChatId, workerCount: 0 },
      }),
    ];

    it("leads a thread with its bot's name from the open task's tree", () => {
      render(
        withEpicSession(
          <UsageChatBreakdown
            rows={botAndThread("chat-1", "chat-2")}
            chatTitles={null}
          />,
        ),
      );

      expect(firstCell("chat-1")).toBe("Fix the flaky test");
      expect(firstCell("chat-2")).toBe(
        "Fix the flaky test › Subagent: verify the fix",
      );
    });

    it("leads a thread with its bot's name from chatTitles outside a session", () => {
      render(
        <UsageChatBreakdown
          rows={botAndThread("bot", "thread")}
          chatTitles={
            new Map([
              ["bot", "Tracy"],
              ["thread", "Release notes"],
            ])
          }
        />,
      );

      expect(firstCell("bot")).toBe("Tracy");
      expect(firstCell("thread")).toBe("Tracy › Release notes");
    });

    it("shows a thread's own name alone when its bot has no known name", () => {
      render(
        <UsageChatBreakdown
          rows={botAndThread("bot", "thread")}
          chatTitles={new Map([["thread", "Release notes"]])}
        />,
      );

      expect(firstCell("thread")).toBe("Release notes");
    });

    it("says how many workers a row includes, and nothing at zero", () => {
      render(
        <UsageChatBreakdown
          rows={[
            bucket({
              chatId: "one",
              lineage: { kind: "bot", workerCount: 1 },
            }),
            bucket({
              chatId: "three",
              lineage: { kind: "thread", botChatId: null, workerCount: 3 },
            }),
            bucket({
              chatId: "none",
              lineage: { kind: "bot", workerCount: 0 },
            }),
          ]}
          chatTitles={null}
        />,
      );

      expect(firstCell("one")).toBe("Untitled agentincludes 1 worker");
      expect(firstCell("three")).toBe("Untitled agentincludes 3 workers");
      expect(firstCell("none")).toBe("Untitled agent");
    });

    it("draws an unknown row as it draws one with no lineage", () => {
      const markup = (row: UsageChatBucket): string => {
        const { container, unmount } = render(
          <UsageChatBreakdown rows={[row]} chatTitles={null} />,
        );
        const html = container.innerHTML;
        unmount();
        return html;
      };

      expect(markup(bucket({ lineage: { kind: "unknown" } }))).toBe(
        markup(bucket({})),
      );
    });

    it("keeps the thread mark on a thread whose task is not open", () => {
      render(
        <UsageChatBreakdown
          epicId="epic-closed"
          rows={botAndThread("bot", "thread")}
          chatTitles={null}
        />,
      );

      expect(
        within(
          screen.getByTestId("usage-chat-breakdown-lead-thread"),
        ).getByTestId("thread-mark"),
      ).not.toBeNull();
      expect(
        screen.getByTestId("usage-chat-breakdown-lead-bot").children,
      ).toHaveLength(0);
    });
  });

  describe("show more", () => {
    /** `count` rows, given cheapest first: `chat-0` costs least. */
    function renderCosted(count: number): void {
      render(
        <UsageChatBreakdown
          rows={Array.from({ length: count }, (_, index) =>
            bucket({ chatId: `chat-${index}`, knownCostUsd: index + 1 }),
          )}
          chatTitles={null}
        />,
      );
    }

    const shownIds = (): (string | null)[] =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => row.getAttribute("data-testid"));

    const costliestFirst = (count: number, shown: number): string[] =>
      Array.from(
        { length: shown },
        (_, index) => `usage-chat-breakdown-row-chat-${count - 1 - index}`,
      );

    it("shows the ten costliest of twelve until Show more is pressed", () => {
      renderCosted(12);
      expect(shownIds()).toEqual(costliestFirst(12, 10));

      fireEvent.click(screen.getByRole("button", { name: "Show more" }));

      expect(shownIds()).toEqual(costliestFirst(12, 12));
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });

    it("offers no button for ten rows", () => {
      renderCosted(10);

      expect(shownIds()).toEqual(costliestFirst(10, 10));
      expect(screen.queryByRole("button")).toBeNull();
    });
  });
});
