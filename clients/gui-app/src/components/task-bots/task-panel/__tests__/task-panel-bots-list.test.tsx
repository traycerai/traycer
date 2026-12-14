import {
  Suspense,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { setCloudChats } from "@/components/epic-canvas/sidebar/__tests__/chat-tree-host-mocks";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  PaneFocusProbeContext,
  PaneSurfaceActivityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { BotSettingsDialogMount } from "../../bot-settings-dialog";
import { closeBotSettings } from "../../bot-settings-dialog-store";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import { TaskPanelThreadsTab } from "../task-panel-threads-tab";
import { TeammateTaskBotsContext } from "../use-teammate-task-bots";
import type { TeammateTaskBot } from "../teammate-task-chats";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useOpenTaskBots } from "../use-task-bots";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { drawnByTestId } from "./bot-marks-queries";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
import * as relativeTime from "@/lib/relative-time";
import * as taskThreadState from "../task-thread-state";
import { TaskPanelScrollerContext } from "../task-rail-context";
import type { VirtualRowPinStore } from "../task-panel-virtual-row-pins";

const capturedPins = vi.hoisted(() => ({ stores: [] as VirtualRowPinStore[] }));
vi.mock("../task-panel-virtual-row-pins", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../task-panel-virtual-row-pins")>();
  return {
    ...actual,
    createVirtualRowPinStore: () => {
      const store = actual.createVirtualRowPinStore();
      capturedPins.stores.push(store);
      return store;
    },
  };
});

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

/**
 * The Bots panel through the real panel and the real left-panel store over a
 * seeded task that holds workers: it draws bots and the threads each person
 * started under them, a teammate's bots and the Archived group, and never a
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
const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.phone,
}));
const archiveSupport = vi.hoisted(() => ({ enabled: true }));
vi.mock("@/hooks/host/use-host-supports-method", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-supports-method")
  >()),
  useHostSupportsMethod: () => archiveSupport.enabled,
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

const EPIC_ID = "task-bots-list";
const HOST = mockLocalHostEntry.hostId;
const OWNER = "owner-user";
const PERSIST_KEY = "traycer-gui-app:left-panel";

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

function bot(id: string, updatedAt: number) {
  return chatProjection(id, {
    title: `Bot ${id}`,
    userId: OWNER,
    hostId: HOST,
    chatKind: "bot",
    updatedAt,
    createdAt: 1,
  });
}

function thread(id: string, parentId: string | null, updatedAt: number) {
  return chatProjection(id, {
    title: `Thread ${id}`,
    userId: OWNER,
    hostId: HOST,
    chatKind: "thread",
    threadOf: parentId ?? "bot-gone",
    parentId,
    updatedAt,
    createdAt: 1,
  });
}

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

function archived<T extends { readonly id: string }>(chat: T): T {
  return { ...chat, archivedAt: 5 };
}

let tabId = "";
let inDrawer = false;
let unreadFailures: ReadonlySet<string> = new Set();
let closeDrawer = vi.fn<() => void>();
let panelTab: "bots" | "threads" = "bots";
let teammates: ReadonlyArray<TeammateTaskBot> = [];
/** What the task's records say about who started a chat, by chat id. */
let starters: Readonly<Record<string, string>> = {};

function indicators() {
  const chats = Object.fromEntries(
    [...unreadFailures].map((id) => [
      id,
      {
        pendingApproval: false,
        pendingInterview: false,
        pendingFork: false,
        unreadFailure: true,
        unreadDone: false,
        unreadCount: 1,
      },
    ]),
  );
  const answer = { epics: {}, chats };
  return { ...answer, byOriginHostId: { [HOST]: answer } };
}

function Panel(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  if (panelTab === "threads") {
    return <TaskPanelThreadsTab epicId={EPIC_ID} tabId={tabId} bots={bots} />;
  }
  return (
    <TeammateTaskBotsContext value={teammates}>
      <TaskPanelDrawerContext value={inDrawer ? closeDrawer : null}>
        <TaskPanelBotsTab
          epicId={EPIC_ID}
          tabId={tabId}
          sessionHostId={HOST}
          bots={bots}
          frontBotId={null}
        />
      </TaskPanelDrawerContext>
    </TeammateTaskBotsContext>
  );
}

function Scroller(props: { readonly children: ReactNode }): ReactNode {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setScroller}>
      <TaskPanelScrollerContext value={scroller}>
        {props.children}
      </TaskPanelScrollerContext>
    </div>
  );
}

type PanelState = "visible" | "suspended" | "unmounted";
interface MountedPanel {
  readonly view: RenderResult;
  readonly panelTree: (state: PanelState) => ReactElement;
}
const SUSPENDED = new Promise<never>(() => {});
function SuspendPanel(props: { readonly active: boolean }): null {
  if (props.active) use(SUSPENDED);
  return null;
}

function PaneActivity(props: { readonly children: ReactNode }): ReactNode {
  const [focused, setFocused] = useState(true);
  const focusedRef = useRef(focused);
  const otherPane = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    focusedRef.current = focused;
    if (!focused) otherPane.current?.focus();
  }, [focused]);
  return (
    <PaneFocusProbeContext.Provider value={() => focusedRef.current}>
      <PaneSurfaceActivityContext.Provider value={{ visible: true, focused }}>
        {props.children}
        <button
          ref={otherPane}
          data-testid="pane-focus-toggle"
          type="button"
          onClick={() => setFocused((current) => !current)}
        >
          Other pane
        </button>
      </PaneSurfaceActivityContext.Provider>
    </PaneFocusProbeContext.Provider>
  );
}

function settingsBots(): ChatProjection[] {
  return Array.from({ length: 120 }, (_, index) =>
    bot(`settings-${String(index).padStart(3, "0")}`, 120 - index),
  );
}

function mount(chats: ChatProjection[]): MountedPanel {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  const { chats: chatsSlice, artifacts } = handle.store.getState();
  handle.store.setState({
    snapshotLoaded: true,
    permissionRole: "editor",
    chatRecordStarters: Object.fromEntries(
      Object.entries(starters).map(([chatId, starter]) => [
        chatRecordKey(OWNER, chatId),
        starter,
      ]),
    ),
    tree: projectTreeSlice(artifacts, chatsSlice),
  });
  tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  const queryClient = new QueryClient();
  const panelTree = (state: PanelState): ReactElement => (
    <QueryClientProvider client={queryClient}>
      <NotificationIndicatorsContext
        value={createNotificationIndicatorsStore(indicators())}
      >
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            <DndContext sensors={[]}>
              <TooltipProvider delayDuration={150}>
                <TooltipsSuppressedProvider value>
                  <Suspense
                    fallback={<div data-testid="bots-suspense-fallback" />}
                  >
                    {state === "unmounted" ? null : (
                      <Scroller>
                        <Panel />
                      </Scroller>
                    )}
                    <SuspendPanel active={state === "suspended"} />
                  </Suspense>
                  <BotSettingsDialogMount epicId={EPIC_ID} />
                </TooltipsSuppressedProvider>
              </TooltipProvider>
            </DndContext>
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </NotificationIndicatorsContext>
    </QueryClientProvider>
  );
  const view = render(panelTree("visible"));
  return { view, panelTree };
}

/** The chat ids of the bots the list draws, in order. */
function botRowIds(): string[] {
  return screen
    .queryAllByTestId("task-panel-bot-row")
    .map((row) => row.getAttribute("data-chat-id") ?? "");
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

/** The host reports these chats as running a turn. */
function setWorking(ids: readonly string[]): void {
  reportActivity(new Set(ids), new Set(ids));
}

/** The host reports these chats as working with no turn: a command, monitor or timer. */
function setBackground(ids: readonly string[]): void {
  reportActivity(new Set(ids), new Set<string>());
}

function reportActivity(
  working: ReadonlySet<string>,
  turn: ReadonlySet<string>,
): void {
  act(() => {
    useAgentActivityStore.setState((state) => {
      const next = new Map(state.byHost);
      next.set(HOST, {
        servedBy: null,
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([[EPIC_ID, { working, turn, doing: new Map() }]]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      });
      return { byHost: next };
    });
  });
}

function botRow(id: string): HTMLElement {
  const row = screen
    .getAllByTestId("task-panel-bot-row")
    .find((candidate) => candidate.getAttribute("data-chat-id") === id);
  if (row === undefined) throw new Error(`no row for ${id}`);
  return row;
}

function failedChipsOn(row: HTMLElement): number {
  return drawnByTestId(row, "side-tab-failed-chip").length;
}

function setShowArchived(on: boolean): void {
  act(() => {
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(
        EPIC_ID,
        on ? CHAT_ARCHIVE_VISIBILITY.All : CHAT_ARCHIVE_VISIBILITY.Unarchived,
      );
  });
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
  viewport.phone = false;
  capturedPins.stores.length = 0;
  archiveSupport.enabled = true;
  taskPanelLayout.reset();
  // A thread is the person's (under its bot, in My threads) once they are
  // signed in; its owner is the person.
  useAuthStore.setState({
    profile: { userId: OWNER, userName: "Person", email: "person@example.com" },
  });
  starters = { th1: OWNER };
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
    writable: true,
  });
  setCloudChats([]);
  inDrawer = false;
  unreadFailures = new Set();
  closeDrawer = vi.fn<() => void>();
  panelTab = "bots";
  teammates = [];
  tileNavigation.openTile.mockReset();
  archiveChats.mutateAsync.mockReset();
  archiveChats.mutateAsync.mockResolvedValue([{ status: "fulfilled" }]);
});

afterEach(() => {
  closeBotSettings();
  cleanup();
  useAuthStore.setState({ profile: null });
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  disposeAllChatSessions();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useLeftPanelStore.setState({ chatArchiveVisibilityByEpicId: {} });
  window.localStorage.removeItem(PERSIST_KEY);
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
      unreadFailures = new Set(["w2x", "r1", "aw", "zf"]);
      mount([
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

  it("draws a failed worker's unread failure on no row of its own, in the Threads panel too", () => {
    unreadFailures = new Set(["w3"]);
    panelTab = "threads";
    mount(SEED);

    expect(screen.queryByTestId("epic-sidebar-item-w3")).toBeNull();
    expect(screen.queryAllByTestId("side-tab-failed-chip")).toEqual([]);
  });

  it("lists a teammate's bot and none of its workers", () => {
    const TB = cloudRow({ chatId: "tb", kind: "bot", parentId: null });
    const TW = cloudRow({ chatId: "tw", kind: "agent", parentId: "tb" });
    setCloudChats([TB, TW]);
    teammates = [teammateBot(TB)];
    mount([bot("botA", 900), worker("w1", "botA", 800)]);

    expect(screen.getAllByTestId("task-panel-teammate-bot-row")).toHaveLength(
      1,
    );
    expect(screen.getByText("Cloud tb.")).toBeTruthy();
    expect(screen.queryByText("Cloud tw.")).toBeNull();
    expect(botRowIds()).toEqual(["botA"]);
  });

  it("nests a thread the person started under its bot and not one another person started", () => {
    starters = { "th-mine": OWNER, "th-theirs": "teammate-1" };
    mount([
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

  it("leads a thread row with the thread mark", () => {
    mount(SEED);

    expect(
      within(screen.getByTestId("task-panel-thread-row")).getByTestId(
        "thread-mark",
      ),
    ).toBeTruthy();
  });
});

describe("Show archived", () => {
  const ARCHIVED = [
    ...SEED,
    archived(worker("aw", "botA", 100)),
    archived(bot("botZ", 50)),
    archived(worker("zw", "botZ", 40)),
  ];

  it("lists an archived bot under Archived with Restore, and no archived worker, only while it is on", async () => {
    mount(ARCHIVED);
    expect(headings()).toEqual([]);

    setShowArchived(true);

    expect(headings()).toEqual(["Archived"]);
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

  it("draws the Archived heading with its empty note while Show archived is on and none exist", () => {
    mount(SEED);
    setShowArchived(true);

    expect(headings()).toEqual(["Archived"]);
    expect(screen.getByText("No archived bots.")).toBeTruthy();
  });

  it("reads a stored Archived only as Show archived on, keeping the saved choice", () => {
    mount(ARCHIVED);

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

  it("returns focus to the filter, pressed without focus, when its menu closes on Escape", async () => {
    mount(SEED);
    const search = screen.getByTestId("task-panel-bots-search-input");
    act(() => search.focus());
    expect(document.activeElement).toBe(search);
    fireEvent.pointerDown(trigger(), { button: 0 });
    await screen.findByRole("menu");
    await userEvent.setup().keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger()));
  });

  it("has the one item, Show archived", async () => {
    mount(SEED);
    await openMenu();

    await screen.findByRole("menuitemcheckbox", { name: "Show archived" });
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

  it("writes Show archived to the store and lists the Archived group", async () => {
    mount([...SEED, archived(bot("botZ", 50))]);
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
    mount(SEED);
    expect(trigger().textContent).toBe("");

    setShowArchived(true);

    expect(trigger().textContent).toBe("1");
  });

  it("counts a stored Archived only as the one option on, and a stored workers view as none", async () => {
    await loadStoredBlob({
      workersView: { showWorkers: true, workingOnly: true },
      archiveView: CHAT_ARCHIVE_VISIBILITY.Unarchived,
    });
    mount(SEED);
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
    mount(SEED);
    await openMenu();

    const item = await screen.findByRole("menuitemcheckbox", {
      name: "Show archived",
    });
    expect(item.getAttribute("aria-checked")).toBe("true");
  });
});

describe("the Bots panel in the phone's drawer", () => {
  beforeEach(() => {
    inDrawer = true;
  });

  it("draws the filter beside the Bots heading", () => {
    mount(SEED);

    const filter = screen.getByTestId("task-panel-bots-filter");
    const heading = screen.getByText("Bots", { exact: true });
    expect(heading.parentElement?.contains(filter)).toBe(true);
  });

  it("draws no worker row in the drawer, with a failed worker in the task", () => {
    unreadFailures = new Set(["w2x"]);
    mount(SEED);

    expect(botRowIds()).toEqual(["botA", "botB"]);
    noWorkerIsDrawn();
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
    mount(THREADS);

    expect(rowTitles("task-panel-thread-row")).toEqual([
      "Thread th-last",
      "Thread th-between",
      "Thread th-first",
    ]);
  });

  it("lists them in the Threads panel the same way", () => {
    panelTab = "threads";
    mount(THREADS);

    expect(rowTitles("task-panel-threads-row")).toEqual([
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
  it("highlights the task's own bot, not a teammate's worker with the same chat id", () => {
    const TB = cloudRow({ chatId: "tb", kind: "bot", parentId: null });
    const SAME_ID = cloudRow({
      chatId: "botB",
      kind: "agent",
      parentId: "tb",
    });
    setCloudChats([TB, SAME_ID]);
    teammates = [teammateBot(TB)];
    mount(SEED);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);

    act(() => {
      revealChatInTaskPanel(handle, tabId, "botB");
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
});

describe("a bot's row reads what happens under it, with Show archived off and on", () => {
  describe.each([
    ["off", false],
    ["on", true],
  ] as const)("with Show archived %s", (_name, archivedShown) => {
    beforeEach(() => {
      if (archivedShown) setShowArchived(true);
    });

    it("says Working, with no count, while a worker of a thread of the bot is in a turn", () => {
      mount(SEED);
      setWorking(["w3"]);

      const row = botRow("botA");
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Working",
      );
      expect(row.textContent).not.toMatch(/worker/i);
      expect(
        within(row).queryByRole("button", { name: /workers|open bot/i }),
      ).toBeNull();
      expect(
        within(botRow("botB")).getByTestId("bot-activity-word").textContent,
      ).toMatch(/^Idle/);
    });

    it("says Waiting while a worker only works in the background", () => {
      mount(SEED);
      setBackground(["w2x"]);

      const marks = within(botRow("botA")).getByTestId("bot-state-marks");
      expect(marks.getAttribute("data-bot-activity")).toBe("waiting");
      expect(marks.querySelector(".working-dots")).toBeNull();
      expect(within(marks).getByTestId("bot-activity-word").textContent).toBe(
        "Waiting",
      );
    });

    it("says Failed beside Working for a failed thread of a bot that works", () => {
      unreadFailures = new Set(["th1"]);
      mount(SEED);
      setWorking(["w1"]);

      const row = botRow("botA");
      expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
        "Working",
      );
      expect(failedChipsOn(row)).toBe(1);
    });

    it.each([
      ["directly under the bot", "w1"],
      ["under a thread of the bot", "w3"],
      ["under another worker", "w2x"],
    ])("says Failed on a bot's row for a failed worker %s", (_where, id) => {
      unreadFailures = new Set([id]);
      mount(SEED);

      expect(failedChipsOn(botRow("botA"))).toBe(1);
      expect(failedChipsOn(botRow("botB"))).toBe(0);
    });

    it("says no Failed on a bot's row for an archived worker's failure", () => {
      unreadFailures = new Set(["aw"]);
      mount([...SEED, archived(worker("aw", "botA", 100))]);

      expect(failedChipsOn(botRow("botA"))).toBe(0);
      noWorkerIsDrawn();
    });
  });

  it("says no Failed on a bot's row once the worker's failure is read", () => {
    unreadFailures = new Set(["w1"]);
    mount(SEED);
    expect(failedChipsOn(botRow("botA"))).toBe(1);
    cleanup();

    unreadFailures = new Set();
    mount(SEED);
    expect(failedChipsOn(botRow("botA"))).toBe(0);
  });

  it("gives an archived bot's row its threads and no worker count", () => {
    setShowArchived(true);
    mount([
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

describe("virtual Bots rows", () => {
  it("publishes the focused row pin and releases it on list unmount", () => {
    taskPanelLayout.setViewport(240);
    mount(
      Array.from({ length: 100 }, (_, index) =>
        bot(`focus-${String(index).padStart(3, "0")}`, 100 - index),
      ),
    );
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior focus row");
    const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (key === undefined) throw new Error("focus row has no virtual key");
    const store = capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    expect(store.getSnapshot().has(key)).toBe(false);
    const changes: boolean[] = [];
    const unsubscribe = store.subscribe(() =>
      changes.push(store.getSnapshot().has(key)),
    );
    try {
      const title = within(row).getByRole("button", { name: /Bot focus-/ });
      act(() => title.focus());
      expect(document.activeElement).toBe(title);
      expect(changes).toContain(true);
      expect(store.getSnapshot().has(key)).toBe(true);
      cleanup();
      expect(changes).toContain(false);
      expect(store.getSnapshot().has(key)).toBe(false);
    } finally {
      unsubscribe();
    }
  });
  it("retains Settings and pending Restore through Suspense, then releases pins when the list is removed", async () => {
    taskPanelLayout.setViewport(240);
    setShowArchived(true);
    let releaseRestore: () => void = () => undefined;
    const held = new Promise<unknown>((resolve) => {
      releaseRestore = () =>
        resolve([
          { status: "fulfilled", value: { updated: true, outcome: "applied" } },
        ]);
    });
    archiveChats.mutateAsync.mockReturnValue(held);
    const { view, panelTree } = mount([
      ...settingsBots(),
      archived(bot("settings-archived", 1)),
    ]);
    const store = capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    const restoreKey = "archived:settings-archived";
    taskPanelLayout.scrollTo(6_000);
    const archivedRow = screen.getByTestId("task-panel-archived-bot-row");
    const user = userEvent.setup();
    await user.click(
      within(archivedRow).getByRole("button", { name: "Restore" }),
    );
    await waitFor(() => expect(store.getSnapshot().has(restoreKey)).toBe(true));
    taskPanelLayout.scrollTo(960);
    const rows = screen.getAllByTestId("task-panel-bot-row");
    const row = rows.at(1);
    if (row === undefined) throw new Error("no interior settings row");
    const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (key === undefined) throw new Error("settings row has no virtual key");
    const trigger = within(row).getByRole("button", { name: "Bot settings" });
    await user.click(trigger);
    await screen.findByRole("dialog");
    taskPanelLayout.scrollTo(4_800);
    expect(row.isConnected).toBe(true);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(store.getSnapshot().has(key)).toBe(true);
    const notifications: number[] = [];
    const unsubscribe = store.subscribe(() =>
      notifications.push(store.getSnapshot().size),
    );
    try {
      view.rerender(panelTree("suspended"));
      await screen.findByTestId("bots-suspense-fallback");
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(store.getSnapshot().has(key)).toBe(true);
      expect(store.getSnapshot().has(restoreKey)).toBe(true);
      view.rerender(panelTree("visible"));
      await waitFor(() =>
        expect(screen.queryByTestId("bots-suspense-fallback")).toBeNull(),
      );
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(store.getSnapshot().has(key)).toBe(true);
      expect(store.getSnapshot().has(restoreKey)).toBe(true);
      view.rerender(panelTree("unmounted"));
      expect(notifications).toContain(0);
      expect(store.getSnapshot().size).toBe(0);
      expect(screen.getByRole("dialog")).toBe(dialog);
    } finally {
      unsubscribe();
      releaseRestore();
      closeBotSettings();
    }
  });
  it("releases the Settings row after its pane loses focus and Settings closes", async () => {
    taskPanelLayout.setViewport(240);
    const { view, panelTree } = mount(settingsBots());
    view.rerender(<PaneActivity>{panelTree("visible")}</PaneActivity>);
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior settings row");
    const key = row.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (key === undefined) throw new Error("settings row has no virtual key");
    const user = userEvent.setup();
    await user.click(within(row).getByRole("button", { name: "Bot settings" }));
    await screen.findByRole("dialog");
    const store = capturedPins.stores.at(-1);
    if (store === undefined)
      throw new Error("the list did not create its pin store");
    expect(store.getSnapshot().has(key)).toBe(true);
    taskPanelLayout.scrollTo(4_800);
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(
      screen.getByTestId("pane-focus-toggle"),
    );
    expect(row.isConnected).toBe(true);
    expect(store.getSnapshot().has(key)).toBe(true);
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByTestId("pane-focus-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => closeBotSettings());
    await waitFor(() => expect(row.isConnected).toBe(false));
    expect(store.getSnapshot().has(key)).toBe(false);
  });

  it("tabs past archived bot rows that cannot be restored", async () => {
    archiveSupport.enabled = false;
    taskPanelLayout.setViewport(240);
    setShowArchived(true);
    mount(
      Array.from({ length: 240 }, (_, index) =>
        archived(
          bot(`archived-focus-${String(index).padStart(3, "0")}`, 240 - index),
        ),
      ),
    );
    const region = screen.getByTestId("task-panel-bots");
    const parent = region.parentElement;
    if (parent === null) throw new Error("Bots region has no scroll parent");
    const outside = document.createElement("button");
    parent.insertBefore(outside, region.nextSibling);
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    expect(
      screen.getAllByTestId("task-panel-archived-bot-row").length,
    ).toBeLessThan(240);
    const add = screen.getByRole("button", { name: "Add a bot" });
    add.focus();
    await userEvent.setup().tab();
    expect(document.activeElement).toBe(outside);
    expect(
      taskPanelLayout.scrollRequests().every((offset) => offset === 0),
    ).toBe(true);
  });

  it("subscribes the bot activity, but not its mounted thread rows, to the clock", () => {
    const clock = vi.spyOn(relativeTime, "useSampledNow");
    const activity = vi.spyOn(taskThreadState, "botActivityParts");
    try {
      mount([
        bot("clock", 100),
        ...Array.from({ length: 30 }, (_, index) => ({
          ...thread(`clock-${index}`, "clock", 100 + index),
          createdAt: [29, 30][index] ?? 30 - index,
        })),
      ]);
      const rows = screen.getAllByTestId("task-panel-thread-row");
      expect(rows).toHaveLength(30);
      const own = botRow("clock");
      expect(drawnByTestId(own, "bot-activity-word")[0]?.textContent).toBe(
        "Idle",
      );
      expect(clock.mock.calls.length).toBeGreaterThan(0);
      expect(clock.mock.calls.length).toBe(activity.mock.calls.length);
      clock.mockClear();
      activity.mockClear();
      act(() => {
        useThreadReadStore.setState((state) => ({
          byChatId: {
            ...state.byChatId,
            clock: { lastSeenAt: 1 },
            "clock-0": { lastSeenAt: 1_000 },
          },
        }));
      });
      const readCalls = clock.mock.calls.length;
      expect(readCalls).toBeGreaterThan(0);
      expect(readCalls).toBe(activity.mock.calls.length);
      expect(
        screen.getAllByTestId("task-panel-thread-row")[1]?.className,
      ).not.toContain("font-semibold");
      clock.mockClear();
      activity.mockClear();
      act(() => {
        useThreadReadStore.setState((state) => ({
          byChatId: {
            ...state.byChatId,
            clock: { lastSeenAt: 2 },
            "clock-0": { lastSeenAt: 1 },
          },
        }));
      });
      expect(clock.mock.calls.length).toBe(readCalls);
      expect(clock.mock.calls.length).toBe(activity.mock.calls.length);
      expect(drawnByTestId(own, "bot-activity-word")[0]?.textContent).toBe(
        "Replied",
      );
      const updated = screen.getAllByTestId("task-panel-thread-row");
      expect(updated[0]?.textContent).toContain("Thread clock-1");
      expect(updated[1]?.textContent).toContain("Thread clock-0");
      expect(updated[1]?.className).toContain("font-semibold");
    } finally {
      clock.mockRestore();
      activity.mockRestore();
    }
  });
  it("windows a large list and remounts a bot with its current activity", () => {
    const count = 3_594;
    taskPanelLayout.setViewport(240);
    mount(
      Array.from({ length: count }, (_, index) =>
        bot(`bulk-${String(index).padStart(4, "0")}`, count - index),
      ),
    );
    const initial = botRowIds();
    expect(initial.length).toBeGreaterThan(0);
    expect(initial.length).toBeLessThan(80);
    taskPanelLayout.scrollTo(11_000);
    const moved = botRowIds();
    expect(moved.length).toBeLessThan(80);
    expect(moved).not.toEqual(initial);
    const id = moved.find((candidate) => !initial.includes(candidate));
    if (id === undefined) throw new Error("no bot entered the viewport");
    const previous = botRow(id);
    taskPanelLayout.scrollTo(0);
    expect(previous.isConnected).toBe(false);
    setWorking([id]);
    expect(botRowIds()).not.toContain(id);
    taskPanelLayout.scrollTo(11_000);
    const remounted = botRow(id);
    expect(remounted).not.toBe(previous);
    expect(drawnByTestId(remounted, "bot-activity-word")[0]?.textContent).toBe(
      "Working",
    );
  });
});

describe("closing Bot settings opened from a row's gear", () => {
  /**
   * WebKit does not focus a button a person taps, so focus sits on another
   * control when the gear is pressed. Its click is dispatched without the
   * focus a mouse press gives it.
   */
  function pressGearUnfocused(row: HTMLElement): HTMLElement {
    const gear = within(row).getByRole("button", { name: "Bot settings" });
    const elsewhere = screen.getByTestId("task-panel-bots-filter");
    act(() => elsewhere.focus());
    expect(document.activeElement).toBe(elsewhere);
    expect(document.activeElement).not.toBe(gear);
    fireEvent.click(gear);
    return gear;
  }

  const CLOSES = [
    {
      how: "Cancel",
      close: async (user: UserEvent) =>
        user.click(screen.getByRole("button", { name: "Cancel" })),
    },
    {
      how: "Escape",
      close: async (user: UserEvent) => user.keyboard("{Escape}"),
    },
  ] as const;

  describe.each([
    { surface: "dialog", phone: false },
    { surface: "bottom sheet on a phone", phone: true },
  ])("as a $surface", ({ phone }) => {
    it.each(CLOSES)(
      "returns focus to the gear that was pressed without focus on $how",
      async ({ close }) => {
        viewport.phone = phone;
        mount(settingsBots());
        const gear = pressGearUnfocused(
          screen.getAllByTestId("task-panel-bot-row")[0],
        );
        await screen.findByRole("dialog");
        await close(userEvent.setup());
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        await waitFor(() => expect(document.activeElement).toBe(gear));
      },
    );
  });

  it("returns focus to the gear of a row scrolled out of the window while Settings was open", async () => {
    taskPanelLayout.setViewport(240);
    mount(settingsBots());
    taskPanelLayout.scrollTo(960);
    const row = screen.getAllByTestId("task-panel-bot-row").at(1);
    if (row === undefined) throw new Error("no interior settings row");
    const gear = pressGearUnfocused(row);
    await screen.findByRole("dialog");
    taskPanelLayout.scrollTo(4_800);
    expect(row.isConnected).toBe(true);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(document.activeElement).toBe(gear));
  });
});
