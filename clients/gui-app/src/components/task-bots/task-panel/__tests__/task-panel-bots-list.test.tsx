import { use, useState } from "react";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { seedRows } from "@/components/chat/__tests__/child-request-support";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";
import {
  PanelScrollContext,
  ShowWorkersContext,
} from "../panel-worker-context";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { moveRow } from "@/lib/chats/__tests__/moving-row-fixture";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { setCloudChats } from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import type { ArchivedTaskBot } from "../task-bots-model";
import * as taskBotsHooks from "../use-task-bots";
import {
  noteNewTaskBot,
  retireNewTaskBotsOf,
} from "@/lib/bots-in-tasks/new-task-bot";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeSelectActiveTileRef } from "@/stores/epics/canvas/canvas-selectors";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import {
  makeOpenableNodeRef,
  type EpicCanvasTileRef,
} from "@/stores/epics/canvas/types";
import { findPaneByRole } from "@/stores/epics/canvas/tile-tree";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import { makeSnapshotTextDiffTile } from "@/lib/chat/snapshot-diff-tile";
import {
  HostClient,
  type HostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import * as outlines from "../worker-outline";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { taskAsDrawn } from "@/stores/epics/open-epic/chats-ahead";
import {
  PanelListReaderContext,
  usePanelCanOpen,
} from "../use-panel-set-aside";
import {
  setGivenPlaces,
  useListeningAgentsStore,
} from "@/stores/task-bots/listening-agents-store";
import { givenPlace } from "@/stores/task-bots/__tests__/given-place-fixture";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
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
import { drawn, drawnByTestId } from "./bot-marks-queries";
import * as taskPanelVirtualList from "../task-panel-virtual-list";
import { taskPanelLayout } from "./task-panel-virtual-layout";
import {
  archived,
  askApprovalOf,
  bot,
  botRow,
  botRowIds,
  botsListState,
  chatAhead,
  cleanupBotsListAfterEach,
  EPIC_ID,
  HOST,
  mountBotsList,
  mountBotsListAhead,
  mountBotsBeforeList,
  OWNER,
  PERSIST_KEY,
  resetBotsListBeforeEach,
  setBackground,
  setShowArchived,
  setWorking,
  thread,
  worker,
} from "./task-panel-bots-list-test-fixture";

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

/**
 * The Bots panel through the real panel and left-panel store over a seeded
 * task: it draws bots, eligible threads and opt-in workers, plus archived
 * records when requested.
 */
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >();
  return {
    ...actual,
    useHostClientForHostId: () => watchRequester,
  };
});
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
const canvasScreen = vi.hoisted(() => ({ phone: false, tiles: 1 as 1 | 2 }));
const workerBodyRenders = vi.hoisted(() => vi.fn<(chatId: string) => void>());
let watchRequester: HostRequester<HostRpcRegistry> | null = null;
vi.mock("../../bots-depth/bots-depth-worker-row", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../bots-depth/bots-depth-worker-row")
    >();
  return {
    ...actual,
    WorkerRowBody: (props: Parameters<typeof actual.WorkerRowBody>[0]) => {
      if (props.panel !== null) workerBodyRenders(props.worker.chat.id);
      return <actual.WorkerRowBody {...props} />;
    },
  };
});
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => canvasScreen.phone,
  useIsMobileViewportWhen: () => canvasScreen.phone,
}));
vi.mock("@/hooks/ui/use-installed-app-level2-form", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/ui/use-installed-app-level2-form")
  >()),
  useInstalledAppTileFormWhen: () =>
    canvasScreen.phone ? { level2: "bar", tiles: canvasScreen.tiles } : null,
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
const archiveChat = vi.hoisted(() => ({
  mutate: vi.fn<(input: unknown) => void>(),
  mutateAsync: vi.fn<(input: unknown) => Promise<unknown>>(),
}));
vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicArchiveChat: () => ({ ...archiveChat, isPending: false }),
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

function drawnKeys() {
  return Array.from(
    screen
      .getByTestId("task-panel-bots")
      .querySelectorAll<HTMLElement>("[data-row-key]"),
    (row) => row.dataset.rowKey,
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
      .queryAllByTestId("bot-failed-ping")
      .filter(
        (ping) => ping.closest('[data-testid="task-panel-bot-row"]') === null,
      ),
  ).toEqual([]);
  expect(screen.queryByRole("tree", { hidden: true })).toBeNull();
  expect(headings()).not.toContain("Without a bot");
  expect(screen.queryByText(/^Worker w/)).toBeNull();
}

function failedPingsOn(row: HTMLElement): number {
  return drawnByTestId(row, "bot-failed-ping").length;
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
  canvasScreen.phone = false;
  canvasScreen.tiles = 1;
  resetBotsListBeforeEach();
  tileNavigation.openTile.mockReset();
  archiveChat.mutate.mockReset();
  archiveChat.mutateAsync.mockReset();
});

afterEach(() => {
  cleanupBotsListAfterEach();
  useListeningAgentsStore.setState({ given: new Map() });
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

describe("the Bots panel lists bots, threads and workers", () => {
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
      expect(headings()).toEqual(stored.archivedShown ? ["Archived"] : []);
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

  it("shows Moving without lifting the restrictions on an updating bot and a set-aside thread", () => {
    setGivenPlaces(EPIC_ID, "botA", "slack", [
      givenPlace("th1", {
        name: "#engineering",
        level: "mentions",
        posts: null,
      }),
    ]);
    mountBotsList([
      chatProjection("botA", { title: "Bot A", userId: OWNER, hostId: HOST }),
      thread("th1", "botA", 760),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Expected a mounted task");
    act(() => {
      handle.store.setState({
        chatMigration: {
          generation: "generation-1",
          seq: 1,
          result: {
            runId: 1,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: true,
            chatCreateReadiness: "ready",
            uncheckedChatIds: [],
            setAsideChatIds: [{ ownerUserId: OWNER, chatId: "th1" }],
            counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 1 },
          },
          lastFinished: null,
        },
      });
    });
    expect(botRow("botA").textContent).toContain("Read-only until updated");
    expect(screen.getByTestId("task-panel-thread-row").textContent).toContain(
      "Couldn't be updated",
    );
    moveRow(EPIC_ID, "botA");
    moveRow(EPIC_ID, "th1");
    const movingBot = botRow("botA");
    expect(movingBot.dataset.chatPowers).toBe("updating");
    expect(movingBot.textContent).toContain("Moving");
    expect(movingBot.textContent).not.toContain("Read-only until updated");
    const movingThread = screen.getByTestId("task-panel-thread-row");
    expect(movingThread.dataset.chatPowers).toBe("set-aside");
    const provider = within(movingThread).getByRole("img", {
      name: "Slack",
      description: "",
    });
    expect(provider.getAttribute("aria-label")).toBe("Slack");
    expect(provider.hasAttribute("aria-labelledby")).toBe(false);
    expect(movingThread.textContent).toContain("Moving");
    expect(movingThread.textContent).not.toContain("Couldn't be updated");
  });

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

  it("shows own workers but excludes recorded and cloud-only teammate workers", () => {
    const TB = cloudRow({ chatId: "tb", kind: "bot", parentId: null });
    const TW = cloudRow({ chatId: "tw", kind: "agent", parentId: "tb" });
    setCloudChats([TB, TW]);
    botsListState.teammates = [teammateBot(TB)];
    mountBotsList([
      bot("botA", 900),
      worker("w1", "botA", 800),
      chatProjection("recorded-teammate-bot", {
        title: "Teammate bot",
        userId: "teammate",
        hostId: "teammate-host",
        ownedByViewer: false,
        chatKind: "bot",
        updatedAt: 700,
        createdAt: 1,
      }),
      chatProjection("recorded-teammate-worker", {
        title: "Teammate worker",
        userId: "teammate",
        hostId: "teammate-host",
        ownedByViewer: false,
        chatKind: "agent",
        parentId: "recorded-teammate-bot",
        updatedAt: 600,
        createdAt: 1,
      }),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["w1"]);
    expect(screen.queryByText("Cloud tw.")).toBeNull();
    expect(screen.queryByText("Teammate worker")).toBeNull();
  });

  it("joins a cloud thread before the bot's worker rows", () => {
    const cloudThread: CloudChatSummaryV13 = {
      ...cloudRow({ chatId: "cloud-thread", kind: "thread", parentId: "botA" }),
      threadOf: "botA",
    };
    setCloudChats([cloudThread]);
    botsListState.threadsOfOwnBots = new Map([["botA", [cloudThread]]]);
    mountBotsList([
      bot("botA", 900),
      worker("worker-after-thread", "botA", 800),
    ]);
    act(() =>
      useTaskPanelStore.getState().setThreadFilter(botsListState.tabId, "all"),
    );
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    const cloudThreadRow = screen.getByTestId("task-panel-teammate-thread-row");
    const workerRow = screen.getByTestId("task-panel-worker-row");
    expect(cloudThreadRow.getAttribute("data-chat-id")).toBe("cloud-thread");
    expect(workerRow.getAttribute("data-chat-id")).toBe("worker-after-thread");
    expect(
      cloudThreadRow.compareDocumentPosition(workerRow) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("lists a recorded thread's worker when unchanged records move from My threads to All threads", async () => {
    botsListState.starters = { "teammate-thread": "teammate-1" };
    mountBotsList([
      bot("botA", 900),
      thread("teammate-thread", "botA", 800),
      worker("teammate-thread-worker", "teammate-thread", 700),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task list is not warm");
    const threadRecord = handle.store.getState().chats.byId["teammate-thread"];
    const workerRecord =
      handle.store.getState().chats.byId["teammate-thread-worker"];

    expect(screen.queryByTestId("task-panel-thread-row")).toBeNull();
    expect(
      screen
        .queryAllByTestId("task-panel-worker-row")
        .some(
          (row) =>
            row.getAttribute("data-chat-id") === "teammate-thread-worker",
        ),
    ).toBe(false);

    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-bots-filter"));
    await user.click(
      await screen.findByRole("menuitemradio", { name: "All threads" }),
    );
    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("button", {
        name: "Show workers of Thread teammate-thread",
      }),
    );

    expect(
      screen
        .getByTestId("task-panel-thread-row")
        .getAttribute("data-sidebar-node-id"),
    ).toBe("teammate-thread");
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toContain("teammate-thread-worker");
    expect(handle.store.getState().chats.byId["teammate-thread"]).toBe(
      threadRecord,
    );
    expect(handle.store.getState().chats.byId["teammate-thread-worker"]).toBe(
      workerRecord,
    );
  });

  it("lists an archived thread's workers after opening that thread's row", async () => {
    setShowArchived(true);
    mountBotsList([
      bot("botA", 900),
      archived(startedThread("archived-thread", "botA", 800, 800)),
      worker("archived-thread-worker", "archived-thread", 700),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    await userEvent.setup().click(
      screen.getByRole("button", {
        name: "Show workers of Thread archived-thread",
      }),
    );

    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["archived-thread-worker"]);
  });

  it("adds archived worker rows when only Show archived changes", () => {
    mountBotsList([
      bot("botA", 900),
      worker("live-worker", "botA", 800),
      archived(worker("archived-worker", "botA", 700)),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["live-worker"]);

    setShowArchived(true);

    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["live-worker", "archived-worker"]);
  });

  it("holds an archived worker chain through its active descendant only while archived rows are shown", () => {
    mountBotsList([
      bot("archive-root", 900),
      worker("archive-A", "archive-root", 800),
      archived(worker("archive-B", "archive-A", 700)),
      worker("archive-C", "archive-B", 600),
    ]);
    const tabId = botsListState.tabId;
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    expect(
      within(workerRowContainer("archive-A")).queryByRole("button", {
        name: /workers of/,
      }),
    ).toBeNull();

    setShowArchived(true);
    const store = useEpicCanvasStore.getState();
    const leafTile = {
      ...makeOpenableNodeRef({
        id: "archive-C",
        instanceId: "archive-C-tile",
        type: "chat",
        name: "Worker archive-C",
        hostId: HOST,
      }),
      ownerUserId: OWNER,
    };
    act(() => store.openBotsPaneTileInTab(tabId, leafTile));
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (!canvas)
      throw new Error("task canvas is missing after opening the leaf");
    const botsPane = findPaneByRole(canvas.root, "bots");
    if (!botsPane)
      throw new Error("Bots pane is missing after opening the leaf");
    act(() => store.setActiveTilePane(tabId, botsPane.id));

    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["archive-A", "archive-B", "archive-C"]);
    expect(
      within(botRow("archive-root"))
        .getByRole("button", {
          name: "Hide workers of Bot archive-root",
        })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      within(workerRowContainer("archive-A"))
        .getByRole("button", {
          name: "Hide workers of Worker archive-A",
        })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      within(workerRowContainer("archive-B"))
        .getByRole("button", {
          name: "Hide workers of Worker archive-B",
        })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    const archivedLabel = within(workerRowContainer("archive-C")).getByText(
      "Archived",
      { exact: true },
    );
    expect(archivedLabel.getAttribute("class")).toContain("sr-only");
  });

  it("keeps working and background workers in their started order", () => {
    const started = (id: string, createdAt: number) => ({
      ...worker(id, "botA", 100 - createdAt),
      createdAt,
    });
    mountBotsList([
      bot("botA", 900),
      started("idle-newest", 3),
      started("background", 2),
      started("working-oldest", 1),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const workerIds = () =>
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id"));
    expect(workerIds()).toEqual([
      "idle-newest",
      "background",
      "working-oldest",
    ]);
    setWorking(["working-oldest"]);
    expect(workerIds()).toEqual([
      "idle-newest",
      "background",
      "working-oldest",
    ]);
    setBackground(["background"]);
    expect(workerIds()).toEqual([
      "idle-newest",
      "background",
      "working-oldest",
    ]);
  });

  it("promotes and demotes a worker by its failed descendant, not by working alone", async () => {
    const numbered = (at: number) =>
      `rank-worker-${String(at).padStart(3, "0")}`;
    const mounted = mountBotsList([
      bot("rank-bot", 900),
      ...Array.from({ length: 105 }, (_, at) => ({
        ...worker(numbered(at + 1), "rank-bot", 800 - at),
        createdAt: 800 - at,
      })),
      worker("rank-failed-descendant", numbered(80), 600),
    ]);
    const tabId = botsListState.tabId;
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Show workers of Bot rank-bot" }),
    );

    const directIds = () =>
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id") ?? "")
        .filter((id) => id.startsWith("rank-worker-"));
    const firstPage = Array.from({ length: 50 }, (_, at) => numbered(at + 1));
    expect(directIds()).toEqual(firstPage);

    setWorking([numbered(80)]);
    expect(directIds()).toEqual(firstPage);

    botsListState.unreadFailures = new Set(["rank-failed-descendant"]);
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    const promotedPage = [numbered(80), ...firstPage.slice(0, 49)];
    expect(directIds()).toEqual(promotedPage);
    await user.click(
      screen.getByRole("button", {
        name: "Show workers of Worker rank-worker-080",
      }),
    );
    expect(
      screen
        .queryAllByTestId("task-panel-worker-row")
        .some(
          (row) =>
            row.getAttribute("data-chat-id") === "rank-failed-descendant",
        ),
    ).toBe(true);
    const openedPage = directIds();
    expect(openedPage).toEqual(promotedPage);
    await user.click(
      screen.getByRole("button", {
        name: "Hide workers of Worker rank-worker-080",
      }),
    );
    expect(
      screen
        .queryAllByTestId("task-panel-worker-row")
        .some(
          (row) =>
            row.getAttribute("data-chat-id") === "rank-failed-descendant",
        ),
    ).toBe(false);
    expect(directIds()).toEqual(openedPage);

    botsListState.unreadFailures = new Set();
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(directIds()).toEqual(firstPage);
    expect(
      screen.queryByRole("button", {
        name: "Show workers of Worker rank-worker-080",
      }),
    ).toBeNull();

    botsListState.unreadFailures = new Set(["rank-failed-descendant"]);
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    await user.click(screen.getByRole("button", { name: "Show 50 more" }));
    const twoPages = Array.from({ length: 100 }, (_, at) => numbered(at + 1));
    expect(directIds()).toEqual([
      numbered(80),
      ...twoPages.filter((id) => id !== numbered(80)),
    ]);
    botsListState.unreadFailures = new Set();
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(directIds()).toEqual(twoPages);
    expect(screen.getByRole("button", { name: "Show 5 more" })).toBeTruthy();
  });

  it("keeps a worker under hand-archived ancestors only while its signal qualifies", async () => {
    const mounted = mountBotsList([
      bot("chain-bot", 900),
      archived(worker("chain-A", "chain-bot", 800)),
      archived(worker("chain-B", "chain-A", 700)),
      worker("chain-C", "chain-B", 600),
      worker("chain-D", "chain-C", 500),
      worker("idle-sibling", "chain-C", 400),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const rowIds = () =>
      screen
        .queryAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id"));
    expect(rowIds()).toHaveLength(0);

    const closedCount = (id: string) => {
      const arrow = within(workerRowContainer(id)).getByRole("button", {
        name: `Show workers of Worker ${id}`,
      });
      const descriptionId = arrow.getAttribute("aria-describedby");
      if (!descriptionId)
        throw new Error(`${id} disclosure has no descendant count`);
      return document.getElementById(descriptionId)?.textContent;
    };
    const user = userEvent.setup();
    setBackground(["chain-D"]);
    expect(rowIds()).toEqual(["chain-A"]);
    expect(closedCount("chain-A")).toBe("1 working");
    await user.click(
      within(workerRowContainer("chain-A")).getByRole("button", {
        name: "Show workers of Worker chain-A",
      }),
    );
    expect(rowIds()).toEqual(["chain-A", "chain-B"]);
    expect(closedCount("chain-B")).toBe("1 working");
    await user.click(
      within(workerRowContainer("chain-B")).getByRole("button", {
        name: "Show workers of Worker chain-B",
      }),
    );
    expect(rowIds()).toEqual(["chain-A", "chain-B", "chain-C"]);
    expect(closedCount("chain-C")).toBe("1 working");
    await user.click(
      within(workerRowContainer("chain-C")).getByRole("button", {
        name: "Show workers of Worker chain-C",
      }),
    );
    expect(rowIds()).toEqual(["chain-A", "chain-B", "chain-C", "chain-D"]);
    expect(
      within(workerRowContainer("chain-D")).getByRole("img", {
        name: "Waiting",
      }),
    ).not.toBeNull();
    expect(
      within(workerRowContainer("chain-B")).getByText("Archived", {
        exact: true,
      }),
    ).not.toBeNull();
    expect(screen.queryByText("Worker idle-sibling")).toBeNull();

    for (const id of ["chain-C", "chain-B", "chain-A"]) {
      await user.click(
        within(workerRowContainer(id)).getByRole("button", {
          name: `Hide workers of Worker ${id}`,
        }),
      );
    }
    setBackground([]);
    expect(rowIds()).toHaveLength(0);

    botsListState.unreadFailures = new Set(["chain-D"]);
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(rowIds()).toEqual(["chain-A"]);
    expect(closedCount("chain-A")).toBe("1 failed");
    expect(
      within(workerRowContainer("chain-A")).getByText("Archived", {
        exact: true,
      }),
    ).not.toBeNull();

    botsListState.unreadFailures = new Set();
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(rowIds()).toHaveLength(0);
  });

  it("starts closed when a bot first has 50 ordinary workers and one retained worker", async () => {
    mountBotsList([
      bot("threshold-bot", 900),
      ...Array.from({ length: 50 }, (_, at) => ({
        ...worker(
          `ordinary-${String(at + 1).padStart(2, "0")}`,
          "threshold-bot",
          800 - at,
        ),
        createdAt: 800 - at,
      })),
      archived({ ...worker("retained", "threshold-bot", 100), createdAt: 1 }),
      worker("retained-child", "retained", 50),
    ]);
    setBackground(["retained-child"]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const user = userEvent.setup();
    const botArrow = screen.getByRole("button", {
      name: "Show workers of Bot threshold-bot",
    });
    expect(botArrow.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByTestId("task-panel-worker-row")).toHaveLength(0);

    await user.click(botArrow);
    const directIds = () =>
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id") ?? "")
        .filter((id) => id.startsWith("ordinary-") || id === "retained");
    expect(directIds()).toEqual(
      Array.from(
        { length: 50 },
        (_, at) => `ordinary-${String(at + 1).padStart(2, "0")}`,
      ),
    );
    await user.click(screen.getByRole("button", { name: "Show 1 more" }));
    expect(directIds()).toHaveLength(51);
    expect(directIds().at(-1)).toBe("retained");
  });

  it("keeps an already-open 50-worker page open when a retained 51st arrives", async () => {
    mountBotsList([
      bot("arrival-bot", 900),
      ...Array.from({ length: 50 }, (_, at) => ({
        ...worker(
          `arrival-${String(at + 1).padStart(2, "0")}`,
          "arrival-bot",
          800 - at,
        ),
        createdAt: 800 - at,
      })),
      archived({
        ...worker("arrival-retained", "arrival-bot", 100),
        createdAt: 1,
      }),
      worker("arrival-leaf", "arrival-retained", 50),
    ]);
    const tabId = botsListState.tabId;
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    expect(
      screen.getByRole("button", {
        name: "Hide workers of Bot arrival-bot",
      }),
    ).not.toBeNull();
    const directIds = () =>
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id") ?? "")
        .filter((id) => id.startsWith("arrival-") && id !== "arrival-leaf");
    expect(directIds()).toEqual(
      Array.from(
        { length: 50 },
        (_, at) => `arrival-${String(at + 1).padStart(2, "0")}`,
      ),
    );

    setBackground(["arrival-leaf"]);
    expect(
      screen.getByRole("button", {
        name: "Hide workers of Bot arrival-bot",
      }),
    ).not.toBeNull();
    expect(directIds()).toHaveLength(50);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show 1 more" }));
    expect(directIds()).toHaveLength(51);
    expect(directIds().at(-1)).toBe("arrival-retained");
  });

  it("applies a hand archive record update to idle and failed descendant paths", async () => {
    const mounted = mountBotsList([
      bot("manual-bot", 900),
      worker("manual-parent", "manual-bot", 800),
      { ...worker("manual-idle", "manual-parent", 700), createdAt: 700 },
      { ...worker("manual-failed", "manual-parent", 600), createdAt: 600 },
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", {
        name: "Show workers of Worker manual-parent",
      }),
    );
    const rowIds = () =>
      screen
        .queryAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id"));
    expect(rowIds()).toEqual(["manual-parent", "manual-idle", "manual-failed"]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Expected a mounted task");
    const updateArchivedAt = (archivedAt: number | null) => {
      const current = handle.store.getState().chats.byId["manual-parent"];
      const updated = { ...current, archivedAt };
      act(() => {
        handle.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: { ...state.chats.byId, [updated.id]: updated },
          },
        }));
      });
    };
    updateArchivedAt(Date.now());
    expect(rowIds()).toEqual([]);

    updateArchivedAt(null);
    botsListState.unreadFailures = new Set(["manual-failed"]);
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(rowIds()).toEqual(["manual-parent", "manual-failed", "manual-idle"]);
    updateArchivedAt(Date.now());
    expect(rowIds()).toEqual(["manual-parent", "manual-failed"]);
    botsListState.unreadFailures = new Set();
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(rowIds()).toEqual([]);
  });

  it.each([
    [false, "turn"],
    [true, "turn"],
    [false, "failure"],
    [true, "failure"],
  ] as const)(
    "retains only a qualifying held worker under an archived ancestor through search and a same-worker diff (searching %s, %s)",
    async (searching, signal) => {
      const pageWorkers = Array.from({ length: 101 }, (_, at) => {
        const number = at + 1;
        const id = `held-worker-${String(number).padStart(2, "0")}`;
        return {
          ...worker(id, "held-ancestor", 800 - at),
          createdAt: 1000 - at,
        };
      });
      const workerIds = pageWorkers.map(({ id }) => id);
      const mounted = mountBotsList([
        bot("held-bot", 1200),
        archived(worker("held-ancestor", "held-bot", 1100)),
        ...pageWorkers,
      ]);
      const tabId = botsListState.tabId;
      act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
      const qualify = (ids: readonly string[]) => {
        if (signal === "turn") return setWorking(ids);
        botsListState.unreadFailures = new Set(ids);
        act(() => mounted.view.rerender(mounted.panelTree("visible")));
      };
      qualify(workerIds);
      const store = useEpicCanvasStore.getState();
      const heldTile = {
        ...makeOpenableNodeRef({
          id: "held-worker-75",
          instanceId: "held-worker-75-chat",
          type: "chat",
          name: "Worker held-worker-75",
          hostId: HOST,
        }),
        ownerUserId: OWNER,
      };
      const otherTile = {
        ...makeOpenableNodeRef({
          id: "held-worker-01",
          instanceId: "held-worker-01-chat",
          type: "chat",
          name: "Worker held-worker-01",
          hostId: HOST,
        }),
        ownerUserId: OWNER,
      };
      const sameWorkerDiff = makeSnapshotTextDiffTile({
        hostId: HOST,
        chatId: "held-worker-75",
        textId: "held-worker-75-edit",
        filePath: "notes.md",
        beforeContent: "before",
        afterContent: "after",
        title: "Worker held-worker-75 edit",
      });
      const selectActive = makeSelectActiveTileRef(tabId);
      const visibleWorkers = () =>
        screen
          .queryAllByTestId("task-panel-worker-row")
          .map((row) => row.getAttribute("data-chat-id"))
          .filter((id) => id?.startsWith("held-worker-"));
      const targetResult = () =>
        screen.queryByRole("button", {
          name: /^Worker of Bot held-bot:\s*Worker held-worker-75$/,
        });

      await userEvent.setup().click(
        screen.getByRole("button", {
          name: "Show workers of Worker held-ancestor",
        }),
      );
      act(() => store.openBotsPaneTileInTab(tabId, heldTile));
      expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
        heldTile.instanceId,
      );
      expect(visibleWorkers()).toHaveLength(51);
      expect(visibleWorkers().at(-1)).toBe("held-worker-75");
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Show 50 more" }));
      expect(visibleWorkers()).toHaveLength(101);

      const search = screen
        .getByTestId("task-panel-bots-search-bar")
        .querySelector("input");
      if (search === null) throw new Error("Bots search input is missing");
      if (searching) {
        await user.type(search, "held-worker-7");
        expect(
          await screen.findByRole("button", {
            name: /^Worker of Bot held-bot:\s*Worker held-worker-75$/,
          }),
        ).not.toBeNull();
      }

      const otherWorkers = workerIds.filter((id) => id !== "held-worker-75");
      qualify(otherWorkers);
      if (searching) {
        expect(targetResult()).toBeNull();
      } else {
        expect(visibleWorkers()).toHaveLength(100);
        expect(visibleWorkers()).not.toContain("held-worker-75");
        expect(
          screen
            .getByRole("button", {
              name: "Hide workers of Worker held-ancestor",
            })
            .getAttribute("aria-disabled"),
        ).not.toBe("true");
      }

      act(() => store.openBotsPaneTileInTab(tabId, sameWorkerDiff));
      expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
        sameWorkerDiff.instanceId,
      );
      if (searching) {
        await user.clear(search);
        expect(visibleWorkers()).toHaveLength(100);
        expect(visibleWorkers()).not.toContain("held-worker-75");
        expect(
          screen
            .getByRole("button", {
              name: "Hide workers of Worker held-ancestor",
            })
            .getAttribute("aria-disabled"),
        ).not.toBe("true");
        await user.type(search, "held-worker-7");
        await screen.findByRole("button", {
          name: /^Worker of Bot held-bot:\s*Worker held-worker-74$/,
        });
        expect(targetResult()).toBeNull();
      } else {
        expect(visibleWorkers()).not.toContain("held-worker-75");
      }
      qualify(workerIds);
      if (searching) {
        expect(
          await screen.findByRole("button", {
            name: /^Worker of Bot held-bot:\s*Worker held-worker-75$/,
          }),
        ).not.toBeNull();
        await user.clear(search);
      }
      expect(visibleWorkers()).toHaveLength(101);
      expect(visibleWorkers()).toContain("held-worker-75");

      if (searching) {
        await user.type(search, "held-worker-7");
        expect(
          await screen.findByRole("button", {
            name: /^Worker of Bot held-bot:\s*Worker held-worker-75$/,
          }),
        ).not.toBeNull();
      }
      act(() => store.openBotsPaneTileInTab(tabId, otherTile));
      expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
        otherTile.instanceId,
      );
      if (searching) await user.clear(search);
      expect(visibleWorkers()).toHaveLength(100);
      expect(visibleWorkers()).toContain("held-worker-75");
      act(() => store.openBotsPaneTileInTab(tabId, heldTile));
      expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
        heldTile.instanceId,
      );
      expect(visibleWorkers()).toHaveLength(100);
      expect(visibleWorkers()).toContain("held-worker-75");
    },
  );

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

  it("hands focus from an ineligible thread arrow to its title with unchanged rows", async () => {
    botsListState.unreadFailures = new Set(["focus-descendant"]);
    const mounted = mountBotsList([
      bot("focus-bot", 900),
      thread("focus-thread", "focus-bot", 800),
      archived(worker("archived-starter", "focus-thread", 700)),
      worker("focus-descendant", "archived-starter", 600),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const user = userEvent.setup();
    const hide = screen.queryByRole("button", {
      name: "Hide workers of Thread focus-thread",
    });
    if (hide !== null) await user.click(hide);
    const arrow = screen.getByRole("button", {
      name: "Show workers of Thread focus-thread",
    });
    const title = screen.getByRole("button", { name: "Thread focus-thread" });
    const keysBefore = drawnKeys();
    act(() => arrow.focus());
    expect(document.activeElement).toBe(arrow);

    botsListState.unreadFailures = new Set();
    act(() => mounted.view.rerender(mounted.panelTree("visible")));

    expect(drawnKeys()).toEqual(keysBefore);
    expect(
      screen.queryByRole("button", {
        name: "Show workers of Thread focus-thread",
      }),
    ).toBeNull();
    expect(document.activeElement).toBe(title);
  });

  it.each([
    {
      kind: "live bot",
      title: "Bot root",
      rootArchived: false,
      parent: "root",
    },
    {
      kind: "archived bot",
      title: "Bot root",
      rootArchived: true,
      parent: "root",
    },
    {
      kind: "live thread",
      title: "Thread live",
      rootArchived: false,
      parent: "live",
    },
    {
      kind: "archived thread under a live bot",
      title: "Thread old",
      rootArchived: false,
      parent: "old",
    },
    {
      kind: "archived thread under an archived bot",
      title: "Thread old",
      rootArchived: true,
      parent: "old",
    },
    {
      kind: "worker",
      title: "Worker middle",
      rootArchived: false,
      parent: "middle",
    },
    {
      kind: "kept starter",
      title: "Thread old",
      rootArchived: true,
      parent: "old",
    },
  ])(
    "keeps the mounted $kind title when the first worker arrives and leaves",
    ({ kind, title, parent, rootArchived }) => {
      const root = bot("root", 900);
      const chats = [
        rootArchived ? archived(root) : root,
        archived(thread("old", "root", 800)),
      ];
      if (parent === "live") chats.push(thread("live", "root", 780));
      if (parent === "middle") chats.push(worker("middle", "root", 760));
      mountBotsList(chats);
      setShowArchived(true);
      act(() =>
        useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
      );
      const original = screen.getByRole("button", { name: title });
      act(() => original.focus());
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("task list is not warm");
      const before = handle.store.getState().chats;
      const arrived = worker("arrival", parent, 700);
      const assertTitle = () => {
        expect(screen.getByRole("button", { name: title })).toBe(original);
        expect(document.activeElement).toBe(original);
      };
      act(() => {
        handle.store.setState({
          chats: {
            ...before,
            allIds: [...before.allIds, arrived.id],
            byId: { ...before.byId, [arrived.id]: arrived },
          },
        });
      });
      expect(
        screen.getAllByRole("button", { name: /workers of /i }),
      ).toHaveLength(parent === "middle" ? 2 : 1);
      assertTitle();
      if (kind === "kept starter") {
        setWorking(["arrival"]);
        setShowArchived(false);
        assertTitle();
        setShowArchived(true);
        setWorking([]);
        assertTitle();
      }
      act(() => handle.store.setState({ chats: before }));
      expect(
        screen.queryAllByRole("button", { name: /workers of /i }),
      ).toHaveLength(parent === "middle" ? 1 : 0);
      assertTitle();
    },
  );

  it("returns to the parent title when paging loses every target before mount", async () => {
    function More({ remove }: { remove: () => void }) {
      const request = use(PanelScrollContext);
      return (
        <button
          type="button"
          onClick={(event) => {
            request({
              origin: event.currentTarget,
              keys: ["worker:added", "worker-more:parent"],
              arrow: "bot:parent",
              focus: true,
            });
            remove();
          }}
        >
          Show 50 more
        </button>
      );
    }

    function List() {
      const [children, setChildren] = useState(true);
      const rows: taskPanelVirtualList.PanelVirtualRow[] = [
        {
          key: "bot:parent",
          estimate: 48,
          nodeId: null,
          content: (
            <>
              <button type="button">Parent</button>
              {children ? (
                <button type="button" data-worker-arrow="">
                  Hide workers
                </button>
              ) : null}
            </>
          ),
        },
      ];
      if (children)
        rows.push({
          key: "worker-more:parent",
          estimate: 29,
          nodeId: null,
          content: <More remove={() => setChildren(false)} />,
        });
      return (
        <ShowWorkersContext value>
          <div>
            <taskPanelVirtualList.TaskPanelVirtualList
              rows={rows}
              testId="task-panel-bots"
              canFocusRow={() => true}
              revealActive={false}
              arrange={null}
              regionRef={null}
              ordering={null}
            />
          </div>
        </ShowWorkersContext>
      );
    }

    render(<List />);
    const title = screen.getByRole("button", { name: "Parent" });
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show 50 more" }));
    expect(screen.queryByRole("button", { name: "Hide workers" })).toBeNull();
    expect(document.activeElement).toBe(title);
  });

  it.each([
    {
      control: "disclosure",
      under: [worker("moving-child", "moving-worker", 700)],
      name: "Show workers of Worker moving-worker",
    },
    {
      control: "…",
      under: [],
      name: "Worker actions for Worker moving-worker",
    },
  ])(
    "hands focus to a worker's own $control when its title becomes disabled",
    async ({ under, name }) => {
      mountBotsList([
        bot("moving-bot", 900),
        worker("moving-worker", "moving-bot", 800),
        worker("next-worker", "moving-bot", 750),
        ...under,
      ]);
      act(() =>
        useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
      );
      const user = userEvent.setup();
      const title = screen.getByRole("button", {
        name: "Worker moving-worker",
      });
      const control = screen.getByRole("button", { name });
      await user.click(title);
      expect(document.activeElement).toBe(title);

      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("task list is not warm");
      const chat = handle.store.getState().chats.byId["moving-worker"];
      act(() => {
        handle.store.setState((state) => ({
          chats: {
            ...state.chats,
            byId: {
              ...state.chats.byId,
              "moving-worker": { ...chat, pendingMove: true },
            },
          },
        }));
      });

      expect(title.hasAttribute("disabled")).toBe(true);
      expect(screen.getByRole("button", { name })).toBe(control);
      expect(document.activeElement).toBe(control);
    },
  );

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

  // In jsdom adjacent inline marks contribute their text to the native
  // button name without the spaces Chromium inserts between flex items.
  it("keeps status marks inside the thread name with workers off", () => {
    mountBotsList([bot("botA", 900), thread("th1", "botA", 800)]);
    act(() => askApprovalOf(["th1", "botA"]));
    setWorking(["th1", "botA"]);
    const target = screen.getByRole("button", {
      name: "Thread th1WorkingNeeds you",
      description: "",
    });
    expect(target.localName).toBe("button");
    expect(target.hasAttribute("aria-label")).toBe(false);
    expect(target.hasAttribute("aria-describedby")).toBe(false);
    expect(
      target.querySelectorAll(
        ":scope > [data-testid=thread-working-glyph], :scope > [data-testid=thread-needs-you-glyph]",
      ),
    ).toHaveLength(2);
    expect(
      within(botRow("botA")).getByRole("button", {
        name: "Bot botA",
        description: "",
      }),
    ).toBeTruthy();
  });

  it("keeps the native names on the Bots header with workers off", () => {
    mountBotsList([bot("botA", 900)]);
    for (const name of ["Filter bots", "Add a bot"]) {
      expect(
        screen.getByRole("button", { name, description: "" }).localName,
      ).toBe("button");
    }
  });

  it("keeps unread and failure text in a moving thread's native name with workers off", () => {
    botsListState.unreadReplies = new Set(["th1"]);
    botsListState.unreadFailures = new Set(["th1"]);
    mountBotsList([bot("botA", 900), thread("th1", "botA", 800)]);
    const row = screen.getByRole("button", {
      name: "Thread th1, unreadFailed",
      description: "",
    });
    moveRow(EPIC_ID, "th1");
    expect(
      screen.getByRole("button", {
        name: "Thread th1, unreadMoving",
        description: "",
      }),
    ).toBe(row);
  });

  it("leads a thread row with the thread mark", () => {
    mountBotsList(SEED);

    expect(
      within(screen.getByTestId("task-panel-thread-row")).getByTestId(
        "thread-mark",
      ),
    ).toBeTruthy();
  });

  it.each([false, true] as const)(
    "announces an unread Slack thread before and after expansion with Show workers %s",
    async (showWorkers) => {
      botsListState.starters = { "th-ext": OWNER };
      botsListState.unreadReplies = new Set(["th-ext"]);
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
        worker("slack-worker", "th-ext", 700),
      ]);
      act(() =>
        useTaskPanelStore
          .getState()
          .setShowWorkers(botsListState.tabId, showWorkers),
      );
      if (!showWorkers) {
        const mark = screen.getByRole("img", { name: "Slack" });
        expect(mark.getAttribute("aria-label")).toBe("Slack");
        expect(mark.hasAttribute("aria-labelledby")).toBe(false);
      }
      const name = "Release channel, unread";
      const announcedThread = () =>
        screen.getByRole("button", {
          name: showWorkers ? name : "SlackRelease channel, unread",
          description: showWorkers ? exactDescription("Slack") : "",
        });
      focusAndConfirm(announcedThread());
      expect(screen.getByRole("img", { name: "Slack" })).not.toBeNull();
      const arrow = screen.queryByRole("button", {
        name: "Show workers of Release channel",
      });
      expect(arrow !== null).toBe(showWorkers);
      if (showWorkers && arrow !== null) {
        await userEvent.setup().click(arrow);
        focusAndConfirm(announcedThread());
        expect(screen.getByRole("img", { name: "Slack" })).not.toBeNull();
        expect(
          screen.queryByRole("button", {
            name: "Hide workers of Release channel",
          }),
        ).not.toBeNull();
      }
    },
  );

  it("marks a thread that listens, once when it also came from that service", () => {
    botsListState.starters = { "th-ext": OWNER, "th-given": OWNER };
    setGivenPlaces(EPIC_ID, "botA", "slack", [
      givenPlace("th-ext", {
        name: "#eng",
        level: "mentions",
        posts: null,
      }),
      givenPlace("th-given", {
        name: "#sentry-alerts",
        level: "everything",
        posts: null,
      }),
    ]);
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
      thread("th-given", "botA", 700),
    ]);

    const rows = screen.getAllByTestId("task-panel-thread-row");
    expect(
      rows.map(
        (row) => within(row).queryAllByRole("img", { name: "Slack" }).length,
      ),
    ).toEqual([1, 1]);
  });

  it.each([false, true] as const)(
    "announces the provider on a listening thread before and after expansion with Show workers %s",
    async (showWorkers) => {
      botsListState.starters = { "th-listening": OWNER };
      setGivenPlaces(EPIC_ID, "botA", "slack", [
        givenPlace("th-listening", {
          name: "#engineering",
          level: "mentions",
          posts: null,
        }),
      ]);
      mountBotsList([
        bot("botA", 900),
        thread("th-listening", "botA", 800),
        worker("listener-worker", "th-listening", 700),
      ]);
      act(() =>
        useTaskPanelStore
          .getState()
          .setShowWorkers(botsListState.tabId, showWorkers),
      );
      const announcedThread = () =>
        screen.getByRole("button", {
          name: showWorkers
            ? "Thread th-listening"
            : "SlackThread th-listening",
          description: showWorkers ? exactDescription("Slack") : "",
        });
      focusAndConfirm(announcedThread());
      expect(screen.getByRole("img", { name: "Slack" })).not.toBeNull();
      const arrow = screen.queryByRole("button", {
        name: "Show workers of Thread th-listening",
      });
      expect(arrow !== null).toBe(showWorkers);
      if (showWorkers && arrow !== null) {
        await userEvent.setup().click(arrow);
        focusAndConfirm(announcedThread());
        expect(screen.getByRole("img", { name: "Slack" })).not.toBeNull();
        expect(
          screen.queryByRole("button", {
            name: "Hide workers of Thread th-listening",
          }),
        ).not.toBeNull();
      }
    },
  );

  it.each([false, true] as const)(
    "announces muted archived-thread notifications before and after expansion with Show workers %s",
    async (showWorkers) => {
      const mutedThread = archived(thread("muted-thread", "botA", 800));
      const mounted = mountBotsList([
        bot("botA", 900),
        mutedThread,
        worker("muted-thread-worker", "muted-thread", 700),
      ]);
      setShowArchived(true);
      act(() =>
        useTaskPanelStore
          .getState()
          .setShowWorkers(botsListState.tabId, showWorkers),
      );
      let requestId = 0;
      const watchedChatIds: Array<string | null> = [];
      const hostClient = new HostClient<HostRpcRegistry>({
        registry: hostRpcRegistry,
        schedulingPolicy: hostRpcSchedulingPolicy,
        invalidator: createHostQueryInvalidator(mounted.queryClient),
        findHostById: (hostId) => (hostId === HOST ? mockLocalHostEntry : null),
        messenger: new MockHostMessenger<HostRpcRegistry>({
          registry: hostRpcRegistry,
          requestId: () => `muted-worker-${++requestId}`,
          handlers: {
            "host.notifications.watch": (request) => {
              watchedChatIds.push(request.chatId);
              return Promise.resolve({
                mode:
                  request.chatId === "muted-thread" ||
                  (!showWorkers && request.chatId === "botA")
                    ? "mute"
                    : "automatic",
              });
            },
          },
        }),
      });
      hostClient.setRequestContext(
        createRequestContextFixture({
          origin: "renderer",
          bearerToken: "muted-thread-test",
        }),
      );
      watchRequester = hostClient.createRequester(mockLocalHostEntry);
      onTestFinished(() => {
        watchRequester = null;
        hostClient.dispose();
      });
      mounted.view.rerender(
        <HostRuntimeTestProvider>
          {mounted.panelTree("visible")}
        </HostRuntimeTestProvider>,
      );

      const muted = { name: "Notifications muted" };
      const archivedRow = screen.getByTestId("task-panel-archived-thread-row");
      const indicator = showWorkers
        ? await screen.findByRole("img", muted)
        : await within(archivedRow).findByRole("img", muted);
      if (!showWorkers) {
        expect(indicator.localName).toBe("svg");
        const botMute = await within(botRow("botA")).findByRole("img", muted);
        expect(botMute.localName).toBe("svg");
        expect(
          within(botRow("botA")).getByRole("button", {
            name: "Bot botA",
            description: "",
          }),
        ).toBeTruthy();
      }
      expect(watchedChatIds).toContain("muted-thread");
      const announcedThread = () =>
        screen.getByRole("button", {
          name: showWorkers
            ? "Thread muted-thread"
            : "Thread muted-threadNotifications muted",
          description: showWorkers
            ? exactDescription("Notifications muted")
            : "",
        });
      focusAndConfirm(announcedThread());
      const arrow = screen.queryByRole("button", {
        name: "Show workers of Thread muted-thread",
      });
      expect(arrow !== null).toBe(showWorkers);
      if (showWorkers) {
        if (arrow === null)
          throw new Error("thread worker disclosure is missing");
        await userEvent.setup().click(arrow);
        focusAndConfirm(announcedThread());
        expect(
          screen.queryByRole("button", {
            name: "Hide workers of Thread muted-thread",
          }),
        ).not.toBeNull();
        expect(
          screen.getByRole("img", { name: "Notifications muted" }),
        ).not.toBeNull();
      }
    },
  );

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

  it("keeps only archived roots with qualifying descendants and drops the final path", async () => {
    const mounted = mountBotsList([
      bot("live-root", 900),
      thread("live-thread", "live-root", 850),
      archived(thread("kept-thread", "live-root", 800)),
      archived(thread("empty-thread", "live-root", 750)),
      worker("kept-leaf", "kept-thread", 700),
      worker("idle-leaf", "empty-thread", 650),
      archived(bot("archived-root", 600)),
      archived(thread("archived-root-thread", "archived-root", 550)),
      worker("root-leaf", "archived-root-thread", 500),
      archived(bot("quiet-archived-root", 450)),
      archived(thread("quiet-archived-thread", "quiet-archived-root", 400)),
      worker("quiet-leaf", "quiet-archived-thread", 350),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    expect(headings()).toEqual([]);
    expect(screen.queryAllByTestId("task-panel-worker-row")).toHaveLength(0);
    expect(
      screen.queryAllByTestId("task-panel-archived-thread-row"),
    ).toHaveLength(0);

    botsListState.unreadFailures = new Set(["kept-leaf", "root-leaf"]);
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(headings()).toEqual(["Archived"]);
    expect(
      screen
        .getAllByTestId("task-panel-archived-threads-row")
        .map((row) => row.textContent),
    ).toEqual(["1 archived thread"]);
    const archivedBot = screen.getByTestId("task-panel-archived-bot-row");
    expect(archivedBot.getAttribute("data-chat-id")).toBe("archived-root");
    expect(archivedBot.textContent).toContain("1 thread");
    expect(
      within(archivedBot).queryByRole("button", {
        name: "Show workers of Bot archived-root",
      }),
    ).toBeNull();
    expect(
      screen
        .getAllByTestId("task-panel-archived-thread-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["kept-thread", "archived-root-thread"]);
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", {
        name: "Show workers of Thread kept-thread",
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Show workers of Thread archived-root-thread",
      }),
    );
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["kept-leaf", "root-leaf"]);
    expect(screen.getByText("Worker kept-leaf")).not.toBeNull();
    expect(screen.getByText("Worker root-leaf")).not.toBeNull();

    botsListState.unreadFailures = new Set();
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(headings()).toEqual([]);
    expect(screen.queryAllByTestId("task-panel-archived-bot-row")).toHaveLength(
      0,
    );
    expect(
      screen.queryAllByTestId("task-panel-archived-thread-row"),
    ).toHaveLength(0);
    expect(screen.queryAllByTestId("task-panel-worker-row")).toHaveLength(0);

    setBackground(["root-leaf"]);
    expect(headings()).toEqual(["Archived"]);
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .some((row) => row.getAttribute("data-chat-id") === "root-leaf"),
    ).toBe(true);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("Expected a mounted task");
    const leaf = handle.store.getState().chats.byId["root-leaf"];
    const archivedLeaf = { ...leaf, archivedAt: Date.now() };
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: { ...state.chats.byId, [archivedLeaf.id]: archivedLeaf },
        },
      }));
    });
    expect(headings()).toEqual([]);
    expect(screen.queryAllByTestId("task-panel-archived-bot-row")).toHaveLength(
      0,
    );
  });

  it.each([false, true])(
    "keeps worker search and the list in step at an unchanged archive timestamp (initially archived=%s)",
    async (initiallyArchived) => {
      const child = {
        ...worker("saffron", "cached-starter", 800),
        createdAt: 2,
      };
      mountBotsList([
        archived(bot("cached-starter", 900)),
        { ...child, archivedAt: initiallyArchived ? child.updatedAt : null },
        worker("peer", "cached-starter", 700),
      ]);
      setWorking(["saffron", "peer"]);
      act(() =>
        useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
      );
      const user = userEvent.setup();
      const search = screen.getByTestId("task-panel-bots-search-input");
      const check = async (hidden: boolean) => {
        expect(
          screen
            .getAllByTestId("task-panel-worker-row")
            .map((row) => row.dataset.chatId),
        ).toEqual(hidden ? ["peer"] : ["saffron", "peer"]);
        await user.type(search, "saffron");
        const name = /^Worker of Bot cached-starter:\s*Worker saffron$/;
        if (hidden) {
          await screen.findByTestId("task-panel-bots-search-empty");
          expect(screen.queryByRole("button", { name })).toBeNull();
        } else await screen.findByRole("button", { name });
        await user.clear(search);
      };
      await check(initiallyArchived);
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("task list is not warm");
      const { chats } = handle.store.getState();
      const current = chats.byId[child.id];
      act(() => {
        handle.store.setState({
          chats: {
            ...chats,
            byId: {
              ...chats.byId,
              [child.id]: {
                ...current,
                archivedAt: initiallyArchived ? null : current.updatedAt,
              },
            },
          },
        });
      });
      await check(!initiallyArchived);
    },
  );

  it("lists an archived bot under Archived, and no archived worker, only while it is on", () => {
    mountBotsList(ARCHIVED);
    expect(headings()).toEqual([]);

    setShowArchived(true);

    expect(headings()).toEqual(["Archived"]);
    const archivedRow = screen.getByTestId("task-panel-archived-bot-row");
    expect(archivedRow.getAttribute("data-chat-id")).toBe("botZ");
    expect(archivedRow.textContent).toContain("0 threads");
    expect(archivedRow.textContent).not.toMatch(/worker/i);
    noWorkerIsDrawn();

    setShowArchived(false);
    expect(headings()).toEqual([]);
  });

  it("lists workers of an archived bot with no threads when Show archived is on", () => {
    mountBotsList([
      archived(bot("removed-bot", 50)),
      worker("removed-worker", "removed-bot", 40),
    ]);
    expect(headings()).toEqual([]);
    noWorkerIsDrawn();

    setShowArchived(true);
    expect(
      screen
        .getByTestId("task-panel-archived-bot-row")
        .getAttribute("data-chat-id"),
    ).toBe("removed-bot");
    noWorkerIsDrawn();
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["removed-worker"]);
  });

  it("adds a removed bot's workers when only Show archived changes", () => {
    mountBotsList([
      archived(bot("removed-bot", 50)),
      worker("removed-worker", "removed-bot", 40),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();

    setShowArchived(true);

    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["removed-worker"]);
  });

  it("opens an archived bot and an archived thread as they are, unarchiving neither", async () => {
    mountBotsList([
      ...SEED,
      archived(thread("th-old", "botA", 60)),
      archived(bot("botZ", 50)),
    ]);
    setShowArchived(true);
    const openChatIds = () =>
      Object.values(
        useEpicCanvasStore.getState().canvasByTabId[botsListState.tabId]
          ?.tilesByInstanceId ?? {},
      ).map((tile) => tile?.id);
    const user = userEvent.setup();
    const botRowEl = screen.getByTestId("task-panel-archived-bot-row");

    await user.click(
      within(botRowEl).getByRole("button", {
        name: "Bot botZ",
        description: "",
      }),
    );
    expect(openChatIds()).toContain("botZ");
    expect(botRowEl.classList.contains("bg-foreground/6")).toBe(true);

    await user.click(
      screen.getByRole("button", { name: "Thread th-old", description: "" }),
    );
    expect(openChatIds()).toContain("th-old");
    expect(archiveChat.mutate).not.toHaveBeenCalled();
    expect(archiveChat.mutateAsync).not.toHaveBeenCalled();
  });

  it("draws the Archived heading with its empty note while Show archived is on and none exist", () => {
    mountBotsList(SEED);
    setShowArchived(true);

    expect(headings()).toEqual(["Archived"]);
    expect(screen.getByText("No archived bots.")).toBeTruthy();
  });

  it("reads a stored Archived only as Show archived on, keeping the saved choice", () => {
    mountBotsList(ARCHIVED);

    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Archived);
    });

    expect(headings()).toEqual(["Archived"]);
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

  it.each([
    { enabled: true, enter: false },
    { enabled: true, enter: true },
    { enabled: false, enter: true },
  ])(
    "recovers focus when a filtered parent clears with a failed child (workers=$enabled, Enter=$enter)",
    async ({ enabled, enter }) => {
      const mounted = mountBotsList([
        bot("focus-bot", 900),
        worker("focus-parent", "focus-bot", 800),
        worker("focus-child", "focus-parent", 700),
      ]);
      botsListState.unreadFailures = new Set(["focus-parent", "focus-child"]);
      act(() => mounted.view.rerender(mounted.panelTree("visible")));
      act(() =>
        useTaskPanelStore
          .getState()
          .setShowWorkers(botsListState.tabId, enabled),
      );
      const user = await openMenu();
      await chooseStatus(user, "Failed");
      await user.keyboard("{Escape}");

      const parentLink = screen.getByRole("button", {
        name: "Worker · Worker focus-parent in Bot focus-botOpen",
        description: "",
      });
      act(() => parentLink.focus());
      expect(document.activeElement).toBe(parentLink);
      if (enter) {
        await user.keyboard("{Enter}");
        const active = makeSelectActiveTileRef(botsListState.tabId);
        expect(active(useEpicCanvasStore.getState())?.id).toBe("focus-parent");
      }
      botsListState.unreadFailures = new Set(["focus-child"]);
      act(() => mounted.view.rerender(mounted.panelTree("visible")));

      const childLink = screen.getByRole("button", {
        name: /^Worker · Worker focus-child in /,
      });
      expect(document.activeElement).toBe(enabled ? childLink : document.body);
      expect(
        screen.queryByRole("button", {
          name: /^Worker · Worker focus-parent in /,
        }),
      ).toBeNull();
    },
  );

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

  it.each([
    { defaultShowWorkers: false, taskShowWorkers: false, count: "" },
    { defaultShowWorkers: false, taskShowWorkers: true, count: "1" },
    { defaultShowWorkers: true, taskShowWorkers: false, count: "1" },
    { defaultShowWorkers: true, taskShowWorkers: true, count: "" },
  ])(
    "counts a task choice only when it differs from the layout default ($defaultShowWorkers, $taskShowWorkers)",
    ({ defaultShowWorkers, taskShowWorkers, count }) => {
      mountBotsList(SEED);
      const tabId = botsListState.tabId;
      act(() => {
        useLayoutStore.setState((state) => ({
          arrangement: {
            ...state.arrangement,
            showWorkers: defaultShowWorkers,
          },
        }));
        useTaskPanelStore.getState().setShowWorkers(tabId, taskShowWorkers);
      });

      expect(trigger().textContent).toBe(count);
      expect(trigger().getAttribute("aria-label")).toBe(
        count === "" ? "Filter bots" : "Filter bots, 1 filter active",
      );
    },
  );

  it("keeps a Show workers choice in its tab and out of the layout", async () => {
    mountBotsList(SEED);
    const firstTab = botsListState.tabId;
    const savedLayout = window.localStorage.getItem("traycer-gui-app:layout");
    let secondTab = "";
    act(() => {
      const second = useEpicCanvasStore.getState().duplicateTab(firstTab);
      if (second === null) throw new Error("task tab could not be duplicated");
      secondTab = second;
    });

    const user = await openMenu();
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show workers" }),
    );

    expect(useTaskPanelStore.getState().showWorkersByTabId[firstTab]).toBe(
      true,
    );
    expect(
      useTaskPanelStore.getState().showWorkersByTabId[secondTab],
    ).toBeUndefined();
    expect(useLayoutStore.getState().arrangement.showWorkers).toBe(false);
    expect(window.localStorage.getItem("traycer-gui-app:layout")).toBe(
      savedLayout,
    );
  });

  it("lets an untouched task follow the live layout default and keeps explicit off through changes", () => {
    mountBotsList(SEED);
    const tabId = botsListState.tabId;
    const workers = () => screen.queryAllByTestId("task-panel-worker-row");
    expect(workers()).toHaveLength(0);

    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: { ...state.arrangement, showWorkers: true },
      }));
    });
    expect(workers().length).toBeGreaterThan(0);
    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: { ...state.arrangement, showWorkers: false },
      }));
    });
    expect(workers()).toHaveLength(0);

    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, false));
    expect(workers()).toHaveLength(0);
    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: { ...state.arrangement, showWorkers: false },
      }));
    });
    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: { ...state.arrangement, showWorkers: true },
      }));
    });
    expect(workers()).toHaveLength(0);
  });

  it("forgets a menu override on a fresh task-panel store and returns to the layout default", () => {
    mountBotsList(SEED);
    const tabId = botsListState.tabId;
    act(() => {
      useLayoutStore.setState((state) => ({
        arrangement: { ...state.arrangement, showWorkers: true },
      }));
      useTaskPanelStore.getState().setShowWorkers(tabId, false);
    });
    expect(screen.queryAllByTestId("task-panel-worker-row")).toHaveLength(0);

    act(() =>
      useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true),
    );

    expect(useTaskPanelStore.getState().showWorkersByTabId).toEqual({});
    expect(
      screen.queryAllByTestId("task-panel-worker-row").length,
    ).toBeGreaterThan(0);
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

  it("lists My threads and All threads, then Show workers before Show archived", async () => {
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
    const showWorkers = screen.getByRole("menuitemcheckbox", {
      name: "Show workers",
    });
    expect(myThreads.getAttribute("aria-checked")).toBe("true");
    expect(allThreads.getAttribute("aria-checked")).toBe("false");
    expect(
      allThreads.compareDocumentPosition(showWorkers) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      showWorkers.compareDocumentPosition(showArchived) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getAllByRole("menuitemcheckbox").map((item) => item.textContent),
    ).toEqual(["Show workers", "Show archived"]);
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

  it("writes Show archived to the store and lists the Archived group", async () => {
    mountBotsList([...SEED, archived(bot("botZ", 50))]);
    const user = await openMenu();

    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Show archived" }),
    );
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.All);
    expect(headings()).toEqual(["Archived"]);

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

  it("counts Show workers in the badge and restores exactly the prior list when turned back off", () => {
    setShowArchived(true);
    mountBotsList(SEED);
    const snapshotRows = () =>
      Array.from(
        screen
          .getByTestId("task-panel-bots")
          .querySelectorAll<HTMLElement>("[data-row-key]"),
        (row) => ({
          key: row.dataset.rowKey,
          content: row.textContent,
          controls: Array.from(row.querySelectorAll("button"), (button) => ({
            label: button.getAttribute("aria-label") ?? button.textContent,
            disabled: button.disabled,
            ariaDisabled: button.getAttribute("aria-disabled"),
          })),
        }),
      );
    const before = snapshotRows();
    expect(trigger().textContent).toBe("1");
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toContain("w1");
    expect(trigger().textContent).toBe("2");

    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, false),
    );
    const after = snapshotRows();
    expect(after).toEqual(before);
    expect(screen.queryAllByTestId("task-panel-worker-row")).toEqual([]);
    const list = screen.getByTestId("task-panel-bots");
    expect(list.querySelectorAll("[data-worker-arrow]")).toHaveLength(0);
    expect(
      screen.queryByRole("button", { name: /^Show \d+ more$/ }),
    ).toBeNull();
    expect(trigger().textContent).toBe("1");
  });

  it("shows a worker rename without redrawing sibling rows or the sibling bot block", () => {
    workerBodyRenders.mockClear();
    const observedRows: Parameters<
      typeof taskPanelVirtualList.TaskPanelVirtualList
    >[0]["rows"][] = [];
    const RealList = taskPanelVirtualList.TaskPanelVirtualList;
    const rowsSpy = vi
      .spyOn(taskPanelVirtualList, "TaskPanelVirtualList")
      .mockImplementation((props) => {
        observedRows.push(props.rows);
        return <RealList {...props} />;
      });
    onTestFinished(() => {
      rowsSpy.mockRestore();
    });
    const cloudThread = cloudRow({
      chatId: "cloud-sibling-thread",
      kind: "thread",
      parentId: "botB",
    });
    const siblingCloudThread: CloudChatSummaryV13 = {
      ...cloudThread,
      threadOf: "botB",
    };
    setCloudChats([siblingCloudThread]);
    botsListState.threadsOfOwnBots = new Map([["botB", [siblingCloudThread]]]);
    mountBotsList([
      bot("botA", 900),
      worker("renamed-worker", "botA", 800),
      worker("sibling-worker", "botA", 700),
      bot("botB", 600),
      worker("botB-worker", "botB", 500),
    ]);
    act(() =>
      useTaskPanelStore.getState().setThreadFilter(botsListState.tabId, "all"),
    );
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const rows = screen.getAllByTestId("task-panel-worker-row");
    const renamed = rows.find(
      (row) => row.getAttribute("data-chat-id") === "renamed-worker",
    );
    const sibling = rows.find(
      (row) => row.getAttribute("data-chat-id") === "sibling-worker",
    );
    if (!renamed || !sibling) throw new Error("worker rows are missing");
    const siblingMarkup = sibling.innerHTML;
    const siblingBot = botRow("botB");
    const appendedCloudThread = screen.getByTestId(
      "task-panel-teammate-thread-row",
    );
    const initialRows = observedRows.at(-1);
    if (!initialRows) throw new Error("virtual list rows were not observed");
    const botBVirtualRow = initialRows.find((row) => row.nodeId === "botB");
    const cloudVirtualRow = initialRows.find((row) =>
      row.key.includes("cloud-sibling-thread"),
    );
    if (!botBVirtualRow || !cloudVirtualRow)
      throw new Error("sibling virtual rows are missing");
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task list is not warm");
    const current = handle.store.getState().chats.byId["renamed-worker"];
    workerBodyRenders.mockClear();

    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            "renamed-worker": { ...current, title: "Renamed assistant" },
          },
        },
      }));
    });

    expect(renamed.textContent).toContain("Renamed assistant");
    expect(workerBodyRenders).toHaveBeenCalledWith("renamed-worker");
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .find((row) => row.getAttribute("data-chat-id") === "renamed-worker"),
    ).toBe(renamed);
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .find((row) => row.getAttribute("data-chat-id") === "sibling-worker"),
    ).toBe(sibling);
    expect(sibling.innerHTML).toBe(siblingMarkup);
    expect(botRow("botB")).toBe(siblingBot);
    expect(screen.getByTestId("task-panel-teammate-thread-row")).toBe(
      appendedCloudThread,
    );
    const updatedRows = observedRows.at(-1);
    if (!updatedRows) throw new Error("updated virtual rows were not observed");
    expect(updatedRows.find((row) => row.nodeId === "botB")).toBe(
      botBVirtualRow,
    );
    expect(
      updatedRows.find((row) => row.key.includes("cloud-sibling-thread")),
    ).toBe(cloudVirtualRow);
    expect(
      workerBodyRenders.mock.calls.every(
        ([chatId]) => chatId === "renamed-worker",
      ),
    ).toBe(true);
  });

  it("keeps a mounted 50-row worker page open as a 51st archived worker arrives", async () => {
    const chats = [
      bot("page-bot", 900),
      ...Array.from({ length: 50 }, (_, at) =>
        worker(`page-${String(at).padStart(2, "0")}`, "page-bot", 800 - at),
      ),
    ];
    mountBotsList(chats);
    const tabId = botsListState.tabId;
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(50);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task list is not warm");
    const late = {
      ...archived(worker("page-50", "page-bot", 750)),
      createdAt: 750,
    };
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          allIds: [...state.chats.allIds, late.id],
          byId: { ...state.chats.byId, [late.id]: late },
        },
      }));
    });
    const workerIds = () =>
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id"));
    setShowArchived(true);
    expect(workerIds()).toHaveLength(50);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show 1 more" }));
    expect(workerIds()).toContain("page-50");
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(51);
    setShowArchived(false);
    expect(workerIds()).not.toContain("page-50");
    setShowArchived(true);
    expect(workerIds()).toContain("page-50");
  });

  it("keeps a mounted live worker page open when its 51st row arrives", async () => {
    mountBotsList([
      bot("live-page-bot", 900),
      ...Array.from({ length: 50 }, (_, at) => ({
        ...worker(
          `live-${String(at).padStart(2, "0")}`,
          "live-page-bot",
          800 - at,
        ),
        createdAt: 800 - at,
      })),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(50);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task list is not warm");
    const late = { ...worker("live-50", "live-page-bot", 750), createdAt: 750 };
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          allIds: [...state.chats.allIds, late.id],
          byId: { ...state.chats.byId, [late.id]: late },
        },
      }));
    });
    const ids = () =>
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id"));
    expect(ids()).toHaveLength(50);
    expect(screen.getByRole("button", { name: "Show 1 more" })).toBeTruthy();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Show 1 more" }));
    expect(ids()).toEqual([
      ...Array.from(
        { length: 50 },
        (_, at) => `live-${String(at).padStart(2, "0")}`,
      ),
      "live-50",
    ]);
  });

  it("draws a new worker under a working thread without redrawing its sibling", async () => {
    workerBodyRenders.mockClear();
    mountBotsList(SEED);
    setWorking(["th1"]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    await userEvent
      .setup()
      .click(
        screen.getByRole("button", { name: "Show workers of Thread th1" }),
      );
    const sibling = screen
      .getAllByTestId("task-panel-worker-row")
      .find((row) => row.getAttribute("data-chat-id") === "w3");
    if (!sibling) throw new Error("thread's existing worker row is missing");
    const siblingMarkup = sibling.innerHTML;
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("task list is not warm");
    const added = worker("w4", "th1", 751);
    workerBodyRenders.mockClear();

    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          allIds: [...state.chats.allIds, "w4"],
          byId: { ...state.chats.byId, w4: added },
        },
      }));
    });

    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toContain("w4");
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .find((row) => row.getAttribute("data-chat-id") === "w3"),
    ).toBe(sibling);
    expect(sibling.innerHTML).toBe(siblingMarkup);
    expect(
      workerBodyRenders.mock.calls.some(([chatId]) => chatId === "w3"),
    ).toBe(false);
    setWorking(["th1", "w4"]);
    expect(workerBodyRenders).toHaveBeenCalledWith("w4");
    expect(
      workerBodyRenders.mock.calls.every(([chatId]) => chatId === "w4"),
    ).toBe(true);
    screen.getByRole("button", { name: "Worker w4", description: /Working/ });
    const threadLine = screen.getByTestId(
      "task-panel-thread-row",
    ).parentElement;
    if (!threadLine) throw new Error("thread row has no line container");
    expect(within(threadLine).getByTestId("thread-working-glyph")).toBeTruthy();
  });

  it("keeps held workers open across pane changes and collapses stored state", async () => {
    mountBotsList([
      bot("botA", 900),
      ...Array.from({ length: 51 }, (_, at) => ({
        ...worker(
          `direct-worker-${String(at).padStart(2, "0")}`,
          "botA",
          800 - at,
        ),
        createdAt: 800 - at,
      })),
      thread("th1", "botA", 700),
      worker("thread-worker", "th1", 600),
    ]);
    const tabId = botsListState.tabId;
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    const selectActive = makeSelectActiveTileRef(tabId);
    const store = useEpicCanvasStore.getState();
    const directTile = {
      ...makeOpenableNodeRef({
        id: "direct-worker-50",
        instanceId: "direct-worker-50-tile",
        type: "chat",
        name: "Worker direct-worker-50",
        hostId: HOST,
      }),
      ownerUserId: OWNER,
    };
    const nestedTile = {
      ...makeOpenableNodeRef({
        id: "thread-worker",
        instanceId: "thread-worker-tile",
        type: "chat",
        name: "Worker thread-worker",
        hostId: HOST,
      }),
      ownerUserId: OWNER,
    };
    act(() => {
      store.openBotsPaneTileInTab(tabId, directTile);
      store.openSidePaneTileInTab(tabId, nestedTile);
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (!canvas) throw new Error("task canvas is missing after split");
    const botsPane = findPaneByRole(canvas.root, "bots");
    const threadsPane = findPaneByRole(canvas.root, "threads");
    if (!botsPane || !threadsPane) throw new Error("task panes are missing");

    const user = userEvent.setup();
    act(() => store.setActiveTilePane(tabId, botsPane.id));
    expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
      directTile.instanceId,
    );
    const firstPageAndHeldWorker = [
      ...Array.from(
        { length: 50 },
        (_, at) => `direct-worker-${String(at).padStart(2, "0")}`,
      ),
      "direct-worker-50",
    ];
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(firstPageAndHeldWorker);
    await user.click(screen.getByRole("button", { name: "More for bots" }));
    expect(
      screen
        .getByRole("menuitem", { name: "Collapse all" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await user.keyboard("{Escape}");

    act(() => store.setActiveTilePane(tabId, threadsPane.id));
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["thread-worker"]);
    await user.click(
      screen.getByRole("button", { name: "Show workers of Bot botA" }),
    );
    await user.click(screen.getByRole("button", { name: "More for bots" }));
    const collapse = screen.getByRole("menuitem", { name: "Collapse all" });
    expect(collapse.getAttribute("aria-disabled")).toBeNull();

    act(() => store.setActiveTilePane(tabId, botsPane.id));
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(firstPageAndHeldWorker);
    await user.click(collapse);
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(firstPageAndHeldWorker);
    expect(
      screen
        .getByRole("button", { name: "Hide workers of Bot botA" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    act(() => store.setActiveTilePane(tabId, threadsPane.id));
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toEqual(["thread-worker"]);
    await user.click(screen.getByRole("button", { name: "More for bots" }));
    expect(
      screen
        .getByRole("menuitem", { name: "Collapse all" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it.each([false, true] as const)(
    "retains a held worker across its own diff and clears it on departure with search %s",
    async (searching) => {
      mountBotsList([
        bot("page-bot", 900),
        ...Array.from({ length: 101 }, (_, at) => ({
          ...worker(
            `page-worker-${String(at + 1).padStart(2, "0")}`,
            "page-bot",
            800 - at,
          ),
          createdAt: 800 - at,
        })),
        thread("page-thread", "page-bot", 650),
      ]);
      const tabId = botsListState.tabId;
      act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
      const selectActive = makeSelectActiveTileRef(tabId);
      await userEvent
        .setup()
        .click(
          screen.getByRole("button", { name: "Show workers of Bot page-bot" }),
        );
      const store = useEpicCanvasStore.getState();
      const heldTile = {
        ...makeOpenableNodeRef({
          id: "page-worker-75",
          instanceId: "page-worker-75-original",
          type: "chat",
          name: "Worker page-worker-75",
          hostId: HOST,
        }),
        ownerUserId: OWNER,
      };
      const otherTile = {
        ...makeOpenableNodeRef({
          id: "page-thread",
          instanceId: "page-thread-tile",
          type: "chat",
          name: "Thread page-thread",
          hostId: HOST,
        }),
        ownerUserId: OWNER,
      };
      act(() => {
        store.openBotsPaneTileInTab(tabId, heldTile);
        store.openSidePaneTileInTab(tabId, otherTile);
      });
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (!canvas) throw new Error("task canvas is missing after split");
      const botsPane = findPaneByRole(canvas.root, "bots");
      const threadsPane = findPaneByRole(canvas.root, "threads");
      if (!botsPane || !threadsPane) throw new Error("task panes are missing");
      const user = userEvent.setup();
      act(() => store.setActiveTilePane(tabId, botsPane.id));
      expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
        heldTile.instanceId,
      );
      const heldRows = screen.getAllByTestId("task-panel-worker-row");
      expect(heldRows).toHaveLength(51);
      expect(heldRows.at(-1)?.getAttribute("data-chat-id")).toBe(
        "page-worker-75",
      );
      await user.click(screen.getByRole("button", { name: "Show 50 more" }));
      expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(101);

      const currentRows = () => screen.getAllByTestId("task-panel-worker-row");
      const searchBar = screen.getByTestId("task-panel-bots-search-bar");
      const search = searchBar.querySelector("input");
      if (search === null) throw new Error("Bots search input is missing");
      if (searching) {
        await user.type(search, "page-worker-75");
        expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
      }

      const sameWorkerDiff = makeSnapshotTextDiffTile({
        hostId: HOST,
        chatId: "page-worker-75",
        textId: "page-worker-75-edit",
        filePath: "notes.md",
        beforeContent: "before",
        afterContent: "after",
        title: "Worker page-worker-75 edit",
      });
      act(() => store.openBotsPaneTileInTab(tabId, sameWorkerDiff));
      expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
        sameWorkerDiff.instanceId,
      );
      if (searching) {
        expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
      } else {
        expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(
          101,
        );
      }
      act(() => store.openBotsPaneTileInTab(tabId, heldTile));
      expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
        heldTile.instanceId,
      );
      if (searching) {
        expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
        await user.clear(search);
      }
      expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(101);

      if (searching) {
        await user.type(search, "page-thread");
        expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
      }
      act(() => store.setActiveTilePane(tabId, threadsPane.id));
      if (searching)
        expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
      else expect(currentRows()).toHaveLength(100);
      act(() => store.setActiveTilePane(tabId, botsPane.id));
      if (searching) {
        expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
        await user.clear(search);
      }
      expect(currentRows()).toHaveLength(100);
      expect(screen.getByRole("button", { name: "Show 1 more" })).toBeTruthy();
    },
  );

  it.each([
    { slot: "primary" as const, active: "null" as const, tiles: 1 as const },
    {
      slot: "primary" as const,
      active: "unresolvable" as const,
      tiles: 1 as const,
    },
    {
      slot: "secondary" as const,
      active: "threads" as const,
      tiles: 2 as const,
    },
  ])(
    "holds a paged worker in the mobile $slot tile with $active pane",
    async ({ slot, active, tiles }) => {
      canvasScreen.phone = true;
      canvasScreen.tiles = tiles;
      const mounted = mountBotsList([
        bot("page-bot", 900),
        ...Array.from({ length: 101 }, (_, at) => ({
          ...worker(
            `page-worker-${String(at + 1).padStart(2, "0")}`,
            "page-bot",
            800 - at,
          ),
          createdAt: 800 - at,
        })),
        thread("page-thread", "page-bot", 650),
      ]);
      const tabId = botsListState.tabId;
      act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
      const user = userEvent.setup();
      const store = useEpicCanvasStore.getState();
      const heldTile = makeOpenableNodeRef({
        id: "page-worker-75",
        instanceId: "page-worker-75-mobile",
        type: "chat",
        name: "Worker page-worker-75",
        hostId: HOST,
      });
      const otherTile = makeOpenableNodeRef({
        id: "page-thread",
        instanceId: "page-thread-mobile",
        type: "chat",
        name: "Thread page-thread",
        hostId: HOST,
      });
      const sameWorkerDiff = makeSnapshotTextDiffTile({
        hostId: HOST,
        chatId: "page-worker-75",
        textId: "page-worker-75-mobile-edit",
        filePath: "notes.md",
        beforeContent: "before",
        afterContent: "after",
        title: "Worker page-worker-75 edit",
      });
      act(() => {
        if (slot === "secondary")
          store.openBotsPaneTileInTab(tabId, sameWorkerDiff);
        store.openBotsPaneTileInTab(tabId, heldTile);
        store.openSidePaneTileInTab(tabId, otherTile);
      });
      const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (!canvas) throw new Error("task canvas is missing after split");
      const botsPane = findPaneByRole(canvas.root, "bots");
      const threadsPane = findPaneByRole(canvas.root, "threads");
      if (!botsPane || !threadsPane) throw new Error("task panes are missing");
      const activePaneId = active === "null" ? null : threadsPane.id;
      const tilesByInstanceId =
        active === "unresolvable"
          ? Object.fromEntries(
              Object.entries(canvas.tilesByInstanceId).filter(
                ([instanceId]) => instanceId !== otherTile.instanceId,
              ),
            )
          : canvas.tilesByInstanceId;
      botsListState.mobileTileTarget =
        slot === "primary" ? null : { tabId, slot };
      act(() => {
        mounted.view.rerender(mounted.panelTree("visible"));
        useEpicCanvasStore.setState((state) => ({
          canvasByTabId: {
            ...state.canvasByTabId,
            [tabId]: { ...canvas, activePaneId, tilesByInstanceId },
          },
        }));
        if (slot === "secondary") {
          store.setMobileSecondaryTile(tabId, {
            instanceId: heldTile.instanceId,
            transient: false,
          });
        }
      });
      const fallbackCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (!fallbackCanvas) throw new Error("fallback canvas is missing");
      const primary = selectMobileTile(fallbackCanvas);
      const selected =
        slot === "primary"
          ? primary
          : selectMobileSecondaryTile(
              fallbackCanvas,
              useEpicCanvasStore.getState().mobileSecondaryTileByTabId[tabId],
              primary,
            );
      expect(selected?.ref.instanceId).toBe(heldTile.instanceId);
      const heldRows = screen.getAllByTestId("task-panel-worker-row");
      expect(heldRows).toHaveLength(51);
      expect(heldRows.at(-1)?.getAttribute("data-chat-id")).toBe(
        "page-worker-75",
      );
      await user.click(screen.getByRole("button", { name: "Show 50 more" }));
      expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(101);

      if (slot === "primary") {
        act(() => {
          useEpicCanvasStore.setState((state) => ({
            canvasByTabId: {
              ...state.canvasByTabId,
              [tabId]: { ...canvas, activePaneId: botsPane.id },
            },
          }));
        });
        expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(
          101,
        );
        act(() => store.setActiveTilePane(tabId, threadsPane.id));
        expect(screen.queryAllByTestId("task-panel-worker-row")).toHaveLength(
          0,
        );
        act(() => store.setActiveTilePane(tabId, botsPane.id));
        expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(
          100,
        );
      } else {
        const enterSearch = async () => {
          const input = screen
            .getByTestId("task-panel-bots-search-bar")
            .querySelector("input");
          if (!input) throw new Error("Bots search input is missing");
          await user.type(input, "page-worker-75");
          expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
          return input;
        };
        const search = await enterSearch();
        act(() => {
          store.setMobileSecondaryTile(tabId, {
            instanceId: sameWorkerDiff.instanceId,
            transient: false,
          });
        });
        const diffCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
        if (!diffCanvas) throw new Error("task canvas is missing for diff");
        const diffSelection = selectMobileSecondaryTile(
          diffCanvas,
          useEpicCanvasStore.getState().mobileSecondaryTileByTabId[tabId],
          selectMobileTile(diffCanvas),
        );
        expect(diffSelection?.ref.instanceId).toBe(sameWorkerDiff.instanceId);
        act(() => {
          store.setMobileSecondaryTile(tabId, {
            instanceId: heldTile.instanceId,
            transient: false,
          });
        });
        await user.clear(search);
        expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(
          101,
        );

        const remountedSearch = await enterSearch();
        const canvasBeforeRelease =
          useEpicCanvasStore.getState().canvasByTabId[tabId];
        if (!canvasBeforeRelease)
          throw new Error("task canvas is missing before release");
        act(() => store.setMobileSecondaryTile(tabId, null));
        expect(useEpicCanvasStore.getState().canvasByTabId[tabId]).toBe(
          canvasBeforeRelease,
        );
        act(() =>
          store.setMobileSecondaryTile(tabId, {
            instanceId: heldTile.instanceId,
            transient: false,
          }),
        );
        expect(useEpicCanvasStore.getState().canvasByTabId[tabId]).toBe(
          canvasBeforeRelease,
        );
        await user.clear(remountedSearch);
        expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(
          100,
        );
        expect(
          screen.getByRole("button", { name: "Show 1 more" }),
        ).toBeTruthy();
      }
    },
  );

  it("keeps nested held paths past both first pages scoped to each duplicated view tab", () => {
    const nestedRows = [
      bot("nested-bot", 2000),
      thread("nested-thread", "nested-bot", 1900),
      ...Array.from({ length: 101 }, (_, at) => ({
        ...worker(
          `parent-${String(at + 1).padStart(2, "0")}`,
          "nested-thread",
          1800 - at,
        ),
        createdAt: 1800 - at,
      })),
      ...Array.from({ length: 101 }, (_, at) => ({
        ...worker(
          `child-${String(at + 1).padStart(2, "0")}`,
          "parent-75",
          1600 - at,
        ),
        createdAt: 1600 - at,
      })),
    ];
    const mounted = mountBotsList(nestedRows);
    const store = useEpicCanvasStore.getState();
    const firstTab = botsListState.tabId;
    act(() => useTaskPanelStore.getState().setShowWorkers(firstTab, true));
    let secondTab = "";
    act(() => {
      const duplicated = store.duplicateTab(firstTab);
      if (duplicated === null)
        throw new Error("view tab could not be duplicated");
      secondTab = duplicated;
      useTaskPanelStore.getState().setShowWorkers(secondTab, true);
    });
    const tileFor = (id: string, instanceId: string) => ({
      ...makeOpenableNodeRef({
        id,
        instanceId,
        type: "chat",
        name: `Worker ${id}`,
        hostId: HOST,
      }),
      ownerUserId: OWNER,
    });
    act(() => {
      store.openBotsPaneTileInTab(firstTab, tileFor("child-75", "child-a"));
      store.openSidePaneTileInTab(firstTab, tileFor("parent-75", "parent-a"));
      store.openBotsPaneTileInTab(secondTab, tileFor("child-80", "child-b"));
      store.openSidePaneTileInTab(secondTab, tileFor("parent-80", "parent-b"));
    });
    const firstCanvas = useEpicCanvasStore.getState().canvasByTabId[firstTab];
    const secondCanvas = useEpicCanvasStore.getState().canvasByTabId[secondTab];
    if (!firstCanvas || !secondCanvas)
      throw new Error("duplicated canvases are missing");
    const firstBotsPane = findPaneByRole(firstCanvas.root, "bots");
    const firstThreadsPane = findPaneByRole(firstCanvas.root, "threads");
    const secondBotsPane = findPaneByRole(secondCanvas.root, "bots");
    if (!firstBotsPane || !firstThreadsPane || !secondBotsPane)
      throw new Error("duplicated panes are missing");
    botsListState.tabId = firstTab;
    act(() => store.setActiveTilePane(firstTab, firstBotsPane.id));
    mounted.view.rerender(mounted.panelTree("visible"));
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toContain("child-75");
    botsListState.tabId = secondTab;
    act(() => store.setActiveTilePane(secondTab, secondBotsPane.id));
    mounted.view.rerender(mounted.panelTree("visible"));
    const secondRows = screen
      .getAllByTestId("task-panel-worker-row")
      .map((row) => row.getAttribute("data-chat-id"));
    expect(secondRows).toContain("child-80");
    expect(secondRows).not.toContain("child-75");
    botsListState.tabId = firstTab;
    act(() => store.setActiveTilePane(firstTab, firstThreadsPane.id));
    mounted.view.rerender(mounted.panelTree("visible"));
    const threadsRows = screen
      .getAllByTestId("task-panel-worker-row")
      .map((row) => row.getAttribute("data-chat-id"));
    expect(threadsRows).toContain("parent-75");
    expect(threadsRows).not.toContain("child-75");
    act(() => store.setActiveTilePane(firstTab, firstBotsPane.id));
    mounted.view.rerender(mounted.panelTree("visible"));
    const firstRows = screen
      .getAllByTestId("task-panel-worker-row")
      .map((row) => row.getAttribute("data-chat-id"));
    expect(firstRows).toContain("child-75");
    expect(firstRows).not.toContain("child-80");
  });

  it("Collapse all closes open worker rows and restores their first page", async () => {
    mountBotsList([
      bot("many", 900),
      ...Array.from({ length: 51 }, (_, at) =>
        worker(`many-${String(at).padStart(2, "0")}`, "many", 800 - at),
      ),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: "Show workers of Bot many" }),
    );
    await user.click(screen.getByRole("button", { name: "Show 1 more" }));
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")
        .map((row) => row.getAttribute("data-chat-id")),
    ).toContain("many-50");

    await user.click(screen.getByRole("button", { name: "More for bots" }));
    await user.click(screen.getByRole("menuitem", { name: "Collapse all" }));

    expect(
      screen.getByRole("button", { name: "Show workers of Bot many" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: "Show workers of Bot many" }),
    );
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(50);
    expect(screen.getByRole("button", { name: "Show 1 more" })).toBeTruthy();
  });

  it("finds worker A 53 while closed, open on page one, and after paging", async () => {
    mountBotsList([
      bot("botA", 2000),
      ...Array.from({ length: 105 }, (_, at) => {
        const number = at + 1;
        const padded = String(number).padStart(2, "0");
        const title = `A ${padded}`;
        const updatedAt = 900 - at;
        return {
          ...worker(`a-worker-${padded}`, "botA", updatedAt),
          title,
          createdAt: updatedAt,
        };
      }),
    ]);
    const tabId = botsListState.tabId;
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    const user = userEvent.setup();
    const search = screen
      .getByTestId("task-panel-bots-search-bar")
      .querySelector("input");
    if (!search) throw new Error("Bots search input is missing");
    const expectWorkerSearchResult = async () => {
      await user.type(search, "A 53");
      expect(
        await screen.findByRole("button", {
          name: /^Worker of Bot botA:\s*A 53$/,
        }),
      ).not.toBeNull();
      await user.clear(search);
    };

    expect(
      screen.getByRole("button", { name: "Show workers of Bot botA" }),
    ).toBeTruthy();
    expect(screen.queryByTestId("task-panel-worker-row")).toBeNull();
    await expectWorkerSearchResult();

    await user.click(
      screen.getByRole("button", { name: "Show workers of Bot botA" }),
    );
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(50);
    await expectWorkerSearchResult();
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(50);

    await user.click(screen.getByRole("button", { name: "Show 50 more" }));
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(100);
    expect(
      screen
        .getAllByTestId("task-panel-worker-row")[52]
        ?.getAttribute("data-chat-id"),
    ).toBe("a-worker-53");
    await expectWorkerSearchResult();
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(100);
  });

  it("presses one header's Collapse all for two Bots lists mounted in one tab", async () => {
    botsListState.panelCopies = 2;
    mountBotsList([
      bot("botA", 900),
      worker("workerA", "botA", 800),
      bot("botB", 700),
      worker("workerB", "botB", 600),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    expect(screen.getAllByTestId("task-panel-bots")).toHaveLength(2);
    expect(screen.getAllByTestId("task-panel-worker-row")).toHaveLength(4);
    const user = userEvent.setup();
    await user.click(
      screen.getAllByRole("button", { name: "More for bots" })[0],
    );
    await user.click(screen.getByRole("menuitem", { name: "Collapse all" }));

    expect(screen.queryAllByTestId("task-panel-worker-row")).toHaveLength(0);
    expect(
      screen.getAllByRole("button", { name: "Show workers of Bot botA" }),
    ).toHaveLength(2);
    expect(
      screen.getAllByRole("button", { name: "Show workers of Bot botB" }),
    ).toHaveLength(2);
  });

  it("opens a worker row on a press and on a middle press from this view tab", () => {
    mountBotsList(SEED);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const row = screen
      .getAllByTestId("task-panel-worker-row")
      .find((candidate) => candidate.getAttribute("data-chat-id") === "w1");
    if (!row) throw new Error("worker w1 row is missing");

    fireEvent.click(row);
    fireEvent(row, new MouseEvent("auxclick", { bubbles: true, button: 1 }));

    expect(tileNavigation.openTile).toHaveBeenCalledTimes(2);
    expect(tileNavigation.openTile.mock.calls[0][0]).toMatchObject({
      target: { tabId: botsListState.tabId },
      node: { id: row.getAttribute("data-chat-id") },
      gesture: "explicit",
      dedupe: true,
    });
    expect(tileNavigation.openTile.mock.calls[1][0]).toMatchObject({
      target: { tabId: botsListState.tabId },
      modifiers: { shift: false, alt: false, middle: true },
    });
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

  it("keeps the primary bot highlighted when its thread is in the secondary tile", () => {
    canvasScreen.phone = true;
    canvasScreen.tiles = 2;
    const mounted = mountBotsList([
      bot("botA", 900),
      thread("th1", "botA", 760),
    ]);
    const tabId = botsListState.tabId;
    const store = useEpicCanvasStore.getState();
    const botTile = {
      ...makeOpenableNodeRef({
        id: "botA",
        instanceId: "botA-phone-primary",
        type: "chat",
        name: "Bot botA",
        hostId: HOST,
      }),
      ownerUserId: OWNER,
    };
    const threadTile = {
      ...makeOpenableNodeRef({
        id: "th1",
        instanceId: "th1-phone-secondary",
        type: "chat",
        name: "Thread th1",
        hostId: HOST,
      }),
      ownerUserId: OWNER,
    };
    act(() => {
      store.openBotsPaneTileInTab(tabId, botTile);
      store.openSidePaneTileInTab(tabId, threadTile);
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (!canvas) throw new Error("task canvas is missing");
    const botsPane = findPaneByRole(canvas.root, "bots");
    if (!botsPane) throw new Error("Bots pane is missing");
    botsListState.mobileTileTarget = { tabId, slot: "secondary" };
    act(() => {
      store.setActiveTilePane(tabId, botsPane.id);
      store.setMobileSecondaryTile(tabId, {
        instanceId: threadTile.instanceId,
        transient: false,
      });
      mounted.view.rerender(mounted.panelTree("visible"));
    });

    expect(botRow("botA").classList.contains("bg-foreground/6")).toBe(true);
    expect(
      screen
        .getByTestId("task-panel-thread-row")
        .classList.contains("bg-foreground/6"),
    ).toBe(false);
  });

  it("closes the drawer when pressing a worker whose tile is already in front", () => {
    mountBotsList(SEED);
    act(() => {
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true);
      useEpicCanvasStore.getState().openTileInTab(botsListState.tabId, {
        ...makeOpenableNodeRef({
          id: "w1",
          instanceId: "worker-front",
          type: "chat",
          name: "Worker w1",
          hostId: HOST,
        }),
        ownerUserId: OWNER,
      });
    });
    vi.mocked(botsListState.closeDrawer).mockClear();
    const row = screen
      .getAllByTestId("task-panel-worker-row")
      .find((candidate) => candidate.getAttribute("data-chat-id") === "w1");
    if (!row) throw new Error("worker w1 row is missing");
    fireEvent.click(row);

    expect(botsListState.closeDrawer).toHaveBeenCalledOnce();
  });

  it("closes the drawer when opening a worker row", () => {
    mountBotsList(SEED);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const row = screen
      .getAllByTestId("task-panel-worker-row")
      .find((candidate) => candidate.getAttribute("data-chat-id") === "w1");
    if (!row) throw new Error("worker w1 row is missing");

    fireEvent.click(row);

    expect(botsListState.closeDrawer).toHaveBeenCalledOnce();
    expect(tileNavigation.openTile).toHaveBeenCalledOnce();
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

function workerRowById(id: string): HTMLElement {
  const row = screen
    .getAllByTestId("task-panel-worker-row")
    .find((candidate) => candidate.getAttribute("data-chat-id") === id);
  if (!row) throw new Error(`worker row ${id} is missing`);
  return row;
}

function workerRowContainer(id: string): HTMLElement {
  const container = workerRowById(id).parentElement;
  if (!container) throw new Error(`worker row container ${id} is missing`);
  return container;
}

function exactDescription(expected: string): (actual: string) => boolean {
  return (actual) => actual.trim() === expected;
}

function focusAndConfirm(button: HTMLElement): void {
  act(() => button.focus());
  expect(document.activeElement).toBe(button);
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
  it.each([false, true] as const)(
    "announces an unread restricted thread and its worker disclosure with Show workers %s",
    async (showWorkers) => {
      botsListState.unreadReplies = new Set(["th1"]);
      mountBotsList([
        bot("botA", 900),
        { ...thread("th1", "botA", 800), chatKind: undefined },
        worker("thread-worker", "th1", 700),
      ]);
      const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      if (handle === null) throw new Error("Expected a mounted task");
      act(() => {
        handle.store.setState({
          chatMigration: {
            generation: "generation-a11y",
            seq: 1,
            result: {
              runId: 1,
              quiet: false,
              outcome: "done",
              reason: null,
              kindlessAreUpdating: false,
              chatCreateReadiness: "ready",
              uncheckedChatIds: [
                { ownerUserId: OWNER, chatId: "th1", reason: "no-evidence" },
              ],
              setAsideChatIds: [],
              counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 1 },
            },
            lastFinished: null,
          },
        });
        useTaskPanelStore
          .getState()
          .setShowWorkers(botsListState.tabId, showWorkers);
      });

      const threadName = "Thread th1, unread";
      const announcedThread = () =>
        screen.getByRole("button", {
          name: showWorkers
            ? threadName
            : "Thread th1Couldn't be checked, unread",
          description: showWorkers
            ? exactDescription("Couldn't be checked")
            : "",
        });
      focusAndConfirm(announcedThread());
      const arrow = screen.queryByRole("button", {
        name: "Show workers of Thread th1",
      });
      if (showWorkers) {
        if (arrow === null)
          throw new Error("thread worker disclosure is missing");
        await userEvent.setup().click(arrow);
        focusAndConfirm(announcedThread());
        expect(
          screen.queryByRole("button", {
            name: "Hide workers of Thread th1",
          }),
        ).not.toBeNull();
      } else {
        expect(arrow).toBeNull();
      }
      expect(screen.queryByTestId("task-panel-worker-row") !== null).toBe(
        showWorkers,
      );
    },
  );

  it("announces a panel worker's own status separately from its disclosure before and after expansion", async () => {
    mountBotsList([
      bot("botA", 900),
      worker("w3", "botA", 800),
      worker("nested", "w3", 700),
    ]);
    setWorking(["w3"]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const announcedWorker = () =>
      screen.getByRole("button", {
        name: "Worker w3",
        description: exactDescription("Working"),
      });
    focusAndConfirm(announcedWorker());
    const arrow = screen.queryByRole("button", {
      name: "Show workers of Worker w3",
    });
    if (arrow === null) throw new Error("worker disclosure is missing");
    await userEvent.setup().click(arrow);
    focusAndConfirm(announcedWorker());
    expect(
      screen.queryByRole("button", {
        name: "Hide workers of Worker w3",
      }),
    ).not.toBeNull();
  });

  it.each([false, true] as const)(
    "describes a full working thread with Show workers %s",
    async (showWorkers) => {
      mountBotsList([
        bot("botA", 900),
        thread("th1", "botA", 800),
        worker("thread-worker", "th1", 700),
      ]);
      setWorking(["th1"]);
      act(() =>
        useTaskPanelStore
          .getState()
          .setShowWorkers(botsListState.tabId, showWorkers),
      );
      focusAndConfirm(
        screen.getByRole("button", {
          name: showWorkers ? "Thread th1" : "Thread th1Working",
          description: showWorkers ? exactDescription("Working") : "",
        }),
      );
      const arrow = screen.queryByRole("button", {
        name: "Show workers of Thread th1",
      });
      expect(arrow !== null).toBe(showWorkers);
      if (showWorkers && arrow !== null) {
        await userEvent.setup().click(arrow);
        focusAndConfirm(
          screen.getByRole("button", {
            name: "Thread th1",
            description: exactDescription("Working"),
          }),
        );
        expect(
          screen.queryByRole("button", {
            name: "Hide workers of Thread th1",
          }),
        ).not.toBeNull();
      }
    },
  );

  it.each(["thread", "bot"])(
    "counts a background child once under a closed %s that already shows Waiting",
    async (kind) => {
      mountBotsList(SEED);
      act(() =>
        useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
      );
      const isBot = kind === "bot";
      const title = isBot ? "Bot botA" : "Thread th1";
      const row = isBot
        ? botRow("botA")
        : screen.getByTestId("task-panel-thread-row").parentElement;
      if (!row) throw new Error("thread row has no line container");
      const hide = within(row).queryByRole("button", {
        name: `Hide workers of ${title}`,
      });
      if (hide) await userEvent.setup().click(hide);
      setBackground([isBot ? "w1" : "w3"]);
      expect(
        within(row).getByRole("button", {
          name: `Show workers of ${title}`,
          description: exactDescription("1 working"),
        }),
      ).toBeTruthy();
      if (isBot)
        expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
          "Waiting",
        );
      else expect(within(row).getByTestId("thread-waiting-glyph")).toBeTruthy();
      expect(drawn(row, ".working-dots")).toHaveLength(0);
    },
  );

  it("does not revisit removed bots when a retained thread's count changes", () => {
    setShowArchived(false);
    let visits = 0;
    const useInventory = taskBotsHooks.useArchivedTaskBots;
    const wrappedInventories = new WeakMap<
      readonly ArchivedTaskBot[],
      readonly ArchivedTaskBot[]
    >();
    const inventory = vi
      .spyOn(taskBotsHooks, "useArchivedTaskBots")
      .mockImplementation((enabled) => {
        const removed = useInventory(enabled);
        if (!enabled) return removed;
        const previous = wrappedInventories.get(removed);
        if (previous !== undefined) return previous;
        const wrapped = removed.map((entry) => ({
          threads: entry.threads,
          get chat() {
            visits += 1;
            return entry.chat;
          },
        }));
        wrappedInventories.set(removed, wrapped);
        return wrapped;
      });
    onTestFinished(() => {
      inventory.mockRestore();
    });
    mountBotsList([
      bot("retained-live-bot", 900),
      archived(thread("retained-thread", "retained-live-bot", 800)),
      worker("retained-one", "retained-thread", 700),
      worker("retained-two", "retained-thread", 600),
      ...Array.from({ length: 80 }, (_, at) =>
        archived(
          bot(`inventory-removed-${String(at).padStart(2, "0")}`, 500 - at),
        ),
      ),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    expect(visits).toBeGreaterThan(0);
    visits = 0;
    setWorking(["retained-one"]);
    expect(visits).toBe(0);
    setWorking(["retained-one", "retained-two"]);

    expect(visits).toBe(0);
  });

  it("reuses the open archived block through live worker counts and unrelated ordering changes", () => {
    const outline = vi.spyOn(outlines, "workerOutline");
    onTestFinished(() => {
      outline.mockRestore();
    });
    mountBotsList([
      bot("botA", 900),
      worker("live", "botA", 800),
      archived(bot("removed", 700)),
      worker("nested", "removed", 600),
    ]);
    setShowArchived(true);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    expect(workerRowById("nested")).toBeTruthy();
    const visits = () =>
      outline.mock.calls.filter(([id]) => id === "removed").length;
    const projected = visits();
    expect(projected).toBeGreaterThan(0);
    setWorking(["live"]);
    expect(drawn(workerRowContainer("live"), ".working-dots")).toHaveLength(1);
    expect(visits()).toBe(projected);
    act(() => askApprovalOf(["live"]));
    expect(
      within(workerRowContainer("live")).getByTestId("thread-needs-you-glyph"),
    ).toBeTruthy();
    expect(visits()).toBe(projected);
  });

  it("orders a closed row's worker summary and avoids a duplicate working mark", async () => {
    botsListState.unreadFailures = new Set(["failed-worker"]);
    const mounted = mountBotsList([
      bot("botA", 900),
      worker("failed-worker", "botA", 800),
      worker("asking-worker", "botA", 700),
      worker("working-worker", "botA", 600),
    ]);
    act(() => askApprovalOf(["asking-worker"]));
    setWorking(["botA", "working-worker"]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    const row = botRow("botA");
    const user = userEvent.setup();
    const initiallyOpen = within(row).getByRole("button", {
      name: "Hide workers of Bot botA",
    });
    await user.click(initiallyOpen);
    const arrow = within(row).getByRole("button", {
      name: "Show workers of Bot botA",
    });
    const descriptionId = arrow.getAttribute("aria-describedby");
    if (!descriptionId)
      throw new Error("closed bot arrow has no status summary");
    expect(document.getElementById(descriptionId)?.textContent).toBe(
      "1 failed, 1 needs you, 1 working",
    );
    expect(drawnByTestId(row, "bot-failed-ping")).toHaveLength(1);
    const marks = within(row).getByTestId("bot-state-marks");
    expect(marks.getAttribute("data-bot-activity")).toBe("working");
    expect(drawn(row, ".working-dots")).toHaveLength(1);

    botsListState.unreadFailures = new Set();
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    const updatedArrow = within(botRow("botA")).getByRole("button", {
      name: "Show workers of Bot botA",
    });
    const updatedDescriptionId = updatedArrow.getAttribute("aria-describedby");
    if (!updatedDescriptionId)
      throw new Error("closed bot arrow lost its status summary");
    expect(document.getElementById(updatedDescriptionId)?.textContent).toBe(
      "1 needs you, 1 working",
    );
    expect(drawnByTestId(botRow("botA"), "bot-needs-you-label")).toHaveLength(
      1,
    );
    act(() => askApprovalOf([]));
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    const workingOnlyArrow = within(botRow("botA")).getByRole("button", {
      name: "Show workers of Bot botA",
    });
    const workingOnlyDescriptionId =
      workingOnlyArrow.getAttribute("aria-describedby");
    if (!workingOnlyDescriptionId)
      throw new Error("closed bot arrow lost its working summary");
    expect(document.getElementById(workingOnlyDescriptionId)?.textContent).toBe(
      "1 working",
    );
    expect(drawn(botRow("botA"), ".working-dots")).toHaveLength(1);
    expect(drawnByTestId(botRow("botA"), "bot-needs-you-label")).toHaveLength(
      0,
    );

    await user.click(workingOnlyArrow);
    expect(workingOnlyArrow.getAttribute("aria-describedby")).toBeNull();
  });

  it("describes live failures under a closed bot and drops counts when opened", async () => {
    botsListState.unreadFailures = new Set(["w0", "archived-worker"]);
    mountBotsList([
      bot("botA", 900),
      ...Array.from({ length: 51 }, (_, at) =>
        worker(`w${at}`, "botA", 800 - at),
      ),
      archived(worker("archived-worker", "botA", 700)),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    const row = botRow("botA");
    const arrow = within(row).getByRole("button", {
      name: "Show workers of Bot botA",
    });
    const descriptionId = arrow.getAttribute("aria-describedby");
    if (!descriptionId)
      throw new Error("closed bot arrow has no status description");
    expect(document.getElementById(descriptionId)?.textContent).toBe(
      "1 failed",
    );

    setShowArchived(true);

    const updatedArrow = within(botRow("botA")).getByRole("button", {
      name: "Show workers of Bot botA",
    });
    const updatedDescriptionId = updatedArrow.getAttribute("aria-describedby");
    if (!updatedDescriptionId)
      throw new Error("closed bot arrow lost its status description");
    expect(document.getElementById(updatedDescriptionId)?.textContent).toBe(
      "1 failed",
    );

    await userEvent.setup().click(updatedArrow);
    expect(updatedArrow.getAttribute("aria-describedby")).toBeNull();
  });

  it.each([
    {
      failedIds: ["failed-child"],
      askingIds: [],
      description: "1 failed",
    },
    {
      failedIds: [],
      askingIds: ["asking-one"],
      description: "1 needs you",
    },
    {
      failedIds: [],
      askingIds: ["asking-one", "asking-two"],
      description: "2 need you",
    },
  ])(
    "announces $description on a focused closed worker arrow",
    async ({ failedIds, askingIds, description }) => {
      botsListState.tooltipsSuppressed = false;
      botsListState.unreadFailures = new Set(failedIds);
      mountBotsList([
        bot("botA", 900),
        ...[...failedIds, ...askingIds].map((id, index) =>
          worker(id, "botA", 800 - index),
        ),
      ]);
      act(() => askApprovalOf(askingIds));
      act(() =>
        useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
      );

      const user = userEvent.setup();
      const openArrow = screen.getByRole("button", {
        name: "Hide workers of Bot botA",
      });
      await user.click(openArrow);
      const titleButton = botRow("botA").querySelector<HTMLElement>(
        '[data-slot="task-panel-bot-open"]',
      );
      if (!titleButton) throw new Error("bot title button is missing");
      focusAndConfirm(titleButton);
      await user.tab();
      await waitFor(() => {
        expect(screen.getByRole("tooltip").textContent).toBe(description);
      });
      const arrow = screen.getByRole("button", {
        name: "Show workers of Bot botA",
        description: exactDescription(description),
      });
      expect(document.activeElement).toBe(arrow);

      await user.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
      const arrowAfterEscape = screen.getByRole("button", {
        name: "Show workers of Bot botA",
        description: exactDescription(description),
      });
      expect(document.activeElement).toBe(arrowAfterEscape);

      await user.keyboard("{Enter}");
      expect(arrowAfterEscape.getAttribute("aria-expanded")).toBe("true");
      expect(arrowAfterEscape.getAttribute("aria-describedby")).toBeNull();
    },
  );

  it("shows a separate summary mark on a closed worker row", () => {
    botsListState.unreadFailures = new Set(["worker-failure"]);
    mountBotsList([
      bot("botA", 900),
      worker("parent-worker", "botA", 800),
      worker("worker-failure", "parent-worker", 700),
    ]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    const parent = screen
      .getAllByTestId("task-panel-worker-row")
      .find((row) => row.getAttribute("data-chat-id") === "parent-worker");
    if (!parent) throw new Error("missing parent worker row");
    const parentLine = parent.parentElement;
    if (!parentLine) throw new Error("worker row has no line container");
    expect(
      within(parentLine).getByRole("img", { name: "Failed" }),
    ).toBeTruthy();
    expect(
      within(parentLine)
        .getByRole("button", {
          name: "Show workers of Worker parent-worker",
        })
        .getAttribute("aria-describedby"),
    ).not.toBeNull();
    expect(
      within(parentLine).queryByRole("button", {
        name: "Hide workers of Worker parent-worker",
      }),
    ).toBeNull();
  });

  it("shows a worker's own Needs you beside Working without leaking archived status", () => {
    const mounted = mountBotsList([
      bot("botA", 900),
      worker("active-worker", "botA", 800),
      worker("nested-asking", "active-worker", 700),
      archived(worker("archived-asking", "botA", 600)),
    ]);
    act(() =>
      askApprovalOf(["active-worker", "nested-asking", "archived-asking"]),
    );
    setWorking(["active-worker", "archived-asking"]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    screen.getByRole("button", {
      name: "Worker active-worker",
      description: exactDescription("Working Needs you: approve an action"),
    });
    const activeLine = workerRowContainer("active-worker");
    expect(drawnByTestId(activeLine, "thread-needs-you-glyph")).toHaveLength(1);
    expect(drawn(activeLine, '[aria-label="Needs you"]')).toHaveLength(0);
    expect(drawn(activeLine, ".working-dots")).toHaveLength(1);
    const arrow = within(activeLine).getByRole("button", {
      name: "Show workers of Worker active-worker",
    });
    const arrowDescriptionId = arrow.getAttribute("aria-describedby");
    if (!arrowDescriptionId)
      throw new Error("active worker arrow has no descendant summary");
    expect(document.getElementById(arrowDescriptionId)?.textContent).toBe(
      "1 needs you",
    );
    expect(
      screen
        .queryAllByTestId("task-panel-worker-row")
        .some((row) => row.getAttribute("data-chat-id") === "archived-asking"),
    ).toBe(false);

    setShowArchived(true);
    const archivedAskingLine = workerRowContainer("archived-asking");
    expect(
      drawnByTestId(archivedAskingLine, "thread-needs-you-glyph"),
    ).toHaveLength(0);
    expect(drawn(archivedAskingLine, ".working-dots")).toHaveLength(0);

    act(() => askApprovalOf([]));
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(
      screen.getByRole("button", {
        name: "Worker active-worker",
        description: exactDescription("Working"),
      }),
    ).not.toBeNull();
    const clearedLine = workerRowContainer("active-worker");
    expect(drawnByTestId(clearedLine, "thread-needs-you-glyph")).toHaveLength(
      0,
    );
    expect(drawn(clearedLine, '[aria-label="Needs you"]')).toHaveLength(0);
    expect(drawn(clearedLine, ".working-dots")).toHaveLength(1);
  });

  it("summarizes all three priorities on a closed idle worker without copying its own mark", () => {
    botsListState.unreadFailures = new Set(["nested-failed"]);
    const mounted = mountBotsList([
      bot("botA", 900),
      worker("parent-worker", "botA", 800),
      worker("nested-failed", "parent-worker", 700),
      worker("nested-asking", "parent-worker", 600),
      worker("nested-working", "parent-worker", 500),
    ]);
    act(() => askApprovalOf(["nested-asking"]));
    setWorking(["nested-working"]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    const parent = screen
      .getAllByTestId("task-panel-worker-row")
      .find((row) => row.getAttribute("data-chat-id") === "parent-worker");
    if (!parent) throw new Error("parent worker is not drawn");
    const line = parent.parentElement;
    if (!line) throw new Error("parent worker has no line container");
    const arrow = within(line).getByRole("button", {
      name: "Show workers of Worker parent-worker",
    });
    const descriptionId = arrow.getAttribute("aria-describedby");
    if (!descriptionId) throw new Error("nested summary is missing");
    expect(document.getElementById(descriptionId)?.textContent).toBe(
      "1 failed, 1 needs you, 1 working",
    );
    expect(drawn(line, '[aria-label="Failed"]')).toHaveLength(1);
    expect(drawn(line, '[aria-label="Needs you"]')).toHaveLength(0);
    expect(drawn(line, ".working-dots")).toHaveLength(0);

    botsListState.unreadFailures = new Set();
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(drawn(line, '[aria-label="Failed"]')).toHaveLength(0);
    expect(drawn(line, '[aria-label="Needs you"]')).toHaveLength(1);

    act(() => askApprovalOf([]));
    act(() => mounted.view.rerender(mounted.panelTree("visible")));
    expect(drawn(line, '[aria-label="Failed"]')).toHaveLength(0);
    expect(drawn(line, '[aria-label="Needs you"]')).toHaveLength(0);
    expect(drawn(line, '[aria-label="Working"]')).toHaveLength(1);
  });

  it("keeps a closed working thread's mark beside its hidden worker failure", () => {
    botsListState.unreadFailures = new Set(["w3"]);
    mountBotsList(SEED);
    setWorking(["th1"]);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    const row = screen.getByTestId("task-panel-thread-row");
    const threadLine = row.parentElement;
    if (!threadLine) throw new Error("thread row has no line container");
    expect(within(threadLine).getByTestId("thread-working-glyph")).toBeTruthy();
    expect(within(threadLine).getByTestId("thread-failed-glyph")).toBeTruthy();
    const arrow = within(threadLine).getByRole("button", {
      name: "Show workers of Thread th1",
    });
    const descriptionId = arrow.getAttribute("aria-describedby");
    if (!descriptionId) throw new Error("thread arrow has no worker summary");
    expect(document.getElementById(descriptionId)?.textContent).toBe(
      "1 failed",
    );
    expect(
      screen
        .queryAllByTestId("task-panel-worker-row")
        .some((workerRow) => workerRow.getAttribute("data-chat-id") === "w3"),
    ).toBe(false);
  });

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
      const waitingDot = within(threadRow).getByTestId("thread-waiting-glyph");
      expect(waitingDot.getAttribute("data-status-dot")).toBe("background");
      expect(
        within(threadRow).getByRole("status").getAttribute("aria-label"),
      ).toBe("Waiting");
    });

    it("keeps a failed thread on the thread row, not on its working bot", () => {
      botsListState.unreadFailures = new Set(["th1"]);
      mountBotsList(SEED);
      setWorking(["w1"]);

      const row = botRow("botA");
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Working",
      );
      expect(failedPingsOn(row)).toBe(0);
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

        expect(failedPingsOn(botRow("botA"))).toBe(1);
        expect(failedPingsOn(botRow("botB"))).toBe(0);
      },
    );

    it("shows Failed on the thread row for a failed worker under a thread, not on the bot", () => {
      botsListState.unreadFailures = new Set(["w3"]);
      mountBotsList(SEED);

      expect(failedPingsOn(botRow("botA"))).toBe(0);
      expect(failedPingsOn(botRow("botB"))).toBe(0);
      const threadRow = screen.getByTestId("task-panel-thread-row");
      expect(within(threadRow).getByTestId("thread-failed-glyph")).toBeTruthy();
    });

    it("says no Failed on a bot's row for an archived worker's failure", () => {
      botsListState.unreadFailures = new Set(["aw"]);
      mountBotsList([...SEED, archived(worker("aw", "botA", 100))]);

      expect(failedPingsOn(botRow("botA"))).toBe(0);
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
        bold: within(row)
          .getByRole("button", { name: new RegExp(`^Bot ${id}`) })
          .className.includes(UNREAD_NAME_CLASS),
      };
    };
    const replied = { word: "Replied", bold: true };
    const idle = { word: "Idle", bold: false };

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
    expect(failedPingsOn(botRow("botA"))).toBe(1);
    cleanup();

    botsListState.unreadFailures = new Set();
    mountBotsList(SEED);
    expect(failedPingsOn(botRow("botA"))).toBe(0);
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

describe("compact last-active time on thread rows", () => {
  it("shows compact last-active time on an idle thread, yields to the menu on desktop, and stays visible in the drawer", () => {
    const tenMinutesAgo = Date.now() - 10 * 60_000;
    mountBotsList([
      bot("botA", tenMinutesAgo),
      thread("th1", "botA", tenMinutesAgo),
    ]);

    const row = screen.getByTestId("task-panel-thread-row");
    const time = within(row).getByTestId("chat-row-idle-time");
    expect(time.textContent).toBe("10m");
    expect(time.parentElement?.getAttribute("aria-hidden")).toBe("true");
    expect(time.parentElement?.className).toContain(
      "group-hover/tree-item:hidden",
    );
    expect(time.parentElement?.className).toContain(
      "group-focus-within/tree-item:hidden",
    );
    expect(time.parentElement?.className).toContain(
      "group-has-[[data-row-menu-trigger][aria-expanded=true]]/tree-item:hidden",
    );

    cleanup();
    botsListState.inDrawer = true;
    mountBotsList([
      bot("botA", tenMinutesAgo),
      thread("th1", "botA", tenMinutesAgo),
    ]);

    const drawerTime = within(
      screen.getByTestId("task-panel-thread-row"),
    ).getByTestId("chat-row-idle-time");
    expect(drawerTime.textContent).toBe("10m");
    expect(drawerTime.parentElement?.className).not.toContain(
      "group-hover/tree-item:hidden",
    );
  });

  it("hides the idle time while a thread is working or waiting, and omits an unknown timestamp", () => {
    const threeHoursAgo = Date.now() - 3 * 3_600_000;
    mountBotsList([
      bot("botA", threeHoursAgo),
      thread("th1", "botA", threeHoursAgo),
    ]);
    const row = screen.getByTestId("task-panel-thread-row");
    expect(within(row).getByTestId("chat-row-idle-time").textContent).toBe(
      "3h",
    );

    setWorking(["th1"]);
    expect(within(row).queryByTestId("chat-row-idle-time")).toBeNull();
    expect(within(row).getByTestId("thread-working-glyph")).toBeTruthy();

    setWorking([]);
    setBackground(["th1"]);
    expect(within(row).queryByTestId("chat-row-idle-time")).toBeNull();
    expect(within(row).getByTestId("thread-waiting-glyph")).toBeTruthy();

    cleanup();
    mountBotsList([bot("botA", threeHoursAgo), thread("th-zero", "botA", 0)]);
    expect(
      within(screen.getByTestId("task-panel-thread-row")).queryByTestId(
        "chat-row-idle-time",
      ),
    ).toBeNull();
  });

  it("shows compact last-active time on teammate threads and archived threads", () => {
    const twoDaysAgo = Date.now() - 2 * 86_400_000;
    const threeHoursAgo = Date.now() - 3 * 3_600_000;
    const tb = cloudRow({ chatId: "tb", kind: "bot", parentId: null });
    const tt: CloudChatSummaryV13 = {
      ...cloudRow({ chatId: "tt", kind: "thread", parentId: "tb" }),
      threadOf: "tb",
      publishedAt: twoDaysAgo,
      metadataUpdatedAt: twoDaysAgo,
    };
    botsListState.teammates = [{ ...teammateBot(tb), threads: [tt] }];
    setShowArchived(true);
    mountBotsList([
      bot("botA", threeHoursAgo),
      archived(thread("th-arch", "botA", threeHoursAgo)),
    ]);
    act(() => {
      useTaskPanelStore.getState().setThreadFilter(botsListState.tabId, "all");
    });

    const teammateRow = screen.getByTestId("task-panel-teammate-thread-row");
    const teammateTime = within(teammateRow).getByTestId("chat-row-idle-time");
    expect(teammateTime.textContent).toBe("2d");
    expect(teammateTime.parentElement?.className).not.toContain(
      "group-hover/tree-item:hidden",
    );

    const archivedRow = screen.getByTestId("task-panel-archived-thread-row");
    expect(
      within(archivedRow).getByTestId("chat-row-idle-time").textContent,
    ).toBe("3h");
  });
});

describe("the chats that came ahead of the task's own list of them", () => {
  const ROWS = [
    chatAhead("botA", { updatedAt: 40 }),
    chatAhead("botB", { updatedAt: 30 }),
    chatAhead("th1", {
      title: "Thread th1",
      chatKind: "thread",
      threadOf: "botA",
      parentChatId: "botA",
      parentKind: "chat",
      starterUserId: OWNER,
    }),
    chatAhead("botZ", { archived: true, archivedAt: 5 }),
  ];

  it("are listed as that list has them: nothing is drawn anew when it is in", () => {
    setShowArchived(true);
    const { view, answer } = mountBotsListAhead(ROWS);
    expect(botRowIds()).toEqual(["botA", "botB"]);
    expect(screen.getAllByTestId("task-panel-thread-row")).toHaveLength(1);
    expect(screen.getAllByTestId("task-panel-archived-bot-row")).toHaveLength(
      1,
    );
    const list = screen.getByTestId("task-panel-bots");
    const drawn = list.innerHTML;
    const bot = botRow("botA");
    const thread = screen.getByTestId("task-panel-thread-row");
    const archivedBot = screen.getByTestId("task-panel-archived-bot-row");
    const more = screen.getByRole("button", { name: "More for bots" });

    answer();

    expect(
      view.container.querySelector('[data-testid="task-panel-bots"]'),
    ).toBe(list);
    expect(list.innerHTML).toBe(drawn);
    expect(botRow("botA")).toBe(bot);
    expect(screen.getByTestId("task-panel-thread-row")).toBe(thread);
    expect(screen.getByTestId("task-panel-archived-bot-row")).toBe(archivedBot);
    expect(screen.getByRole("button", { name: "More for bots" })).toBe(more);
  });

  it("are not met before it is in", () => {
    const { answer } = mountBotsListAhead(ROWS);
    expect(useThreadReadStore.getState().byChatId).toEqual({});

    answer();

    expect(Object.keys(useThreadReadStore.getState().byChatId)).toContain(
      "th1",
    );
  });

  it("open at a press, in a tab that keeps none of their names", async () => {
    mountBotsListAhead(ROWS);
    await userEvent
      .setup()
      .click(within(botRow("botB")).getByRole("button", { name: "Bot botB" }));

    const tiles = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[botsListState.tabId]
        ?.tilesByInstanceId ?? {},
    );
    expect(tiles.map((tile) => tile?.id)).toEqual(["botB"]);
    expect(JSON.stringify(tiles)).not.toContain("Bot botB");
  });

  it("opens a bot from ahead rows when workers are on before the answer", async () => {
    mountBotsListAhead(ROWS);
    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    await userEvent
      .setup()
      .click(within(botRow("botB")).getByRole("button", { name: "Bot botB" }));

    const tiles = Object.values(
      useEpicCanvasStore.getState().canvasByTabId[botsListState.tabId]
        ?.tilesByInstanceId ?? {},
    );
    expect(tiles.map((tile) => tile?.id)).toEqual(["botB"]);
  });
});

describe("a first worker view", () => {
  it("does not pass hidden removed bots to the archived section", () => {
    setShowArchived(false);
    let visits = 0;
    const useInventory = taskBotsHooks.useArchivedTaskBots;
    const wrappedInventories = new WeakMap<
      ReadonlyArray<ArchivedTaskBot>,
      ReadonlyArray<ArchivedTaskBot>
    >();
    const inventory = vi
      .spyOn(taskBotsHooks, "useArchivedTaskBots")
      .mockImplementation((enabled) => {
        const removed = useInventory(enabled);
        if (!enabled) return removed;
        const previous = wrappedInventories.get(removed);
        if (previous !== undefined) return previous;
        const wrapped = removed.map((entry) => ({
          get chat() {
            return entry.chat;
          },
          get threads() {
            visits += 1;
            return entry.threads;
          },
        }));
        wrappedInventories.set(removed, wrapped);
        return wrapped;
      });
    onTestFinished(() => inventory.mockRestore());
    mountBotsList([
      bot("pending-live", 900),
      archived(bot("pending-removed", 800)),
    ]);

    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );

    expect(visits).toBe(0);
    expect(screen.queryByTestId("task-panel-archived-bot-row")).toBeNull();
  });
});

describe("the first bot while its list is delayed", () => {
  it("focuses its existing tile after workers turn on and another tile was active", async () => {
    const firstId = "delayed-first-bot";
    noteNewTaskBot(HOST, EPIC_ID, firstId);
    onTestFinished(() => retireNewTaskBotsOf(EPIC_ID));
    const mounted = mountBotsBeforeList([], []);
    const tabId = botsListState.tabId;
    act(() => useTaskPanelStore.getState().setShowWorkers(tabId, true));
    const store = useEpicCanvasStore.getState();
    const firstTile = {
      ...makeOpenableNodeRef({
        id: firstId,
        instanceId: "delayed-first-bot-original",
        type: "chat",
        name: "Bot first",
        hostId: HOST,
      }),
      ownerUserId: OWNER,
    };
    const otherTile = {
      ...makeOpenableNodeRef({
        id: "other-focus-chat",
        instanceId: "other-focus-chat-tile",
        type: "chat",
        name: "Other chat",
        hostId: HOST,
      }),
      ownerUserId: OWNER,
    };
    act(() => {
      store.openBotsPaneTileInTab(tabId, firstTile);
      store.openSidePaneTileInTab(tabId, otherTile);
    });
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (!canvas) throw new Error("the task canvas is missing");
    const threadsPane = findPaneByRole(canvas.root, "threads");
    if (!threadsPane) throw new Error("the other tile pane is missing");
    const selectActive = makeSelectActiveTileRef(tabId);
    act(() => store.setActiveTilePane(tabId, threadsPane.id));
    mounted.view.rerender(mounted.panelTree("visible"));
    expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
      otherTile.instanceId,
    );

    await userEvent
      .setup()
      .click(within(botRow(firstId)).getByRole("button", { name: "New bot" }));

    expect(selectActive(useEpicCanvasStore.getState())?.instanceId).toBe(
      firstTile.instanceId,
    );
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is no longer open");
    expect(handle.store.getState().chats.allIds).toEqual([]);
  });
});

function mountedTitleGuard(displayed: ChatProjection) {
  mountBotsList([displayed]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  const { result } = renderHook(() => usePanelCanOpen("title"), {
    wrapper: ({ children }) => (
      <EpicSessionContext value={handle}>
        <ShowWorkersContext value>
          <PanelListReaderContext value={taskAsDrawn}>
            {children}
          </PanelListReaderContext>
        </ShowWorkersContext>
      </EpicSessionContext>
    ),
  });
  const press = result.current;
  return { handle, press };
}

it.each(["host", "owner"] as const)(
  "refuses the displayed title after only its %s changes live",
  (mismatch) => {
    const displayed = bot("same-id", 900);
    const { handle, press } = mountedTitleGuard(displayed);
    expect(press(displayed, undefined)).toBe(true);
    act(() => {
      handle.store.setState((state) => ({
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [displayed.id]: {
              ...displayed,
              hostId: mismatch === "host" ? "other-host" : HOST,
              userId: mismatch === "owner" ? "other-owner" : OWNER,
            },
          },
        },
      }));
    });

    expect(press(displayed, undefined)).toBe(false);
  },
);

it("refuses the displayed null-host title for its live set-aside owner", () => {
  const displayed = { ...bot("same-id", 900), hostId: null };
  const { handle, press } = mountedTitleGuard(displayed);
  handleHostIds.set(handle, handle.hostId);
  expect(press(displayed, undefined)).toBe(true);
  act(() => {
    handle.store.setState({
      chats: {
        ...handle.store.getState().chats,
        byId: { [displayed.id]: { ...displayed, hostId: handle.hostId } },
      },
      chatMigration: {
        generation: "generation-mismatch",
        seq: 1,
        result: {
          runId: 1,
          quiet: false,
          outcome: "done",
          reason: null,
          kindlessAreUpdating: false,
          chatCreateReadiness: "ready",
          uncheckedChatIds: [],
          setAsideChatIds: [{ ownerUserId: OWNER, chatId: displayed.id }],
          counts: { labelled: 0, unchecked: 0, setAside: 1, waiting: 0 },
        },
        lastFinished: null,
      },
    });
  });

  expect(press(displayed, undefined)).toBe(false);
});

describe.each(BUYING_CASES)("a wait over credits on $name", (buyingCase) => {
  const ask = buyingCase.offer === "link" ? "add credits" : "out of credits";

  afterEach(leaveBuyingCase);

  it("is named on a bot's, a thread's and a worker's row", async () => {
    botsListState.runnerHost = createFakeRunnerHost({
      appStorefront: enterBuyingCase(buyingCase),
    });
    botsListState.tooltipsSuppressed = false;
    mountBotsList([
      bot("botA", 900),
      thread("th1", "botA", 800),
      worker("w1", "botA", 700),
    ]);
    seedRows(
      ["botA", "th1", "w1"].map((chatId) =>
        botServiceEntry({
          epicId: EPIC_ID,
          chatId,
          updatedAt: 10,
          stop: { cause: "credits", account: null },
        }),
      ),
    );

    expect(
      within(botRow("botA")).getByTestId("bot-needs-you-label").textContent,
    ).toBe(`Needs you: ${ask}`);

    const dot = within(screen.getByTestId("task-panel-thread-row")).getByTestId(
      "thread-needs-you-glyph",
    );
    await userEvent.setup().hover(dot);
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      `Needs you: ${ask}`,
    );

    act(() =>
      useTaskPanelStore.getState().setShowWorkers(botsListState.tabId, true),
    );
    screen.getByRole("button", {
      name: "Worker w1",
      description: (said) => said.endsWith(`Needs you: ${ask}`),
    });
  });
});
