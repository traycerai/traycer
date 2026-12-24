import type { ComponentProps, ReactNode } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { pinShortDateLocale } from "@/components/chat-search/__tests__/pin-short-date-locale";
import type {
  ChatSearchChatMatch,
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import {
  ChatSearchMessageRow,
  ChatSearchResultsView,
  MessageMatchRow,
  type ChatSearchExpansionTarget,
  type ChatSearchOpenTarget,
} from "@/components/chat-search/chat-search-results-view";
import type {
  ChatSearchMergedResults,
  ChatSearchTask,
} from "@/lib/chat-search/chat-search-results";
import {
  findFactoryBadge,
  requireFactoryBadge,
} from "@/components/task-bots/__tests__/factory-badge-probe";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

const registeredTitles = vi.hoisted(() => new Map<string, string>());

// The live registered title of a task open in this window. Faked at the
// selector: registering a real open-epic handle means booting an epic store.
vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicTitle: (epicId: string | null) =>
    epicId === null ? null : (registeredTitles.get(epicId) ?? null),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  registeredTitles.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  coolAllEpics();
});

function chatMatch(input: {
  readonly chatId: string;
  readonly title?: string;
  readonly titleHighlights?: ChatSearchChatMatch["titleHighlights"];
  readonly messageMatchCount?: number;
}): ChatSearchChatMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId: input.chatId,
    title: input.title ?? `title-${input.chatId}`,
    lifecycleState: "active",
    updatedAt: Date.now(),
    mark: null,
    titleHighlights: input.titleHighlights ?? [],
    messageMatchCount: input.messageMatchCount ?? 0,
  };
}

function messageHit(input: {
  readonly messageId: string;
  readonly text?: string;
}): ChatSearchMessageHit {
  return {
    messageId: input.messageId,
    tier: "assistant",
    createdAt: Date.now(),
    interAgent: false,
    truncated: false,
    snippet: { text: input.text ?? "snippet text", highlights: [] },
  };
}

function messageMatch(input: {
  readonly chatId: string;
  readonly title?: string;
  readonly matchCount?: number;
  readonly best?: ChatSearchMessageHit;
}): ChatSearchMessageMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId: input.chatId,
    title: input.title ?? `title-${input.chatId}`,
    lifecycleState: "active",
    updatedAt: Date.now(),
    mark: null,
    matchCount: input.matchCount ?? 1,
    best: input.best ?? messageHit({ messageId: `${input.chatId}-m1` }),
    messages: [],
  };
}

function listedTask(title: string): ChatSearchTask {
  return { title, kind: null, appearance: null };
}

function results(
  input: Partial<ChatSearchMergedResults>,
): ChatSearchMergedResults {
  return {
    chatMatches: [],
    messageMatches: [],
    chatNextCursor: null,
    messageNextCursor: null,
    ...input,
  };
}

function renderView(
  overrides: Partial<ComponentProps<typeof ChatSearchResultsView>>,
): {
  readonly onOpen: Mock<(target: ChatSearchOpenTarget) => void>;
  readonly onShowMoreChats: Mock<(cursor: string) => void>;
  readonly onShowMoreMessages: Mock<(cursor: string) => void>;
  readonly renderExpansion: Mock<
    (target: ChatSearchExpansionTarget) => ReactNode
  >;
} {
  const onOpen = vi.fn<(target: ChatSearchOpenTarget) => void>();
  const onShowMoreChats = vi.fn<(cursor: string) => void>();
  const onShowMoreMessages = vi.fn<(cursor: string) => void>();
  const renderExpansion = vi.fn<
    (target: ChatSearchExpansionTarget) => ReactNode
  >(() => null);
  render(
    <ChatSearchResultsView
      results={results({})}
      loadingMore={false}
      loadMoreError={null}
      indexing={false}
      messagesSearched
      onOpen={onOpen}
      onShowMoreChats={onShowMoreChats}
      onShowMoreMessages={onShowMoreMessages}
      renderExpansion={renderExpansion}
      tasks={new Map()}
      {...overrides}
    />,
  );
  return { onOpen, onShowMoreChats, onShowMoreMessages, renderExpansion };
}

pinShortDateLocale();

describe("ChatSearchResultsView: sections", () => {
  it("renders a Chats heading followed by a message-matches separator, chats first", () => {
    renderView({
      results: results({
        chatMatches: [chatMatch({ chatId: "c1" })],
        messageMatches: [messageMatch({ chatId: "c2" })],
      }),
    });

    const heading = screen.getByRole("heading", { name: "Agents" });
    const separator = screen.getByRole("separator", {
      name: "Matches in messages",
    });
    // The separator (and everything under it) must follow the Chats section
    // in document order.
    expect(
      heading.compareDocumentPosition(separator) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const titleRow = screen.getByRole("button", { name: /title-c1/ });
    const messageRow = screen.getByRole("button", { name: /title-c2/ });
    expect(
      titleRow.compareDocumentPosition(messageRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      separator.compareDocumentPosition(messageRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders no separator when there are no message matches", () => {
    renderView({
      results: results({ chatMatches: [chatMatch({ chatId: "c1" })] }),
    });

    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("says nothing matched when both sections are empty", () => {
    renderView({ results: results({}) });

    expect(screen.getByText("No agents or messages match")).not.toBeNull();
    expect(screen.queryByRole("heading", { name: "Agents" })).toBeNull();
    expect(screen.queryByRole("separator")).toBeNull();
  });
});

describe("ChatSearchResultsView: nothing found yet", () => {
  it("says messages are still being added while the host indexes", () => {
    renderView({ indexing: true });

    expect(
      screen.getByText(
        "No matches yet. Some messages are still being added to search.",
      ),
    ).toBeTruthy();
    // Nothing is settled until every message has been read.
    expect(screen.queryByText(/^No agents/)).toBeNull();
  });

  it("adds words to the dots of a show-more page that takes long", () => {
    vi.useFakeTimers();
    renderView({
      results: results({ chatMatches: [chatMatch({ chatId: "c1" })] }),
      loadingMore: true,
    });

    expect(screen.queryByText("Still searching…")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByText("Still searching…")).toBeTruthy();
  });
});

describe("ChatSearchResultsView: highlighting", () => {
  it("renders title highlights as <mark> around the matched substring", () => {
    renderView({
      results: results({
        chatMatches: [
          chatMatch({
            chatId: "c1",
            title: "hello world",
            titleHighlights: [{ start: 0, end: 5 }],
          }),
        ],
      }),
    });

    // The row's accessible name concatenates node text with no inserted
    // space at element boundaries, so match on the row itself (the only
    // button in this render) rather than the full spaced string.
    const row = screen.getByRole("button");
    const mark = within(row).getByText("hello", { selector: "mark" });
    expect(mark.tagName).toBe("MARK");
    expect(row.textContent).toContain("hello world");
  });
});

describe("ChatSearchResultsView: expansion", () => {
  it("shows an 'N matches' disclosure on a title match that expands on click", async () => {
    const user = userEvent.setup();
    const { renderExpansion } = renderView({
      results: results({
        chatMatches: [chatMatch({ chatId: "c1", messageMatchCount: 6 })],
      }),
    });

    const toggle = screen.getByRole("button", { name: "6 matches" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(renderExpansion).not.toHaveBeenCalled();

    await user.click(toggle);

    expect(renderExpansion).toHaveBeenCalledWith({
      epicId: "epic-1",
      chatId: "c1",
      chatKind: "chat",
      best: null,
      matchCount: 6,
      expanded: true,
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("renders renderExpansion's output once expanded", async () => {
    const user = userEvent.setup();
    renderView({
      results: results({
        chatMatches: [chatMatch({ chatId: "c1", messageMatchCount: 2 })],
      }),
      renderExpansion: () => <div data-testid="expansion-output">rows</div>,
    });

    expect(screen.queryByTestId("expansion-output")).toBeNull();
    await user.click(screen.getByRole("button", { name: "2 matches" }));
    expect(screen.getByTestId("expansion-output")).not.toBeNull();
  });

  it("says '1 match' and offers no disclosure for a title match without message matches", () => {
    renderView({
      results: results({
        chatMatches: [
          chatMatch({ chatId: "c1", messageMatchCount: 1 }),
          chatMatch({ chatId: "c2", messageMatchCount: 0 }),
        ],
      }),
    });

    expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "1 match" })).toBeTruthy();
  });
});

describe("ChatSearchResultsView: a message-hit row", () => {
  const best = {
    ...messageHit({ messageId: "best-id", text: "the needle is here" }),
    createdAt: new Date(2026, 8, 8, 12).getTime(),
  };

  it("draws the chat as a header, a sibling disclosure and the best hit once", () => {
    renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1", matchCount: 13, best })],
      }),
      tasks: new Map([["epic-1", listedTask("My Task")]]),
    });

    const header = screen.getByRole("button", {
      name: "Open agent title-c1 at its best match",
    });
    const disclosure = screen.getByRole("button", { name: "13 matches" });
    expect(header.contains(disclosure)).toBe(false);
    expect(header.textContent).toContain("title-c1");
    expect(header.textContent).toContain("My Task");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    const controlled = disclosure.getAttribute("aria-controls");
    expect(controlled).not.toBeNull();
    const region = document.getElementById(controlled ?? "");
    expect(region).not.toBeNull();
    // The best hit is a real child row, present exactly once, with no ×N until
    // the expansion has answered.
    expect(screen.getAllByText("the needle is here")).toHaveLength(1);
    expect(region?.textContent).not.toContain("×");
    expect(
      screen.getByRole("button", {
        name: "Agent reply, Sep 8: the needle is here",
      }),
    ).toBeTruthy();
  });

  it("offers no disclosure for a chat with a single match", () => {
    renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1", matchCount: 1 })],
      }),
    });

    expect(screen.queryByRole("button", { expanded: false })).toBeNull();
    expect(screen.queryByRole("button", { name: /matches?$/ })).toBeNull();
  });

  it("opens the chat at the best hit from the header and from the child row", async () => {
    const user = userEvent.setup();
    const { onOpen } = renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1", matchCount: 3, best })],
      }),
    });

    await user.click(
      screen.getByRole("button", {
        name: "Open agent title-c1 at its best match",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: /^Agent reply, Sep 8:/ }),
    );

    expect(onOpen.mock.calls).toEqual([
      [{ epicId: "epic-1", chatId: "c1", messageId: "best-id" }],
      [{ epicId: "epic-1", chatId: "c1", messageId: "best-id" }],
    ]);
  });

  it("does not ask for the expansion until the disclosure opens, then passes the best hit and count", async () => {
    const user = userEvent.setup();
    const { renderExpansion } = renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1", matchCount: 25, best })],
      }),
    });
    expect(renderExpansion).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "25 matches" }));

    expect(renderExpansion).toHaveBeenCalledWith({
      epicId: "epic-1",
      chatId: "c1",
      chatKind: "chat",
      best,
      matchCount: 25,
      expanded: true,
    });
  });

  it("keeps the expansion mounted, flagged collapsed, so it can close smoothly", async () => {
    const user = userEvent.setup();
    renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1", matchCount: 4, best })],
      }),
      renderExpansion: (target) => (
        <div data-testid="expansion" data-expanded={String(target.expanded)} />
      ),
    });
    const disclosure = screen.getByRole("button", { name: "4 matches" });

    await user.click(disclosure);
    expect(screen.getByTestId("expansion").getAttribute("data-expanded")).toBe(
      "true",
    );
    await user.click(disclosure);

    expect(screen.getByTestId("expansion").getAttribute("data-expanded")).toBe(
      "false",
    );
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  });

  it("ArrowRight and ArrowLeft on the header expand and collapse without moving focus", async () => {
    const user = userEvent.setup();
    renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1", matchCount: 4, best })],
      }),
    });
    const header = screen.getByRole("button", {
      name: "Open agent title-c1 at its best match",
    });
    const disclosure = screen.getByRole("button", { name: "4 matches" });
    header.focus();

    await user.keyboard("{ArrowRight}");
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(header);

    // Right again is idempotent: the row stays open.
    await user.keyboard("{ArrowRight}");
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");

    await user.keyboard("{ArrowLeft}");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(header);

    await user.keyboard("{ArrowLeft}");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  });

  it("ArrowRight and ArrowLeft on the disclosure itself set the state too", async () => {
    const user = userEvent.setup();
    renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1", matchCount: 4, best })],
      }),
    });
    const disclosure = screen.getByRole("button", { name: "4 matches" });
    disclosure.focus();

    await user.keyboard("{ArrowRight}");
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{ArrowLeft}");
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(disclosure);
  });

  it("leaves Left and Right alone on a chat with nothing to expand", async () => {
    const user = userEvent.setup();
    renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1", matchCount: 1, best })],
      }),
    });
    screen
      .getByRole("button", { name: "Open agent title-c1 at its best match" })
      .focus();

    await user.keyboard("{ArrowRight}");

    expect(screen.queryByRole("button", { expanded: true })).toBeNull();
  });

  it("uses the generic 'Show more matches' label for the message continuation", () => {
    renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1" })],
        messageNextCursor: "cursor-messages",
      }),
    });

    expect(
      screen.getByRole("button", { name: "Show more matches" }),
    ).toBeTruthy();
  });
});

describe("ChatSearchResultsView: opening rows", () => {
  it("calls onOpen with messageId: null when a title row is clicked", async () => {
    const user = userEvent.setup();
    const { onOpen } = renderView({
      results: results({ chatMatches: [chatMatch({ chatId: "c1" })] }),
    });

    await user.click(screen.getByRole("button", { name: /title-c1/ }));

    expect(onOpen).toHaveBeenCalledWith({
      epicId: "epic-1",
      chatId: "c1",
      messageId: null,
    });
  });

  it("calls onOpen with the best hit's messageId when a message row is clicked", async () => {
    const user = userEvent.setup();
    const { onOpen } = renderView({
      results: results({
        messageMatches: [
          messageMatch({
            chatId: "c1",
            best: messageHit({ messageId: "best-message-id" }),
          }),
        ],
      }),
    });

    await user.click(screen.getByRole("button", { name: /title-c1/ }));

    expect(onOpen).toHaveBeenCalledWith({
      epicId: "epic-1",
      chatId: "c1",
      messageId: "best-message-id",
    });
  });
});

describe("ChatSearchResultsView: show more", () => {
  it("calls onShowMoreChats with the cursor, and hides the button when the cursor is null", async () => {
    const user = userEvent.setup();
    const { onShowMoreChats } = renderView({
      results: results({
        chatMatches: [chatMatch({ chatId: "c1" })],
        chatNextCursor: "cursor-chats",
      }),
    });

    await user.click(screen.getByRole("button", { name: "Show more agents" }));
    expect(onShowMoreChats).toHaveBeenCalledWith("cursor-chats");
  });

  it("hides 'Show more chats' when chatNextCursor is null", () => {
    renderView({
      results: results({
        chatMatches: [chatMatch({ chatId: "c1" })],
        chatNextCursor: null,
      }),
    });

    expect(
      screen.queryByRole("button", { name: "Show more agents" }),
    ).toBeNull();
  });

  it("calls onShowMoreMessages with the cursor, and hides the button when the cursor is null", async () => {
    const user = userEvent.setup();
    const { onShowMoreMessages } = renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1" })],
        messageNextCursor: "cursor-messages",
      }),
    });

    await user.click(screen.getByRole("button", { name: "Show more matches" }));
    expect(onShowMoreMessages).toHaveBeenCalledWith("cursor-messages");
  });

  it("hides 'Show more matches' when messageNextCursor is null", () => {
    renderView({
      results: results({
        messageMatches: [messageMatch({ chatId: "c1" })],
        messageNextCursor: null,
      }),
    });

    expect(
      screen.queryByRole("button", { name: "Show more matches" }),
    ).toBeNull();
  });
});

describe("ChatSearchResultsView: a show-more page that failed", () => {
  it("keeps the loaded chat rows, shows the failure in place of the continuation, and retries that page", async () => {
    const user = userEvent.setup();
    const retry = vi.fn<() => void>();
    renderView({
      results: results({
        chatMatches: [chatMatch({ chatId: "c1" })],
        // The failed page is the last one, so it contributes no cursor.
        chatNextCursor: null,
      }),
      loadMoreError: { section: "chats", message: "Host went away", retry },
    });

    expect(screen.getByText("title-c1")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Host went away");
    expect(
      screen.queryByRole("button", { name: "Show more agents" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("reports a failed message page under the message section and leaves the chat section alone", () => {
    renderView({
      results: results({
        chatMatches: [chatMatch({ chatId: "c1" })],
        chatNextCursor: "cursor-chats",
        messageMatches: [messageMatch({ chatId: "c2" })],
        messageNextCursor: null,
      }),
      loadMoreError: {
        section: "messages",
        message: "Host went away",
        retry: () => {},
      },
    });

    expect(
      screen.getByRole("button", { name: "Show more agents" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("separator", { name: "Matches in messages" }),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Host went away");
  });
});

describe("ChatSearchResultsView: task names", () => {
  it("names a result's task from the task list when the task is not open in this window", () => {
    renderView({
      results: results({
        chatMatches: [
          { ...chatMatch({ chatId: "c1" }), epicId: "epic-closed" },
        ],
        messageMatches: [
          { ...messageMatch({ chatId: "c2" }), epicId: "epic-closed" },
        ],
      }),
      tasks: new Map([["epic-closed", listedTask("Closed task title")]]),
    });

    expect(screen.getAllByText("Closed task title")).toHaveLength(2);
  });

  it("prefers the registered title of a task open in this window over the task list", () => {
    registeredTitles.set("epic-open", "Live open title");
    renderView({
      results: results({
        chatMatches: [{ ...chatMatch({ chatId: "c1" }), epicId: "epic-open" }],
      }),
      tasks: new Map([["epic-open", listedTask("Stale listed title")]]),
    });

    expect(screen.getByText("Live open title")).toBeTruthy();
    expect(screen.queryByText("Stale listed title")).toBeNull();
  });

  it("renders no task name when neither source has the task", () => {
    renderView({
      results: results({
        chatMatches: [
          { ...chatMatch({ chatId: "c1" }), epicId: "epic-unknown" },
        ],
      }),
      tasks: new Map([["epic-other", listedTask("Other task")]]),
    });

    expect(screen.queryByText("Other task")).toBeNull();
    const row = screen.getByRole("button", { name: /title-c1/ });
    expect(row.textContent).not.toContain("epic-unknown");
  });
});

describe("ChatSearchResultsView: an empty page that still has a cursor", () => {
  // Access is resolved after ranking and paging, so a page whose matches all
  // belonged to unreadable tasks arrives empty with its cursor intact.
  it("keeps the chats continuation reachable when the page came back empty", async () => {
    const { onShowMoreChats } = renderView({
      results: results({ chatMatches: [], chatNextCursor: "20" }),
    });

    expect(screen.getByText("Nothing found so far.")).toBeTruthy();
    expect(screen.queryByText("No agents or messages match")).toBeNull();
    await userEvent.click(
      screen.getByRole("button", { name: "Show more agents" }),
    );

    expect(onShowMoreChats.mock.calls).toEqual([["20"]]);
  });

  it("keeps the message-matches continuation reachable when that page came back empty", async () => {
    const { onShowMoreMessages } = renderView({
      results: results({ messageMatches: [], messageNextCursor: "20" }),
    });

    expect(
      screen.getByRole("separator", { name: "Matches in messages" }),
    ).toBeTruthy();
    expect(screen.getByText("Nothing found so far.")).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Show more matches" }),
    );

    expect(onShowMoreMessages.mock.calls).toEqual([["20"]]);
  });

  it("reports the terminal state only once both sections are out of pages", () => {
    renderView({
      results: results({
        chatMatches: [],
        chatNextCursor: null,
        messageMatches: [],
        messageNextCursor: null,
      }),
    });

    expect(screen.getByText("No agents or messages match")).toBeTruthy();
    expect(screen.queryByText("Nothing found so far.")).toBeNull();
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
  });
});

describe("MessageMatchRow: group separation", () => {
  function groupOf(chatId: string): HTMLElement {
    const group = screen
      .getByRole("button", {
        name: `Open agent title-${chatId} at its best match`,
      })
      .closest("li");
    if (group === null) throw new Error(`no group for ${chatId}`);
    return group;
  }

  it("full: every group is a bordered row, only the last drops its divider, and an expansion stays inside its own group", async () => {
    const user = userEvent.setup();
    renderView({
      results: results({
        messageMatches: [
          messageMatch({ chatId: "c1" }),
          messageMatch({ chatId: "c2", matchCount: 3 }),
          messageMatch({ chatId: "c3" }),
        ],
      }),
      renderExpansion: () => <p>expanded-children</p>,
    });
    await user.click(screen.getByRole("button", { name: "3 matches" }));

    const groups = ["c1", "c2", "c3"].map(groupOf);
    expect(new Set(groups.map((group) => group.parentElement)).size).toBe(1);
    for (const group of groups) {
      expect(group.classList.contains("flex-col")).toBe(true);
      expect(group.classList.contains("gap-1")).toBe(true);
      expect(group.classList.contains("px-2")).toBe(true);
      expect(group.classList.contains("py-3")).toBe(true);
      expect(group.classList.contains("py-1")).toBe(false);
      expect(group.classList.contains("border-b")).toBe(true);
      expect(group.classList.contains("border-border")).toBe(true);
      expect(group.classList.contains("last:border-b-0")).toBe(true);
    }
    // The expanded children belong to the middle group only, so the divider
    // still falls between whole groups rather than inside one.
    const expanded = screen.getByText("expanded-children");
    expect(groups[1]?.contains(expanded)).toBe(true);
    expect(groups[0]?.contains(expanded)).toBe(false);
    expect(groups[2]?.contains(expanded)).toBe(false);
    expect(groups[2]?.nextElementSibling).toBeNull();
  });

  it("full: the chat title is semibold", () => {
    renderView({
      results: results({ messageMatches: [messageMatch({ chatId: "c1" })] }),
    });

    // The best-hit row's chip repeats the same title text, so scope to the
    // header button rather than a bare `getByText`.
    const header = screen.getByRole("button", {
      name: "Open agent title-c1 at its best match",
    });
    const title = within(header).getByText("title-c1");
    expect(title.classList.contains("font-semibold")).toBe(true);
    expect(title.classList.contains("font-medium")).toBe(false);
  });

  it("compact: keeps the tight one-line density, a medium title and no divider", () => {
    render(
      <ul>
        <MessageMatchRow
          match={messageMatch({ chatId: "c1" })}
          expanded={false}
          onOpen={vi.fn<(target: ChatSearchOpenTarget) => void>()}
          onToggleExpanded={vi.fn<() => void>()}
          renderExpansion={() => null}
          task={null}
          variant="compact"
        />
      </ul>,
    );

    const group = groupOf("c1");
    expect(group.classList.contains("py-1")).toBe(true);
    expect(group.classList.contains("py-3")).toBe(false);
    expect(group.classList.contains("border-b")).toBe(false);
    expect(group.classList.contains("last:border-b-0")).toBe(false);
    // The best-hit row's chip repeats the same title text, so scope to the
    // header button rather than a bare `getByText`.
    const header = screen.getByRole("button", {
      name: "Open agent title-c1 at its best match",
    });
    const title = within(header).getByText("title-c1");
    expect(title.classList.contains("font-medium")).toBe(true);
    expect(title.classList.contains("font-semibold")).toBe(false);
  });
});

describe("ChatSearchMessageRow", () => {
  it("leads with who wrote the message", () => {
    render(
      <ChatSearchMessageRow
        hit={{
          ...messageHit({ messageId: "m1", text: "handoff notes" }),
          tier: "user",
          interAgent: true,
        }}
        chatKind="chat"
        count={1}
        onOpenMessage={vi.fn<(hit: ChatSearchMessageHit) => void>()}
        disabled={false}
      />,
    );

    expect(screen.getByText("Other agent")).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: /^From another agent, .*: handoff notes$/,
      }),
    ).toBeTruthy();
  });
});

describe("an untitled match is named by its chat's kind in a task open here", () => {
  function heldChat(overrides: Partial<ChatProjection>): ChatProjection {
    return {
      id: "c1",
      title: "",
      parentId: null,
      createdAt: 0,
      updatedAt: 0,
      userId: null,
      ownedByViewer: true,
      hostId: "host-a",
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
      ...overrides,
    };
  }

  function openTask(epicId: string, rows: readonly ChatProjection[]): void {
    const session = newEmptyEpicSession(epicId, "host-a").handle;
    session.store.setState({
      chats: {
        allIds: rows.map((row) => row.id),
        byId: Object.fromEntries(rows.map((row) => [row.id, row])),
      },
    });
  }

  function renderMatch(epicId: string, title: string): void {
    render(
      <ul>
        <MessageMatchRow
          match={{ ...messageMatch({ chatId: "c1", title }), epicId }}
          expanded={false}
          onOpen={vi.fn<(target: ChatSearchOpenTarget) => void>()}
          onToggleExpanded={vi.fn<() => void>()}
          renderExpansion={() => null}
          task={null}
          variant="full"
        />
      </ul>,
    );
  }

  it.each([
    ["a bot", {}, "New bot"],
    ["a thread", { chatKind: "thread" as const }, "New thread"],
    ["a worker", { parentId: "root" }, "Untitled worker"],
  ])("reads an untitled %s as %s", (_label, overrides, expected) => {
    openTask("epic-1", [heldChat({ id: "root" }), heldChat(overrides)]);
    renderMatch("epic-1", "");
    expect(screen.getByText(expected)).toBeTruthy();
  });

  it("reads an untitled match in a task that is not open as Untitled agent", () => {
    openTask("epic-1", [heldChat({})]);
    renderMatch("epic-elsewhere", "");
    expect(screen.getByText("Untitled agent")).toBeTruthy();
    expect(screen.queryByText("New bot")).toBeNull();
  });

  it.each([
    ["a bot", {}, "Bot", "From the bot"],
    ["a thread", { chatKind: "thread" as const }, "Bot", "From the bot"],
    ["a worker", { parentId: "root" }, "Agent", "Agent reply"],
  ])(
    "leads the message %s wrote with who wrote it",
    (_label, overrides, visible, spoken) => {
      openTask("epic-1", [heldChat({ id: "root" }), heldChat(overrides)]);
      renderMatch("epic-1", "Design Sync");
      const row = screen.getByRole("button", {
        name: new RegExp(`^${spoken}, `),
      });
      expect(row.textContent).toMatch(new RegExp(`^${visible}`));
    },
  );

  it("takes the host's word for who wrote a message over this app's own", () => {
    openTask("epic-1", [heldChat({ id: "root" })]);
    render(
      <ul>
        <MessageMatchRow
          match={{
            ...messageMatch({ chatId: "c1", title: "" }),
            epicId: "epic-elsewhere",
            mark: { chatKind: "bot", bot: null },
          }}
          expanded={false}
          onOpen={vi.fn<(target: ChatSearchOpenTarget) => void>()}
          onToggleExpanded={vi.fn<() => void>()}
          renderExpansion={() => null}
          task={null}
          variant="full"
        />
      </ul>,
    );
    expect(
      screen.getByRole("button", { name: /^From the bot, / }),
    ).toBeTruthy();
    expect(screen.getByText("New bot")).toBeTruthy();
  });

  it("keeps a match's own title", () => {
    openTask("epic-1", [heldChat({})]);
    renderMatch("epic-1", "Design Sync");
    expect(screen.getByText("Design Sync")).toBeTruthy();
  });

  it("names an untitled chat match row and its best-hit header by the kind", () => {
    openTask("epic-1", [heldChat({})]);
    render(
      <ul>
        <MessageMatchRow
          match={messageMatch({ chatId: "c1", title: "" })}
          expanded={false}
          onOpen={vi.fn<(target: ChatSearchOpenTarget) => void>()}
          onToggleExpanded={vi.fn<() => void>()}
          renderExpansion={() => null}
          task={null}
          variant="full"
        />
      </ul>,
    );
    expect(
      screen.getByRole("button", {
        name: "Open agent New bot at its best match",
      }),
    ).toBeTruthy();
  });
});

describe("search rows: bot mascots and chat marks", () => {
  const MARKS = [
    ["bot", "bot-mascot-bot"],
    ["thread", "thread-mark"],
    ["worker", "worker-mark"],
  ] as const;

  function warmTask(ownerUserId: string): void {
    warmEpic("epic-1", [
      chatProjection("bot", { chatKind: "bot", userId: ownerUserId }),
      chatProjection("thread", {
        chatKind: "thread",
        threadOf: "bot",
        userId: ownerUserId,
      }),
      chatProjection("worker", {
        chatKind: "agent",
        parentId: "bot",
        userId: ownerUserId,
      }),
    ]);
  }

  function renderBoth(chatId: string): HTMLElement {
    renderView({
      results: results({
        chatMatches: [chatMatch({ chatId })],
        messageMatches: [messageMatch({ chatId })],
      }),
    });
    return document.body;
  }

  it.each(MARKS)(
    "draws a %s's mark in both the chat row and the message row of an open task",
    (chatId, testId) => {
      warmTask("user-1");
      const view = renderBoth(chatId);
      expect(view.querySelectorAll(`[data-testid="${testId}"]`)).toHaveLength(
        2,
      );
    },
  );

  it.each(MARKS)(
    "draws no mark for a %s when its task is closed",
    (chatId, testId) => {
      const view = renderBoth(chatId);
      expect(view.querySelector(`[data-testid="${testId}"]`)).toBeNull();
      expect(view.querySelector('svg[data-slot="bot-mascot"]')).toBeNull();
    },
  );

  it.each(MARKS)(
    "draws no mark for a %s whose owner differs from the match's",
    (chatId, testId) => {
      warmTask("user-2");
      const view = renderBoth(chatId);
      expect(view.querySelector(`[data-testid="${testId}"]`)).toBeNull();
    },
  );
});

describe("search rows: the mark a match carries, with no task open", () => {
  const releaseBot = {
    chatId: "bot-release",
    title: "Release bot",
    appearance: null,
  };

  function renderBoth(mark: ChatSearchChatMatch["mark"]): {
    readonly titleRow: HTMLElement;
    readonly messageRow: HTMLElement;
  } {
    renderView({
      results: results({
        chatMatches: [{ ...chatMatch({ chatId: "c1" }), mark }],
        messageMatches: [{ ...messageMatch({ chatId: "c2" }), mark }],
      }),
    });
    return {
      titleRow: screen.getByRole("button", { name: /title-c1/ }),
      messageRow: screen.getByRole("button", { name: /title-c2/ }),
    };
  }

  it("draws a bot's match with its own mascot and no thread mark", () => {
    const rows = renderBoth({ chatKind: "bot", bot: releaseBot });

    for (const row of [rows.titleRow, rows.messageRow]) {
      expect(within(row).getByTestId("bot-mascot-bot-release")).toBeTruthy();
      expect(within(row).queryByTestId("thread-mark")).toBeNull();
    }
  });

  it("draws a thread's match with its bot's mascot before the thread mark, and names the bot", () => {
    const rows = renderBoth({ chatKind: "thread", bot: releaseBot });

    for (const row of [rows.titleRow, rows.messageRow]) {
      const mascot = within(row).getByTestId("bot-mascot-bot-release");
      const thread = within(row).getByTestId("thread-mark");
      expect(
        mascot.compareDocumentPosition(thread) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(
      screen.getAllByRole("button", { name: /Thread of Release bot/ }),
    ).toEqual([rows.titleRow, rows.messageRow]);
  });

  it("draws the thread mark alone for a thread whose bot is not held", () => {
    const rows = renderBoth({ chatKind: "thread", bot: null });

    for (const row of [rows.titleRow, rows.messageRow]) {
      expect(within(row).getByTestId("thread-mark")).toBeTruthy();
      expect(within(row).queryByTestId(/^bot-mascot-/)).toBeNull();
    }
    expect(screen.queryByRole("button", { name: /Thread of/ })).toBeNull();
  });

  it("draws the factory tile on a listed factory's task line and not on a task's", () => {
    renderView({
      results: results({
        chatMatches: [
          { ...chatMatch({ chatId: "c1" }), epicId: "epic-factory" },
          { ...chatMatch({ chatId: "c2" }), epicId: "epic-task" },
        ],
      }),
      tasks: new Map<string, ChatSearchTask>([
        [
          "epic-factory",
          {
            title: "Release line",
            kind: "factory",
            appearance: { color: "green" },
          },
        ],
        ["epic-task", { title: "Plain task", kind: "task", appearance: null }],
      ]),
    });

    const factoryRow = screen.getByRole("button", { name: /title-c1/ });
    const taskRow = screen.getByRole("button", { name: /title-c2/ });
    expect(within(factoryRow).getByText("Release line")).toBeTruthy();
    expect(requireFactoryBadge(factoryRow).fill).toBe("#3fa66a");
    expect(within(taskRow).getByText("Plain task")).toBeTruthy();
    expect(findFactoryBadge(taskRow)).toBeNull();
  });
});
