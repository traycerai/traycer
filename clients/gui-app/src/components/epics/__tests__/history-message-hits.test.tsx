import { postedJumpForChat } from "@/__tests__/posted-transcript-jump";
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
import { useChatSearchStore } from "@/stores/chat-search/chat-search-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-tab-transcript-jump-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";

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
  status: { kind: "absent" } as ChatSearchMessageHitsStatus,
  historyOverlayActive: false,
  // The row the stand-in expansion offers to open, when a case needs one.
  expandedHit: null as ChatSearchMessageHit | null,
  hitsArgs: [] as Array<{
    readonly hostId: string | null;
    readonly query: string;
    readonly scopeKind: string;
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
    return testState.hostEntry;
  },
}));
vi.mock("@/hooks/chats/use-chat-search-message-hits", () => ({
  useChatSearchMessageHits: (args: {
    readonly client: unknown;
    readonly hostId: string | null;
    readonly query: string;
    readonly scope: ChatSearchSurfaceScope | null;
  }): ChatSearchMessageHitsStatus => {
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
    readonly onOpenMessage: (hit: ChatSearchMessageHit) => void;
  }) => (
    <div data-testid={`expanded-${props.chatId}`}>
      {testState.expandedHit === null ? null : (
        <button
          type="button"
          onClick={() => {
            if (testState.expandedHit !== null) {
              props.onOpenMessage(testState.expandedHit);
            }
          }}
        >
          Open expanded hit
        </button>
      )}
    </div>
  ),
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
    tier: "user",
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

const EXPANSION_BASE: ChatSearchBaseRequest = {
  query: "browser",
  scope: { kind: "all-accessible-tasks" },
  tiers: ["user", "reply"],
  roleFilter: "person",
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
}): {
  readonly container: HTMLElement;
  readonly onRowKeyDown: () => void;
  /** Re-renders the same props, so a changed `testState` is picked up. */
  readonly rerender: () => void;
} {
  const onRowKeyDown = vi.fn<() => void>();
  // A FRESH element each time, not one held in a variable: React bails out of
  // a subtree whose element is reference-identical to the last render's, so
  // re-rendering the same object would do nothing at all and every assertion
  // after it would pass vacuously.
  const element = () => (
    <QueryClientProvider client={queryClient}>
      <HistoryMessageHits
        query={overrides.query ?? "browser"}
        filtersActive={overrides.filtersActive ?? false}
        taskListSettled={overrides.taskListSettled ?? true}
        onRowKeyDown={onRowKeyDown}
      />
    </QueryClientProvider>
  );
  const view = render(element());
  return {
    container: view.container,
    onRowKeyDown,
    rerender: () => {
      view.rerender(element());
    },
  };
}

beforeEach(() => {
  testState.hostPresent = true;
  testState.hostId = "host-test";
  testState.hostEntry = null;
  testState.status = { kind: "absent" };
  testState.historyOverlayActive = false;
  testState.expandedHit = null;
  testState.hitsArgs = [];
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

const TANVEER_NAME = "Messages on Tanveer's MacBook";
const THIS_MACHINE_NAME = "Messages on this computer";
const FILTERS_NOTE = "filters don't apply to messages";

describe("HistoryMessageHits: the header", () => {
  it("names the host in the heading, so the region's name carries it too", () => {
    testState.hostEntry = TANVEER_HOST;
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});

    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe(TANVEER_NAME);
    expect(screen.getByRole("region", { name: TANVEER_NAME })).toBeTruthy();
  });

  it("falls back to this machine when the directory has no label", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});

    expect(
      screen.getByRole("heading", { name: THIS_MACHINE_NAME }),
    ).toBeTruthy();
  });

  it("says filters don't apply to messages only while one is on", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({ filtersActive: false });
    expect(screen.getByRole("heading", { level: 2 }).textContent).not.toContain(
      FILTERS_NOTE,
    );
    cleanup();

    renderSection({ filtersActive: true });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      `${THIS_MACHINE_NAME} · ${FILTERS_NOTE}`,
    );
  });

  it("is not a row stop: only the hit controls carry the row-navigation hooks", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});

    const refine = screen.getByRole("button", {
      name: "Refine in messages search",
    });
    expect(refine.closest("[data-chat-search-nav]")).toBeNull();
    expect(refine.hasAttribute("data-history-row-target")).toBe(false);
    // The hit itself is the one control that does carry the hook.
    expect(
      screen
        .getByRole("button", { name: /Chat chat-1/ })
        .closest("[data-chat-search-nav]"),
    ).not.toBeNull();
  });
});

describe("HistoryMessageHits: the count line", () => {
  it("counts the agents found, with a plus while more pages remain", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);
    const { rerender } = renderSection({});
    expect(screen.getByRole("status").textContent).toBe("1 agent");

    testState.status = readyWithMore([
      messageMatch("chat-1", 1),
      messageMatch("chat-2", 1),
    ]);
    rerender();

    expect(screen.getByRole("status").textContent).toBe("2+ agents");
  });
});

describe("HistoryMessageHits: loading, unavailable, failure and no match", () => {
  it("withholds the section until the task list has settled", () => {
    testState.status = { kind: "loading", failing: false };
    expect(
      renderSection({ taskListSettled: false }).container.firstChild,
    ).toBeNull();
    cleanup();

    testState.status = { kind: "absent" };
    expect(
      renderSection({ taskListSettled: false }).container.firstChild,
    ).toBeNull();
  });

  it("shows the loading row once the task list has settled", () => {
    testState.status = { kind: "loading", failing: false };

    renderSection({});

    expect(
      screen.getByRole("heading", { name: THIS_MACHINE_NAME }),
    ).toBeTruthy();
    expect(screen.getByTestId("history-message-hits-loading")).toBeTruthy();
  });

  it("says search is unavailable, with nothing to refine", () => {
    testState.status = { kind: "absent" };

    renderSection({});

    expect(
      screen.getByText("Message search isn't available right now."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Refine in messages search" }),
    ).toBeNull();
  });

  it("states a failed search in place of the rows", () => {
    testState.status = { kind: "error", message: "The host went away." };

    renderSection({});

    expect(screen.getByRole("alert").textContent).toBe("The host went away.");
  });

  it("says which computer was searched when nothing was found", () => {
    testState.hostEntry = TANVEER_HOST;
    testState.status = readyStatus([]);

    renderSection({ filtersActive: true });

    expect(screen.getByTestId("history-message-hits-none").textContent).toBe(
      "No messages match on Tanveer's MacBook. Messages on other computers aren't searched.",
    );
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("does not say nothing was found while another page is on its way", () => {
    testState.status = { ...readyStatus([]), loadingMore: true };

    renderSection({});

    expect(screen.queryByTestId("history-message-hits-none")).toBeNull();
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
      ownerUserId: "user-1",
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
      screen.getByRole("button", { name: "Refine in messages search" }),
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
      messageMatchCount: 0,
    };
  }

  it("lists it under Agents, counts it, opens it at no message and offers more", () => {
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

    renderSection({});

    expect(screen.getByRole("heading", { name: "Agents" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("2+ agents");
    fireEvent.click(screen.getByRole("button", { name: /Chat titled/ }));
    expect(testState.openResult.mock.calls[0][1]).toEqual({
      hostId: "host-test",
      epicId: "epic-1",
      chatId: "titled",
      messageId: null,
      ownerUserId: "user-1",
    });
    fireEvent.click(screen.getByRole("button", { name: "Show more agents" }));
    expect(showMoreChats).toHaveBeenCalledWith("chats-2");
  });
});

describe("HistoryMessageHits: where an opened hit lands", () => {
  beforeEach(async () => {
    __resetTabNavigationControllerForTesting();
    __resetTabSyncCoordinatorForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    useEpicCanvasStore.setState({
      tabsById: {},
      canvasByTabId: {},
      openTabOrder: [],
    });
    useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
    const actual = await vi.importActual<
      typeof import("@/lib/chat-search/open-chat-search-result")
    >("@/lib/chat-search/open-chat-search-result");
    testState.openResult.mockImplementation(actual.openChatSearchResult);
  });

  const replyHit: ChatSearchMessageHit = {
    ...messageHit("record-1"),
    tier: "reply",
    snippet: {
      text: "…The release shipped today…",
      highlights: [{ start: 13, end: 20 }],
    },
  };
  const replyTarget = {
    kind: "person-reply",
    messageId: "record-1",
    snippet: "The release shipped today",
    at: 12,
  };

  function parkedTarget() {
    return postedJumpForChat("chat-1", "host-test")?.target;
  }

  it.each([
    { from: "the agent's header", name: /^Open agent Chat chat-1/ },
    { from: "the best snippet", name: /^From the bot/ },
  ])("lands a reply hit on its send, from $from", ({ name }) => {
    testState.status = readyStatus([
      { ...messageMatch("chat-1", 1), best: replyHit },
    ]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name }));

    expect(parkedTarget()).toEqual(replyTarget);
  });

  it("lands a reply hit on its send, from an expanded row", () => {
    testState.status = readyStatus([messageMatch("chat-1", 2)]);
    testState.expandedHit = replyHit;

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: "2 matches" }));
    fireEvent.click(screen.getByRole("button", { name: "Open expanded hit" }));

    expect(parkedTarget()).toEqual(replyTarget);
  });

  it("lands a hit with an unknown writer on its record", () => {
    testState.status = readyStatus([messageMatch("chat-1", 1)]);

    renderSection({});
    fireEvent.click(screen.getByRole("button", { name: /^Message,/ }));

    expect(parkedTarget()).toEqual({
      kind: "message",
      messageId: "chat-1-m1",
    });
  });
});
