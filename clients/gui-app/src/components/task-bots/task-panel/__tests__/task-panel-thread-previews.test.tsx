import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import { hostQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { invalidateScopedChatListStamp } from "@/stores/epics/open-epic/scoped-chat-records";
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
  bot,
  botRowIds,
  botsListState,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  OWNER,
  resetBotsListBeforeEach,
  setShowArchived,
  thread,
} from "./task-panel-bots-list-test-fixture";
import {
  PAGE,
  overflowFirstPage,
  scrollPanelTo,
  scrollPanelToBottom,
} from "./task-panel-archive-paging";
import { taskPanelLayout } from "./task-panel-virtual-layout";
import {
  type Membership,
  type PreviewHost,
  mountPreviewPanel,
  PREVIEW_VIEW,
  parentOf,
  previewThreads,
  resetPreviewHost,
} from "./task-panel-thread-previews-host";
import { lookupRow } from "@/lib/chats/__tests__/chat-lookup-fixture";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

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

const BOT_COUNT = 20;
const botIds = Array.from(
  { length: BOT_COUNT },
  (_, index) => `b${String(index).padStart(2, "0")}`,
);
const SHOWN = {
  supported: true,
  coverage: "unarchived",
  showArchived: true,
  failing: [],
  viewerUserId: OWNER,
} as const;

function chats() {
  return botIds.map((id, index) => bot(id, 1_000 - index));
}

/** Every bot holds archived threads: 2, and one more than a page for `b00`. */
function membership() {
  return Object.fromEntries(
    botIds.map((id) => [id, previewThreads(id, id === "b00" ? PAGE + 1 : 2)]),
  );
}

function previewIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-archive-preview-thread")
    .map((row) => row.getAttribute("data-chat-id") ?? "");
}

const previewQuery = {
  queryKey: hostQueryKeys.methodScope(HOST, "epic.previewArchivedThreads"),
};
async function drawnAndIdle(host: PreviewHost): Promise<void> {
  await waitFor(() => {
    expect(botRowIds()).not.toEqual([]);
  });
  await waitFor(() => {
    expect(host.queryClient.isFetching(previewQuery)).toBe(0);
  });
}

// A lookup publishes the worker's projection. Seed the parent there so
// that publication keeps the bot under which the preview appeared.
function mountSeeded(ids: readonly string[], held: Membership): PreviewHost {
  const host = mountPreviewPanel([], held, SHOWN);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    handle.store.getState().applyChatRecords(
      ids.map((id) =>
        lookupRow(id, {
          ownerUserId: OWNER,
          originHostId: HOST,
          title: `Bot ${id}`,
          chatKind: "bot",
        }),
      ),
      null,
    );
  });
  return host;
}

/** The task's session holds `row`, as a read by ID or a record stream delivers it. */
async function holdRecord(row: ChatRecordSummaryV116): Promise<void> {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  act(() => {
    const state = handle.store.getState();
    state.applyLookedUpChatRows([row], OWNER, state.peekChatIngestSeq());
  });
  await waitFor(() => {
    expect(handle.store.getState().chats.byId[row.chatId]?.title).toBe(
      row.title,
    );
  });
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

describe("when the panel asks for archived thread previews", () => {
  it.each([
    ["a whole task", { ...SHOWN, coverage: "whole" }],
    ["a host without the method", { ...SHOWN, supported: false }],
    ["archives that are hidden", { ...SHOWN, showArchived: false }],
  ] as const)("asks nothing for %s", async (_name, options) => {
    const host = mountPreviewPanel(chats(), membership(), options);
    await drawnAndIdle(host);
    expect(host.requests).toHaveLength(0);
    expect(previewIds()).toEqual([]);
  });

  it("asks nothing more while a search is typed", async () => {
    const user = userEvent.setup();
    const host = mountPreviewPanel(chats(), membership(), SHOWN);
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
    const asked = host.requests.length;
    const input = screen.getByTestId<HTMLInputElement>(
      "task-panel-bots-search-input",
    );
    await user.click(input);
    await user.paste("b0");
    expect(input.value).toBe("b0");
    expect(screen.queryByTestId("task-panel-bots")).toBeNull();
    await waitFor(() =>
      expect(host.queryClient.isFetching(previewQuery)).toBe(0),
    );
    expect(host.requests).toHaveLength(asked);
  });

  it("names only the visible bots, as exact parents, not the rows the list keeps mounted beyond them", async () => {
    const host = mountPreviewPanel(chats(), membership(), SHOWN);
    await waitFor(() => {
      expect(host.requests.length).toBeGreaterThan(0);
    });
    const first = host.requests[0];
    if (first.kind !== "first") {
      throw new Error("the first request is not a first page");
    }
    expect(first.view).toBeNull();
    expect(first.epicId).toBe(EPIC_ID);
    expect(first.hasDocReplica).toBe(false);
    const mounted = botRowIds();
    const named = first.parents.map((parent) => parent.chatId);
    expect(named.length).toBeLessThanOrEqual(8);
    expect(named.length).toBeLessThan(mounted.length);
    expect(mounted).toEqual(expect.arrayContaining(named));
    expect(named).not.toContain(botIds[BOT_COUNT - 1]);
    expect(first.parents).toEqual(named.map((id) => parentOf(id)));
    const before = host.requests.length;

    await screen.findByText("Thread b00-t0");
    scrollPanelToBottom();
    await waitFor(() => {
      expect(host.requests.length).toBeGreaterThan(before);
    });
    const later = host.requests.at(-1);
    if (later === undefined || later.kind !== "first") {
      throw new Error("the scroll did not ask for first pages");
    }
    expect(later.view).toBe(PREVIEW_VIEW);
    const laterNamed = later.parents.map((parent) => parent.chatId);
    expect(laterNamed.some((id) => named.includes(id))).toBe(false);
  });

  it("draws display-only preview threads under their bot", async () => {
    mountPreviewPanel(chats(), membership(), SHOWN);
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
    for (const row of screen.queryAllByTestId(
      "task-panel-archive-preview-thread",
    )) {
      expect(within(row).queryAllByRole("button")).toHaveLength(0);
    }
  });
});

describe("Show more threads and Retry on previews", () => {
  it("sends one continuation naming only its bot, with that bot's cursor and the current view", async () => {
    const user = userEvent.setup();
    const host = mountPreviewPanel(chats(), membership(), SHOWN);
    const more = await screen.findByRole("button", {
      name: "Show more threads for Bot b00",
    });
    expect(
      screen.queryByRole("button", { name: "Show more threads for Bot b01" }),
    ).toBeNull();
    const before = host.requests.length;

    await user.click(more);
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t3");
    });
    const sent = host.requests.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: "continue",
      view: PREVIEW_VIEW,
      parent: parentOf("b00"),
      cursor: `c${String(PAGE)}`,
    });
    expect(
      screen.queryByRole("button", { name: "Show more threads for Bot b00" }),
    ).toBeNull();
  });

  it("retries only the bot whose read was incomplete", async () => {
    const user = userEvent.setup();
    const host = mountPreviewPanel(chats(), membership(), {
      ...SHOWN,
      failing: ["b00"],
    });
    const retry = await screen.findByRole("button", {
      name: "Retry for Bot b00",
    });
    expect(
      screen.queryByRole("button", { name: "Retry for Bot b01" }),
    ).toBeNull();
    const before = host.requests.length;

    host.failing = new Set();
    await user.click(retry);
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
    const sent = host.requests.slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: "first",
      parents: [parentOf("b00")],
    });
    expect(
      screen.queryByRole("button", { name: "Retry for Bot b00" }),
    ).toBeNull();
  });
});

describe("a reply or record that does not belong to the displayed preview", () => {
  it("offers Retry, never Show more, for a reply stamped for another viewer", async () => {
    const host = mountPreviewPanel(chats(), membership(), {
      ...SHOWN,
      viewerUserId: "someone-else",
    });
    await screen.findByRole("button", { name: "Retry for Bot b00" });
    await drawnAndIdle(host);
    expect(previewIds()).toEqual([]);
    expect(
      screen.queryByRole("button", { name: /^Show more threads for / }),
    ).toBeNull();
  });

  it("keeps a held archived thread that arrives by ID lookup out of the preview", async () => {
    const host = mountSeeded(["b00"], membership());
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
    const before = [...previewIds()];
    const asked = host.requests.length;

    await holdRecord(
      lookupRow("b00-held", {
        ownerUserId: OWNER,
        originHostId: HOST,
        title: "Held archived thread",
        chatKind: "thread",
        threadOf: "b00",
        archived: true,
        archivedAt: 5,
      }),
    );
    await drawnAndIdle(host);
    expect(previewIds()).toEqual(before);
    expect(previewIds()).not.toContain("b00-held");
    expect(host.requests).toHaveLength(asked);
  });

  it("withdraws a displayed preview thread once the task holds that chat as live", async () => {
    mountSeeded(["b00"], membership());
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });

    await holdRecord(
      lookupRow("b00-t0", {
        ownerUserId: OWNER,
        originHostId: HOST,
        title: "Thread b00-t0",
        chatKind: "thread",
        threadOf: "b00",
        archived: false,
        archivedAt: null,
      }),
    );
    await waitFor(() => {
      expect(previewIds()).not.toContain("b00-t0");
    });
    // The now-live thread invalidates the rank and continuation of the entire group.
    expect(previewIds()).not.toContain("b00-t1");
    await screen.findByRole("button", { name: "Retry for Bot b00" });
  });
});

/** The parents a request names, first pages and continuations alike. */
function namedBy(request: PreviewHost["requests"][number]): string[] {
  return request.kind === "first"
    ? request.parents.map((parent) => parent.chatId)
    : [request.parent.chatId];
}

describe("the viewer, the record stream and the viewport", () => {
  it("clears previews for another viewer, asks nothing on the old context, and reads a new first page on return", async () => {
    const host = mountPreviewPanel(chats(), membership(), SHOWN);
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
    const asked = host.requests.length;

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "someone-else", username: "someone-else" },
      });
    });
    await waitFor(() => {
      expect(previewIds()).toEqual([]);
    });
    await drawnAndIdle(host);
    expect(host.requests).toHaveLength(asked);

    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: OWNER, username: OWNER },
      });
    });
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
    const [again] = host.requests.slice(asked);
    expect(again).toMatchObject({ kind: "first", view: null });
  });

  it("keeps an expanded prefix, and asks for no first page again, when an unrelated live record arrives with a newer head", async () => {
    const user = userEvent.setup();
    const host = mountSeeded(["b00"], membership());
    await user.click(
      await screen.findByRole("button", {
        name: "Show more threads for Bot b00",
      }),
    );
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t3");
    });
    await drawnAndIdle(host);
    const asked = host.requests.length;
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const row = lookupRow("other-live", {
      ownerUserId: OWNER,
      originHostId: HOST,
      title: "Other live bot",
      chatKind: "bot",
    });

    act(() => {
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: {
            ...row,
            head: {
              headSha256: "a".repeat(64),
              throughRecordSeq: 7,
              publishedAt: 9_000,
            },
          },
        },
      ]);
    });
    await screen.findByText("Other live bot");
    await drawnAndIdle(host);
    expect(previewIds()).toEqual(
      expect.arrayContaining(["b00-t0", "b00-t1", "b00-t2", "b00-t3"]),
    );
    expect(
      host.requests.slice(asked).flatMap((request) => namedBy(request)),
    ).not.toContain("b00");
  });

  it("does not ask for a bot whose header and last live thread are both out of view", async () => {
    const threadIds = Array.from(
      { length: 14 },
      (_, index) => `lt${String(index).padStart(2, "0")}`,
    );
    botsListState.starters = Object.fromEntries(
      threadIds.map((id) => [id, OWNER]),
    );
    // Row 0 is b00, rows 1-14 its live threads, row 15 is b01.
    const rows = [
      bot("b00", 1_000),
      ...threadIds.map((id, index) => thread(id, "b00", 900 - index)),
      bot("b01", 800),
    ];
    taskPanelLayout.setViewport(36);
    const host = mountPreviewPanel(rows, membership(), {
      ...SHOWN,
      showArchived: false,
    });
    scrollPanelTo(7 * 36);
    setShowArchived(true);
    await drawnAndIdle(host);
    expect(host.requests).toHaveLength(0);

    scrollPanelTo(14 * 36);
    await waitFor(() => {
      expect(host.requests.flatMap((request) => namedBy(request))).toContain(
        "b00",
      );
    });
  });

  it("does not ask for a bot whose row the sticky search covers entirely", async () => {
    const covers = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        return this.getAttribute("data-testid") === "task-panel-bots-search-bar"
          ? new DOMRect(0, 0, 320, 36)
          : new DOMRect(0, 0, 0, 0);
      });
    onTestFinished(() => {
      covers.mockRestore();
    });
    // Rows 2 and 3 are inside the viewport; the Search bar hides row 2.
    taskPanelLayout.setViewport(72);
    const host = mountPreviewPanel(chats(), membership(), {
      ...SHOWN,
      showArchived: false,
    });
    scrollPanelTo(2 * 36);
    setShowArchived(true);
    await waitFor(() => {
      expect(host.requests.length).toBeGreaterThan(0);
    });
    expect(host.requests.flatMap((request) => namedBy(request))).toEqual([
      "b03",
    ]);
  });

  it("moves focus to the first new preview after a keyboard press, even once scrolling up unmounted it", async () => {
    const user = userEvent.setup();
    const host = mountPreviewPanel(
      [bot("b00", 1_000)],
      { b00: previewThreads("b00", 16) },
      SHOWN,
    );
    await screen.findByText("Thread b00-t0");
    for (let shown = 3; shown < 15; shown += 3) {
      scrollPanelToBottom();
      await user.click(
        await screen.findByRole("button", {
          name: "Show more threads for Bot b00",
        }),
      );
      await waitFor(() => {
        expect(previewIds()).toContain(`b00-t${String(shown)}`);
      });
    }
    scrollPanelToBottom();
    const more = await screen.findByRole("button", {
      name: "Show more threads for Bot b00",
    });
    act(() => more.focus());
    host.hold = true;
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(host.requests.at(-1)).toMatchObject({
        kind: "continue",
        cursor: "c15",
      });
    });

    scrollPanelTo(0);
    expect(previewIds()).not.toContain("b00-t14");
    host.release();
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("data-chat-id")).toBe(
        "b00-t15",
      );
    });
  });
});

describe("a gap in the record stream and a thread that moves", () => {
  it("reads a fresh first page, with no view, after the stream's list stamp is invalidated", async () => {
    const host = mountSeeded(["b00"], membership());
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
    const asked = host.requests.length;
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);

    act(() => {
      invalidateScopedChatListStamp(handle.store);
    });
    await waitFor(() => {
      expect(host.requests.length).toBeGreaterThan(asked);
    });
    expect(host.requests[asked]).toMatchObject({
      kind: "first",
      view: null,
      parents: [parentOf("b00")],
    });
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t0");
    });
  });

  it("reads fresh first pages for both parents of a moved archived thread and keeps a healthy group", async () => {
    taskPanelLayout.setViewport(10_000);
    const held = membership();
    const host = mountSeeded(["b00", "b01", "b02"], held);
    await waitFor(() => {
      expect(previewIds()).toEqual(
        expect.arrayContaining(["b00-t0", "b01-t0", "b02-t0"]),
      );
    });
    const asked = host.requests.length;
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const [moved, ...rest] = held.b00;
    // The host moves the thread before it pushes the record.
    held.b00 = rest;
    held.b01 = [{ ...moved, threadOf: "b01" }, ...held.b01];
    const row = lookupRow(moved.chatId, {
      ownerUserId: OWNER,
      originHostId: HOST,
      title: moved.title,
      chatKind: "thread",
      threadOf: "b01",
      archived: true,
      archivedAt: moved.archivedAt,
      revision: 2,
    });

    act(() => {
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: { ...row, head: null },
        },
      ]);
    });
    await waitFor(() => {
      const later = host.requests.slice(asked);
      for (const parent of ["b00", "b01"]) {
        expect(
          later.some(
            (request) =>
              request.kind === "first" && namedBy(request).includes(parent),
          ),
        ).toBe(true);
      }
    });
    await screen.findByText("Thread b00-t0");
    await drawnAndIdle(host);
    const ids = previewIds();
    expect(ids.filter((id) => id === moved.chatId)).toHaveLength(1);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(expect.arrayContaining(["b00-t1", "b01-t0", "b02-t0"]));
    expect(
      host.requests.slice(asked).flatMap((request) => namedBy(request)),
    ).not.toContain("b02");
  });
});

describe("a reply that was outrun, and a Retry pressed from the keyboard", () => {
  it("drops a first page read before a restore, and reads again without leaving Retry", async () => {
    const held = membership();
    const host = mountSeeded(["b00"], held);
    host.hold = true;
    onTestFinished(host.release);
    await waitFor(() => {
      expect(host.requests).toHaveLength(1);
    });
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    const {
      docResident: _docResident,
      evicted: _evicted,
      ...row
    } = lookupRow("b00-t0", {
      ownerUserId: OWNER,
      originHostId: HOST,
      title: "Thread b00-t0",
      chatKind: "thread",
      threadOf: "b00",
      archived: false,
      archivedAt: null,
      revision: 2,
    });
    // The host restores the thread, then pushes the record.
    held.b00 = held.b00.filter((thread) => thread.chatId !== "b00-t0");

    act(() => {
      handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: EPIC_ID,
          record: { ...row, head: null },
        },
      ]);
    });
    // The replacement must start while the stale first reply is still held.
    await waitFor(() => {
      expect(host.requests.at(1)).toMatchObject({
        kind: "first",
        parents: [parentOf("b00")],
      });
    });
    expect(previewIds()).toEqual([]);
    host.release();
    await waitFor(() => {
      expect(previewIds()).toContain("b00-t1");
    });
    await drawnAndIdle(host);
    expect(previewIds()).not.toContain("b00-t0");
    expect(
      screen.queryByRole("button", { name: "Retry for Bot b00" }),
    ).toBeNull();
  });

  it("keeps Retry focused while it reads, and after a second failure, then moves focus into the bot's row once the answer is empty", async () => {
    const user = userEvent.setup();
    const held = membership();
    const host = mountSeeded(["b00"], held);
    host.failing = new Set(["b00"]);
    onTestFinished(host.release);
    const retry = await screen.findByRole("button", {
      name: "Retry for Bot b00",
    });
    act(() => {
      retry.focus();
    });
    const asked = host.requests.length;
    host.hold = true;

    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(host.requests).toHaveLength(asked + 1);
    });
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("aria-busy")).toBe("true");

    host.release();
    await waitFor(() => {
      expect(retry.getAttribute("aria-busy")).toBe("false");
    });
    const again = screen.getByRole("button", { name: "Retry for Bot b00" });
    expect(document.activeElement).toBe(again);

    host.failing = new Set();
    held.b00 = [];
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: "Retry for Bot b00" }),
      ).toBeNull();
    });
    await waitFor(() => {
      expect(
        document
          .querySelector('[data-row-key="bot:b00"]')
          ?.contains(document.activeElement),
      ).toBe(true);
    });
  });
});

describe("a preview revalidated from its middle rows", () => {
  const ROW = 40;
  const THREADS = 33;

  it("withholds a long stale preview behind anonymous placeholders at a middle offset past the estimated end, then shows the same threads once the unchanged reply lands", async () => {
    const user = userEvent.setup();
    taskPanelLayout.setRowHeight(() => ROW);
    const host = mountPreviewPanel(
      chats(),
      { b00: previewThreads("b00", THREADS) },
      SHOWN,
    );
    await screen.findByText("Thread b00-t0");
    // Row 0 is the bot and thread tN is row N + 1, so the button that follows
    // the loaded prefix is in view from row `shown - 1`.
    for (let shown = 3; shown < THREADS; shown += 3) {
      scrollPanelTo(ROW * (shown - 1));
      await user.click(
        await screen.findByRole("button", {
          name: "Show more threads for Bot b00",
        }),
      );
      await waitFor(() => {
        expect(previewIds()).toContain(`b00-t${String(shown)}`);
      });
    }
    const prior = screen
      .getByText("Thread b00-t25")
      .closest<HTMLElement>("[data-row-key]");
    if (!prior?.dataset.rowKey) throw new Error("Missing preview slot");
    const slotKey = prior.dataset.rowKey;
    expect(prior.style.top).toBe(`${String(ROW * 26)}px`);
    scrollPanelTo(0);
    const sibling = host.mountSibling();
    await within(sibling.container).findByText("Thread b00-t0");
    sibling.unmount();

    // Leave for the bots after the group: no bot of the group is demanded.
    const before = host.requests.length;
    scrollPanelTo(ROW * (THREADS + 12));
    await waitFor(() => {
      expect(host.requests.length).toBeGreaterThan(before);
    });
    await drawnAndIdle(host);
    expect(previewIds()).not.toContain("b00-t25");

    // t25 is row 26, at 40px each. Its offset is past 29px for each of the
    // group's 33 threads, which is where an unmeasured list would end.
    host.hold = true;
    onTestFinished(host.release);
    const asked = host.requests.length;
    scrollPanelTo(ROW * 26);
    await waitFor(() => {
      expect(host.requests.length).toBeGreaterThan(asked);
    });
    const reread = host.requests.at(asked);
    if (reread === undefined) throw new Error("no request was held");
    expect(reread.kind).toBe("first");
    expect(reread.view).toBe(PREVIEW_VIEW);
    expect(namedBy(reread)).toContain("b00");
    expect(previewIds()).toEqual([]);
    const placeholders = screen.getAllByTestId(
      "task-panel-archive-preview-placeholder",
    );
    for (const placeholder of placeholders) {
      expect(placeholder.getAttribute("aria-hidden")).toBe("true");
      expect(placeholder.textContent).toBe("");
      expect(placeholder.getAttribute("data-chat-id")).toBeNull();
      const slot = placeholder.closest<HTMLElement>("[data-row-key]");
      expect(slot?.dataset.rowKey).not.toContain("b00-t");
    }
    const visibleSlot = placeholders
      .map((node) => node.closest<HTMLElement>("[data-row-key]"))
      .find((slot) => slot?.dataset.rowKey === slotKey);
    expect(visibleSlot?.style.top).toBe(
      `${String(taskPanelLayout.scrollOffset())}px`,
    );
    const requested = host.requests.length;
    const scrolls = taskPanelLayout.scrollRequests().length;

    host.release();
    await waitFor(() => {
      expect(previewIds()).toEqual(
        expect.arrayContaining(["b00-t25", "b00-t26", "b00-t27"]),
      );
    });
    expect(screen.getByText("Thread b00-t25").closest("[data-row-key]")).toBe(
      visibleSlot,
    );
    expect(
      screen.queryByRole("button", { name: "Retry for Bot b00" }),
    ).toBeNull();
    expect(
      host.requests
        .slice(requested)
        .every((request) => request.kind !== "continue"),
    ).toBe(true);
    expect(taskPanelLayout.scrollRequests()).toHaveLength(scrolls);
    expect(taskPanelLayout.scrollOffset()).toBe(ROW * 26);
  });
});
