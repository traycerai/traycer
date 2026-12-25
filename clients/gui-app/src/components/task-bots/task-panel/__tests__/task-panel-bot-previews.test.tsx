/**
 * The Bots panel's archived bot roots, drawn through the real panel, its real
 * virtualized list and a real session host client that answers
 * `epic.previewArchivedBots` and `epic.previewArchivedThreads` with the
 * protocol's own wire replies and distinct view tokens: when roots are read,
 * how they page, how a root's threads are read, and what the rows offer.
 */
import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  archived,
  bot,
  botRowIds,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  OWNER,
  resetBotsListBeforeEach,
  setShowArchived,
  thread,
} from "./task-panel-bots-list-test-fixture";
import {
  overflowFirstPage,
  scrollPanelToBottom,
} from "./task-panel-archive-paging";
import { taskPanelLayout } from "./task-panel-virtual-layout";
import {
  archivedRoot,
  mountRootsPanel,
  parentOf,
  PREVIEW_VIEW,
  previewThreads,
  resetPreviewHost,
  ROOT_VIEW,
  type PreviewHost,
} from "./task-panel-thread-previews-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostQueryKeys } from "@/lib/query-keys";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { LoadedSpriteSheet } from "@/components/task-bots/use-task-sprite-sheet-source";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostClientForHostIdMock(importOriginal),
);
vi.mock(
  "@/hooks/epic/use-task-hosts-view",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).taskHostsViewMock,
);
vi.mock(
  "@/hooks/pr/use-owner-pr-references",
  async () =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).ownerPrReferencesMock,
);
vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (
      await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
    ).notificationIndicatorsMock(importOriginal),
);
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).hostReachabilityMock(importOriginal),
);
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) =>
  (
    await import("@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks")
  ).cloudChatQueriesMock(importOriginal),
);
const SPRITE_SHEET = "robots.avatars-4x2.png";

// The task holds one sheet: a look that names it draws from it.
vi.mock(
  "@/components/task-bots/use-task-sprite-sheet-source",
  async (importOriginal) => {
    const sheet: LoadedSpriteSheet = {
      columns: 4,
      rows: 2,
      url: "blob:robots",
    };
    return {
      ...(await importOriginal<
        typeof import("@/components/task-bots/use-task-sprite-sheet-source")
      >()),
      useTaskSpriteSheet: (_taskId: string | null, fileName: string) =>
        fileName === SPRITE_SHEET ? sheet : null,
    };
  },
);
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: vi.fn<(intent: unknown) => void>(),
  }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

const SHOWN = {
  supported: true,
  coverage: "unarchived",
  showArchived: true,
  failing: [],
  viewerUserId: OWNER,
} as const;
const BOTH = { rootsSupported: true } as const;

const ids = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `ab${String(index).padStart(2, "0")}`,
  );

/** `count` archived roots, newest first, each advertising `threads` archived threads. */
function roots(count: number, threads: number) {
  return ids(count).map((id, index) =>
    archivedRoot(id, 5_000 - index, `Archived ${id}`, threads),
  );
}

function active() {
  return [bot("b00", 1_000), bot("b01", 900)];
}

function archivedIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-archived-bot-row")
    .map((row) => row.getAttribute("data-chat-id") ?? "");
}

function previewIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-archive-preview-thread")
    .map((row) => row.getAttribute("data-chat-id") ?? "");
}

/** The thread reads that name archived roots, not the active bots. */
function rootThreadReads(host: PreviewHost): string[] {
  return host.requests
    .flatMap((request) =>
      request.kind === "first"
        ? request.parents.map((parent) => parent.chatId)
        : [request.parent.chatId],
    )
    .filter((id) => id.startsWith("ab"));
}

const rootQuery = {
  queryKey: hostQueryKeys.methodScope(HOST, "epic.previewArchivedBots"),
};

async function queryIdle(host: PreviewHost): Promise<void> {
  await waitFor(() => {
    expect(host.queryClient.isFetching(rootQuery)).toBe(0);
  });
}

async function idle(host: PreviewHost): Promise<void> {
  await waitFor(() => {
    expect(botRowIds()).not.toEqual([]);
  });
  await queryIdle(host);
}

beforeEach(() => {
  resetBotsListBeforeEach();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER, username: OWNER },
  });
  overflowFirstPage();
});

afterEach(() => {
  cleanupBotsListAfterEach();
  resetPreviewHost();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("when archived bot roots are read", () => {
  it.each([
    ["a whole task", { ...SHOWN, coverage: "whole" }, BOTH],
    ["archives that are hidden", { ...SHOWN, showArchived: false }, BOTH],
    ["a host without the roots method", SHOWN, { rootsSupported: false }],
    ["a host without the thread method", { ...SHOWN, supported: false }, BOTH],
  ] as const)("reads no roots for %s", async (_name, options, wiring) => {
    const host = mountRootsPanel(active(), {}, options, {
      ...wiring,
      rows: roots(4, 2),
    });
    await idle(host);
    expect(host.roots.requests).toHaveLength(0);
    expect(archivedIds()).toEqual([]);
  });

  it("reads no further roots while a search is typed", async () => {
    const user = userEvent.setup();
    const host = mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: roots(4, 2),
    });
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(3));
    });
    const asked = host.roots.requests.length;
    const input = screen.getByTestId<HTMLInputElement>(
      "task-panel-bots-search-input",
    );
    await user.click(input);
    await user.paste("ab");
    expect(input.value).toBe("ab");
    expect(screen.queryByTestId("task-panel-bots")).toBeNull();
    await queryIdle(host);
    expect(host.roots.requests).toHaveLength(asked);
  });

  it("starts with the first 3 archived bots after the active ones", async () => {
    const host = mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: roots(7, 2),
    });
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(3));
    });
    expect(host.roots.requests).toHaveLength(1);
    expect(host.roots.requests[0]).toMatchObject({ kind: "first", view: null });
    const rows = screen
      .getAllByTestId(/^task-panel-(bot|archived-bot)-row$/)
      .map((row) => row.getAttribute("data-chat-id"));
    expect(rows).toEqual(["b00", "b01", ...ids(3)]);
  });

  it("fills a list too short to scroll, one page at a time, and stops at the end", async () => {
    taskPanelLayout.setViewport(10_000);
    const host = mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: roots(7, 2),
    });
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(7));
    });
    await idle(host);
    expect(host.roots.requests).toMatchObject([
      { kind: "first", view: null },
      { kind: "continue", view: ROOT_VIEW, cursor: "r3" },
      { kind: "continue", view: ROOT_VIEW, cursor: "r6" },
    ]);
  });

  it("reads the next page only when scrolled down near the bottom, and stops at the end", async () => {
    const host = mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: roots(7, 2),
    });
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(3));
    });
    await idle(host);
    expect(host.roots.requests).toHaveLength(1);

    scrollPanelToBottom();
    await waitFor(() => {
      expect(archivedIds()).toContain("ab05");
    });
    expect(host.roots.requests).toHaveLength(2);
    expect(host.roots.requests[1]).toMatchObject({
      kind: "continue",
      view: ROOT_VIEW,
      cursor: "r3",
    });
    // The cursor has advanced, so the next page continues from the last one.
    scrollPanelToBottom();
    await waitFor(() => {
      expect(archivedIds()).toContain("ab06");
    });
    expect(host.roots.requests[2]).toMatchObject({
      kind: "continue",
      cursor: "r6",
    });
    await idle(host);
    scrollPanelToBottom();
    await idle(host);
    expect(host.roots.requests).toHaveLength(3);
    expect(archivedIds()).toEqual(ids(7));
    expect(botRowIds()).toEqual(["b00", "b01"]);
  });
});

describe("roots held by a list that cannot show them", () => {
  it("reads no further pages while the scroller is hidden, and fills once it shows", async () => {
    taskPanelLayout.setViewport(10_000);
    taskPanelLayout.hide();
    const host = mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: roots(7, 2),
    });
    await queryIdle(host);
    expect(
      host.roots.requests.every((request) => request.kind === "first"),
    ).toBe(true);

    taskPanelLayout.show();
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(7));
    });
  });

  it("clears the roots for another viewer and reads a new first page on return", async () => {
    const host = mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: roots(4, 2),
    });
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(3));
    });
    const asked = host.roots.requests.length;

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "someone-else", username: "someone-else" },
      });
    });
    await waitFor(() => {
      expect(archivedIds()).toEqual([]);
    });
    await queryIdle(host);
    expect(host.roots.requests).toHaveLength(asked);

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: OWNER, username: OWNER },
      });
    });
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(3));
    });
    expect(host.roots.requests[asked]).toMatchObject({
      kind: "first",
      view: null,
    });
  });
});

describe("an archived root's row", () => {
  it("offers Show threads only for a root that holds some, names its title, and never Restore", async () => {
    const rows = [
      archivedRoot("ab00", 5_000, "Archived ab00", 2),
      archivedRoot("ab01", 4_999, "", 3),
      archivedRoot("ab02", 4_998, "Archived ab02", 0),
    ];
    taskPanelLayout.setViewport(10_000);
    const host = mountRootsPanel(active(), {}, SHOWN, { ...BOTH, rows });
    await waitFor(() => {
      expect(archivedIds()).toEqual(["ab00", "ab01", "ab02"]);
    });
    await idle(host);
    const row = (id: string): HTMLElement => {
      const found = screen
        .getAllByTestId("task-panel-archived-bot-row")
        .find((candidate) => candidate.getAttribute("data-chat-id") === id);
      if (found === undefined) throw new Error(`no archived row for ${id}`);
      return found;
    };
    const toggle = (id: string) =>
      within(row(id)).queryByRole("button", {
        name: /^(Show|Hide) threads for /,
      });
    expect(toggle("ab00")?.getAttribute("aria-label")).toBe(
      "Show threads for Archived ab00",
    );
    expect(toggle("ab01")).not.toBeNull();
    expect(toggle("ab02")).toBeNull();
    for (const id of ["ab00", "ab01", "ab02"]) {
      expect(
        within(row(id)).queryByRole("button", {
          name: /^Restore/,
        }),
      ).toBeNull();
    }
  });
});

describe("the threads of an archived root", () => {
  it("are read only for an expanded root, by its exact parent and its own view token, and never for a collapsed one", async () => {
    const user = userEvent.setup();
    const host = mountRootsPanel(
      active(),
      { ab00: previewThreads("ab00", 5) },
      SHOWN,
      { ...BOTH, rows: roots(3, 5) },
    );
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(3));
    });
    await idle(host);
    expect(rootThreadReads(host)).toEqual([]);

    await user.click(
      screen.getByRole("button", { name: "Show threads for Archived ab00" }),
    );
    await waitFor(() => {
      expect(previewIds()).toEqual(
        expect.arrayContaining(["ab00-t0", "ab00-t1", "ab00-t2"]),
      );
    });
    const read = host.requests.find(
      (request) =>
        request.kind === "first" &&
        request.parents.some((parent) => parent.chatId === "ab00"),
    );
    if (read?.kind !== "first")
      throw new Error("Missing first thread read for ab00");
    expect(read.parents).toContainEqual(parentOf("ab00"));
    expect(read.view).not.toBe(ROOT_VIEW);
    expect(rootThreadReads(host)).toEqual(["ab00"]);
  });

  it("page only when Show more threads is pressed, and rows hold no actions", async () => {
    const user = userEvent.setup();
    const host = mountRootsPanel(
      active(),
      { ab00: previewThreads("ab00", 5) },
      SHOWN,
      { ...BOTH, rows: roots(3, 5) },
    );
    await user.click(
      await screen.findByRole("button", {
        name: "Show threads for Archived ab00",
      }),
    );
    const more = await screen.findByRole("button", {
      name: "Show more threads for Archived ab00",
    });
    await idle(host);
    expect(rootThreadReads(host)).toHaveLength(1);

    await user.click(more);
    await waitFor(() => {
      expect(previewIds()).toContain("ab00-t3");
    });
    expect(host.requests.at(-1)).toMatchObject({
      kind: "continue",
      view: PREVIEW_VIEW,
      parent: parentOf("ab00"),
      cursor: "c3",
    });
    for (const row of screen.queryAllByTestId(
      "task-panel-archive-preview-thread",
    )) {
      expect(within(row).queryAllByRole("button")).toHaveLength(0);
    }
  });
});

describe("an archive with no roots or no answer", () => {
  it("draws no archived bot and reads once when the host holds none", async () => {
    const host = mountRootsPanel(active(), {}, SHOWN, { ...BOTH, rows: [] });
    await waitFor(() => {
      expect(host.roots.requests).toHaveLength(1);
    });
    await idle(host);
    expect(archivedIds()).toEqual([]);
    expect(
      screen.queryByRole("button", { name: "Retry archived bots" }),
    ).toBeNull();
    expect(host.roots.requests).toHaveLength(1);
  });

  it("offers Retry archived bots after an unavailable answer, and reads again when pressed", async () => {
    const user = userEvent.setup();
    const host = mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: roots(2, 2),
    });
    host.roots.unavailable = true;
    const retry = await screen.findByRole("button", {
      name: "Retry archived bots",
    });
    expect(archivedIds()).toEqual([]);

    host.roots.unavailable = false;
    await user.click(retry);
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(2));
    });
    expect(
      screen.queryByRole("button", { name: "Retry archived bots" }),
    ).toBeNull();
  });
});

describe("a second visible pane while the first one searches", () => {
  it("keeps the root view live, and the first pane reads a fresh first page under it once the search clears", async () => {
    const user = userEvent.setup();
    const host = mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: roots(4, 2),
    });
    await waitFor(() => {
      expect(archivedIds()).toEqual(ids(3));
    });
    const input = screen.getByTestId("task-panel-bots-search-input");
    const sibling = host.mountSibling();
    const other = within(sibling.container);
    // The pane that joins a certified first page reads it once, under the view.
    await waitFor(() => {
      expect(
        other.queryAllByTestId("task-panel-archived-bot-row"),
      ).toHaveLength(3);
    });
    await queryIdle(host);
    const joined = host.roots.requests.length;
    expect(host.roots.requests.slice(1)).toMatchObject([
      { kind: "first", view: ROOT_VIEW },
    ]);

    await user.click(input);
    await user.paste("ab");
    await waitFor(() => {
      expect(screen.getAllByTestId("task-panel-bots")).toHaveLength(1);
    });
    await queryIdle(host);
    expect(other.queryAllByTestId("task-panel-archived-bot-row")).toHaveLength(
      3,
    );
    expect(host.roots.requests).toHaveLength(joined);

    await user.clear(input);
    await waitFor(() => {
      expect(
        screen
          .getAllByTestId("task-panel-archived-bot-row")
          .filter((row) => !sibling.container.contains(row)),
      ).toHaveLength(3);
    });
    await queryIdle(host);
    const rejoined = host.roots.requests.slice(joined);
    expect(rejoined).toHaveLength(1);
    expect(rejoined[0]).toMatchObject({ kind: "first", view: ROOT_VIEW });
  });
});

describe("a task whose list coverage is being widened", () => {
  function store() {
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    return handle.store;
  }

  function loading(): boolean {
    return screen
      .queryAllByRole("status")
      .some(
        (status) => status.textContent === "Loading archived bots and threads…",
      );
  }

  function heldThreadIds(): string[] {
    return screen
      .queryAllByTestId("task-panel-archived-thread-row")
      .map((row) => row.getAttribute("data-chat-id") ?? "");
  }

  async function holdContinuation(): Promise<PreviewHost> {
    const user = userEvent.setup();
    taskPanelLayout.setViewport(10_000);
    const host = mountRootsPanel(
      [
        bot("b00", 1_000),
        archived(bot("held-bot", 800)),
        archived(thread("held-thread", "b00", 700)),
      ],
      { b00: previewThreads("b00", 9) },
      SHOWN,
      { ...BOTH, rows: roots(2, 2) },
    );
    await waitFor(() => {
      expect(archivedIds()).toEqual(["ab00", "ab01"]);
    });
    const more = await screen.findByRole("button", {
      name: "Show more threads for Bot b00",
    });
    await queryIdle(host);
    host.hold = true;
    onTestFinished(host.release);
    await user.click(more);
    await waitFor(() => {
      expect(host.requests.at(-1)).toMatchObject({
        kind: "continue",
        cursor: "c3",
      });
    });
    return host;
  }

  it("withdraws previews on offer loss and waits for whole coverage before showing held archives", async () => {
    const host = await holdContinuation();
    const rootReads = host.roots.requests.length;
    const threadReads = host.requests.length;
    act(() => {
      recordNegotiatedHostManifest(HOST, {
        "epic.listChatRecords": { major: 1, minor: 17 },
        "epic.previewArchivedBots": { major: 1, minor: 0 },
      });
    });
    expect(archivedIds()).toEqual([]);
    expect(heldThreadIds()).toEqual([]);
    expect(previewIds()).toEqual([]);

    act(() => {
      store().getState().requestChatListCoverage("whole", HOST);
    });
    host.release();
    await waitFor(() => {
      expect(loading()).toBe(true);
    });
    expect(botRowIds()).toContain("b00");
    expect(archivedIds()).toEqual([]);
    expect(heldThreadIds()).toEqual([]);
    expect(previewIds()).toEqual([]);
    expect(
      screen.queryByRole("button", { name: /^(Show more threads|Retry)/ }),
    ).toBeNull();
    await queryIdle(host);
    expect(host.roots.requests).toHaveLength(rootReads);
    expect(host.requests).toHaveLength(threadReads);

    setShowArchived(false);
    await waitFor(() => {
      expect(loading()).toBe(false);
    });
    setShowArchived(true);
    await waitFor(() => {
      expect(loading()).toBe(true);
    });
    expect(archivedIds()).toEqual([]);
    expect(previewIds()).toEqual([]);

    act(() => {
      store().setState({ chatListCoverage: "whole" });
    });
    await waitFor(() => {
      expect(loading()).toBe(false);
    });
    expect(archivedIds()).toEqual(["held-bot"]);
    expect(heldThreadIds()).toEqual(["held-thread"]);
    expect(previewIds()).toEqual([]);
    await queryIdle(host);
    expect(host.roots.requests).toHaveLength(rootReads);
    expect(host.requests).toHaveLength(threadReads);
  });

  it("drops a late continuation and restarts both previews after a coverage round trip", async () => {
    const host = await holdContinuation();
    const rootReads = host.roots.requests.length;
    const threadReads = host.requests.length;

    act(() => {
      const { requestChatListCoverage } = store().getState();
      requestChatListCoverage("whole", HOST);
      requestChatListCoverage("unarchived", HOST);
    });
    host.release();
    await waitFor(() => {
      expect(host.roots.requests.length).toBeGreaterThan(rootReads);
    });
    expect(host.roots.requests[rootReads]).toMatchObject({
      kind: "first",
      view: null,
    });
    await waitFor(() => {
      expect(
        host.requests
          .slice(threadReads)
          .some((request) => request.kind === "first" && request.view === null),
      ).toBe(true);
    });
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
    const threadQuery = {
      queryKey: hostQueryKeys.methodScope(HOST, "epic.previewArchivedThreads"),
    };
    await waitFor(() => {
      expect(host.queryClient.isFetching(rootQuery)).toBe(0);
      expect(host.queryClient.isFetching(threadQuery)).toBe(0);
    });
    expect(previewIds()).not.toContain("b00-t3");
    expect(archivedIds()).toEqual(["ab00", "ab01"]);
  });
});

describe("an archived bot whose look names a sheet icon", () => {
  it("draws that icon in its row, not the mascot", async () => {
    mountRootsPanel(active(), {}, SHOWN, {
      ...BOTH,
      rows: [
        {
          ...archivedRoot("ab00", 5_000, "Archived ab00", 0),
          appearance: {
            mark: null,
            color: null,
            sprite: { sheet: SPRITE_SHEET, cell: 5 },
          },
        },
      ],
    });

    await waitFor(() => {
      expect(archivedIds()).toEqual(["ab00"]);
    });
    const mark = within(
      screen.getByTestId("task-panel-archived-bot-row"),
    ).getByTestId("bot-mascot-ab00");

    expect(mark.querySelector('[data-slot="bot-sprite"]')).not.toBeNull();
    expect(mark.querySelector('svg[data-slot="bot-mascot"]')).toBeNull();
  });
});
