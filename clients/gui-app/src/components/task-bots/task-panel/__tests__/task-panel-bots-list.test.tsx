import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { setCloudChats } from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useLayoutStore } from "@/stores/layout/layout-store";
import type { HighlightUnread } from "@/lib/layout/layout-arrangement";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { PanelRowRef } from "../../chat-rows";
import { BotsRailFilter } from "../task-panel-bots-filter";
import type { TeammateTaskBot } from "../teammate-task-chats";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  listChatRecordsResponseV113Schema,
  listChatRecordsResponseV115Schema,
} from "@traycer/protocol/host/epic/chat-records";
import { listedChatRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { UNREAD_NAME_CLASS } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import { drawnByTestId } from "./bot-marks-queries";
import { taskPanelLayout } from "./task-panel-virtual-layout";
import {
  archivedBotIds,
  archivedThreadIdsUnder,
  overflowFirstPage,
  PAGE,
  rowsUnder,
  scrollPanelTo,
  scrollPanelToBottom,
  showMoreThreads,
  threadsToggle,
} from "./task-panel-archive-paging";
import {
  archived,
  bot,
  botRow,
  botRowIds,
  botsListState,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  OWNER,
  PERSIST_KEY,
  resetBotsListBeforeEach,
  setBackground,
  setShowArchived,
  setWorking,
  thread,
} from "./task-panel-bots-list-test-fixture";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

/**
 * The Bots panel through the real panel and the real left-panel store over a
 * seeded task that holds workers: it draws bots and the threads each person
 * started under them, a teammate's bots and the archived bots, and never a
 * worker, whatever filter a stored blob holds.
 */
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
const tileNavigation = vi.hoisted(() => ({
  openTile: vi.fn<(intent: unknown) => void>(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => false,
}));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: () => true,
}));
vi.mock(
  "@/hooks/epic/use-epic-record-mutation-client",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/epic/use-epic-record-mutation-client")
    >()),
    useRecordWriteServingHostId: (ownerHostId: string | null) => ownerHostId,
  }),
);
const archiveChats = vi.hoisted(() => ({
  mutateAsync: vi.fn<(input: unknown) => Promise<unknown>>(),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChats: () => ({ mutateAsync: archiveChats.mutateAsync }),
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

/**
 * Two bots and the workers under them, newest activity first as listed:
 *
 *   botA -- w1 (800), w2 (700) -- w2x (650); thread th1 -- w3 (750)
 *   botB -- b1 (400)
 *   r1 (300), a root worker; th-gone, a thread of no bot -- g1 (200)
 */
const SEED = [
  bot("botA", 900),
  worker("w1", "botA", 800),
  worker("w2", "botA", 700),
  worker("w2x", "w2", 650),
  thread("th1", "botA", 760),
  worker("w3", "th1", 750),
  bot("botB", 500),
  worker("b1", "botB", 400),
  worker("r1", null, 300),
  thread("th-gone", null, 250),
  worker("g1", "th-gone", 200),
];

const WORKER_IDS = ["w1", "w2", "w2x", "w3", "b1", "r1", "g1"];

function worker(id: string, parentId: string | null, updatedAt: number) {
  return chatProjection(id, {
    title: `Worker ${id}`,
    userId: OWNER,
    hostId: HOST,
    chatKind: "agent",
    parentId,
    updatedAt,
    createdAt: 1,
  });
}

function startedThread(
  id: string,
  parentId: string,
  createdAt: number,
  updatedAt: number,
) {
  return { ...thread(id, parentId, updatedAt), createdAt };
}

function botWithStart(id: string, updatedAt: number, createdAt: number) {
  return { ...bot(id, updatedAt), createdAt };
}

/** Every row of the panel that stands for a chat, by the chat id it carries. */
function chatIdsDrawn(): string[] {
  return Array.from(
    screen
      .getByTestId("task-panel-bots")
      .querySelectorAll<HTMLElement>("[data-sidebar-node-id], [data-chat-id]"),
    (element) =>
      element.getAttribute("data-sidebar-node-id") ??
      element.getAttribute("data-chat-id") ??
      "",
  );
}

function threadTitles(): string[] {
  return screen
    .queryAllByTestId("task-panel-thread-row")
    .map((row) => /Thread th-?[a-z0-9]+/.exec(row.textContent)?.[0] ?? "");
}

function threadElbow(row: HTMLElement): HTMLElement {
  for (
    let element = row.parentElement;
    element !== null;
    element = element.parentElement
  ) {
    if (element.classList.contains("before:pointer-events-none"))
      return element;
  }
  throw new Error("no thread elbow wrapper");
}

function threadPlace(row: HTMLElement): HTMLElement {
  for (
    let element = row.parentElement;
    element !== null;
    element = element.parentElement
  ) {
    if (element.classList.contains("ms-5.5")) return element;
  }
  throw new Error("no thread placement wrapper");
}

/** The uppercase group headings the panel draws. */
function headings(): string[] {
  return ["Without a bot", "Archived", "Workers"].filter((label) =>
    screen
      .queryAllByText(label, { exact: true })
      .some((element) =>
        element.parentElement?.classList.contains("uppercase"),
      ),
  );
}

function noWorkerIsDrawn(): void {
  const drawn = chatIdsDrawn();
  for (const id of [...WORKER_IDS, "aw", "zw"]) {
    expect(drawn).not.toContain(id);
    expect(screen.queryByTestId(`epic-sidebar-item-${id}`)).toBeNull();
  }
  // A failed worker marks its bot's row, never a row of its own.
  expect(
    screen
      .queryAllByTestId("side-tab-failed-chip")
      .filter(
        (chip) => chip.closest('[data-testid="task-panel-bot-row"]') === null,
      ),
  ).toEqual([]);
  expect(screen.queryByRole("tree", { hidden: true })).toBeNull();
  expect(headings()).not.toContain("Without a bot");
  expect(screen.queryByText(/^Worker w/)).toBeNull();
}

/** The row of thread `id` in the Bots panel. */
function threadRow(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${id}"]`,
  );
  if (row === null) throw new Error(`no row for thread ${id}`);
  return row;
}

function failedChipsOn(row: HTMLElement): number {
  return drawnByTestId(row, "side-tab-failed-chip").length;
}

/**
 * Stores what a persisted blob holds, as a build that kept the Bots workers
 * view wrote it, and loads it into the real store.
 */
async function loadStoredBlob(stored: {
  readonly workersView: { showWorkers: boolean; workingOnly: boolean } | null;
  readonly archiveView: string;
}): Promise<void> {
  window.localStorage.setItem(
    PERSIST_KEY,
    JSON.stringify({
      state: {
        chatArchiveVisibilityByEpicId: { [EPIC_ID]: stored.archiveView },
        ...(stored.workersView === null
          ? {}
          : { botsWorkersViewByEpicId: { [EPIC_ID]: stored.workersView } }),
      },
      version: 4,
    }),
  );
  await act(async () => {
    await useLeftPanelStore.persist.rehydrate();
  });
}

beforeEach(() => {
  resetBotsListBeforeEach();
  tileNavigation.openTile.mockReset();
  archiveChats.mutateAsync.mockReset();
  archiveChats.mutateAsync.mockResolvedValue([{ status: "fulfilled" }]);
});

afterEach(() => {
  cleanupBotsListAfterEach();
});

/** Every stored state of the filter the Bots panel ever had, and what each shows. */
const STORED_STATES = [
  {
    name: "nothing stored",
    workersView: null,
    archiveView: CHAT_ARCHIVE_VISIBILITY.Unarchived,
    archivedShown: false,
  },
  {
    name: "a stored Show workers",
    workersView: { showWorkers: true, workingOnly: false },
    archiveView: CHAT_ARCHIVE_VISIBILITY.Unarchived,
    archivedShown: false,
  },
  {
    name: "a stored Working only",
    workersView: { showWorkers: true, workingOnly: true },
    archiveView: CHAT_ARCHIVE_VISIBILITY.Unarchived,
    archivedShown: false,
  },
  {
    name: "a stored Working only without Show workers",
    workersView: { showWorkers: false, workingOnly: true },
    archiveView: CHAT_ARCHIVE_VISIBILITY.Unarchived,
    archivedShown: false,
  },
  {
    name: "a stored Archived only",
    workersView: null,
    archiveView: CHAT_ARCHIVE_VISIBILITY.Archived,
    archivedShown: true,
  },
  {
    name: "a stored Show workers with Archived only",
    workersView: { showWorkers: true, workingOnly: true },
    archiveView: CHAT_ARCHIVE_VISIBILITY.Archived,
    archivedShown: true,
  },
  {
    name: "Show archived",
    workersView: null,
    archiveView: CHAT_ARCHIVE_VISIBILITY.All,
    archivedShown: true,
  },
] as const;

describe("the Bots panel lists bots and threads only", () => {
  it.each(STORED_STATES)(
    "draws no worker row, with a failed worker in the task: $name",
    async (stored) => {
      await loadStoredBlob(stored);
      botsListState.unreadFailures = new Set(["w2x", "r1", "aw", "zf"]);
      mountBotsList([
        ...SEED,
        archived(worker("aw", "botA", 100)),
        archived(bot("botZ", 50)),
        archived(worker("zw", "botZ", 40)),
        archived(worker("zf", "botZ", 30)),
      ]);

      expect(botRowIds()).toEqual(["botA", "botB"]);
      expect(threadTitles()).toEqual(["Thread th1"]);
      noWorkerIsDrawn();
      expect(headings()).toEqual([]);
      expect(
        screen.queryAllByTestId("task-panel-archived-bot-row"),
      ).toHaveLength(stored.archivedShown ? 1 : 0);
    },
  );

  const liveBot = bot("botA", 900);
  const botRecord = {
    ...listedChatRecord({
      ownerUserId: OWNER,
      originHostId: HOST,
      docResident: false,
      chatId: "botA",
      title: liveBot.title,
      parentChatId: null,
    }),
    updatedAt: liveBot.updatedAt,
    chatKind: "bot" as const,
  };
  const pushed = {
    ...listedChatRecord({
      ownerUserId: OWNER,
      originHostId: HOST,
      docResident: false,
      chatId: "th-anchor",
      title: "Held thread",
      parentChatId: "botA",
    }),
    chatKind: "thread" as const,
    revision: 7,
    updatedAt: 19,
    ownerEpoch: 0,
    publicId: null,
  };
  const {
    docResident: _docResident,
    evicted: _evicted,
    ...streamThread
  } = pushed;
  const registryThread = {
    ...pushed,
    title: "Registry thread",
    updatedAt: 20,
    threadOf: "botA",
    firstMessageAt: null,
    anchorMessageId: "m",
    anchorAt: 0,
  };
  const currentList = [botRecord, registryThread];
  const positiveSparseThread = {
    ...pushed,
    firstMessageWithoutTime: true as const,
  };
  const positiveCompleteThread = {
    ...pushed,
    title: "Registry thread",
    updatedAt: 20,
    threadOf: "botA",
    firstMessageWithoutTime: true as const,
    anchorMessageId: "m",
    anchorAt: 0,
  };
  const positiveSparseList = listChatRecordsResponseV115Schema.parse({
    kind: "snapshot",
    listStamp: null,
    publicationRedirectRevision: null,
    chats: [botRecord, positiveSparseThread],
  });
  const positiveCompleteList = listChatRecordsResponseV115Schema.parse({
    kind: "snapshot",
    listStamp: null,
    publicationRedirectRevision: null,
    chats: [botRecord, positiveCompleteThread],
  });
  const list113 = listChatRecordsResponseV113Schema.parse({
    kind: "snapshot",
    listStamp: null,
    publicationRedirectRevision: null,
    chats: [botRecord, pushed],
  });

  function mountTask() {
    botsListState.starters = { "th-anchor": OWNER };
    mountBotsList([liveBot]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Expected a mounted task");
    return handle;
  }

  it.each(["stream-first", "parsed-list-1.13-first"] as const)(
    "lists the same anchored thread after a %s load",
    (order) => {
      const warm = mountTask().store;
      act(() => {
        if (order === "stream-first") {
          warm.getState().applyChatRecords([botRecord], null);
          warm.getState().applyChatRecordDeltas([
            {
              kind: "upsert",
              epicId: EPIC_ID,
              record: streamThread,
            },
          ]);
        } else {
          if (list113.kind !== "snapshot")
            throw new Error("Expected a snapshot");
          warm.getState().applyChatRecords(list113.chats, null);
        }
        const fence = warm.getState().peekChatIngestSeq();
        warm.getState().applyChatRecords(currentList, fence);
      });

      const row = warm.getState().chats.byId["th-anchor"];
      expect(screen.queryAllByTestId("task-panel-thread-row")).toHaveLength(1);
      expect(row).toMatchObject({
        title: "Held thread",
        updatedAt: 19,
        anchorMessageId: "m",
        anchorAt: 0,
        threadOf: "botA",
        userId: OWNER,
        hostId: HOST,
        docResident: false,
      });
      expect(row.firstMessageAt).toBeNull();
    },
  );

  it("completes a sparse positive registry thread at the same revision", () => {
    const warm = mountTask().store;
    act(() => {
      if (
        positiveSparseList.kind !== "snapshot" ||
        positiveCompleteList.kind !== "snapshot"
      )
        throw new Error("Expected snapshots");
      warm.getState().applyChatRecords(positiveSparseList.chats, null);
      const fence = warm.getState().peekChatIngestSeq();
      warm.getState().applyChatRecords(positiveCompleteList.chats, fence);
    });

    const row = warm.getState().chats.byId["th-anchor"];
    expect(screen.queryAllByTestId("task-panel-thread-row")).toHaveLength(1);
    expect(row).toMatchObject({
      title: "Held thread",
      updatedAt: 19,
      anchorMessageId: "m",
      anchorAt: 0,
      threadOf: "botA",
      userId: OWNER,
      hostId: HOST,
      docResident: false,
    });
    expect(row.firstMessageAt).toBeUndefined();
  });

  it("lists the same registry row in a fresh record table", () => {
    const fresh = mountTask().store;
    act(() => {
      fresh
        .getState()
        .applyChatRecords(currentList, fresh.getState().peekChatIngestSeq());
    });

    expect(screen.queryAllByTestId("task-panel-thread-row")).toHaveLength(1);
    expect(fresh.getState().chats.byId["th-anchor"]).toMatchObject({
      title: "Registry thread",
      updatedAt: 20,
      firstMessageAt: null,
      anchorMessageId: "m",
      anchorAt: 0,
      threadOf: "botA",
      userId: OWNER,
      hostId: HOST,
      docResident: false,
    });
  });

  it("lists a teammate's bot and none of its workers", () => {
    const TB = cloudRow({ chatId: "tb", kind: "bot", parentId: null });
    const TW = cloudRow({ chatId: "tw", kind: "agent", parentId: "tb" });
    setCloudChats([TB, TW]);
    botsListState.teammates = [teammateBot(TB)];
    mountBotsList([bot("botA", 900), worker("w1", "botA", 800)]);

    expect(screen.getAllByTestId("task-panel-teammate-bot-row")).toHaveLength(
      1,
    );
    expect(screen.getByText("Cloud tb.")).toBeTruthy();
    expect(screen.queryByText("Cloud tw.")).toBeNull();
    expect(botRowIds()).toEqual(["botA"]);
  });

  it("nests a thread the person started under its bot and not one another person started", () => {
    botsListState.starters = { "th-mine": OWNER, "th-theirs": "teammate-1" };
    mountBotsList([
      bot("botA", 900),
      thread("th-mine", "botA", 800),
      thread("th-theirs", "botA", 700),
    ]);

    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .map((row) => row.textContent),
    ).toEqual([expect.stringContaining("Thread th-mine")]);
    expect(screen.queryByText("Thread th-theirs")).toBeNull();
  });

  it("draws nested threads in tree order and keeps each row addressable", () => {
    botsListState.origins = { "th-child": "th-parent" };
    mountBotsList([
      bot("botA", 900),
      startedThread("th-parent", "botA", 700, 700),
      startedThread("th-sibling", "botA", 800, 800),
      startedThread("th-child", "botA", 900, 900),
    ]);

    const rows = screen.getAllByTestId("task-panel-thread-row");
    expect(
      rows
        .filter((row) => row.hasAttribute("data-sidebar-node-id"))
        .map((row) => row.getAttribute("data-sidebar-node-id")),
    ).toEqual(["th-parent", "th-child", "th-sibling"]);
    const row = (id: string): HTMLElement => {
      const found = rows.find(
        (candidate) => candidate.getAttribute("data-sidebar-node-id") === id,
      );
      if (found === undefined) throw new Error(`missing thread row ${id}`);
      return found;
    };
    const firstRow = row("th-parent");
    const childRow = row("th-child");
    const laterRow = row("th-sibling");
    expect(
      threadPlace(childRow).classList.contains("ps-(--thread-indent)"),
    ).toBe(true);
    expect(threadElbow(firstRow).classList.contains("before:-top-0.75")).toBe(
      true,
    );
    expect(threadElbow(laterRow).classList.contains("before:-top-6")).toBe(
      true,
    );
    expect(
      threadElbow(laterRow).classList.contains("pointer-coarse:before:-top-8"),
    ).toBe(true);
    expect(
      threadPlace(childRow).style.getPropertyValue("--thread-indent"),
    ).toBe("calc(var(--spacing) * 6.75)");
  });

  it("keeps focus and node identity on a thread across reveal", () => {
    botsListState.origins = {
      "th-middle": "th-root",
      "th-deep": "th-middle",
    };
    mountBotsList([
      bot("botA", 900),
      thread("th-root", "botA", 800),
      thread("th-middle", "botA", 700),
      thread("th-deep", "botA", 600),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);

    const deepRow = screen
      .getAllByTestId("task-panel-thread-row")
      .find((row) => row.getAttribute("data-sidebar-node-id") === "th-deep");
    if (deepRow === undefined) throw new Error("no deep thread row");
    act(() => deepRow.focus());
    expect(document.activeElement).toBe(deepRow);

    act(() => {
      revealChatInTaskPanel(handle, botsListState.tabId, {
        kind: "chat",
        id: "th-deep",
        hostId: HOST,
        userId: OWNER,
        published: false,
      });
    });
    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .find((row) => row.getAttribute("data-sidebar-node-id") === "th-deep"),
    ).toBe(deepRow);
    expect(
      document
        .querySelector('[data-sidebar-reveal-highlighted="true"]')
        ?.getAttribute("data-sidebar-node-id"),
    ).toBe("th-deep");
    expect(document.activeElement).toBe(deepRow);
  });

  it("reveals an offscreen depth-three thread across My threads and search", async () => {
    taskPanelLayout.setViewport(240);
    botsListState.starters = {
      "th-root": OWNER,
      "th-middle": OWNER,
      "th-deep": "teammate-1",
    };
    botsListState.origins = {
      "th-middle": "th-root",
      "th-deep": "th-middle",
    };
    mountBotsList([
      ...Array.from({ length: 40 }, (_, index) =>
        bot(`filler-${String(index).padStart(2, "0")}`, 100 + index),
      ),
      botWithStart("botA", 1, 2),
      thread("th-root", "botA", 800),
      thread("th-middle", "botA", 700),
      thread("th-deep", "botA", 600),
      botWithStart("bot-trailing", 3, 3),
    ]);
    taskPanelLayout.scrollTo(0);
    expect(
      screen
        .queryAllByTestId("task-panel-thread-row")
        .some((row) => row.getAttribute("data-sidebar-node-id") === "th-deep"),
    ).toBe(false);

    const user = userEvent.setup();
    const search = screen.getByTestId("task-panel-bots-search-input");
    await user.type(search, "no matching bot");
    expect(search).toHaveProperty("value", "no matching bot");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => {
      revealChatInTaskPanel(handle, botsListState.tabId, {
        kind: "chat",
        id: "th-deep",
        hostId: HOST,
        userId: OWNER,
        published: false,
      });
    });

    expect(
      useTaskPanelStore.getState().threadFilterByTabId[botsListState.tabId],
    ).toBe("all");
    expect(search).toHaveProperty("value", "");
    expect(taskPanelLayout.scrollRequests().some((offset) => offset > 0)).toBe(
      true,
    );
    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .find((row) => row.getAttribute("data-sidebar-node-id") === "th-deep")
        ?.getAttribute("data-sidebar-node-id"),
    ).toBe("th-deep");
    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .find((row) => row.getAttribute("data-sidebar-node-id") === "th-deep")
        ?.getAttribute("data-sidebar-reveal-highlighted"),
    ).toBe("true");
  });

  it("keeps focus on a thread when its source arrives and the row nests under it", () => {
    botsListState.origins = { "th-child": "th-late-source" };
    mountBotsList([bot("botA", 900), thread("th-child", "botA", 700)]);
    const child = screen.getByTestId("task-panel-thread-row");
    act(() => child.focus());
    expect(document.activeElement).toBe(child);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);

    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          allIds: [...state.chats.allIds, "th-late-source"],
          byId: {
            ...state.chats.byId,
            "th-late-source": thread("th-late-source", "botA", 600),
          },
        },
      }));
    });

    const rows = screen.getAllByTestId("task-panel-thread-row");
    expect(
      rows
        .filter((row) => row.hasAttribute("data-sidebar-node-id"))
        .map((row) => row.getAttribute("data-sidebar-node-id")),
    ).toEqual(["th-late-source", "th-child"]);
    const movedChild = rows.find(
      (row) => row.getAttribute("data-sidebar-node-id") === "th-child",
    );
    expect(movedChild).toBe(child);
    expect(document.activeElement).toBe(child);
    expect(threadPlace(child).classList.contains("ps-(--thread-indent)")).toBe(
      true,
    );
    expect(threadPlace(child).style.getPropertyValue("--thread-indent")).toBe(
      "calc(var(--spacing) * 6.75)",
    );
  });

  it("lists a thread with an empty title as New thread, with or without an anchor message", () => {
    mountBotsList([
      bot("botA", 900),
      { ...thread("th-fresh", "botA", 800), title: "" },
      {
        ...thread("th-anchored", "botA", 700),
        title: "",
        anchorMessageId: "m1",
      },
    ]);

    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .map((row) => row.textContent),
    ).toEqual([
      expect.stringContaining("New thread"),
      expect.stringContaining("New thread"),
    ]);
  });

  it("keeps today's flat thread rows free of indentation styles and rails", () => {
    mountBotsList([
      bot("botA", 900),
      thread("th1", "botA", 800),
      thread("th2", "botA", 700),
    ]);

    const rows = screen.getAllByTestId("task-panel-thread-row");
    expect(rows.map((row) => row.getAttribute("data-sidebar-node-id"))).toEqual(
      ["th1", "th2"],
    );
    for (const [index, row] of rows.entries()) {
      const wrapper = threadPlace(row);
      expect(wrapper.getAttribute("style")).toBeNull();
      expect(wrapper.classList.contains("ps-(--thread-indent)")).toBe(false);
      expect(wrapper.classList.contains("ms-5.5")).toBe(true);
      expect(wrapper.classList.contains("me-1.5")).toBe(true);
      expect(row.classList.contains("text-start")).toBe(true);
      const elbow = threadElbow(row);
      expect(elbow.classList.contains("before:-top-0.75")).toBe(index === 0);
      expect(elbow.classList.contains("pointer-coarse:before:-top-0.75")).toBe(
        index === 0,
      );
      expect(elbow.classList.contains("before:-top-6")).toBe(index !== 0);
      expect(elbow.classList.contains("pointer-coarse:before:-top-8")).toBe(
        index !== 0,
      );
    }
    expect(
      screen
        .getByTestId("task-panel-bots")
        .querySelectorAll('span[aria-hidden][class*="border-s"]'),
    ).toHaveLength(0);
  });

  it("leads a thread row with the thread mark", () => {
    mountBotsList(SEED);

    expect(
      within(screen.getByTestId("task-panel-thread-row")).getByTestId(
        "thread-mark",
      ),
    ).toBeTruthy();
  });

  it("marks an external thread row in Bots with its provider", () => {
    botsListState.starters = { "th-ext": OWNER };
    mountBotsList([
      bot("botA", 900),
      chatProjection("th-ext", {
        title: "Thread th-ext",
        userId: OWNER,
        hostId: HOST,
        chatKind: "thread",
        threadOf: "botA",
        parentId: "botA",
        updatedAt: 800,
        createdAt: 1,
        external: {
          provider: "slack",
          conversationId: "C1",
          title: "Release channel",
          url: null,
        },
      }),
    ]);

    const row = screen.getByTestId("task-panel-thread-row");
    expect(within(row).getByRole("img", { name: "Slack" })).toBeTruthy();
  });

  it("omits a thread whose parent bot has a different known owner under All threads, while keeping one on another host and a legacy null-authority thread", () => {
    mountBotsList([
      bot("botA", 900),
      chatProjection("th-moved", {
        title: "Thread th-moved",
        userId: OWNER,
        hostId: "other-host",
        chatKind: "thread",
        threadOf: "botA",
        parentId: "botA",
        updatedAt: 850,
        createdAt: 1,
      }),
      chatProjection("th-wrong-owner", {
        title: "Thread th-wrong-owner",
        userId: "other-user",
        hostId: HOST,
        chatKind: "thread",
        threadOf: "botA",
        parentId: "botA",
        updatedAt: 840,
        createdAt: 1,
      }),
      chatProjection("th-legacy", {
        title: "Thread th-legacy",
        userId: null,
        hostId: null,
        chatKind: "thread",
        threadOf: "botA",
        parentId: "botA",
        updatedAt: 830,
        createdAt: 1,
      }),
    ]);

    act(() => {
      useTaskPanelStore.getState().setThreadFilter(botsListState.tabId, "all");
    });

    expect(threadTitles().sort()).toEqual([
      "Thread th-legacy",
      "Thread th-moved",
    ]);
  });

  it("lights my thread row only for my own tile, not another owner's live or published tile sharing its id", () => {
    mountBotsList([bot("botA", 900), thread("th1", "botA", 760)]);
    const tabId = botsListState.tabId;

    const openAndCheck = (
      tile: EpicCanvasTileRef,
      expectedLit: boolean,
    ): void => {
      act(() => {
        useEpicCanvasStore.getState().openTileInTab(tabId, tile);
      });
      const row = screen.getByTestId("task-panel-thread-row");
      expect(row.classList.contains("bg-foreground/6")).toBe(expectedLit);
    };

    openAndCheck(
      {
        ...makeOpenableNodeRef({
          id: "th1",
          instanceId: "other-live",
          type: "chat",
          name: "Other owner live",
          hostId: "other-host",
        }),
        ownerUserId: "teammate-1",
      },
      false,
    );

    openAndCheck(
      makePublishedChatTileRef({
        taskId: EPIC_ID,
        chatId: "th1",
        ownerUserId: "teammate-1",
        ownerHostId: "other-host",
        name: "Other owner published",
        hostId: HOST,
      }),
      false,
    );

    openAndCheck(
      {
        ...makeOpenableNodeRef({
          id: "th1",
          instanceId: "my-live",
          type: "chat",
          name: "My live",
          hostId: HOST,
        }),
        ownerUserId: OWNER,
      },
      true,
    );
  });
});

describe("Show archived", () => {
  const ARCHIVED = [
    ...SEED,
    archived(worker("aw", "botA", 100)),
    archived(bot("botZ", 50)),
    archived(worker("zw", "botZ", 40)),
  ];

  it("lists an archived bot, with Restore and no archived worker, only while it is on", async () => {
    mountBotsList(ARCHIVED);
    expect(headings()).toEqual([]);

    setShowArchived(true);

    expect(headings()).toEqual([]);
    const archivedRow = screen.getByTestId("task-panel-archived-bot-row");
    expect(archivedRow.getAttribute("data-chat-id")).toBe("botZ");
    expect(archivedRow.textContent).toContain("0 threads");
    expect(archivedRow.textContent).not.toMatch(/worker/i);
    noWorkerIsDrawn();

    await userEvent
      .setup()
      .click(within(archivedRow).getByRole("button", { name: "Restore" }));
    expect(archiveChats.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        archived: false,
        chats: [expect.objectContaining({ chatId: "botZ" })],
      }),
    );

    setShowArchived(false);
    expect(headings()).toEqual([]);
  });

  describe("a Restore whose list turns partial while it is out", () => {
    const WHOLE_GROUP = [
      ...SEED,
      archived(bot("botZ", 50)),
      archived(thread("zt", "botZ", 45)),
      archived(worker("zw", "botZ", 40)),
    ];

    /** A restore call the test settles itself. */
    function holdNextRestore(): (result: unknown) => void {
      let release: (result: unknown) => void = () => undefined;
      archiveChats.mutateAsync.mockImplementationOnce(
        () =>
          new Promise<unknown>((resolve) => {
            release = resolve;
          }),
      );
      return (result) => release(result);
    }

    /** The panel's session turns to a partial list, as a reconnect can leave it. */
    function turnPartial(): void {
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
      act(() => {
        handle.store.getState().requestChatListCoverage("unarchived", HOST);
      });
    }

    /** Clicks the bot's Restore and returns once its mutation is out. */
    async function pressRestore(queryClient: QueryClient): Promise<void> {
      const row = screen.getByTestId("task-panel-archived-bot-row");
      fireEvent.click(within(row).getByRole("button", { name: "Restore" }));
      await waitFor(() => expect(queryClient.isMutating()).toBe(1));
    }

    it("sends no thread or worker restore after the bot's own restore succeeds", async () => {
      const { queryClient } = mountBotsList(WHOLE_GROUP);
      setShowArchived(true);
      const release = holdNextRestore();
      await pressRestore(queryClient);
      await waitFor(() =>
        expect(archiveChats.mutateAsync).toHaveBeenCalledTimes(1),
      );

      turnPartial();
      release([{ status: "fulfilled" }]);
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));

      expect(archiveChats.mutateAsync).toHaveBeenCalledTimes(1);
      expect(archiveChats.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          chats: [expect.objectContaining({ chatId: "botZ" })],
        }),
      );
      expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    });

    it("sends no worker restore after the threads' restore succeeds", async () => {
      const { queryClient } = mountBotsList(WHOLE_GROUP);
      setShowArchived(true);
      archiveChats.mutateAsync.mockResolvedValueOnce([{ status: "fulfilled" }]);
      const release = holdNextRestore();
      await pressRestore(queryClient);
      await waitFor(() =>
        expect(archiveChats.mutateAsync).toHaveBeenCalledTimes(2),
      );
      expect(archiveChats.mutateAsync).toHaveBeenLastCalledWith(
        expect.objectContaining({
          chats: [expect.objectContaining({ chatId: "zt" })],
        }),
      );

      turnPartial();
      release([{ status: "fulfilled" }]);
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));

      expect(archiveChats.mutateAsync).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    });
  });

  it("restores each archived thread on its own host", async () => {
    const moved = (id: string, botId: string) => ({
      ...archived(thread(id, botId, 60)),
      hostId: "other-host",
    });
    mountBotsList([
      ...SEED,
      moved("th-a-moved", "botA"),
      archived(bot("botZ", 50)),
      moved("th-z-moved", "botZ"),
    ]);
    setShowArchived(true);
    const restoredChats = () =>
      archiveChats.mutateAsync.mock.calls.map(([input]) => input);
    const user = userEvent.setup();

    await user.click(
      within(screen.getByTestId("task-panel-archived-threads-row")).getByRole(
        "button",
        { name: "Restore" },
      ),
    );
    expect(restoredChats()).toEqual([
      expect.objectContaining({
        chats: [
          expect.objectContaining({
            chatId: "th-a-moved",
            hostId: "other-host",
          }),
        ],
      }),
    ]);

    archiveChats.mutateAsync.mockClear();
    await user.click(
      within(screen.getByTestId("task-panel-archived-bot-row")).getByRole(
        "button",
        { name: "Restore" },
      ),
    );
    expect(restoredChats()).toEqual([
      expect.objectContaining({
        chats: [expect.objectContaining({ chatId: "botZ", hostId: HOST })],
      }),
      expect.objectContaining({
        chats: [
          expect.objectContaining({
            chatId: "th-z-moved",
            hostId: "other-host",
          }),
        ],
      }),
    ]);
  });

  it("draws no Archived heading and no empty note while Show archived is on and none exist", () => {
    mountBotsList(SEED);
    setShowArchived(true);

    expect(headings()).toEqual([]);
    expect(screen.queryByText("No archived bots.")).toBeNull();
    expect(screen.queryByTestId("task-panel-archived-threads-row")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Show more threads for / }),
    ).toBeNull();
    expect(screen.queryAllByTestId("task-panel-archived-bot-row")).toEqual([]);
    expect(botRowIds()).toEqual(["botA", "botB"]);
  });

  it("reads a stored Archived only as Show archived on, keeping the saved choice", () => {
    mountBotsList(ARCHIVED);

    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Archived);
    });

    expect(headings()).toEqual([]);
    expect(
      screen.getByTestId("task-panel-archived-bot-row").dataset.chatId,
    ).toBe("botZ");
    expect(botRowIds()).toEqual(["botA", "botB"]);
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.Archived);
  });
});

describe("the Bots filter menu", () => {
  const trigger = (): HTMLElement =>
    screen.getByTestId("task-panel-bots-filter");

  async function openMenu(): Promise<UserEvent> {
    const user = userEvent.setup();
    await user.click(trigger());
    return user;
  }

  async function chooseStatus(
    user: UserEvent,
    status: "Needs you" | "Failed" | "Unread",
  ): Promise<void> {
    await user.click(
      screen.getByRole("menuitemcheckbox", {
        name: new RegExp(`^${status} ·`),
      }),
    );
  }

  it("shares one status selection between the filter badge and menu, leaving archive visibility alone", async () => {
    botsListState.unreadReplies = new Set(["botA"]);
    mountBotsList(SEED);
    const filter = trigger();
    expect(filter.getAttribute("aria-label")).toBe("Filter bots");
    const user = await openMenu();
    expect(
      await screen.findByRole("menuitemcheckbox", {
        name: "Unread · 1",
        checked: false,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("menuitemcheckbox", {
        name: "Show archived",
        checked: false,
      }),
    ).toBeTruthy();
    await chooseStatus(user, "Unread");
    expect(botRowIds()).toEqual(["botA"]);
    expect(filter.getAttribute("aria-label")).toBe(
      "Filter bots, 1 filter active",
    );
    await chooseStatus(user, "Unread");
    expect(botRowIds()).toContain("botB");
    expect(filter.getAttribute("aria-label")).toBe("Filter bots");
  });

  it("counts a status with All threads and Show archived in the filter name and badge", async () => {
    botsListState.unreadReplies = new Set(["botA"]);
    mountBotsList(SEED);
    const filter = trigger();
    expect(filter.getAttribute("aria-label")).toBe("Filter bots");
    expect(filter.textContent).toBe("");
    const user = await openMenu();
    await chooseStatus(user, "Unread");
    expect(filter.textContent).toBe("1");
    expect(filter.getAttribute("aria-label")).toBe(
      "Filter bots, 1 filter active",
    );
    expect(
      screen
        .getByRole("menuitemradio", { name: "My threads" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await user.click(
      screen.getByRole("menuitemradio", { name: "All threads" }),
    );
    expect(filter.textContent).toBe("2");
    expect(filter.getAttribute("aria-label")).toBe(
      "Filter bots, 2 filters active",
    );
    await user.click(screen.getByRole("menuitemradio", { name: "My threads" }));
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    expect(filter.textContent).toBe("2");
    expect(filter.getAttribute("aria-label")).toBe(
      "Filter bots, 2 filters active",
    );
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    await user.click(
      screen.getByRole("menuitemradio", { name: "All threads" }),
    );
    expect(filter.textContent).toBe("2");
    expect(filter.getAttribute("aria-label")).toBe(
      "Filter bots, 2 filters active",
    );
  });

  it("returns focus to the filter, pressed without focus, when its menu closes on Escape", async () => {
    mountBotsList(SEED);
    const search = screen.getByTestId("task-panel-bots-search-input");
    act(() => search.focus());
    expect(document.activeElement).toBe(search);
    fireEvent.pointerDown(trigger(), { button: 0 });
    await screen.findByRole("menu");
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  it("lists My threads and All threads above Show archived, and no retired worker items", async () => {
    mountBotsList(SEED);
    await openMenu();

    const myThreads = await screen.findByRole("menuitemradio", {
      name: "My threads",
    });
    const allThreads = screen.getByRole("menuitemradio", {
      name: "All threads",
    });
    const showArchived = screen.getByRole("menuitemcheckbox", {
      name: "Show archived",
    });
    expect(myThreads.getAttribute("aria-checked")).toBe("true");
    expect(allThreads.getAttribute("aria-checked")).toBe("false");
    expect(
      allThreads.compareDocumentPosition(showArchived) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent),
    ).toEqual(["Show archived"]);
    expect(
      screen.queryByRole("menuitemcheckbox", { name: "Show workers" }),
    ).toBeNull();
    expect(
      screen.queryByRole("menuitemcheckbox", { name: "Working only" }),
    ).toBeNull();
  });

  it("writes My threads and All threads to the store and counts All threads in the badge", async () => {
    mountBotsList(SEED);
    expect(trigger().textContent).toBe("");
    const user = await openMenu();

    await user.click(
      await screen.findByRole("menuitemradio", { name: "All threads" }),
    );
    expect(
      useTaskPanelStore.getState().threadFilterByTabId[botsListState.tabId],
    ).toBe("all");
    expect(trigger().textContent).toBe("1");

    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    expect(trigger().textContent).toBe("2");

    await user.click(screen.getByRole("menuitemradio", { name: "My threads" }));
    expect(
      useTaskPanelStore.getState().threadFilterByTabId[botsListState.tabId],
    ).toBe("mine");
    expect(trigger().textContent).toBe("1");
  });

  it("offers the same My threads / All threads radio pair and badge in BotsRailFilter", async () => {
    const railTabId = "rail-tab-1";
    render(
      <TooltipProvider>
        <BotsRailFilter epicId={EPIC_ID} tabId={railTabId} />
      </TooltipProvider>,
    );
    expect(trigger().textContent).toBe("");

    const user = await openMenu();
    await user.click(
      await screen.findByRole("menuitemradio", { name: "All threads" }),
    );
    expect(useTaskPanelStore.getState().threadFilterByTabId[railTabId]).toBe(
      "all",
    );
    expect(trigger().textContent).toBe("1");
  });

  it("writes Show archived to the store and lists the archived bots", async () => {
    mountBotsList([...SEED, archived(bot("botZ", 50))]);
    const user = await openMenu();

    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.All);
    expect(
      screen.getByTestId("task-panel-archived-bot-row").dataset.chatId,
    ).toBe("botZ");

    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).not.toBe(CHAT_ARCHIVE_VISIBILITY.All);
    expect(headings()).toEqual([]);
  });

  it("shows no badge with Show archived off, and counts it once on", () => {
    mountBotsList(SEED);
    expect(trigger().textContent).toBe("");

    setShowArchived(true);

    expect(trigger().textContent).toBe("1");
  });

  it("counts a stored Archived only as the one option on, and a stored workers view as none", async () => {
    await loadStoredBlob({
      workersView: { showWorkers: true, workingOnly: true },
      archiveView: CHAT_ARCHIVE_VISIBILITY.Unarchived,
    });
    mountBotsList(SEED);
    expect(trigger().textContent).toBe("");

    await loadStoredBlob({
      workersView: { showWorkers: true, workingOnly: true },
      archiveView: CHAT_ARCHIVE_VISIBILITY.Archived,
    });

    expect(trigger().textContent).toBe("1");
  });

  it("checks Show archived for a stored Archived only", async () => {
    await loadStoredBlob({
      workersView: null,
      archiveView: CHAT_ARCHIVE_VISIBILITY.Archived,
    });
    mountBotsList(SEED);
    await openMenu();

    const item = await screen.findByRole("menuitemcheckbox", {
      name: "Show archived",
    });
    expect(item.getAttribute("aria-checked")).toBe("true");
  });
});

describe("the Bots panel in the phone's drawer", () => {
  beforeEach(() => {
    botsListState.inDrawer = true;
  });

  it("draws the filter beside the Bots heading", () => {
    mountBotsList(SEED);

    const filter = screen.getByTestId("task-panel-bots-filter");
    const heading = screen.getByText("Bots", { exact: true });
    expect(heading.parentElement?.contains(filter)).toBe(true);
  });

  it("shows the same filter badge and name in the phone drawer", async () => {
    botsListState.unreadReplies = new Set(["botA"]);
    mountBotsList(SEED);
    const filter = screen.getByTestId("task-panel-bots-filter");
    expect(filter.textContent).toBe("");
    expect(filter.getAttribute("aria-label")).toBe("Filter bots");
    const user = userEvent.setup();
    await user.click(filter);
    await screen.findByRole("menu");
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Unread · 1" }),
    );
    expect(filter.textContent).toBe("1");
    expect(filter.getAttribute("aria-label")).toBe(
      "Filter bots, 1 filter active",
    );
  });

  it("draws no worker row in the drawer, with a failed worker in the task", () => {
    botsListState.unreadFailures = new Set(["w2x"]);
    mountBotsList(SEED);

    expect(botRowIds()).toEqual(["botA", "botB"]);
    noWorkerIsDrawn();
  });

  it("draws nested rows in tree order with indentation capped at level two", () => {
    botsListState.origins = {
      "th-child": "th-parent",
      "th-grandchild": "th-child",
      "th-great-grandchild": "th-grandchild",
    };
    mountBotsList([
      bot("botA", 900),
      startedThread("th-parent", "botA", 700, 700),
      startedThread("th-sibling", "botA", 800, 800),
      startedThread("th-child", "botA", 900, 900),
      startedThread("th-grandchild", "botA", 600, 600),
      startedThread("th-great-grandchild", "botA", 500, 500),
    ]);

    const rows = screen.getAllByTestId("task-panel-thread-row");
    expect(rows.map((row) => row.getAttribute("data-sidebar-node-id"))).toEqual(
      [
        "th-parent",
        "th-child",
        "th-grandchild",
        "th-great-grandchild",
        "th-sibling",
      ],
    );
    const indent = "calc(var(--spacing) * 6.75)";
    for (const [index, row] of rows.entries()) {
      expect(threadPlace(row).style.getPropertyValue("--thread-indent")).toBe(
        index === 0 || index === 4 ? "" : indent,
      );
    }
    for (const row of rows.slice(2, 4)) {
      expect(threadElbow(row).classList.contains("before:-top-0.75")).toBe(
        false,
      );
    }
    const rails = rows.flatMap((row) =>
      Array.from(
        threadPlace(row).querySelectorAll<HTMLElement>(
          'span[aria-hidden][class*="border-s"]',
        ),
      ),
    );
    expect(rails.length).toBeGreaterThan(0);
    expect(
      rails.every(
        (rail) =>
          rail.style.getPropertyValue("--thread-rail") ===
          "calc(var(--spacing) * 0)",
      ),
    ).toBe(true);
  });

  it("places a child under the bot when its source is archived", () => {
    botsListState.origins = { "th-child": "th-archived-source" };
    mountBotsList([
      bot("botA", 900),
      archived(thread("th-archived-source", "botA", 800)),
      startedThread("th-child", "botA", 700, 700),
    ]);

    const child = screen.getByTestId("task-panel-thread-row");
    expect(child.getAttribute("data-sidebar-node-id")).toBe("th-child");
    expect(threadPlace(child).getAttribute("style")).toBeNull();
  });

  it("keeps today's order and classes when no thread has an origin", () => {
    mountBotsList([
      bot("botA", 900),
      startedThread("th-later", "botA", 700, 700),
      startedThread("th-earlier", "botA", 600, 600),
    ]);

    const rows = screen.getAllByTestId("task-panel-thread-row");
    expect(rows.map((row) => row.getAttribute("data-sidebar-node-id"))).toEqual(
      ["th-later", "th-earlier"],
    );
    for (const [index, row] of rows.entries()) {
      expect(threadPlace(row).getAttribute("style")).toBeNull();
      expect(threadPlace(row).classList.contains("ps-(--thread-indent)")).toBe(
        false,
      );
      expect(threadElbow(row).classList.contains("before:-top-6")).toBe(
        index !== 0,
      );
      expect(
        threadElbow(row).classList.contains("pointer-coarse:before:-top-8"),
      ).toBe(index !== 0);
    }
  });
});

describe("a bot's threads, newest started first", () => {
  /** Started first and active last, started last and quiet, and between. */
  const THREADS = [
    bot("botA", 900),
    threadStarted("th-first", 100, 900),
    threadStarted("th-last", 300, 100),
    threadStarted("th-between", 200, 500),
  ];

  function threadStarted(id: string, createdAt: number, updatedAt: number) {
    return chatProjection(id, {
      title: `Thread ${id}`,
      userId: OWNER,
      hostId: HOST,
      chatKind: "thread",
      threadOf: "botA",
      parentId: "botA",
      createdAt,
      updatedAt,
    });
  }

  function rowTitles(testId: string): string[] {
    return screen
      .getAllByTestId(testId)
      .map((row) => row.textContent)
      .map((text) => /Thread th-[a-z]+/.exec(text)?.[0] ?? text);
  }

  it("lists the threads the person started under their bot by when each was started", () => {
    mountBotsList(THREADS);

    expect(rowTitles("task-panel-thread-row")).toEqual([
      "Thread th-last",
      "Thread th-between",
      "Thread th-first",
    ]);
  });
});

/** A teammate's cloud row of the fixture task. */
function cloudRow(input: {
  readonly chatId: string;
  readonly kind: "bot" | "agent" | "thread";
  readonly parentId: string | null;
}): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: EPIC_ID,
      chatId: input.chatId,
      ownerUserId: "dana-user",
    },
    ownerHostId: "dana-host",
    createdAt: 100,
    visibility: "task",
    title: `Cloud ${input.chatId}.`,
    isTitleEditedByUser: false,
    parentChatId: input.parentId,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 500,
    headSha256: null,
    publishedAt: 500,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    chatKind: input.kind,
  };
}

function teammateBot(chat: CloudChatSummaryV13): TeammateTaskBot {
  return {
    key: cloudChatRowKey(chat.identity),
    chat,
    unlabelled: false,
    threads: [],
  };
}

describe("a reveal in the Bots panel", () => {
  function localRow(id: string): PanelRowRef {
    return {
      kind: "chat",
      id,
      hostId: HOST,
      userId: OWNER,
      published: false,
    };
  }

  it("highlights the task's own bot, not a teammate's worker with the same chat id", () => {
    const TB = cloudRow({ chatId: "tb", kind: "bot", parentId: null });
    const SAME_ID = cloudRow({
      chatId: "botB",
      kind: "agent",
      parentId: "tb",
    });
    setCloudChats([TB, SAME_ID]);
    botsListState.teammates = [teammateBot(TB)];
    mountBotsList(SEED);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);

    act(() => {
      revealChatInTaskPanel(handle, botsListState.tabId, localRow("botB"));
    });

    const highlighted = document.querySelectorAll(
      '[data-sidebar-reveal-highlighted="true"]',
    );
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0].getAttribute("data-sidebar-node-id")).toBe("botB");
    expect(highlighted[0].getAttribute("data-testid")).toBe(
      "task-panel-bot-row",
    );
  });

  it("reveals and highlights a thread row in Bots by data-sidebar-node-id, switching to All threads for someone else's thread", () => {
    botsListState.starters = { th1: "teammate-1" };
    mountBotsList(SEED);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);

    expect(screen.queryByTestId("task-panel-thread-row")).toBeNull();

    act(() => {
      revealChatInTaskPanel(handle, botsListState.tabId, localRow("th1"));
    });

    const highlighted = document.querySelectorAll(
      '[data-sidebar-reveal-highlighted="true"]',
    );
    expect(highlighted).toHaveLength(1);
    expect(highlighted[0].getAttribute("data-sidebar-node-id")).toBe("th1");
    expect(highlighted[0].getAttribute("data-testid")).toBe(
      "task-panel-thread-row",
    );
  });
});

describe("a bot's row reads what happens under it, with Show archived off and on", () => {
  describe.each([
    ["off", false],
    ["on", true],
  ] as const)("with Show archived %s", (_name, archivedShown) => {
    beforeEach(() => {
      if (archivedShown) setShowArchived(true);
    });

    it("keeps a working worker of a thread on the thread row, leaving the bot Idle", () => {
      mountBotsList(SEED);
      setWorking(["w3"]);

      const row = botRow("botA");
      expect(within(row).getByTestId("bot-activity-word").textContent).toMatch(
        /^Idle/,
      );
      expect(row.textContent).not.toMatch(/worker/i);
      const threadRow = screen.getByTestId("task-panel-thread-row");
      expect(
        within(threadRow).getByTestId("thread-working-glyph"),
      ).toBeTruthy();
      expect(
        within(botRow("botB")).getByTestId("bot-activity-word").textContent,
      ).toMatch(/^Idle/);
    });

    it("says Waiting while a direct worker only works in the background", () => {
      mountBotsList(SEED);
      setBackground(["w2x"]);

      const marks = within(botRow("botA")).getByTestId("bot-state-marks");
      expect(marks.getAttribute("data-bot-activity")).toBe("waiting");
      expect(marks.querySelector(".working-dots")).toBeNull();
      expect(within(marks).getByTestId("bot-activity-word").textContent).toBe(
        "Waiting",
      );
    });

    it("keeps a waiting thread on the thread row, leaving the bot Idle", () => {
      mountBotsList(SEED);
      setBackground(["th1"]);

      expect(
        within(botRow("botA")).getByTestId("bot-activity-word").textContent,
      ).toMatch(/^Idle/);
      const threadRow = screen.getByTestId("task-panel-thread-row");
      expect(
        within(threadRow).getByTestId("thread-waiting-glyph"),
      ).toBeTruthy();
    });

    it("keeps a failed thread on the thread row, not on its working bot", () => {
      botsListState.unreadFailures = new Set(["th1"]);
      mountBotsList(SEED);
      setWorking(["w1"]);

      const row = botRow("botA");
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Working",
      );
      expect(failedChipsOn(row)).toBe(0);
      const threadRow = screen.getByTestId("task-panel-thread-row");
      expect(within(threadRow).getByTestId("thread-failed-glyph")).toBeTruthy();
    });

    it("marks an idle thread with an unread reply by its bold name alone, leaving the bot Idle", () => {
      botsListState.unreadReplies = new Set(["th1"]);
      mountBotsList(SEED);

      expect(
        within(botRow("botA")).getByTestId("bot-activity-word").textContent,
      ).toMatch(/^Idle/);
      const threadRow = screen.getByTestId("task-panel-thread-row");
      expect(threadRow.className).toContain(UNREAD_NAME_CLASS);
      expect(
        threadRow.querySelector(".lucide-message-square-check"),
      ).toBeNull();
    });

    it.each([
      ["directly under the bot", "w1"],
      ["under another worker", "w2x"],
    ])(
      "says Failed on a bot's row for a failed direct worker %s",
      (_where, id) => {
        botsListState.unreadFailures = new Set([id]);
        mountBotsList(SEED);

        expect(failedChipsOn(botRow("botA"))).toBe(1);
        expect(failedChipsOn(botRow("botB"))).toBe(0);
      },
    );

    it("shows Failed on the thread row for a failed worker under a thread, not on the bot", () => {
      botsListState.unreadFailures = new Set(["w3"]);
      mountBotsList(SEED);

      expect(failedChipsOn(botRow("botA"))).toBe(0);
      expect(failedChipsOn(botRow("botB"))).toBe(0);
      const threadRow = screen.getByTestId("task-panel-thread-row");
      expect(within(threadRow).getByTestId("thread-failed-glyph")).toBeTruthy();
    });

    it("says Failed on the thread's row, not the bot's, for a failed worker under the thread", () => {
      botsListState.unreadFailures = new Set(["w3"]);
      mountBotsList(SEED);

      expect(failedChipsOn(botRow("botA"))).toBe(0);
      expect(
        drawnByTestId(threadRow("th1"), "thread-failed-glyph"),
      ).toHaveLength(1);
    });

    it("says no Failed on a bot's row for an archived worker's failure", () => {
      botsListState.unreadFailures = new Set(["aw"]);
      mountBotsList([...SEED, archived(worker("aw", "botA", 100))]);

      expect(failedChipsOn(botRow("botA"))).toBe(0);
      noWorkerIsDrawn();
    });
  });

  it("reads a skippable reply as Idle only while Important only is chosen, and a must-read one as Replied in both", () => {
    botsListState.skippableReplies = new Set(["botA"]);
    botsListState.unreadReplies = new Set(["botB"]);
    mountBotsList(SEED);
    const highlight = (highlightUnread: HighlightUnread) => {
      act(() => {
        const { arrangement, setArrangement } = useLayoutStore.getState();
        setArrangement({ ...arrangement, highlightUnread });
      });
    };
    const reading = (id: string) => {
      const row = botRow(id);
      return {
        word: /^[A-Za-z]+/.exec(
          within(row).getByTestId("bot-activity-word").textContent,
        )?.[0],
        bar: row.querySelector(".bg-info") !== null,
        bold: within(row)
          .getByRole("button", { name: new RegExp(`^Bot ${id}`) })
          .className.includes(UNREAD_NAME_CLASS),
      };
    };
    const replied = { word: "Replied", bar: true, bold: true };
    const idle = { word: "Idle", bar: false, bold: false };

    expect(reading("botA")).toEqual(replied);
    expect(reading("botB")).toEqual(replied);
    highlight("worth-reading");
    expect(reading("botA")).toEqual(idle);
    expect(reading("botB")).toEqual(replied);
    highlight("all");
    expect(reading("botA")).toEqual(replied);
  });

  it("says no Failed on a bot's row once the worker's failure is read", () => {
    botsListState.unreadFailures = new Set(["w1"]);
    mountBotsList(SEED);
    expect(failedChipsOn(botRow("botA"))).toBe(1);
    cleanup();

    botsListState.unreadFailures = new Set();
    mountBotsList(SEED);
    expect(failedChipsOn(botRow("botA"))).toBe(0);
  });

  it("gives an archived bot's row its threads and no worker count", () => {
    setShowArchived(true);
    mountBotsList([
      ...SEED,
      archived(bot("botZ", 50)),
      archived(worker("zw", "botZ", 40)),
      archived(worker("zw2", "botZ", 30)),
      archived(thread("zt", "botZ", 20)),
    ]);

    const row = screen.getByTestId("task-panel-archived-bot-row");
    expect(row.textContent).toContain("1 thread");
    expect(row.textContent).not.toMatch(/worker/i);
  });
});

/** An archived bot; the higher its index, the earlier it was archived. */
function archivedBotAt(index: number) {
  return {
    ...bot(`ab-${String(index).padStart(2, "0")}`, 1),
    archivedAt: 1_000 - index,
  };
}

function archivedBotIdsOf(count: number): string[] {
  return Array.from({ length: count }, (_, index) => archivedBotAt(index).id);
}

/**
 * An archived thread of `parentId`, by when it was started and when it was
 * archived: the list orders by the first, the task's records by the second.
 */
function archivedThreadOf(
  parentId: string,
  id: string,
  startedAt: number,
  archivedAt: number,
) {
  return { ...thread(id, parentId, 1), createdAt: startedAt, archivedAt };
}

/**
 * Seven archived threads of `parentId`, listed newest started first as
 * t4, t6, t2, t7, t3 and then t1 and t5, which started together, so a page of
 * 3, 3 and 1 splits that tie. Their archive order differs from it.
 */
function sevenThreadsOf(parentId: string, suffix: string) {
  const started = [20, 50, 30, 80, 20, 60, 40];
  return started.map((startedAt, index) =>
    archivedThreadOf(
      parentId,
      `t${String(index + 1)}${suffix}`,
      startedAt,
      10 + index,
    ),
  );
}
const BY_START = ["t4", "t6", "t2", "t7", "t3", "t1", "t5"];

function requireButton(button: HTMLElement | null, what: string): HTMLElement {
  if (button === null) throw new Error(`no ${what}`);
  return button;
}

describe("Show archived pages the archived bots by scrolling", () => {
  const BOTS = Array.from({ length: 7 }, (_, index) => archivedBotAt(index));

  it("reveals 3 archived bots after the active ones, then 3 and 1 per downward scroll near the bottom, newest archived first", () => {
    overflowFirstPage();
    mountBotsList([...SEED, ...BOTS]);
    setShowArchived(true);

    expect(botRowIds()).toEqual(["botA", "botB"]);
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(PAGE));
    expect(chatIdsDrawn().indexOf("botB")).toBeLessThan(
      chatIdsDrawn().indexOf("ab-00"),
    );

    scrollPanelTo(36);
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(PAGE));

    scrollPanelToBottom();
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(2 * PAGE));

    scrollPanelTo(0);
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(2 * PAGE));

    scrollPanelToBottom();
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(7));
    scrollPanelToBottom();
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(7));

    setShowArchived(false);
    setShowArchived(true);
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(PAGE));
  });

  it("fills a list too short to scroll", () => {
    mountBotsList([...SEED, ...BOTS]);
    setShowArchived(true);
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(7));
  });
});

describe("Show archived pages a live bot's archived threads by pressing", () => {
  const WITH_THREADS = [...SEED, ...sevenThreadsOf("botA", "")];

  it("previews the 3 newest started, then 3 and 1 per Show more threads across a tie, below the live threads and above the count", async () => {
    mountBotsList([
      ...WITH_THREADS,
      archivedThreadOf("botB", "thread-b1", 5, 50),
      archivedThreadOf("botB", "thread-b2", 6, 51),
    ]);
    setShowArchived(true);
    const user = userEvent.setup();

    expect(archivedThreadIdsUnder("botA")).toEqual(BY_START.slice(0, 3));
    await user.click(
      requireButton(showMoreThreads("botA"), "Show more threads"),
    );
    expect(archivedThreadIdsUnder("botA")).toEqual(BY_START.slice(0, 6));
    await user.click(
      requireButton(showMoreThreads("botA"), "second Show more"),
    );
    expect(archivedThreadIdsUnder("botA")).toEqual(BY_START);
    expect(showMoreThreads("botA")).toBeNull();

    const kinds = rowsUnder("botA").map((row) =>
      ["thread-row", "archived-thread-row", "archived-threads-row"].find(
        (kind) =>
          row.querySelector(`[data-testid="task-panel-${kind}"]`) !== null,
      ),
    );
    expect(kinds).toEqual([
      "thread-row",
      ...BY_START.map(() => "archived-thread-row"),
      "archived-threads-row",
    ]);
    expect(
      screen.getAllByTestId("task-panel-archived-threads-row")[0].textContent,
    ).toContain("7 archived threads");

    expect(archivedThreadIdsUnder("botB")).toEqual(["thread-b2", "thread-b1"]);
    expect(showMoreThreads("botB")).toBeNull();
  });

  it("draws the same previews under My threads and All threads", () => {
    mountBotsList(WITH_THREADS);
    setShowArchived(true);

    act(() => {
      useTaskPanelStore.getState().setThreadFilter(botsListState.tabId, "all");
    });

    expect(archivedThreadIdsUnder("botA")).toEqual(BY_START.slice(0, 3));
  });

  it("moves the archived bots by a scroll and each bot's threads by its own press", async () => {
    // Keep both previews mounted after the first group grows.
    taskPanelLayout.setViewport(420);
    mountBotsList([
      ...WITH_THREADS,
      ...sevenThreadsOf("botB", "b"),
      ...Array.from({ length: 7 }, (_, index) => archivedBotAt(index)),
    ]);
    setShowArchived(true);

    scrollPanelToBottom();
    expect(archivedBotIds()).toEqual(archivedBotIdsOf(2 * PAGE));
    scrollPanelTo(0);
    expect(archivedThreadIdsUnder("botA")).toHaveLength(PAGE);
    expect(archivedThreadIdsUnder("botB")).toHaveLength(PAGE);

    await userEvent
      .setup()
      .click(
        requireButton(showMoreThreads("botA"), "Show more threads on botA"),
      );
    expect(archivedThreadIdsUnder("botA")).toHaveLength(2 * PAGE);
    expect(archivedThreadIdsUnder("botB")).toHaveLength(PAGE);
    scrollPanelToBottom();
    expect(archivedBotIds()).toHaveLength(7);
  });

  it("opens Show more threads from the keyboard", async () => {
    mountBotsList(WITH_THREADS);
    setShowArchived(true);
    const more = requireButton(showMoreThreads("botA"), "Show more threads");

    act(() => more.focus());
    await userEvent.setup().keyboard("{Enter}");

    expect(archivedThreadIdsUnder("botA")).toEqual(BY_START.slice(0, 6));
  });

  it("restores every archived thread from the group row, however few show", async () => {
    mountBotsList(WITH_THREADS);
    setShowArchived(true);
    expect(archivedThreadIdsUnder("botA")).toHaveLength(PAGE);

    await userEvent
      .setup()
      .click(
        within(screen.getByTestId("task-panel-archived-threads-row")).getByRole(
          "button",
          { name: "Restore" },
        ),
      );

    const [input] = archiveChats.mutateAsync.mock.calls[0] as [
      { archived: boolean; chats: ReadonlyArray<{ chatId: string }> },
    ];
    expect(input.archived).toBe(false);
    expect(input.chats.map((chat) => chat.chatId).sort()).toEqual(
      [...BY_START].sort(),
    );
  });

  it("restores the expanded archived bot and the thread pages after a search is cleared", async () => {
    mountBotsList([
      ...WITH_THREADS,
      archivedBotAt(0),
      ...sevenThreadsOf("ab-00", "x"),
    ]);
    setShowArchived(true);
    const user = userEvent.setup();
    await user.click(
      requireButton(showMoreThreads("botA"), "Show more threads"),
    );
    await user.click(requireButton(threadsToggle("ab-00"), "Show threads"));
    await user.click(
      requireButton(showMoreThreads("ab-00"), "Show more threads"),
    );

    const input = screen.getByTestId("task-panel-bots-search-input");
    fireEvent.change(input, { target: { value: "Thread" } });
    expect(screen.queryByTestId("task-panel-bots")).toBeNull();
    fireEvent.change(input, { target: { value: "" } });

    expect(archivedThreadIdsUnder("botA")).toEqual(BY_START.slice(0, 6));
    expect(archivedThreadIdsUnder("ab-00")).toEqual(
      BY_START.slice(0, 6).map((id) => `${id}x`),
    );
    expect(threadsToggle("ab-00")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("pages each pane on its own though both draw the same cached rows", async () => {
    const mounted = mountBotsList(WITH_THREADS);
    setShowArchived(true);
    const second = render(mounted.panelTree("visible"));

    await userEvent.setup().click(
      within(mounted.view.container).getByRole("button", {
        name: /^Show more threads for /,
      }),
    );

    const previews = (pane: HTMLElement): number =>
      within(pane).queryAllByTestId("task-panel-archived-thread-row").length;
    expect(previews(mounted.view.container)).toBe(2 * PAGE);
    expect(previews(second.container)).toBe(PAGE);
  });
});

describe("Show archived pages an archived bot's threads behind Show threads", () => {
  const BOTS = [
    archivedBotAt(0),
    archivedBotAt(1),
    archivedBotAt(2),
    ...sevenThreadsOf("ab-00", ""),
    ...sevenThreadsOf("ab-01", "b"),
  ];

  it("starts collapsed, offers the button only to a bot with threads, and pages each open bot on its own after the active bots", async () => {
    mountBotsList([...SEED, ...BOTS]);
    setShowArchived(true);
    const user = userEvent.setup();

    expect(screen.queryAllByTestId("task-panel-archived-thread-row")).toEqual(
      [],
    );
    expect(threadsToggle("ab-00")?.getAttribute("aria-expanded")).toBe("false");
    expect(threadsToggle("ab-02")).toBeNull();
    expect(
      screen.getAllByTestId("task-panel-archived-bot-row")[0].textContent,
    ).toContain("7 threads");

    await user.click(requireButton(threadsToggle("ab-00"), "Show threads"));
    expect(archivedThreadIdsUnder("ab-00")).toEqual(BY_START.slice(0, 3));
    expect(archivedThreadIdsUnder("ab-01")).toEqual([]);
    expect(threadsToggle("ab-00")?.getAttribute("aria-expanded")).toBe("true");
    expect(chatIdsDrawn().indexOf("ab-00")).toBeGreaterThan(
      chatIdsDrawn().indexOf("botB"),
    );
    expect(screen.queryByTestId("task-panel-archived-threads-row")).toBeNull();

    await user.click(
      requireButton(showMoreThreads("ab-00"), "Show more threads"),
    );
    expect(archivedThreadIdsUnder("ab-00")).toEqual(BY_START.slice(0, 6));
    expect(archivedThreadIdsUnder("ab-01")).toEqual([]);

    await user.click(requireButton(threadsToggle("ab-00"), "Hide threads"));
    expect(archivedThreadIdsUnder("ab-00")).toEqual([]);
  });

  it("toggles from the keyboard", async () => {
    mountBotsList([...SEED, ...BOTS]);
    setShowArchived(true);
    const user = userEvent.setup();

    act(() => requireButton(threadsToggle("ab-00"), "Show threads").focus());
    await user.keyboard("{Enter}");
    expect(archivedThreadIdsUnder("ab-00")).toHaveLength(PAGE);

    act(() => requireButton(threadsToggle("ab-00"), "Hide threads").focus());
    await user.keyboard(" ");
    expect(archivedThreadIdsUnder("ab-00")).toEqual([]);
  });

  it("restores the bot and then all its archived threads while collapsed", async () => {
    mountBotsList([...SEED, ...BOTS]);
    setShowArchived(true);
    const row = screen
      .getAllByTestId("task-panel-archived-bot-row")
      .find((candidate) => candidate.dataset.chatId === "ab-00");
    if (row === undefined) throw new Error("no archived row for ab-00");

    await userEvent
      .setup()
      .click(within(row).getByRole("button", { name: "Restore" }));

    await waitFor(() =>
      expect(archiveChats.mutateAsync).toHaveBeenCalledTimes(2),
    );
    const [botCall, threadCall] = archiveChats.mutateAsync.mock.calls.map(
      ([input]) => input as { chats: ReadonlyArray<{ chatId: string }> },
    );
    expect(botCall.chats.map((chat) => chat.chatId)).toEqual(["ab-00"]);
    expect(threadCall.chats.map((chat) => chat.chatId).sort()).toEqual(
      [...BY_START].sort(),
    );
  });
});
