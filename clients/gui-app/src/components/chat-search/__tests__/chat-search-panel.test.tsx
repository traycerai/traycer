import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pinShortDateLocale } from "@/components/chat-search/__tests__/pin-short-date-locale";
import { CHAT_SEARCH_MAX_QUERY_CHARS } from "@traycer/protocol/host/chat-search/schemas";
import type {
  ChatSearchChatMatch,
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import { ChatSearchPanel } from "@/components/chat-search/chat-search-panel";
import { ChatSearchDialogHost } from "@/components/chat-search/chat-search-dialog-host";
import type {
  ChatSearchBaseRequest,
  ChatSearchExpansionStatus,
  ChatSearchStatus,
  useChatSearchMessageRows,
  useChatSearchResults,
} from "@/hooks/chats/use-chat-search-query";
import type { ChatSearchMergedResults } from "@/lib/chat-search/chat-search-results";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateMock,
}));

const effectiveHostId = vi.hoisted(() => ({
  current: "host-1" as string | null,
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => effectiveHostId.current,
  useDerivedEffectiveHostId: () => effectiveHostId.current,
}));

const hostClientMock = vi.hoisted(() => ({}));
vi.mock("@/lib/host", () => ({
  useHostClient: () => hostClientMock,
  // The computer-needed state's Connect action reads the binding.
  useHostBinding: () => null,
}));

// The computer-needed state's Connect action reaches Settings through this.
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: vi.fn() }),
}));

const methodSupport = vi.hoisted(() => ({ current: true as boolean | null }));
const searchMinor = vi.hoisted(() => ({ current: 1 }));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => methodSupport.current,
  useHostMethodSchemaVersion: () => ({
    major: 1,
    minor: searchMinor.current,
  }),
}));

const readiness = vi.hoisted(() => ({
  current: {
    hostId: "host-1",
    requestContextUserId: "user-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: true,
  },
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => readiness.current,
}));

const useChatSearchResultsMock = vi.hoisted(() =>
  vi.fn<typeof useChatSearchResults>(),
);
const useChatSearchMessageRowsMock = vi.hoisted(() =>
  vi.fn<typeof useChatSearchMessageRows>(),
);
vi.mock("@/hooks/chats/use-chat-search-query", () => ({
  useChatSearchResults: useChatSearchResultsMock,
  useChatSearchMessageRows: useChatSearchMessageRowsMock,
}));

vi.mock("@/hooks/chats/use-chat-search-tasks", () => ({
  useChatSearchTasks: () => new Map(),
}));

vi.mock("@/hooks/ui/use-debounced-value", () => ({
  useDebouncedValue: <T,>(value: T) => value,
}));

vi.mock("@/stores/epics/canvas/canvas-selectors", () => ({
  useActiveEpicId: () => null,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicTitle: () => null,
}));

const openResultMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/chat-search/open-chat-search-result", () => ({
  openChatSearchResult: openResultMock,
}));

type ReadyExpansion = Extract<
  ChatSearchExpansionStatus,
  { readonly kind: "ready" }
>;

function serveStatus(status: ChatSearchStatus): void {
  useChatSearchResultsMock.mockImplementation(({ base }) => ({
    status,
    requestKey: JSON.stringify(base),
    showMoreChats: () => {},
    showMoreMessages: () => {},
  }));
}

function ready(input: Partial<ChatSearchMergedResults>): ChatSearchStatus {
  return {
    kind: "ready",
    results: results(input),
    loadingMore: false,
    loadMoreError: null,
    recheck: null,
  };
}

function chatMatch(input: {
  readonly chatId: string;
  readonly title?: string;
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
    titleHighlights: [],
    messageMatchCount: input.messageMatchCount ?? 0,
  };
}

function messageMatch(input: {
  readonly chatId: string;
  readonly matchCount: number;
}): ChatSearchMessageMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId: input.chatId,
    title: `title-${input.chatId}`,
    lifecycleState: "active",
    updatedAt: Date.now(),
    mark: null,
    matchCount: input.matchCount,
    best: {
      messageId: `${input.chatId}-m1`,
      tier: "assistant",
      createdAt: Date.now(),
      interAgent: false,
      truncated: false,
      snippet: { text: "snippet text", highlights: [] },
    },
    messages: [],
  };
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

function latestBase(): ChatSearchBaseRequest | null {
  const calls = useChatSearchResultsMock.mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  const lastCall = calls[calls.length - 1] as [
    { base: ChatSearchBaseRequest | null },
  ];
  return lastCall[0].base;
}

function setReachable(reachable: boolean) {
  methodSupport.current = reachable ? true : null;
  readiness.current = {
    hostId: "host-1",
    requestContextUserId: "user-1",
    isReady: true,
    hasRpcEndpoint: true,
    canExecute: reachable,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  navigateMock.mockReset();
  useChatSearchResultsMock.mockReset();
  useChatSearchMessageRowsMock.mockReset();
  openResultMock.mockReset();
  useChatSearchStore.getState().resetForTests();
  effectiveHostId.current = "host-1";
  searchMinor.current = 1;
  setReachable(true);
});

pinShortDateLocale();

describe("ChatSearchPanel: host reachability", () => {
  it("sends no request while the host is unreachable, then sends one once it connects", async () => {
    serveStatus({ kind: "idle" });
    setReachable(false);

    const user = userEvent.setup();
    const { rerender } = render(<ChatSearchPanel onClose={vi.fn()} />);

    await user.type(
      screen.getByRole("searchbox", { name: "Search agents" }),
      "hello",
    );

    expect(latestBase()).toBeNull();
    // The count line is always mounted, so this is one of two statuses.
    const status = screen.getByText("Waiting for the host to connect…");
    expect(status.getAttribute("role")).toBe("status");
    expect(screen.queryByRole("alert")).toBeNull();

    setReachable(true);
    rerender(<ChatSearchPanel onClose={vi.fn()} />);

    const base = latestBase();
    expect(base).not.toBeNull();
    expect(base?.query).toBe("hello");
  });
});

describe("ChatSearchPanel: Traycer cloud with no computer serving", () => {
  it("draws one Connect a computer for a typed query, never the host wait", async () => {
    serveStatus({ kind: "idle" });
    mountTestSelectionAuthority({ hosts: [] });
    effectiveHostId.current = null;
    setReachable(false);
    vi.useFakeTimers();
    try {
      render(<ChatSearchPanel onClose={vi.fn()} />);
      fireEvent.change(
        screen.getByRole("searchbox", { name: "Search agents" }),
        { target: { value: "hello" } },
      );
      await act(async () => {
        vi.advanceTimersByTime(60_000);
        await Promise.resolve();
      });

      expect(screen.getAllByTestId("chat-search-computer-needed")).toHaveLength(
        1,
      );
      expect(screen.getByText("Connect a computer")).toBeDefined();
      expect(screen.queryByText("Waiting for the host to connect…")).toBeNull();
      expect(latestBase()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ChatSearchDialogHost layout", () => {
  it("keeps the panel and results list inside the flex dialog scroll region", () => {
    serveStatus({ kind: "idle" });
    useChatSearchStore.getState().setOpen(true, Date.now());
    render(<ChatSearchDialogHost />);

    const dialog = screen.getByRole("dialog", { name: "Search agents" });
    expect(dialog.classList.contains("flex")).toBe(true);
    expect(dialog.classList.contains("flex-col")).toBe(true);
    const panel = screen.getByRole("searchbox", { name: "Search agents" })
      .parentElement?.parentElement;
    if (panel === null || panel === undefined) {
      throw new Error("expected the chat search panel");
    }
    expect(panel.classList.contains("min-h-0")).toBe(true);
    const resultsList = panel.lastElementChild;
    if (resultsList === null) throw new Error("expected the results list");
    expect(resultsList.classList.contains("min-h-0")).toBe(true);
    expect(resultsList.classList.contains("overflow-y-auto")).toBe(true);
  });
});

describe("ChatSearchPanel: whose words are searched", () => {
  it.each([
    {
      minor: 1,
      filter: "any" as const,
      tiers: ["user", "reply"],
      roleFilter: "person",
    },
    {
      minor: 1,
      filter: "human" as const,
      tiers: ["user"],
      roleFilter: "human",
    },
    {
      minor: 1,
      filter: "assistant" as const,
      tiers: ["reply"],
      roleFilter: "person",
    },
    { minor: 0, filter: "any" as const, tiers: ["user"], roleFilter: "human" },
    {
      minor: 0,
      filter: "assistant" as const,
      tiers: ["user"],
      roleFilter: "human",
    },
    {
      minor: 5,
      filter: "event" as const,
      tiers: ["user"],
      roleFilter: "event",
    },
    {
      minor: 4,
      filter: "event" as const,
      tiers: ["user", "reply"],
      roleFilter: "person",
    },
  ])(
    "asks a chat.search@1.$minor host under the $filter filter for $tiers as $roleFilter",
    ({ minor, filter, tiers, roleFilter }) => {
      searchMinor.current = minor;
      serveStatus({ kind: "idle" });
      useChatSearchStore.getState().setRoleFilter(filter);

      render(<ChatSearchPanel onClose={vi.fn()} />);
      fireEvent.change(
        screen.getByRole("searchbox", { name: "Search agents" }),
        { target: { value: "hello" } },
      );

      expect(latestBase()).toMatchObject({ tiers, roleFilter });
    },
  );

  it.each([
    {
      minor: 5,
      labels: ["All messages", "People", "Agent reply", "Connector event"],
    },
    {
      minor: 4,
      labels: ["All messages", "People and services", "Agent reply"],
    },
    { minor: 0, labels: ["All messages", "People and services"] },
  ])(
    "offers what a chat.search@1.$minor host can tell apart: $labels",
    ({ minor, labels }) => {
      searchMinor.current = minor;
      serveStatus({ kind: "idle" });

      render(<ChatSearchPanel onClose={vi.fn()} />);
      fireEvent.keyDown(
        screen.getByRole("combobox", { name: "Message filter" }),
        { key: "ArrowDown" },
      );

      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(labels);
    },
  );
});

describe("ChatSearchPanel: query cap", () => {
  it("caps the request query at CHAT_SEARCH_MAX_QUERY_CHARS", () => {
    serveStatus({ kind: "idle" });

    render(<ChatSearchPanel onClose={vi.fn()} />);

    const input = screen.getByRole("searchbox", { name: "Search agents" });
    expect(input.getAttribute("maxlength")).toBe(
      String(CHAT_SEARCH_MAX_QUERY_CHARS),
    );

    const overLong = "a".repeat(CHAT_SEARCH_MAX_QUERY_CHARS + 88);
    fireEvent.change(input, { target: { value: overLong } });

    const base = latestBase();
    expect(base).not.toBeNull();
    expect(base?.query.length).toBeLessThanOrEqual(CHAT_SEARCH_MAX_QUERY_CHARS);
  });
});

describe("ChatSearchPanel: results view keyed by request", () => {
  it("collapses a group's expansion again once the query changes", async () => {
    serveStatus(
      ready({
        chatMatches: [chatMatch({ chatId: "c1", messageMatchCount: 3 })],
      }),
    );
    useChatSearchMessageRowsMock.mockReturnValue({
      kind: "ready",
      messages: [],
      matchCount: null,
      nextCursor: null,
      follow: null,
      loadingMore: false,
      loadMoreError: null,
    });

    const user = userEvent.setup();
    render(<ChatSearchPanel onClose={vi.fn()} />);

    const toggle = screen.getByRole("button", { name: "3 matches" });
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const input = screen.getByRole("searchbox", { name: "Search agents" });
    await user.type(input, "changed");

    const collapsedToggle = screen.getByRole("button", { name: "3 matches" });
    expect(collapsedToggle.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("ChatSearchPanel: a long wait", () => {
  function typeQuery(value: string): void {
    fireEvent.change(screen.getByRole("searchbox", { name: "Search agents" }), {
      target: { value },
    });
  }

  function advance(ms: number): void {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  const STILL = "Still searching…";
  const HINT = "Still searching… Adding another word makes it faster.";

  it("says nothing for 3 s, then that it is searching, then how to narrow it", () => {
    serveStatus({ kind: "loading", failing: false });
    vi.useFakeTimers();
    render(<ChatSearchPanel onClose={vi.fn()} />);
    typeQuery("needle");

    advance(2_999);
    expect(screen.queryByText(STILL)).toBeNull();
    advance(1);
    expect(screen.getByText(STILL)).toBeTruthy();
    advance(6_999);
    expect(screen.getByText(STILL)).toBeTruthy();
    advance(1);
    expect(screen.getByText(HINT)).toBeTruthy();

    // Another request is another wait.
    typeQuery("needle haystack");
    expect(screen.queryByText(HINT)).toBeNull();
    expect(screen.queryByText(STILL)).toBeNull();
  });

  it("says the search is not answering when the host keeps failing it", () => {
    serveStatus({ kind: "loading", failing: true });
    vi.useFakeTimers();
    render(<ChatSearchPanel onClose={vi.fn()} />);
    typeQuery("needle");

    advance(10_000);

    expect(
      screen.getByText("Search isn't answering yet. Still trying…"),
    ).toBeTruthy();
    expect(screen.queryByText(HINT)).toBeNull();
  });
});

describe("ChatSearchPanel: count line and filter vocabulary", () => {
  function countLine(): HTMLElement {
    // Always mounted, so it exists before there is anything to count.
    const line = screen
      .getAllByRole("status")
      .find((element) => element.classList.contains("sr-only"));
    if (line === undefined) throw new Error("expected the count line");
    return line;
  }

  it("is mounted and empty before a search has run", () => {
    serveStatus({ kind: "idle" });

    render(<ChatSearchPanel onClose={vi.fn()} />);

    expect(countLine().textContent).toBe("");
  });

  it("says the search is running while it loads", () => {
    serveStatus({ kind: "loading", failing: false });

    render(<ChatSearchPanel onClose={vi.fn()} />);

    expect(countLine().textContent).toBe("Searching agents…");
  });

  it("counts both sections, with a plus on the one that has more pages", async () => {
    serveStatus(
      ready({
        chatMatches: [chatMatch({ chatId: "c1" }), chatMatch({ chatId: "c2" })],
        chatNextCursor: null,
        messageMatches: [messageMatch({ chatId: "c3", matchCount: 1 })],
        messageNextCursor: "next",
      }),
    );

    const user = userEvent.setup();
    render(<ChatSearchPanel onClose={vi.fn()} />);
    // Message search starts at two characters, and only then is it counted.
    await user.type(
      screen.getByRole("searchbox", { name: "Search agents" }),
      "ab",
    );

    expect(countLine().textContent).toBe(
      "2 agents by title · 1+ agents with message matches",
    );
  });

  it("counts only chats by title while the query is too short to search messages", async () => {
    serveStatus(ready({ chatMatches: [chatMatch({ chatId: "c1" })] }));

    const user = userEvent.setup();
    render(<ChatSearchPanel onClose={vi.fn()} />);
    const input = screen.getByRole("searchbox", { name: "Search agents" });
    const line = countLine();

    await user.type(input, "a");

    // Message search needs two characters, so no message count is claimed.
    expect(line.textContent).toBe("1 agent by title");
    expect(line.getAttribute("role")).toBe("status");

    await user.type(input, "b");

    // The same status node, now with the message half back.
    expect(countLine()).toBe(line);
    expect(line.textContent).toBe(
      "1 agent by title · 0 agents with message matches",
    );
  });

  it("shows the selected filter for people and services or agent replies", () => {
    serveStatus({ kind: "idle" });
    useChatSearchStore.getState().setRoleFilter("human");
    const { unmount } = render(<ChatSearchPanel onClose={vi.fn()} />);
    expect(
      screen.getByRole("combobox", { name: "Message filter" }).textContent,
    ).toBe("People and services");
    unmount();

    useChatSearchStore.getState().setRoleFilter("assistant");
    render(<ChatSearchPanel onClose={vi.fn()} />);
    expect(
      screen.getByRole("combobox", { name: "Message filter" }).textContent,
    ).toBe("Agent reply");
  });
});

// The real ExpandedRows and results view under the real panel: only the two
// host queries are faked, so the collapse, count and keyboard rules below are
// the shipped ones rather than a mock's.
describe("ChatSearchPanel: an expanded message hit", () => {
  const SEP_8 = new Date(2026, 8, 8, 12).getTime();

  function hit(messageId: string, text: string): ChatSearchMessageHit {
    return {
      messageId,
      tier: "assistant",
      createdAt: SEP_8,
      interAgent: false,
      truncated: false,
      snippet: { text, highlights: [] },
    };
  }

  function match(
    chatId: string,
    matchCount: number,
    best: ChatSearchMessageHit,
  ): ChatSearchMessageMatch {
    return {
      epicId: "epic-1",
      ownerUserId: "user-1",
      chatId,
      title: `title-${chatId}`,
      lifecycleState: "active",
      updatedAt: SEP_8,
      mark: null,
      matchCount,
      best,
      messages: [],
    };
  }

  function showMessageMatches(
    matches: ReadonlyArray<ChatSearchMessageMatch>,
  ): void {
    serveStatus(ready({ messageMatches: matches }));
  }

  /**
   * Serves `pages` one per cursor, the way the host pages a chat's hits, with
   * the expansion snapshot's own total (`null`: its group was absent).
   */
  function servePagesWithTotal(
    pages: ReadonlyArray<ReadonlyArray<ChatSearchMessageHit>>,
    matchCount: number | null,
  ) {
    useChatSearchMessageRowsMock.mockImplementation((args) => {
      const loaded = args.cursors.length;
      const status: ReadyExpansion = {
        kind: "ready",
        messages: pages.slice(0, loaded + 1).flat(),
        matchCount,
        nextCursor: loaded < pages.length - 1 ? `cursor-${loaded + 1}` : null,
        follow: null,
        loadingMore: false,
        loadMoreError: null,
      };
      return status;
    });
  }

  function servePages(
    pages: ReadonlyArray<ReadonlyArray<ChatSearchMessageHit>>,
  ) {
    servePagesWithTotal(pages, null);
  }

  /** Renders the panel with a real query typed, which the expansion needs. */
  function renderSearching(onClose: () => void) {
    const view = render(<ChatSearchPanel onClose={onClose} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search agents" }), {
      target: { value: "needle" },
    });
    return view;
  }

  function caption(): string {
    const node = screen.getByText(/^Showing \d+ snippets?/);
    return String(node.textContent);
  }

  it("keeps 25 distinct snippets at 25 as each page loads", async () => {
    const hits = Array.from({ length: 25 }, (_, index) =>
      hit(`m${index}`, `distinct snippet number ${index}`),
    );
    showMessageMatches([match("c1", 25, hits[0])]);
    servePages([hits.slice(0, 10), hits.slice(10, 20), hits.slice(20)]);
    const user = userEvent.setup();
    renderSearching(vi.fn());
    // Nothing is asked of the host until the group is opened.
    expect(useChatSearchMessageRowsMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "25 matches" }));
    expect(caption()).toBe("Showing 10 snippets · 10 of 25 matches");

    await user.click(screen.getByRole("button", { name: "Show more matches" }));
    expect(caption()).toBe("Showing 20 snippets · 20 of 25 matches");

    await user.click(screen.getByRole("button", { name: "Show more matches" }));
    expect(caption()).toBe("Showing 25 snippets · 25 of 25 matches");
    expect(screen.queryByLabelText(/^Repeated/)).toBeNull();
    // Best is one of the 25, printed once; the other 24 follow it.
    expect(screen.getAllByText(/^distinct snippet number/)).toHaveLength(25);
    // Out of pages: no continuation left.
    expect(
      screen.queryByRole("button", { name: "Show more matches" }),
    ).toBeNull();
  });

  it("leads each expanded line with its chat's title, not who wrote it", async () => {
    const hits = [hit("m0", "first snippet"), hit("m1", "second snippet")];
    showMessageMatches([match("c1", 2, hits[0])]);
    servePages([hits]);
    const user = userEvent.setup();
    renderSearching(vi.fn());

    await user.click(screen.getByRole("button", { name: "2 matches" }));

    const row = screen.getByRole("button", {
      name: "Agent reply, Sep 8: second snippet",
    });
    expect(row.textContent).toContain("title-c1");
    expect(row.textContent).not.toMatch(/^Agent/);
  });

  it("collapses 13 identical snippets to one row marked x13, opening the best message", async () => {
    const same = "the webview keeps a destroyed entry";
    const hits = Array.from({ length: 13 }, (_, index) =>
      hit(`m${index}`, same),
    );
    showMessageMatches([match("c1", 13, hits[0])]);
    // Best is served back by its own page; it must not be counted twice.
    servePages([hits]);
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderSearching(onClose);

    // Collapsed: best is a real row, once, with no count before the answer.
    expect(screen.getAllByText(same)).toHaveLength(1);
    expect(screen.queryByLabelText(/^Repeated/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "13 matches" }));

    expect(screen.getAllByText(same)).toHaveLength(1);
    expect(screen.getByLabelText("Repeated 13 times").textContent).toBe("×13");
    expect(caption()).toBe("Showing 1 snippet · 13 of 13 matches");
    const row = screen.getByRole("button", {
      name: `Agent reply, Sep 8, repeated 13 times: ${same}`,
    });

    await user.click(row);

    expect(openResultMock).toHaveBeenCalledTimes(1);
    expect(openResultMock).toHaveBeenCalledWith(
      expect.anything(),
      {
        hostId: "host-1",
        epicId: "epic-1",
        chatId: "c1",
        ownerUserId: "user-1",
        messageId: "m0",
      },
      // The host that answered the search is the one the result opens on: a
      // bot's tab binds to it (bot-chat-open-fallback.test.ts).
      expect.objectContaining({ effectiveHostId: "host-1" }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps best first and printed once when the host serves it after other hits", async () => {
    const best = hit("best", "best words");
    const other = hit("other", "other words");
    showMessageMatches([match("c1", 2, best)]);
    servePages([[other, best]]);
    const user = userEvent.setup();
    renderSearching(vi.fn());

    await user.click(screen.getByRole("button", { name: "2 matches" }));

    expect(screen.getAllByText("best words")).toHaveLength(1);
    const rows = screen
      .getAllByRole("button", { name: /^Agent reply/ })
      .map((row) => row.getAttribute("aria-label"));
    expect(rows).toEqual([
      "Agent reply, Sep 8: best words",
      "Agent reply, Sep 8: other words",
    ]);
    expect(caption()).toBe("Showing 2 snippets · 2 of 2 matches");
  });

  it("shows the expansion's own total when it disagrees with the parent row", async () => {
    const first = hit("a", "alpha words");
    showMessageMatches([match("c1", 2, first)]);
    servePagesWithTotal(
      [[first, hit("b", "beta words"), hit("c", "gamma words")]],
      3,
    );
    const user = userEvent.setup();
    renderSearching(vi.fn());

    await user.click(screen.getByRole("button", { name: "2 matches" }));

    expect(caption()).toBe("Showing 3 snippets · 3 of 3 matches");
  });

  it("drops the denominator, and keeps every row, when the loaded rows outnumber the total", async () => {
    const best = hit("best", "best words");
    showMessageMatches([match("c1", 2, best)]);
    // Best is not among the expansion's three, so four distinct hits are on
    // screen against a total of three.
    servePagesWithTotal(
      [
        [
          hit("x", "xray words"),
          hit("y", "yankee words"),
          hit("z", "zulu words"),
        ],
      ],
      3,
    );
    const user = userEvent.setup();
    renderSearching(vi.fn());

    await user.click(screen.getByRole("button", { name: "2 matches" }));

    expect(caption()).toBe("Showing 4 snippets · 4 matches");
    expect(
      screen.getAllByRole("button", { name: /^Agent reply/ }),
    ).toHaveLength(4);
  });

  describe("keyboard", () => {
    function setUp() {
      const first = hit("a", "alpha words");
      const second = hit("b", "beta words");
      showMessageMatches([
        match("c1", 3, first),
        match("c2", 1, hit("z", "zeta words")),
      ]);
      servePages([[first, second], [hit("c", "gamma words")]]);
    }

    function focusedName(): string {
      const active = document.activeElement;
      return active?.getAttribute("aria-label") ?? active?.textContent ?? "";
    }

    it("Tab skips the expanded children and Show more, while the arrows reach them", async () => {
      setUp();
      const user = userEvent.setup();
      renderSearching(vi.fn());
      const disclosure = screen.getByRole("button", { name: "3 matches" });
      await user.click(disclosure);
      expect(
        screen.getByRole("button", { name: "Show more matches" }),
      ).toBeTruthy();

      disclosure.focus();
      await user.tab();
      // Straight to the next chat's header: three child rows and the
      // continuation sit between them and are not tab stops.
      expect(focusedName()).toBe("Open agent title-c2 at its best match");

      disclosure.focus();
      const walked: string[] = [];
      for (let step = 0; step < 5; step += 1) {
        await user.keyboard("{ArrowDown}");
        walked.push(focusedName());
      }
      expect(walked).toEqual([
        "Agent reply, Sep 8: alpha words",
        "Agent reply, Sep 8: beta words",
        "Show more matches",
        "Open agent title-c2 at its best match",
        "Agent reply, Sep 8: zeta words",
      ]);
      // And back up through them.
      await user.keyboard("{ArrowUp}");
      expect(focusedName()).toBe("Open agent title-c2 at its best match");
    });

    it("skips the hidden retained children once the group collapses, but keeps best", async () => {
      setUp();
      const user = userEvent.setup();
      const { container } = renderSearching(vi.fn());
      const disclosure = screen.getByRole("button", { name: "3 matches" });
      await user.click(disclosure);
      await user.click(disclosure);
      expect(disclosure.getAttribute("aria-expanded")).toBe("false");
      // The tail stays mounted for the closing transition, inert and disabled.
      expect(container.querySelector("[inert]")).not.toBeNull();
      const tail = screen.getByRole("button", {
        name: "Agent reply, Sep 8: beta words",
      });
      expect(tail.hasAttribute("disabled")).toBe(true);
      expect(
        screen
          .getByRole("button", { name: "Show more matches" })
          .hasAttribute("disabled"),
      ).toBe(true);

      disclosure.focus();
      await user.keyboard("{ArrowDown}");
      expect(focusedName()).toBe("Agent reply, Sep 8: alpha words");
      await user.keyboard("{ArrowDown}");
      expect(focusedName()).toBe("Open agent title-c2 at its best match");
    });

    it("ArrowRight and ArrowLeft on a header open and close it without moving focus", async () => {
      setUp();
      const user = userEvent.setup();
      renderSearching(vi.fn());
      const header = screen.getByRole("button", {
        name: "Open agent title-c1 at its best match",
      });
      const disclosure = screen.getByRole("button", { name: "3 matches" });
      header.focus();

      await user.keyboard("{ArrowRight}");
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(header);
      expect(screen.getByText(/^Showing \d+ snippets?/)).toBeTruthy();

      await user.keyboard("{ArrowRight}");
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");

      await user.keyboard("{ArrowLeft}");
      expect(disclosure.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(header);
    });
  });
});
