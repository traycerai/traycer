/**
 * History's message-hit section, on its own: the gates that decide whether it
 * is there at all, the header's honesty about host and filters, and the two
 * ways out of it (opening a hit, handing the query to the dialog).
 *
 * Mounted directly rather than through `<EpicsListPanel>` - the panel's own
 * suite carries the mount, the selection gate and the arrow traversal, which
 * are the parts that need the real list around them.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type {
  ChatSearchChatMatch,
  ChatSearchMessageHit,
  ChatSearchMessageMatch,
} from "@traycer/protocol/host/chat-search/schemas";
import { HistoryMessageHits } from "@/components/epics/history-message-hits";
import { holdEpicBatchDelete } from "@/hooks/epic/__tests__/hold-epic-batch-delete";
import type {
  ChatSearchMessageHitsStatus,
  ChatSearchSurfaceScope,
} from "@/hooks/chats/use-chat-search-message-hits";
import type { ChatSearchBaseRequest } from "@/hooks/chats/use-chat-search-query";
import type { ChatSearchResultTarget } from "@/lib/chat-search/open-chat-search-result";
import type { NotificationNavigate } from "@/lib/notifications";
import { chatSearchDateRange } from "@/lib/chat-search/chat-search-results";
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";

// The section asks the mutation cache whether a hit's task is being deleted
// (`useEpicDeleteInFlightReader`), so it mounts inside a client like any other
// History surface.
const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

const testState = vi.hoisted(() => ({
  hostPresent: true,
  hostId: "host-test" as string | null,
  hostEntry: null as HostDirectoryEntry | null,
  directoryCalls: 0,
  status: { kind: "absent" } as ChatSearchMessageHitsStatus,
  historyOverlayActive: false,
  hitsArgs: [] as Array<{
    readonly hostId: string | null;
    readonly query: string;
    readonly scopeKind: string;
  }>,
  filterArgs: [] as Array<{
    readonly roleFilter: string;
    readonly from: number | null;
  }>,
  navigate: vi.fn(),
  close: vi.fn<() => void>(),
  openResult: vi.fn<
    (
      navigate: NotificationNavigate,
      target: ChatSearchResultTarget,
      context: {
        readonly effectiveHostId: string | null;
        readonly now: number;
      },
    ) => void
  >(),
}));

// The section's own gate: a host runtime above it, or nothing to ask. The
// client is opaque here - the search hook that would use it is mocked.
const stubHostClient = { getActiveHostId: () => "host-test" };
vi.mock("@/lib/host", () => ({
  useOptionalHostClient: () => (testState.hostPresent ? stubHostClient : null),
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => testState.hostId,
  useDerivedEffectiveHostId: () => testState.hostId,
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => {
    testState.directoryCalls += 1;
    return testState.hostEntry;
  },
}));
vi.mock("@/hooks/chats/use-chat-search-message-hits", () => ({
  useChatSearchMessageHits: (args: {
    readonly client: unknown;
    readonly hostId: string | null;
    readonly query: string;
    readonly scope: ChatSearchSurfaceScope | null;
    readonly roleFilter: string;
    readonly dateRange: { readonly from: number | null } | null;
  }): ChatSearchMessageHitsStatus => {
    testState.filterArgs.push({
      roleFilter: args.roleFilter,
      from: args.dateRange?.from ?? null,
    });
    testState.hitsArgs.push({
      hostId: args.hostId,
      query: args.query,
      scopeKind: args.scope === null ? "none" : args.scope.kind,
    });
    return testState.status;
  },
}));
vi.mock("@/hooks/chats/use-chat-search-tasks", () => ({
  useChatSearchTasks: () =>
    new Map([
      ["epic-1", { title: "Listed task", kind: null, appearance: null }],
    ]),
}));
// Expanding a group renders this, and the real one issues a chat-scoped query
// that needs a QueryClient and a live host. The section's contract with it is
// which chat it is handed, so that is what the stand-in reports.
vi.mock("@/components/chat-search/chat-search-expanded-rows", () => ({
  ChatSearchExpandedRows: (props: {
    readonly client: unknown;
    readonly base: ChatSearchBaseRequest;
    readonly epicId: string;
    readonly chatId: string;
    readonly onOpenMessage: (messageId: string) => void;
  }) => <div data-testid={`expanded-${props.chatId}`} />,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicTitle: () => null,
}));
vi.mock("@/lib/chat-search/open-chat-search-result", () => ({
  openChatSearchResult: (
    navigate: NotificationNavigate,
    target: ChatSearchResultTarget,
    context: {
      readonly effectiveHostId: string | null;
      readonly now: number;
    },
  ): void => {
    testState.openResult(navigate, target, context);
  },
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => testState.navigate,
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemOverlayActive: () => testState.historyOverlayActive,
  useSystemTabModalActions: () => ({
    openSettings: () => {},
    openHistory: () => {},
    close: testState.close,
    setSection: () => {},
  }),
}));

function messageHit(messageId: string): ChatSearchMessageHit {
  return {
    messageId,
    tier: "assistant",
    createdAt: 1_700_000_000_000,
    interAgent: false,
    truncated: false,
    snippet: {
      text: "the browser guest keeps a destroyed entry",
      highlights: [],
    },
  };
}

function messageMatch(
  chatId: string,
  // More than one match is what earns the row its expand toggle, which is the
  // only place this list keeps state a stale key could carry over.
  matchCount: number,
): ChatSearchMessageMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId,
    title: `Chat ${chatId}`,
    lifecycleState: "active",
    updatedAt: 1_700_000_000_000,
    mark: null,
    matchCount,
    best: messageHit(`${chatId}-m1`),
    messages: [],
  };
}

function titleMatch(chatId: string): ChatSearchChatMatch {
  return {
    epicId: "epic-1",
    ownerUserId: "user-1",
    chatId,
    title: `Chat ${chatId}`,
    lifecycleState: "active",
    updatedAt: 1_700_000_000_000,
    mark: null,
    titleHighlights: [],
    messageMatchCount: 3,
  };
}

const EXPANSION_BASE: ChatSearchBaseRequest = {
  query: "browser",
  scope: { kind: "all-accessible-tasks" },
  tiers: null,
  roleFilter: "any",
  dateRange: null,
  harness: null,
  mode: "ranked",
};

function readyStatus(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): Extract<ChatSearchMessageHitsStatus, { readonly kind: "ready" }> {
  return {
    kind: "ready",
    results: {
      chatMatches: [],
      messageMatches: messages,
      chatNextCursor: null,
      messageNextCursor: null,
    },
    expansionBase: EXPANSION_BASE,
    requestKey: "request-1",
    showMoreChats: () => {},
    showMoreMessages: () => {},
    loadingMore: false,
    loadMoreError: null,
    recheck: null,
  };
}

/** A ready answer whose message section has another page. */
function readyWithMore(
  messages: ReadonlyArray<ChatSearchMessageMatch>,
): Extract<ChatSearchMessageHitsStatus, { readonly kind: "ready" }> {
  const ready = readyStatus(messages);
  return {
    ...ready,
    results: { ...ready.results, messageNextCursor: "more" },
  };
}

function renderSection(overrides: {
  readonly query?: string;
  readonly filtersActive?: boolean;
  readonly taskListSettled?: boolean;
  readonly display?: "list" | "count-only";
  readonly standalone?: boolean;
}): {
  readonly container: HTMLElement;
  readonly onRowKeyDown: () => void;
  readonly onCountChange: (count: string | null) => void;
  readonly onShowTasks: () => void;
  /** Re-renders the same props, so a changed `testState` is picked up. */
  readonly rerender: () => void;
  /** Goes to another scope of History, the section staying mounted. */
  readonly goTo: (scope: {
    readonly display: "list" | "count-only";
    readonly standalone: boolean;
  }) => void;
} {
  const onRowKeyDown = vi.fn<() => void>();
  const onCountChange = vi.fn<(count: string | null) => void>();
  const onShowTasks = vi.fn<() => void>();
  // A FRESH element each time, not one held in a variable: React bails out of
  // a subtree whose element is reference-identical to the last render's, so
  // re-rendering the same object would do nothing at all and every assertion
  // after it would pass vacuously.
  let scope = {
    display: overrides.display ?? "list",
    standalone: overrides.standalone ?? false,
  };
  const element = () => (
    <QueryClientProvider client={queryClient}>
      <HistoryMessageHits
        query={overrides.query ?? "browser"}
        filtersActive={overrides.filtersActive ?? false}
        taskListSettled={overrides.taskListSettled ?? true}
        onRowKeyDown={onRowKeyDown}
        display={scope.display}
        standalone={scope.standalone}
        onCountChange={onCountChange}
        onShowTasks={onShowTasks}
      />
    </QueryClientProvider>
  );
  const view = render(element());
  return {
    container: view.container,
    onRowKeyDown,
    onCountChange,
    onShowTasks,
    rerender: () => {
      view.rerender(element());
    },
    goTo: (next) => {
      scope = next;
      view.rerender(element());
    },
  };
}

beforeEach(() => {
  testState.hostPresent = true;
  testState.hostId = "host-test";
  testState.hostEntry = null;
  testState.directoryCalls = 0;
  testState.status = { kind: "absent" };
  testState.historyOverlayActive = false;
  testState.hitsArgs = [];
  testState.filterArgs = [];
  testState.navigate.mockReset();
  testState.close.mockReset();
  testState.openResult.mockReset();
  useChatSearchStore.getState().resetForTests();
  queryClient.clear();
});

afterEach(() => {
  cleanup();
});

describe("HistoryMessageHits: when the question cannot be asked", () => {
  it("renders nothing, and asks nothing, below the body-search minimum", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { container } = renderSection({ query: " b " });

    expect(container.firstChild).toBeNull();
    // Not merely hidden: the search hook is never mounted, so no request is
    // built for a query the host would refuse anyway.
    expect(testState.hitsArgs).toEqual([]);
  });

  it("renders nothing with no host runtime above it", () => {
    testState.hostPresent = false;
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { container } = renderSection({});

    expect(container.firstChild).toBeNull();
    expect(testState.hitsArgs).toEqual([]);
  });

  it("renders nothing for an absent status", () => {
    const { container } = renderSection({});

    expect(container.firstChild).toBeNull();
  });

  it("searches every accessible task on the effective host", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({ query: "browser" });

    expect(testState.hitsArgs[0]).toEqual({
      hostId: "host-test",
      query: "browser",
      scopeKind: "all-accessible-tasks",
    });
  });
});

const TANVEER_HOST: HostDirectoryEntry = {
  hostId: "host-test",
  label: "Tanveer's MacBook",
  kind: "local",
  websocketUrl: null,
  version: null,
  transportDialability: "dialable",
};

const TANVEER_NAME = "Agent matches Tanveer's MacBook";
const THIS_MACHINE_NAME = "Agent matches this computer";

/** The header band: the heading's parent, a direct sibling of its region. */
function headerBand(): HTMLElement {
  const band = screen.getByRole("heading").parentElement;
  if (band === null) throw new Error("the heading has no header band");
  return band;
}

describe("HistoryMessageHits: the header", () => {
  it("names the host in the heading, so the region's name carries it too", () => {
    testState.hostEntry = TANVEER_HOST;
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});

    const heading = screen.getByRole("heading", {
      name: TANVEER_NAME,
    });
    expect(heading.tagName).toBe("H3");
    const region = screen.getByRole("region", { name: TANVEER_NAME });
    expect(region.getAttribute("aria-labelledby")).toBe(heading.id);
  });

  it("falls back to this machine when the directory has no label", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});

    expect(
      screen.getByRole("heading", { name: THIS_MACHINE_NAME }),
    ).toBeTruthy();
  });

  it("is a direct sibling of its region, in the same scrolling flow", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { container } = renderSection({});

    const band = headerBand();
    const region = screen.getByRole("region");
    expect(band.parentElement).toBe(container);
    expect(region.parentElement).toBe(container);
    expect(band.nextElementSibling).toBe(region);
    // The region is its own stacking context, so row content stays under
    // the sticky header; the header itself carries no margin or focus escape.
    expect(region.classList.contains("isolate")).toBe(true);
    expect(band.className).not.toMatch(/(^|\s)-?m[trblxys]?-/);
    expect(band.className).not.toContain("z-30");
    expect(band.className).not.toContain("focus-visible:z");
  });

  it("owns the one top border, and no margin, in both placements", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    for (const standalone of [false, true]) {
      renderSection({ standalone });
      expect(headerBand().className).toContain("border-t");
      expect(headerBand().className).not.toMatch(/(^|\s)-?m[trblxys]?-/);
      cleanup();
    }
  });

  it("draws no visible count line and no Tasks-style badge", () => {
    testState.status = readyStatus([
      messageMatch("chat-1", 1),
      messageMatch("chat-2", 1),
    ]);

    renderSection({});

    // Only the polite status carries the number, and it is sr-only.
    const status = screen.getByRole("status");
    expect(status.className).toContain("sr-only");
    expect(status.textContent).toBe("2 agents");
    expect(headerBand().textContent).not.toMatch(/\d/);
  });

  it("pins to the top and the bottom under All, to the top only standalone", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({ standalone: false });
    expect(headerBand().className).toContain("top-0");
    expect(headerBand().className).toContain("bottom-0");
    cleanup();

    renderSection({ standalone: true });
    expect(headerBand().className).toContain("top-0");
    expect(headerBand().className).not.toContain("bottom-0");
  });

  it("hands off to chat search with the plain 'Refine in messages search' label", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});

    expect(
      screen.getByRole("button", { name: "Open in message search" }),
    ).toBeTruthy();
  });

  it("is not a row stop: only the hit controls carry the row-navigation hooks", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { onRowKeyDown } = renderSection({});
    const label = screen.getByRole("button", {
      name: /^Agent matches/,
    });
    fireEvent.keyDown(label, { key: "ArrowDown" });

    expect(onRowKeyDown).not.toHaveBeenCalled();
    expect(label.closest("[data-chat-search-nav]")).toBeNull();
    expect(label.hasAttribute("data-history-row-target")).toBe(false);
    // The hit itself is the one control that does carry the hook.
    expect(
      screen
        .getByRole("button", { name: /Chat chat-1/ })
        .closest("[data-chat-search-nav]"),
    ).not.toBeNull();
  });
});

describe("HistoryMessageHits: the header label scrolls its region", () => {
  const scrollIntoView = vi.fn<(options: ScrollIntoViewOptions) => void>();
  const nativeScrollIntoView = Reflect.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollIntoView",
  );
  let reducedMotion = false;

  beforeEach(() => {
    scrollIntoView.mockReset();
    reducedMotion = false;
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoView,
    });
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches:
        query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (nativeScrollIntoView === undefined) {
      Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    } else {
      Object.defineProperty(
        Element.prototype,
        "scrollIntoView",
        nativeScrollIntoView,
      );
    }
  });

  it("scrolls the region to its start, smoothly by default", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: /^Agent matches/ }));

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "smooth",
    });
    expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByRole("region"));
  });

  it("jumps instantly under reduced motion", () => {
    reducedMotion = true;
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: /^Agent matches/ }));

    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "instant",
    });
  });
});

describe("HistoryMessageHits: when it draws no header", () => {
  it("draws none below the minimum, with no runtime, or for an absent source", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);
    const short = renderSection({ query: "b", standalone: false });
    expect(short.container.querySelector("h3")).toBeNull();
    cleanup();

    testState.hostPresent = false;
    const bare = renderSection({ standalone: false });
    expect(bare.container.querySelector("h3")).toBeNull();
    cleanup();

    testState.hostPresent = true;
    testState.status = { kind: "absent" };
    const absent = renderSection({ standalone: false });
    expect(absent.container.querySelector("h3")).toBeNull();
  });

  it("draws none in count-only, however ready the answer", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { container } = renderSection({ display: "count-only" });

    expect(container.querySelector("h3")).toBeNull();
  });

  it("draws none under All while the task list is unsettled and messages load", () => {
    testState.status = { kind: "loading", failing: false };

    const { container } = renderSection({ taskListSettled: false });

    expect(container.querySelector("h3")).toBeNull();
  });

  it("does draw it standalone while loading, settled tasks or not", () => {
    testState.status = { kind: "loading", failing: false };

    renderSection({ standalone: true, taskListSettled: false });

    expect(screen.getByRole("heading", { level: 3 })).toBeTruthy();
  });
});

describe("HistoryMessageHits: the filters line", () => {
  const LINE = "Filters apply to tasks only.";

  it("is one muted line, only while a task filter is active", () => {
    testState.status = readyStatus([
      messageMatch("chat-1", 1),
      messageMatch("chat-2", 1),
    ]);

    renderSection({ filtersActive: false });
    expect(screen.queryByText(LINE)).toBeNull();
    cleanup();

    renderSection({ filtersActive: true });
    const line = screen.getByText(LINE);
    expect(line.tagName).toBe("P");
    expect(line.className).toContain("text-muted-foreground");
    // No icon, no callout box, and none of the old sentences.
    expect(line.querySelector("svg")).toBeNull();
    expect(line.parentElement?.getAttribute("role")).not.toBe("note");
    expect(document.body.textContent).not.toContain("whole chat index");
    expect(document.body.textContent).not.toContain("not filtered");
  });

  it("shows under standalone Messages too", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({ filtersActive: true, standalone: true });

    expect(screen.getAllByText(LINE)).toHaveLength(1);
  });

  it("is absent when the message group itself is not drawn", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({ filtersActive: true, display: "count-only" });

    expect(screen.queryByText(LINE)).toBeNull();
  });
});

describe("HistoryMessageHits: the count line", () => {
  it("is an always-mounted, sr-only status that says the search is running while it loads", () => {
    testState.status = { kind: "loading", failing: false };

    renderSection({});

    const status = screen.getByRole("status");
    expect(status.className).toContain("sr-only");
    expect(status.textContent).toBe("Searching messages…");
  });

  it("keeps the same status node as the count arrives", () => {
    testState.status = { kind: "loading", failing: false };
    const { rerender } = renderSection({});
    const before = screen.getByRole("status");

    testState.status = readyStatus([messageMatch("chat-1", 1)]);
    rerender();

    expect(screen.getByRole("status")).toBe(before);
    expect(before.textContent).toBe("1 agent");
  });

  it("adds a plus when more pages of chats remain", () => {
    testState.status = readyWithMore([
      messageMatch("chat-1", 1),
      messageMatch("chat-2", 1),
    ]);

    renderSection({});

    expect(screen.getByRole("status").textContent).toBe("2+ agents");
  });
});

describe("HistoryMessageHits: the count it reports upward", () => {
  it("reports a primitive N once ready", () => {
    testState.status = readyStatus([
      messageMatch("chat-1", 1),
      messageMatch("chat-2", 1),
    ]);

    const { onCountChange } = renderSection({});

    expect(onCountChange).toHaveBeenLastCalledWith("2");
  });

  it("reports N+ while a next cursor exists", () => {
    testState.status = readyWithMore([messageMatch("chat-1", 1)]);

    const { onCountChange } = renderSection({});

    expect(onCountChange).toHaveBeenLastCalledWith("1+");
  });

  it("reports 'pending' while the search is in flight", () => {
    testState.status = { kind: "loading", failing: false };

    const { onCountChange } = renderSection({});

    expect(onCountChange).toHaveBeenLastCalledWith("pending");
  });

  it("reports nothing for a failed search, never a false zero", () => {
    testState.status = { kind: "error", message: "The host went away." };

    const { onCountChange } = renderSection({});

    expect(onCountChange).toHaveBeenLastCalledWith(null);
    expect(onCountChange).not.toHaveBeenCalledWith("0");
  });

  it("reports nothing for an absent status", () => {
    const { onCountChange } = renderSection({});

    expect(onCountChange).toHaveBeenLastCalledWith(null);
  });

  it("reports nothing below the body-search minimum", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { onCountChange } = renderSection({ query: "b" });

    expect(onCountChange).toHaveBeenLastCalledWith(null);
    expect(testState.hitsArgs).toEqual([]);
  });

  it("reports nothing with no host client to ask", () => {
    testState.hostPresent = false;
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { onCountChange } = renderSection({});

    expect(onCountChange).toHaveBeenLastCalledWith(null);
  });

  it("counts its rows, an agent found by name alone with them", () => {
    const ready = readyStatus([]);
    testState.status = {
      ...ready,
      results: {
        ...ready.results,
        chatMatches: [{ ...titleMatch("titled"), messageMatchCount: 0 }],
      },
    };

    const { onCountChange } = renderSection({ standalone: true });

    expect(onCountChange).toHaveBeenLastCalledWith("1");
    expect(screen.getByRole("button", { name: /Chat titled/ })).toBeTruthy();
  });

  it("reports a real zero when a ready search found nothing", () => {
    testState.status = readyStatus([]);

    const { onCountChange } = renderSection({});

    expect(onCountChange).toHaveBeenLastCalledWith("0");
  });

  it("does not report again when a re-render leaves the projection unchanged", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { onCountChange, rerender } = renderSection({});
    rerender();
    rerender();

    expect(onCountChange).toHaveBeenCalledTimes(1);
  });
});

describe("HistoryMessageHits: its own filters", () => {
  const choose = async (menu: string, option: string): Promise<void> => {
    fireEvent.keyDown(screen.getByRole("combobox", { name: menu }), {
      key: "Enter",
    });
    fireEvent.keyDown(await screen.findByRole("option", { name: option }), {
      key: "Enter",
    });
  };

  it("offers only what a search can keep to: everything, or the person's own words", async () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);
    renderSection({ standalone: true });

    fireEvent.keyDown(
      screen.getByRole("combobox", { name: "Message filter" }),
      {
        key: "Enter",
      },
    );

    expect(
      (await screen.findAllByRole("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["All messages", "Your messages"]);
  });

  it("hands the message search the window it was searching, not a later one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const chosenAt = 1_766_500_000_000;
      const day = 24 * 60 * 60 * 1000;
      vi.setSystemTime(chosenAt);
      testState.status = readyStatus([messageMatch("chat-1", 1)]);
      renderSection({ standalone: true });
      await choose("Message filter", "Your messages");
      await choose("Date", "Past day");
      expect(testState.filterArgs.at(-1)).toEqual({
        roleFilter: "human",
        from: chosenAt - day,
      });

      vi.setSystemTime(chosenAt + day / 2);
      fireEvent.click(
        screen.getByRole("button", { name: "Open in message search" }),
      );

      const dialog = useChatSearchStore.getState();
      expect(dialog).toMatchObject({
        open: true,
        initialQuery: "browser",
        roleFilter: "human",
        datePreset: "day",
      });
      expect(
        chatSearchDateRange(dialog.datePreset, dialog.dateAnchorMs)?.from,
      ).toBe(chosenAt - day);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks the same in every scope, and shows a filter that is on in each that lists hits", async () => {
    testState.status = readyStatus([]);
    const { container, goTo } = renderSection({ standalone: true });
    await choose("Message filter", "Your messages");

    goTo({ display: "count-only", standalone: false });
    expect(testState.filterArgs.at(-1)?.roleFilter).toBe("human");
    expect(container.textContent).toBe("");

    goTo({ display: "list", standalone: false });
    expect(testState.filterArgs.at(-1)?.roleFilter).toBe("human");
    await choose("Message filter", "All messages");

    // With none on there is nothing to show, and nothing was found.
    expect(testState.filterArgs.at(-1)?.roleFilter).toBe("any");
    expect(container.textContent).toBe("");
  });
});

describe("HistoryMessageHits: count-only display", () => {
  it("draws nothing but still asks, so the Tasks badge stays live", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { container, onCountChange } = renderSection({
      display: "count-only",
    });

    expect(container.firstChild).toBeNull();
    expect(testState.hitsArgs[0]?.scopeKind).toBe("all-accessible-tasks");
    expect(onCountChange).toHaveBeenLastCalledWith("1");
  });

  it("draws nothing even in standalone form", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    const { container } = renderSection({
      display: "count-only",
      standalone: true,
    });

    expect(container.firstChild).toBeNull();
  });
});

describe("HistoryMessageHits: the standalone Messages pane", () => {
  it("explains the two-character minimum and offers the way back to Tasks", () => {
    const { onShowTasks } = renderSection({ query: "b", standalone: true });

    expect(
      screen.getByText("Type at least 2 characters to search messages"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show tasks" }));
    expect(onShowTasks).toHaveBeenCalledTimes(1);
    expect(testState.hitsArgs).toEqual([]);
  });

  it("gives an empty query the same explanation", () => {
    renderSection({ query: "", standalone: true });

    expect(
      screen.getByText("Type at least 2 characters to search messages"),
    ).toBeTruthy();
  });

  it("says search is unavailable, and never reads the host directory, with no host runtime", () => {
    testState.hostPresent = false;
    testState.hostEntry = TANVEER_HOST;

    renderSection({ standalone: true });

    expect(
      screen.getByText("Message search isn't available right now."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show tasks" })).toBeTruthy();
    // Outside a runtime provider the directory hook throws, so the cheap gate
    // must not reach for it at all.
    expect(testState.directoryCalls).toBe(0);
  });

  it("gives the same bare line, with no host, when a runtime is present but the source is absent", () => {
    testState.hostEntry = TANVEER_HOST;

    const { container, onShowTasks } = renderSection({ standalone: true });

    expect(container.textContent).toBe(
      "Message search isn't available right now.Show tasks",
    );
    expect(container.querySelector("h3")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show tasks" }));
    expect(onShowTasks).toHaveBeenCalledTimes(1);
  });

  it("says search is unavailable for an absent status", () => {
    renderSection({ standalone: true });

    expect(
      screen.getByText("Message search isn't available right now."),
    ).toBeTruthy();
  });

  it("shows the loading section even before the task list has settled", () => {
    testState.status = { kind: "loading", failing: false };

    renderSection({ standalone: true, taskListSettled: false });

    expect(screen.getByTestId("history-message-hits-loading")).toBeTruthy();
  });

  it("renders the hits themselves", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({ standalone: true });

    expect(screen.getByRole("button", { name: /Chat chat-1/ })).toBeTruthy();
  });

  it("stays silent, not explanatory, when it is only the group under All", () => {
    const { container } = renderSection({ query: "b", standalone: false });

    expect(container.firstChild).toBeNull();
  });
});

describe("HistoryMessageHits: loading and failure", () => {
  it("withholds the loading row until the task list has settled", () => {
    testState.status = { kind: "loading", failing: false };

    const { container } = renderSection({ taskListSettled: false });

    expect(container.firstChild).toBeNull();
  });

  it("shows the loading row once the task list has settled", () => {
    testState.status = { kind: "loading", failing: false };

    renderSection({ taskListSettled: true });

    expect(
      screen.getByRole("heading", { name: THIS_MACHINE_NAME }),
    ).toBeTruthy();
    expect(screen.getByTestId("history-message-hits-loading")).toBeTruthy();
  });

  it("states a failed search in place of the rows", () => {
    testState.status = { kind: "error", message: "The host went away." };

    renderSection({});

    expect(screen.getByRole("alert").textContent).toBe("The host went away.");
  });

  it("says so in its own scope when the search found nothing, and draws nothing under the tasks", () => {
    testState.status = readyStatus([]);

    renderSection({ standalone: true });
    expect(screen.getByText("No agents or messages match")).toBeTruthy();
    cleanup();

    const { container, onCountChange } = renderSection({ standalone: false });
    expect(container.textContent).toBe("");
    expect(onCountChange).toHaveBeenLastCalledWith("0");
  });
});

describe("HistoryMessageHits: the two ways out", () => {
  it("opens a hit on the host that answered the search", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: /Chat chat-1/ }));

    expect(testState.openResult).toHaveBeenCalledTimes(1);
    const [, target, context] = testState.openResult.mock.calls[0];
    expect(target).toEqual({
      hostId: "host-test",
      epicId: "epic-1",
      chatId: "chat-1",
      messageId: "chat-1-m1",
    });
    expect(context.effectiveHostId).toBe("host-test");
  });

  it("dismisses the History overlay when a hit opens from the modal form", () => {
    testState.historyOverlayActive = true;
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: /Chat chat-1/ }));

    expect(testState.close).toHaveBeenCalledTimes(1);
  });

  it("leaves the overlay alone when History is a tab", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: /Chat chat-1/ }));

    expect(testState.close).not.toHaveBeenCalled();
  });

  // A hit in a task being deleted from History opens that task's chat, which
  // opens the task - and every History row refuses a task whose delete is in
  // flight. The refusal is asked when the hit is CLICKED, not when it rendered.
  it("refuses to open a hit in a task whose deletion is in flight, and opens it again once that settles", async () => {
    testState.historyOverlayActive = true;
    testState.status = readyStatus([messageMatch("chat-1", 1)]);
    const held = holdEpicBatchDelete(queryClient, ["epic-1"]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: /Chat chat-1/ }));

    expect(testState.openResult).not.toHaveBeenCalled();
    // Nothing opened, so the overlay a successful open would dismiss stays.
    expect(testState.close).not.toHaveBeenCalled();

    await act(async () => {
      await held.settle();
    });
    fireEvent.click(screen.getByRole("button", { name: /Chat chat-1/ }));

    expect(testState.openResult).toHaveBeenCalledTimes(1);
    expect(testState.close).toHaveBeenCalledTimes(1);
  });

  it("opens a hit whose task is not the one being deleted", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);
    void holdEpicBatchDelete(queryClient, ["epic-other"]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: /Chat chat-1/ }));

    expect(testState.openResult).toHaveBeenCalledTimes(1);
  });

  it("hands the trimmed query to the dialog, scoped to every task", () => {
    testState.historyOverlayActive = true;
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({ query: "  browser  " });
    fireEvent.click(
      screen.getByRole("button", { name: "Open in message search" }),
    );

    const state = useChatSearchStore.getState();
    expect(state.open).toBe(true);
    expect(state.initialQuery).toBe("browser");
    expect(state.scope).toBe("all-accessible-tasks");
    expect(testState.close).toHaveBeenCalledTimes(1);
  });
});

describe("HistoryMessageHits: keyboard", () => {
  it("binds History's traversal to every hit control", () => {
    // Header, "N matches" disclosure and the best-hit child: three stops.
    testState.status = readyStatus([messageMatch("chat-1", 3)]);

    const { container, onRowKeyDown } = renderSection({});
    const stops = container.querySelectorAll("[data-chat-search-nav]");
    // The marker the traversal reads is the chat-search one, placed by the
    // shared row - History's hook matches both. See
    // `use-history-list-keyboard-nav.ts`.
    expect(stops.length).toBe(3);
    for (const stop of stops) fireEvent.keyDown(stop, { key: "ArrowDown" });

    expect(onRowKeyDown).toHaveBeenCalledTimes(3);
  });

  it("lets Left and Right on a header expand and collapse instead of reaching History's traversal", () => {
    testState.status = readyStatus([messageMatch("chat-1", 3)]);

    const { onRowKeyDown } = renderSection({});
    const header = screen.getByRole("button", {
      name: "Open agent Chat chat-1 at its best match",
    });
    fireEvent.keyDown(header, { key: "ArrowRight" });

    expect(
      screen
        .getByRole("button", { name: "3 matches" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(onRowKeyDown).not.toHaveBeenCalled();
  });
});

describe("HistoryMessageHits: a new request", () => {
  it("drops the expansion when the rows answer another request", () => {
    // The same agent still matches, so its row would survive reconciliation
    // with the expansion, and the pages collected under it, still open.
    testState.status = readyStatus([messageMatch("chat-1", 2)]);

    const { rerender } = renderSection({});
    fireEvent.click(screen.getByRole("button", { name: "2 matches" }));
    expect(
      screen
        .getByRole("button", { name: "2 matches" })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    testState.status = {
      ...readyStatus([messageMatch("chat-1", 2)]),
      requestKey: "request-2",
    };
    rerender();

    expect(
      screen
        .getByRole("button", { name: "2 matches" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("keeps the expansion while a later page of the same request arrives", () => {
    testState.status = readyStatus([messageMatch("chat-1", 2)]);

    const { rerender } = renderSection({});
    fireEvent.click(screen.getByRole("button", { name: "2 matches" }));
    testState.status = readyStatus([
      messageMatch("chat-1", 2),
      messageMatch("chat-2", 1),
    ]);
    rerender();

    expect(
      screen
        .getByRole("button", { name: "2 matches" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

describe("HistoryMessageHits: an agent matched by its title", () => {
  it("lists it under Agents, counts its row, opens it at no message and offers more", () => {
    const showMoreChats = vi.fn<(cursor: string) => void>();
    const ready = readyStatus([messageMatch("chat-2", 1)]);
    testState.status = {
      ...ready,
      results: {
        ...ready.results,
        chatMatches: [titleMatch("titled")],
        chatNextCursor: "chats-2",
      },
      showMoreChats,
    };

    const { onCountChange } = renderSection({});

    expect(screen.getByRole("heading", { name: "Agents" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("2+ agents");
    expect(onCountChange).toHaveBeenLastCalledWith("2+");
    fireEvent.click(screen.getByRole("button", { name: /Chat titled/ }));
    expect(testState.openResult.mock.calls[0][1]).toEqual({
      hostId: "host-test",
      epicId: "epic-1",
      chatId: "titled",
      messageId: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Show more agents" }));
    expect(showMoreChats).toHaveBeenCalledWith("chats-2");
  });
});
