import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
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
  SidebarBulkSelectionProvider,
  useSidebarBulkSelection,
} from "@/components/epic-canvas/sidebar/epic-sidebar-selection";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipsSuppressedProvider } from "@/components/ui/tooltip-wrapper";
import { chatTreeLayout } from "@/__tests__/chat-tree-virtual-layout";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { projectTreeSlice } from "@/stores/epics/open-epic/projection-helpers";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useSidebarNodeRevealStore } from "@/stores/epics/sidebar-node-reveal-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import { useThreadReadStore } from "@/stores/task-bots/thread-read-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { TaskPanelBotsTab } from "../task-panel-bots-tab";
import { TaskPanelDrawerContext } from "../task-panel-drawer-context";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { TaskPanelScrollerContext } from "../task-rail-context";
import { TaskPanelThreadsTab } from "../task-panel-threads-tab";
import { TeammateTaskBotsContext } from "../use-teammate-task-bots";
import { teammateTaskBots, type TeammateTaskBot } from "../teammate-task-chats";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useOpenTaskBots } from "../use-task-bots";

/**
 * The Bots panel with workers, through the real panel and the real chat tree
 * over a seeded task: which rows the filter lists, in which order, and what
 * the filter menu writes. Layout is in the `bots-panel-workers` browser spec.
 */

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (await import("@/__tests__/chat-tree-virtual-layout")).mockReactVirtual(
    importOriginal,
  ),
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
const tileNavigation = vi.hoisted(() => ({
  openTile: vi.fn<(intent: unknown) => void>(),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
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
vi.mock("@/hooks/epic/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

const EPIC_ID = "task-bots-workers";
const HOST = mockLocalHostEntry.hostId;
const OWNER = "owner-user";

/**
 * Two bots and the workers under them, newest activity first as listed:
 *
 *   botA -- w1 (800), w2 (700) -- w2x (650); thread th1 -- w3 (750)
 *   botB -- b1 (400)
 *   r1 (300), a root worker; th-gone, a thread of no bot -- g1 (200)
 *   archived: botZ -- zw; botA's aw (an archived worker)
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

function runSettings(harnessId: ChatRunSettings["harnessId"]): ChatRunSettings {
  return {
    ultracode: false,
    harnessId,
    model: "model",
    permissionMode: "supervised",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  };
}

function workerRunBy(
  id: string,
  parentId: string,
  harnessId: ChatRunSettings["harnessId"],
) {
  return {
    ...worker(id, parentId, 600),
    settings: runSettings(harnessId),
  };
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
let dndKeyboard = false;
/** Whether the desktop rail's bulk selection stands above the panel. */
let withBulkSelection = false;
let pendingApprovals: ReadonlySet<string> = new Set();
/** What the task's records say about who started a chat, by chat id. */
let starters: Readonly<Record<string, string>> = {};

function indicators() {
  const flagged = (id: string) => ({
    pendingApproval: pendingApprovals.has(id),
    pendingInterview: false,
    pendingFork: false,
    unreadFailure: unreadFailures.has(id),
    unreadDone: false,
    unreadCount: 1,
  });
  const chats = Object.fromEntries(
    [...new Set([...unreadFailures, ...pendingApprovals])].map((id) => [
      id,
      flagged(id),
    ]),
  );
  const answer = { epics: {}, chats };
  return { ...answer, byOriginHostId: { [HOST]: answer } };
}

/** The host reports these chats as running a turn. */
function setWorking(ids: readonly string[]): void {
  const working = new Set(ids);
  act(() => {
    useAgentActivityStore.setState((state) => {
      const next = new Map(state.byHost);
      next.set(HOST, {
        servedBy: null,
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [EPIC_ID, { working, turn: working, doing: new Map() }],
        ]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      });
      return { byHost: next };
    });
  });
}

function ScrollerHolder(props: { readonly children: ReactNode }): ReactNode {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setScroller}>
      <TaskPanelScrollerContext value={scroller}>
        {props.children}
      </TaskPanelScrollerContext>
    </div>
  );
}

function Panel(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  if (panelTab === "threads") {
    return <TaskPanelThreadsTab epicId={EPIC_ID} tabId={tabId} bots={bots} />;
  }
  return <BotsTab bots={bots} />;
}

function BotsTab(props: {
  readonly bots: ReturnType<typeof useOpenTaskBots>;
}): ReactNode {
  const tab = (
    <TeammateTaskBotsContext value={teammates}>
      <TaskPanelDrawerContext value={inDrawer ? closeDrawer : null}>
        <TaskPanelBotsTab
          epicId={EPIC_ID}
          tabId={tabId}
          sessionHostId={HOST}
          bots={props.bots}
          frontBotId={null}
        />
      </TaskPanelDrawerContext>
    </TeammateTaskBotsContext>
  );
  if (!withBulkSelection) return tab;
  return (
    <SidebarBulkSelectionProvider panelId="bots">
      <SelectionReadout />
      {tab}
    </SidebarBulkSelectionProvider>
  );
}

/** What the panel's selection holds, read where the header's actions would. */
function SelectionReadout(): ReactNode {
  const selection = useSidebarBulkSelection();
  return (
    <>
      <output data-testid="selection-readout">
        {selection.selectionMode
          ? selection.selectedVisibleIds.join(",")
          : "off"}
      </output>
      <button type="button" onClick={selection.selectAllVisible}>
        Select every worker
      </button>
    </>
  );
}

function mount(chats: ReturnType<typeof bot>[]): void {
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
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NotificationIndicatorsContext
        value={createNotificationIndicatorsStore(indicators())}
      >
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            <DndContext sensors={dndKeyboard ? undefined : []}>
              <TooltipProvider delayDuration={150}>
                <TooltipsSuppressedProvider value>
                  <ScrollerHolder>
                    <Panel />
                  </ScrollerHolder>
                </TooltipsSuppressedProvider>
              </TooltipProvider>
            </DndContext>
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </NotificationIndicatorsContext>
    </QueryClientProvider>,
  );
}

/** What `SEED` draws with Show workers on and nothing folded by hand. */
const WITH_WORKERS = [
  "botA",
  "w1",
  "th1",
  "w3",
  "w2",
  "w2x",
  "botB",
  "b1",
  "r1",
  "th-gone",
  "g1",
];

/** The ids the list draws, in order: bots and workers alike. */
function listedIds(): string[] {
  return Array.from(
    screen
      .getByTestId("task-panel-bots")
      .querySelectorAll<HTMLElement>(
        '[data-sidebar-node-id], [data-testid="task-panel-archived-bot-row"]',
      ),
    (element) =>
      element.getAttribute("data-sidebar-node-id") ??
      element.getAttribute("data-chat-id") ??
      "",
  );
}

/** `listedIds`, with a teammate's bot blocks, which carry no node id, by their title. */
function listedIdsWithTeammateBots(): string[] {
  return Array.from(
    screen
      .getByTestId("task-panel-bots")
      .querySelectorAll<HTMLElement>(
        '[data-sidebar-node-id], [data-testid="task-panel-teammate-bot-row"]',
      ),
    (element) =>
      element.getAttribute("data-sidebar-node-id") ??
      /Cloud (\S+?)\./.exec(element.textContent)?.[1] ??
      "",
  );
}

function isListed(chatId: string): boolean {
  return listedIds().includes(chatId);
}

function headings(): string[] {
  // A group's heading is the uppercase label; a row can carry the same word.
  return ["Without a bot", "Archived"].filter((label) =>
    screen
      .queryAllByText(label, { exact: true })
      .some((element) =>
        element.parentElement?.classList.contains("uppercase"),
      ),
  );
}

function failedTagIds(): string[] {
  return screen
    .queryAllByTestId("side-tab-failed-chip")
    .map(
      (chip) =>
        chip
          .closest("[data-sidebar-node-id]")
          ?.getAttribute("data-sidebar-node-id") ?? "",
    );
}

/** The worker ids with a checkbox on their row: the rows that can be selected. */
function checkboxIds(): string[] {
  return Array.from(
    screen
      .getByTestId("task-panel-bots")
      .querySelectorAll<HTMLElement>('[data-testid^="epic-sidebar-select-"]'),
    (box) =>
      box.getAttribute("data-testid")?.slice("epic-sidebar-select-".length) ??
      "",
  );
}

/** Opens the ⋯ menu, which holds Select workers. */
async function openMoreMenu(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = userEvent.setup();
  await user.click(screen.getByTestId("epic-sidebar-more-chats"));
  return user;
}

async function startSelecting(): Promise<ReturnType<typeof userEvent.setup>> {
  const user = await openMoreMenu();
  await user.click(await screen.findByTestId("task-panel-bots-select-workers"));
  return user;
}

function setView(showWorkers: boolean, workingOnly: boolean): void {
  act(() => {
    useLeftPanelStore
      .getState()
      .setBotsWorkersView(EPIC_ID, { showWorkers, workingOnly });
  });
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

beforeEach(() => {
  // A thread is the person's (under its bot, in My threads) once they are
  // signed in; its owner is the person.
  useAuthStore.setState({
    profile: { userId: OWNER, userName: "Person", email: "person@example.com" },
  });
  starters = {};
  chatTreeLayout.reset();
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
  dndKeyboard = false;
  withBulkSelection = false;
  tileNavigation.openTile.mockReset();
  useNewConversationModalOpenStore.getState().close();
  useEpicCanvasStore.setState({ pendingRootCreatesByEpic: {} });
  pendingApprovals = new Set();
  archiveChats.mutateAsync.mockReset();
  archiveChats.mutateAsync.mockResolvedValue([{ status: "fulfilled" }]);
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ profile: null });
  useThreadReadStore.setState({ byViewer: {}, byChatId: {} });
  disposeAllChatSessions();
  coolAllEpics();
  useAgentActivityStore.setState({ byHost: new Map() });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useLeftPanelStore.getState().setBotsWorkersView(EPIC_ID, {
    showWorkers: false,
    workingOnly: false,
  });
  useLeftPanelStore.getState().resetChatView(EPIC_ID);
  useEpicSidebarExpansionStore.setState({
    userExpandedByScope: {},
    userCollapsedByScope: {},
  });
});

describe("the Bots panel with its workers hidden", () => {
  it("lists the bots alone, as it always did, while no worker has failed", () => {
    mount(SEED);

    expect(screen.getAllByTestId("task-panel-bot-row")).toHaveLength(2);
    expect(screen.queryByRole("tree", { hidden: true })).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-item-w1")).toBeNull();
    expect(headings()).toEqual([]);
  });

  it("lists a failed worker with its Failed tag, under its bot with the rows above it", () => {
    unreadFailures = new Set(["w2x"]);
    mount(SEED);

    expect(listedIds()).toEqual(["botA", "w2", "w2x", "botB"]);
    expect(failedTagIds()).toEqual(["w2x"]);
  });

  it("keeps an archived worker's unread failure listed, and no other archived worker", () => {
    unreadFailures = new Set(["aw"]);
    mount([
      ...SEED,
      archived(worker("aw", "botA", 100)),
      archived(worker("aw-quiet", "botA", 90)),
    ]);

    expect(listedIds()).toEqual(["botA", "aw", "botB"]);
    expect(failedTagIds()).toEqual(["aw"]);
  });

  it("lists a failed worker under no bot beneath Without a bot", () => {
    unreadFailures = new Set(["r1"]);
    mount(SEED);

    expect(listedIds()).toEqual(["botA", "botB", "r1"]);
    expect(headings()).toEqual(["Without a bot"]);
  });

  it("lists a failed archived worker's bot under Archived while Show archived is off", () => {
    unreadFailures = new Set(["zf"]);
    mount([
      ...SEED,
      archived(bot("botZ", 50)),
      archived(worker("zf", "botZ", 40)),
    ]);

    expect(listedIds()).toEqual(["botA", "botB", "botZ", "zf"]);
    expect(headings()).toEqual(["Archived"]);
  });
});

describe("the Bots panel with Show workers on", () => {
  beforeEach(() => {
    setView(true, false);
  });

  it("lists every thread and worker one level under its bot, newest activity first, a thread's workers under it", () => {
    mount(SEED);

    expect(listedIds()).toEqual(WITH_WORKERS);
    expect(headings()).toEqual(["Without a bot"]);
  });

  it("draws a thread another person started as a row under its bot too, where the plain list holds only the person's", () => {
    starters = { "th-mine": OWNER, "th-theirs": "teammate-1" };
    mount([
      bot("botA", 900),
      thread("th-mine", "botA", 800),
      thread("th-theirs", "botA", 700),
    ]);

    expect(listedIds()).toEqual(["botA", "th-mine", "th-theirs"]);
    expect(screen.queryAllByTestId("task-panel-thread-row")).toEqual([]);

    setView(false, false);
    expect(
      screen
        .getAllByTestId("task-panel-thread-row")
        .map((row) => row.textContent),
    ).toEqual([expect.stringContaining("Thread th-mine")]);
    expect(screen.queryByText("Thread th-theirs")).toBeNull();
  });

  it("keeps the tree's stored fold for a worker's own workers below the top level", () => {
    mount(SEED);
    expect(listedIds().slice(0, 6)).toEqual([
      "botA",
      "w1",
      "th1",
      "w3",
      "w2",
      "w2x",
    ]);

    act(() => {
      useEpicSidebarExpansionStore.getState().collapse(tabId, "chats", "w2");
    });

    expect(listedIds().slice(0, 6)).toEqual([
      "botA",
      "w1",
      "th1",
      "w3",
      "w2",
      "botB",
    ]);
  });

  it("tags a failed worker where it stands, and no bot's Failed line is added by it", () => {
    unreadFailures = new Set(["w3"]);
    mount(SEED);

    expect(failedTagIds()).toEqual(["w3"]);
    const botRows = screen.getAllByTestId("task-panel-bot-row");
    expect(botRows[0].textContent).not.toContain("Failed");
  });

  it("lists a thread whose bot is gone under Without a bot, with its worker under it", () => {
    mount(SEED);

    const ids = listedIds();
    expect(ids.slice(ids.indexOf("r1"))).toEqual(["r1", "th-gone", "g1"]);
  });

  it("lists an archived worker only with Show archived, and an archived bot under Archived with Restore", async () => {
    const chats = [
      ...SEED,
      archived(worker("aw", "botA", 100)),
      archived(bot("botZ", 50)),
      archived(worker("zw", "botZ", 40)),
    ];
    mount(chats);
    expect(isListed("aw")).toBe(false);
    expect(headings()).toEqual(["Without a bot"]);

    setShowArchived(true);

    const ids = listedIds();
    expect(ids).toContain("aw");
    expect(ids.slice(ids.indexOf("botZ"))).toEqual(["botZ", "zw"]);
    expect(headings()).toEqual(["Without a bot", "Archived"]);
    const archivedRow = screen.getByTestId("task-panel-archived-bot-row");
    expect(archivedRow.getAttribute("data-chat-id")).toBe("botZ");

    await userEvent
      .setup()
      .click(within(archivedRow).getByRole("button", { name: "Restore" }));
    expect(archiveChats.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        archived: false,
        chats: [expect.objectContaining({ chatId: "botZ" })],
      }),
    );
  });

  it("draws the Archived heading with its empty note while Show archived is on and none exist", () => {
    mount(SEED);
    setShowArchived(true);

    expect(headings()).toEqual(["Without a bot", "Archived"]);
    expect(screen.getByText("No archived bots.")).toBeTruthy();
  });
});

describe("the Bots panel with Working only on", () => {
  beforeEach(() => {
    setView(true, true);
  });

  it("keeps the workers that work and the failed ones, each with the rows above it, and drops idle ones", () => {
    unreadFailures = new Set(["b1"]);
    mount(SEED);
    setWorking(["w2x"]);

    expect(listedIds()).toEqual(["botA", "w2", "w2x", "botB", "b1"]);
    expect(headings()).toEqual([]);
    expect(failedTagIds()).toEqual(["b1"]);
  });

  it("still lists a failed worker once nothing works", () => {
    unreadFailures = new Set(["w1"]);
    mount(SEED);

    expect(listedIds()).toEqual(["botA", "w1", "botB"]);
  });
});

describe("the Bots filter menu", () => {
  async function openMenu(): Promise<ReturnType<typeof userEvent.setup>> {
    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-bots-filter"));
    return user;
  }

  it("writes Show workers, Working only and the archive view to the stores", async () => {
    mount(SEED);
    const user = await openMenu();

    await user.click(
      await screen.findByRole("menuitemcheckbox", { name: "Show workers" }),
    );
    expect(
      useLeftPanelStore.getState().botsWorkersViewByEpicId[EPIC_ID],
    ).toEqual({ showWorkers: true, workingOnly: false });
    expect(isListed("w1")).toBe(true);

    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Working only" }),
    );
    expect(
      useLeftPanelStore.getState().botsWorkersViewByEpicId[EPIC_ID],
    ).toEqual({ showWorkers: true, workingOnly: true });
    expect(isListed("w1")).toBe(false);

    await user.click(screen.getByText("Show", { selector: "span" }));
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: "All workers" }),
    );
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.All);
  });

  it("disables Working only while workers are hidden", async () => {
    mount(SEED);
    await openMenu();

    const workingOnly = await screen.findByRole("menuitemcheckbox", {
      name: "Working only",
    });
    expect(workingOnly.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Show workers" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("counts the options that are on in the filter's badge", () => {
    setView(true, true);
    mount(SEED);

    expect(screen.getByTestId("task-panel-bots-filter").textContent).toContain(
      "2",
    );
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

  it("closes the drawer on a worker's tap", async () => {
    setView(true, false);
    mount(SEED);

    await userEvent.setup().click(screen.getByTestId("epic-sidebar-item-w1"));

    expect(closeDrawer).toHaveBeenCalledOnce();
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

function rowEl(chatId: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(
    `[data-sidebar-node-id="${chatId}"]`,
  );
  if (row === null) throw new Error(`${chatId} is not listed`);
  return row;
}

describe("the marks on the Bots panel's rows", () => {
  beforeEach(() => {
    setView(true, false);
  });

  const MARKED = [
    bot("botA", 900),
    workerRunBy("w-claude", "botA", "claude"),
    workerRunBy("w-codex", "botA", "codex"),
    worker("w-none", "botA", 500),
    {
      ...thread("th1", "botA", 400),
      createdAt: 5,
    },
  ];

  it("leads a thread row with the thread mark, with workers shown", () => {
    mount(MARKED);

    expect(within(rowEl("th1")).getByTestId("thread-mark")).toBeTruthy();
    expect(within(rowEl("th1")).queryByTestId("worker-mark")).toBeNull();
  });

  it("leads a bot the panel lists no block for with the bot's mascot, as a row", () => {
    mount([
      bot("botA", 900),
      { ...archived(bot("botE", 50)), title: "", parentId: "botA" },
    ]);
    setShowArchived(true);

    const row = rowEl("botE");
    expect(within(row).queryByTestId("worker-mark")).toBeNull();
    expect(within(row).queryByTestId("thread-mark")).toBeNull();
    expect(row.querySelector("svg, img")).not.toBeNull();
  });

  it("leads a thread row with the thread mark in the plain list too", () => {
    setView(false, false);
    mount(MARKED);

    expect(
      within(screen.getByTestId("task-panel-thread-row")).getByTestId(
        "thread-mark",
      ),
    ).toBeTruthy();
  });

  it("leads a worker with its harness's mark, and no worker mark", () => {
    mount(MARKED);

    const claude = rowEl("w-claude");
    const codex = rowEl("w-codex");
    expect(within(claude).queryByTestId("worker-mark")).toBeNull();
    expect(within(codex).queryByTestId("worker-mark")).toBeNull();
    const claudeMark = claude.querySelector("svg");
    const codexMark = codex.querySelector("svg");
    expect(claudeMark).not.toBeNull();
    expect(codexMark).not.toBeNull();
    expect(claudeMark?.outerHTML).not.toBe(codexMark?.outerHTML);
  });

  it("leads a worker with no settings with the worker mark", () => {
    mount(MARKED);

    expect(within(rowEl("w-none")).getByTestId("worker-mark")).toBeTruthy();
  });

  it("shows a working worker's dots at the end of its row, with no spinner in front", () => {
    mount(MARKED);
    setWorking(["w-claude"]);

    const row = rowEl("w-claude");
    const dots = row.querySelector(".working-dots");
    expect(dots).not.toBeNull();
    expect(row.querySelector('[data-status-glyph="running"]')).toBeNull();
    const title = within(row).getByText("Worker w-claude");
    expect(
      title.compareDocumentPosition(dots as Element) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(rowEl("w-codex").querySelector(".working-dots")).toBeNull();
  });

  it("shows the needs-you dot for a worker waiting on an approval", () => {
    pendingApprovals = new Set(["w-codex"]);
    mount(MARKED);

    expect(
      rowEl("w-codex").querySelector(".bg-warning.rounded-full"),
    ).not.toBeNull();
    expect(
      rowEl("w-claude").querySelector(".bg-warning.rounded-full"),
    ).toBeNull();
  });

  it("keeps a failed worker listed inside a folded parent, with the rows above it open", () => {
    unreadFailures = new Set(["w2x"]);
    mount(SEED);
    act(() => {
      useEpicSidebarExpansionStore.getState().collapse(tabId, "chats", "w2");
    });

    expect(listedIds().slice(0, 6)).toEqual([
      "botA",
      "w1",
      "th1",
      "w3",
      "w2",
      "w2x",
    ]);
    expect(failedTagIds()).toEqual(["w2x"]);
  });
});

/** A teammate's cloud row of the fixture task. */
function cloudRow(input: {
  readonly chatId: string;
  /** `null`: the row's computer has stated no kind. */
  readonly kind: "bot" | "agent" | "thread" | null;
  readonly parentId: string | null;
  readonly updatedAt: number;
  readonly ownedByViewer?: boolean;
  readonly archived?: boolean;
}): CloudChatSummaryV13 {
  return {
    identity: {
      taskId: EPIC_ID,
      chatId: input.chatId,
      ownerUserId: input.ownedByViewer === true ? "user-1" : "dana-user",
    },
    ownerHostId: "dana-host",
    createdAt: 100,
    visibility: "task",
    title: `Cloud ${input.chatId}.`,
    isTitleEditedByUser: false,
    parentChatId: input.parentId,
    isArchived: input.archived ?? false,
    runSettingsSummary: null,
    metadataUpdatedAt: input.updatedAt,
    headSha256: null,
    publishedAt: input.updatedAt,
    throughRecordSeq: null,
    isOwnedByViewer: input.ownedByViewer ?? false,
    ...(input.kind === null ? {} : { chatKind: input.kind }),
    ...(input.kind === "thread" && input.parentId !== null
      ? { threadOf: input.parentId }
      : {}),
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

function openedHandle() {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  return handle;
}

describe("the Bots panel's archive view", () => {
  it("keeps a failed worker and its path under Archived only, hiding the live idle ones, and an archived worker shows", () => {
    unreadFailures = new Set(["w2x"]);
    mount([...SEED, archived(worker("aw", "botA", 100))]);
    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Archived);
    });

    setView(false, false);
    expect(listedIds()).toEqual(["botA", "w2", "w2x", "botB"]);
    expect(failedTagIds()).toEqual(["w2x"]);

    setView(true, false);
    expect(listedIds()).toEqual(["botA", "w2", "w2x", "aw", "botB"]);
    expect(isListed("w1")).toBe(false);

    setView(true, true);
    expect(listedIds()).toEqual(["botA", "w2", "w2x", "botB"]);
    expect(failedTagIds()).toEqual(["w2x"]);
  });

  it("lists an archived bot with no title as a row, a failed archived worker under it with Show archived off", () => {
    unreadFailures = new Set(["ef"]);
    mount([
      ...SEED,
      { ...archived(bot("botE", 50)), title: "" },
      archived(worker("ef", "botE", 40)),
    ]);

    expect(listedIds()).toEqual(["botA", "botB", "botE", "ef"]);
    expect(failedTagIds()).toEqual(["ef"]);
    expect(headings()).toEqual(["Without a bot"]);
  });

  it("lists an archived bot with no title as a row with workers and archived shown", () => {
    mount([
      bot("botA", 900),
      worker("w1", "botA", 800),
      { ...archived(bot("botE", 50)), title: "" },
      archived(worker("ew", "botE", 40)),
    ]);
    setView(true, false);
    setShowArchived(true);

    expect(listedIds()).toEqual(["botA", "w1", "botE", "ew"]);
  });
});

describe("the Bots panel's cloud rows", () => {
  const TB = cloudRow({
    chatId: "tb",
    kind: "bot",
    parentId: null,
    updatedAt: 500,
  });
  const TW = cloudRow({
    chatId: "tw",
    kind: "agent",
    parentId: "tb",
    updatedAt: 490,
  });
  const TB2 = cloudRow({
    chatId: "tb2",
    kind: "bot",
    parentId: "tw",
    updatedAt: 480,
  });
  const NESTED = cloudRow({
    chatId: "nested",
    kind: "agent",
    parentId: "tb2",
    updatedAt: 470,
  });

  beforeEach(() => {
    setView(true, false);
  });

  it("draws a teammate bot nested under a cloud worker once, as its own block with its worker under it", () => {
    setCloudChats([TB, TW, TB2, NESTED]);
    teammates = [teammateBot(TB), teammateBot(TB2)];
    mount([bot("botA", 900), worker("w1", "botA", 800)]);

    expect(listedIdsWithTeammateBots()).toEqual([
      "botA",
      "w1",
      "tb",
      "tw",
      "tb2",
      "nested",
    ]);
  });

  it("draws a cloud bot with no block of its own as a row, its worker under it", () => {
    setCloudChats([
      cloudRow({
        chatId: "cb",
        kind: "bot",
        parentId: null,
        updatedAt: 600,
        ownedByViewer: true,
      }),
      cloudRow({ chatId: "cw", kind: "agent", parentId: "cb", updatedAt: 590 }),
      cloudRow({
        chatId: "abc",
        kind: "bot",
        parentId: null,
        updatedAt: 580,
        archived: true,
      }),
      cloudRow({
        chatId: "acw",
        kind: "agent",
        parentId: "abc",
        updatedAt: 570,
      }),
    ]);
    mount([bot("botA", 900), worker("w1", "botA", 800)]);

    expect(listedIds()).toEqual(["botA", "w1", "cb", "cw", "acw"]);
    expect(headings()).toEqual(["Without a bot"]);
  });
});

describe("the Bots panel's folds", () => {
  it("opens the rows above a running worker with Working only, over the person's fold", () => {
    setView(true, true);
    mount(SEED);
    act(() => {
      useEpicSidebarExpansionStore.getState().collapse(tabId, "chats", "w2");
    });
    setWorking(["w2x"]);

    expect(listedIds()).toEqual(["botA", "w2", "w2x", "botB"]);
  });

  it("leaves a failed worker's own fold alone: its idle child stays out of the list", () => {
    unreadFailures = new Set(["w2"]);
    setView(true, false);
    mount(SEED);
    act(() => {
      useEpicSidebarExpansionStore.getState().collapse(tabId, "chats", "w2");
    });

    expect(listedIds()).toEqual([
      "botA",
      "w1",
      "th1",
      "w3",
      "w2",
      "botB",
      "b1",
      "r1",
      "th-gone",
      "g1",
    ]);
  });

  describe("under a bot nested in a worker", () => {
    const NESTED_BOT = [
      bot("botA", 900),
      worker("w2", "botA", 700),
      { ...bot("subbot", 600), parentId: "w2" },
      worker("inside", "subbot", 500),
      bot("botB", 400),
    ];

    it("stops the failed path at the nearest bot, leaving the idle worker above it out", () => {
      unreadFailures = new Set(["inside"]);
      mount(NESTED_BOT);

      expect(listedIds()).toEqual(["botA", "botB", "subbot", "inside"]);
    });

    it("stops the working path at the nearest bot too", () => {
      setView(true, true);
      mount(NESTED_BOT);
      setWorking(["inside"]);

      expect(listedIds()).toEqual(["botA", "botB", "subbot", "inside"]);
    });
  });
});

describe("a reveal in the Bots panel", () => {
  it("highlights the task's own bot, not a teammate's worker with the same chat id", () => {
    const TB = cloudRow({
      chatId: "tb",
      kind: "bot",
      parentId: null,
      updatedAt: 500,
    });
    const SAME_ID = cloudRow({
      chatId: "botB",
      kind: "agent",
      parentId: "tb",
      updatedAt: 490,
    });
    setCloudChats([TB, SAME_ID]);
    teammates = [teammateBot(TB)];
    setView(true, false);
    chatTreeLayout.setViewport(90);
    chatTreeLayout.setRowHeight(() => 30);
    const fillers = (botId: string, prefix: string) =>
      Array.from({ length: 40 }, (_, index) =>
        worker(
          `${prefix}-${String(index).padStart(2, "0")}`,
          botId,
          800 - index,
        ),
      );
    mount([
      bot("botA", 900),
      ...fillers("botA", "a"),
      bot("botB", 850),
      ...fillers("botB", "b"),
    ]);
    chatTreeLayout.scrollTo(100_000);
    // Only the teammate's row with this id is drawn: the task's own bot is
    // far above the window.
    const drawn = document.querySelectorAll('[data-sidebar-node-id="botB"]');
    expect(drawn).toHaveLength(1);
    expect(drawn[0].getAttribute("data-testid")).toBe(
      "epic-sidebar-cloud-item-botB",
    );

    act(() => {
      revealChatInTaskPanel(openedHandle(), tabId, "botB");
    });

    const highlighted = document.querySelector(
      '[data-sidebar-reveal-highlighted="true"]',
    );
    expect(highlighted?.getAttribute("data-sidebar-node-id")).toBe("botB");
    expect(highlighted?.getAttribute("data-testid")).not.toBe(
      "epic-sidebar-cloud-item-botB",
    );
  });
});

describe("a worker row's keyboard in the Bots panel", () => {
  beforeEach(() => {
    dndKeyboard = true;
    setView(true, false);
  });

  const pickedUp = (): boolean =>
    document.body.textContent.includes("Picked up draggable item");

  it("opens the worker on Enter and lifts it on Space, as the Workers panel did", async () => {
    mount(SEED);
    const user = userEvent.setup();
    const row = screen.getByTestId("epic-sidebar-item-w1");

    row.focus();
    await user.keyboard("{Enter}");
    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    expect(pickedUp()).toBe(false);

    await user.keyboard(" ");
    expect(pickedUp()).toBe(true);
    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
  });
});

describe("a bot's block in the Bots panel", () => {
  beforeEach(() => {
    setView(true, false);
  });

  function chevronOf(index: number): Element {
    const folds = screen.getAllByTestId("bots-block-fold");
    const chevron = folds[index].querySelector("svg");
    if (chevron === null) throw new Error("the bot has no chevron");
    return chevron;
  }

  it("opens every bot by default and folds one by its chevron, the others staying open", async () => {
    mount(SEED);
    const user = userEvent.setup();
    expect(listedIds()).toEqual(WITH_WORKERS);

    await user.click(chevronOf(0));

    expect(listedIds()).toEqual(["botA", "botB", "b1", "r1", "th-gone", "g1"]);
    expect(screen.getAllByTestId("bots-block-fold")).toHaveLength(2);

    await user.click(chevronOf(0));

    expect(listedIds()).toEqual(WITH_WORKERS);
  });

  it("keeps a bot's fold by its chat id, so the tree's own fold store holds it", async () => {
    mount(SEED);

    await userEvent.setup().click(chevronOf(1));

    expect(
      Object.values(
        useEpicSidebarExpansionStore.getState().userCollapsedByScope,
      ).some((collapsed) => collapsed.has("botB")),
    ).toBe(true);
    expect(isListed("b1")).toBe(false);
  });

  it("holds a folded bot open for a failed worker under it, with the worker drawn", async () => {
    unreadFailures = new Set(["b1"]);
    mount(SEED);

    await userEvent.setup().click(chevronOf(1));

    expect(listedIds()).toContain("b1");
    expect(failedTagIds()).toEqual(["b1"]);
  });

  it("holds a folded bot open for a working worker under Working only", async () => {
    setView(true, true);
    mount(SEED);
    setWorking(["b1"]);
    expect(listedIds()).toEqual(["botA", "botB", "b1"]);

    await userEvent.setup().click(chevronOf(1));

    expect(listedIds()).toEqual(["botA", "botB", "b1"]);
  });

  describe("right-click menu", () => {
    async function openBlockMenu(botId: string): Promise<void> {
      const block = [
        ...screen.getAllByTestId("task-panel-bot-row"),
        ...screen.queryAllByTestId("task-panel-archived-bot-row"),
      ].find((row) => row.getAttribute("data-chat-id") === botId);
      if (block === undefined) throw new Error(`${botId} has no block`);
      fireEvent.contextMenu(block);
      await screen.findByTestId(`epic-sidebar-context-copy-id-${botId}`);
    }

    it("starts a child agent under the bot from New child agent", async () => {
      mount(SEED);
      await openBlockMenu("botA");

      await userEvent
        .setup()
        .click(screen.getByTestId("epic-sidebar-context-new-child-botA"));

      expect(useNewConversationModalOpenStore.getState().request).toEqual({
        epicId: EPIC_ID,
        tabId,
        placement: null,
        parentId: "botA",
        hostId: null,
      });
    });

    it("copies the bot's id from Copy ID", async () => {
      const user = userEvent.setup();
      const writeText = vi.spyOn(navigator.clipboard, "writeText");
      mount(SEED);
      await openBlockMenu("botB");

      await user.click(screen.getByTestId("epic-sidebar-context-copy-id-botB"));

      expect(writeText).toHaveBeenCalledExactlyOnceWith("botB");
    });

    it("is on an archived bot's block too, and not on a teammate's", async () => {
      const THEIRS = cloudRow({
        chatId: "tb",
        kind: "bot",
        parentId: null,
        updatedAt: 500,
      });
      setCloudChats([THEIRS]);
      teammates = [teammateBot(THEIRS)];
      mount([...SEED, archived(bot("botZ", 50))]);
      setShowArchived(true);

      await openBlockMenu("botZ");

      const theirs = screen.getByTestId("task-panel-teammate-bot-row");
      fireEvent.contextMenu(theirs);
      expect(
        screen.queryByTestId("epic-sidebar-context-copy-id-tb"),
      ).toBeNull();
    });
  });
});

describe("the roots being created in the Bots panel", () => {
  it("draws a pending root under Without a bot, after the chats there", () => {
    setView(true, false);
    mount(SEED);

    act(() => {
      useEpicCanvasStore
        .getState()
        .registerPendingRootCreate(EPIC_ID, "pending-1", "Fresh agent");
    });

    expect(headings()).toEqual(["Without a bot"]);
    const pending = screen.getByText("Fresh agent");
    const last = rowEl("g1");
    expect(
      last.compareDocumentPosition(pending) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("draws one with nothing else under no bot, opening the group", () => {
    setView(true, false);
    mount([bot("botA", 900)]);

    act(() => {
      useEpicCanvasStore
        .getState()
        .registerPendingRootCreate(EPIC_ID, "pending-1", "Fresh agent");
    });

    expect(headings()).toEqual(["Without a bot"]);
    expect(screen.getByText("Fresh agent")).toBeTruthy();
  });
});

describe("a reveal in the Bots panel lands on its row", () => {
  const ME_STARTED = "th-mine";
  const THEY_STARTED = "th-theirs";
  const REVEAL_SEED = [
    bot("botA", 900),
    worker("w1", "botA", 800),
    thread(ME_STARTED, "botA", 700),
    thread(THEY_STARTED, "botA", 600),
    archived(bot("botZ", 50)),
    archived(worker("zw", "botZ", 40)),
    archived(bot("botY", 30)),
    archived(thread("th-arch", "botA", 20)),
    archived(worker("aw", "botA", 10)),
  ];

  beforeEach(() => {
    starters = { [ME_STARTED]: OWNER, [THEY_STARTED]: "teammate-1" };
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT, overrides: {} });
    useSidebarNodeRevealStore.setState({
      requestsByViewTabId: {},
      visibleByViewTabId: {},
    });
  });

  /** The row drawn, flashed, and the request consumed: what landing means. */
  function expectLanded(chatId: string): void {
    expect(isListed(chatId)).toBe(true);
    const flashed = document.querySelector(
      '[data-sidebar-reveal-highlighted="true"]',
    );
    expect(flashed?.getAttribute("data-sidebar-node-id")).toBe(chatId);
    const { requestsByViewTabId, visibleByViewTabId } =
      useSidebarNodeRevealStore.getState();
    expect(requestsByViewTabId[tabId]).toBeUndefined();
    expect(visibleByViewTabId[tabId]?.nodeId).toBe(chatId);
  }

  /**
   * Reveal in Sidebar is the tab menu's, so the chat is open as a tile of the
   * task, which keeps an archived chat's row in the tree once it is served.
   */
  function reveal(chatId: string): void {
    const instanceId = `tile-${chatId}`;
    act(() => {
      useEpicCanvasStore.setState((state) => ({
        canvasByTabId: {
          ...state.canvasByTabId,
          [tabId]: {
            root: {
              kind: "pane",
              id: "reveal-pane",
              tabInstanceIds: [instanceId],
              activeTabId: instanceId,
              previewTabId: null,
              activationHistory: [instanceId],
            },
            activePaneId: "reveal-pane",
            tilesByInstanceId: {
              [instanceId]: {
                id: chatId,
                instanceId,
                type: "chat",
                name: chatId,
                hostId: HOST,
              },
            },
            sizesByGroupId: {},
          },
        },
      }));
      revealChatInTaskPanel(openedHandle(), tabId, chatId);
    });
  }

  it.each([ME_STARTED, THEY_STARTED])(
    "reveals %s with Threads switched off, turning Show workers on",
    (threadId) => {
      useLayoutStore
        .getState()
        .setRegionValues("railThreads", { shown: "hidden" });
      mount(REVEAL_SEED);
      expect(isListed(threadId)).toBe(false);

      reveal(threadId);

      expectLanded(threadId);
      expect(
        useLeftPanelStore.getState().botsWorkersViewByEpicId[EPIC_ID],
      ).toEqual({ showWorkers: true, workingOnly: false });
    },
  );

  it("reveals an archived bot with Show archived off, listing it for the reveal alone", () => {
    mount(REVEAL_SEED);
    expect(isListed("botY")).toBe(false);

    reveal("botY");

    expectLanded("botY");
    expect(isListed("botZ")).toBe(false);
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBeUndefined();
  });

  it("reveals an archived bot with Show archived on", () => {
    mount(REVEAL_SEED);
    setShowArchived(true);
    expect(isListed("botY")).toBe(true);

    reveal("botY");

    expectLanded("botY");
  });

  it("reveals the worker under an archived bot with Show archived off, listing the bot above it", () => {
    mount(REVEAL_SEED);

    reveal("zw");

    expectLanded("zw");
    expect(isListed("botZ")).toBe(true);
  });

  it("reveals an archived thread with Show archived off", () => {
    mount(REVEAL_SEED);

    reveal("th-arch");

    expectLanded("th-arch");
  });

  it("reveals an archived worker with Show archived off", () => {
    mount(REVEAL_SEED);

    reveal("aw");

    expectLanded("aw");
  });
});

describe("the Bots panel honours the view the filter menu sets", () => {
  beforeEach(() => {
    setView(true, false);
  });

  it("orders each bot's threads and workers by the chosen field and direction", () => {
    mount(SEED);
    act(() => {
      useLeftPanelStore.getState().setChatSortField(EPIC_ID, "name");
    });

    expect(listedIds()).toEqual([
      "botA",
      "w2",
      "w2x",
      "w1",
      "th1",
      "w3",
      "botB",
      "b1",
      "r1",
      "th-gone",
      "g1",
    ]);

    act(() => {
      useLeftPanelStore.getState().toggleChatSortDirection(EPIC_ID);
    });

    expect(listedIds()).toEqual([
      "botA",
      "th1",
      "w3",
      "w1",
      "w2",
      "w2x",
      "botB",
      "b1",
      "th-gone",
      "g1",
      "r1",
    ]);
  });

  describe("ownership", () => {
    const THEIR_BOT = cloudRow({
      chatId: "tb",
      kind: "bot",
      parentId: null,
      updatedAt: 500,
    });

    function setOwnership(ownership: "all" | "mine" | "others"): void {
      act(() => {
        useLeftPanelStore.getState().setChatOwnership(EPIC_ID, ownership);
      });
    }

    function mountWithTeammate(): void {
      setCloudChats([
        THEIR_BOT,
        cloudRow({
          chatId: "tw",
          kind: "agent",
          parentId: "tb",
          updatedAt: 490,
        }),
      ]);
      teammates = [teammateBot(THEIR_BOT)];
      mount([bot("botA", 900), worker("w1", "botA", 800)]);
    }

    it("lists the person's own workers under Mine and a teammate's under Others", () => {
      mountWithTeammate();
      expect(listedIdsWithTeammateBots()).toEqual(["botA", "w1", "tb", "tw"]);

      setOwnership("mine");
      expect(listedIdsWithTeammateBots()).toEqual(["botA", "w1", "tb"]);

      setOwnership("others");
      expect(listedIdsWithTeammateBots()).toEqual(["botA", "tb", "tw"]);
    });

    it("keeps a failed worker listed, with its Failed tag, whatever the ownership", () => {
      unreadFailures = new Set(["w1"]);
      mountWithTeammate();

      setOwnership("others");

      expect(listedIdsWithTeammateBots()).toEqual(["botA", "w1", "tb", "tw"]);
      expect(failedTagIds()).toEqual(["w1"]);
    });
  });
});

describe("the Bots panel's keyboard", () => {
  beforeEach(() => {
    setView(true, false);
  });

  it("opens the search with the key typed on a focused worker row", async () => {
    mount(SEED);
    const user = userEvent.setup();

    screen.getByTestId("epic-sidebar-item-w1").focus();
    await user.keyboard("n");

    const field = await screen.findByTestId("task-panel-bots-search-input");
    expect(field).toHaveProperty("value", "n");
    expect(document.activeElement).toBe(field);
  });

  it("types a key into the search box without opening it again", async () => {
    mount(SEED);
    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-bots-search-input"));

    await user.keyboard("w2");

    expect(screen.getByTestId("task-panel-bots-search-input")).toHaveProperty(
      "value",
      "w2",
    );
  });

  it("leaves a typed key alone while selecting", async () => {
    withBulkSelection = true;
    mount(SEED);
    const user = await startSelecting();

    screen.getByTestId("epic-sidebar-item-w1").focus();
    await user.keyboard("n");

    expect(screen.getByTestId("task-panel-bots-search-input")).toHaveProperty(
      "value",
      "",
    );
  });
});

describe("the Bots panel with Working only and nothing working", () => {
  it("says no workers are working, once none works and none has failed", () => {
    setView(true, true);
    mount(SEED);

    expect(
      screen.getByTestId("epic-chat-sidebar-working-empty").textContent,
    ).toContain("No workers are working.");

    setWorking(["w2x"]);

    expect(screen.queryByTestId("epic-chat-sidebar-working-empty")).toBeNull();
  });

  it("does not say it while a failed worker is listed, nor with Working only off", () => {
    unreadFailures = new Set(["w1"]);
    setView(true, true);
    mount(SEED);
    expect(screen.queryByTestId("epic-chat-sidebar-working-empty")).toBeNull();

    unreadFailures = new Set();
    setView(true, false);
    expect(screen.queryByTestId("epic-chat-sidebar-working-empty")).toBeNull();
  });
});

describe("selecting by Ctrl or Cmd click in the Bots panel", () => {
  beforeEach(() => {
    withBulkSelection = true;
    setView(true, false);
  });

  it.each(["Control", "Meta"])(
    "selects a worker on %s-click, and clears it on a second",
    async (modifier) => {
      mount(SEED);
      const user = userEvent.setup();

      await user.keyboard(`{${modifier}>}`);
      await user.click(screen.getByTestId("epic-sidebar-item-w1"));
      await user.keyboard(`{/${modifier}}`);

      expect(screen.getByTestId("selection-readout").textContent).toBe("w1");
      expect(tileNavigation.openTile).not.toHaveBeenCalled();

      await user.keyboard(`{${modifier}>}`);
      await user.click(screen.getByTestId("epic-sidebar-item-w1"));
      await user.keyboard(`{/${modifier}}`);

      expect(screen.getByTestId("selection-readout").textContent).toBe("");
    },
  );

  it("selects a thread row too", async () => {
    mount(SEED);
    const user = userEvent.setup();

    await user.keyboard("{Control>}");
    await user.click(screen.getByTestId("epic-sidebar-item-th1"));
    await user.keyboard("{/Control}");

    expect(screen.getByTestId("selection-readout").textContent).toBe("th1");
  });
});

/** Every combination of the Bots filter and the saved archive view. */
const FILTER_STATES = [false, true].flatMap((showWorkers) =>
  [false, true].flatMap((workingOnly) =>
    [
      CHAT_ARCHIVE_VISIBILITY.Unarchived,
      CHAT_ARCHIVE_VISIBILITY.All,
      CHAT_ARCHIVE_VISIBILITY.Archived,
    ].map((archiveView) => ({ showWorkers, workingOnly, archiveView })),
  ),
);

function setFilterState(state: (typeof FILTER_STATES)[number]): void {
  setView(state.showWorkers, state.workingOnly);
  act(() => {
    useLeftPanelStore
      .getState()
      .setChatArchiveVisibility(EPIC_ID, state.archiveView);
  });
}

describe("a teammate's bot sharing a chat id with one of the task's own", () => {
  it.each(FILTER_STATES)(
    "keeps a failed worker and its parent listed when the teammate bot is named for the parent: %o",
    (state) => {
      const THEIRS = cloudRow({
        chatId: "w2",
        kind: "bot",
        parentId: null,
        updatedAt: 500,
      });
      setCloudChats([THEIRS]);
      teammates = [teammateBot(THEIRS)];
      unreadFailures = new Set(["w2x"]);
      mount(SEED);
      setFilterState(state);

      expect(listedIds()).toEqual(
        expect.arrayContaining(["botA", "w2", "w2x"]),
      );
      expect(failedTagIds()).toEqual(["w2x"]);
    },
  );

  it.each(FILTER_STATES)(
    "keeps the failed worker listed when its parent is folded too: %o",
    (state) => {
      const THEIRS = cloudRow({
        chatId: "w2",
        kind: "bot",
        parentId: null,
        updatedAt: 500,
      });
      setCloudChats([THEIRS]);
      teammates = [teammateBot(THEIRS)];
      unreadFailures = new Set(["w2x"]);
      mount(SEED);
      act(() => {
        useEpicSidebarExpansionStore.getState().collapse(tabId, "chats", "w2");
      });
      setFilterState(state);

      expect(listedIds()).toEqual(
        expect.arrayContaining(["botA", "w2", "w2x"]),
      );
      expect(failedTagIds()).toEqual(["w2x"]);
    },
  );

  it.each(FILTER_STATES)(
    "lists the archived failed worker of an untitled archived bot the teammate's bot shares its id with: %o",
    (state) => {
      const THEIRS = cloudRow({
        chatId: "subbot",
        kind: "bot",
        parentId: null,
        updatedAt: 500,
      });
      setCloudChats([THEIRS]);
      teammates = [teammateBot(THEIRS)];
      unreadFailures = new Set(["inside"]);
      mount([
        bot("botA", 900),
        { ...archived(bot("subbot", 50)), title: "" },
        archived(worker("inside", "subbot", 40)),
      ]);
      setFilterState(state);

      expect(listedIds()).toContain("inside");
      expect(failedTagIds()).toEqual(["inside"]);
    },
  );
});

describe("an unlabelled teammate bot", () => {
  it("is drawn once, with its worker under it, not again under Without a bot", () => {
    const TB = cloudRow({
      chatId: "tb",
      kind: null,
      parentId: null,
      updatedAt: 500,
    });
    const TW = cloudRow({
      chatId: "tw",
      kind: null,
      parentId: "tb",
      updatedAt: 490,
    });
    setCloudChats([TB, TW]);
    teammates = teammateTaskBots([TB, TW], {
      statesKinds: true,
      artifactIds: [],
    });
    expect(teammates.map((entry) => entry.chat.identity.chatId)).toEqual([
      "tb",
    ]);
    setView(true, false);
    mount([bot("botA", 900)]);

    expect(listedIdsWithTeammateBots()).toEqual(["botA", "tb", "tw"]);
    expect(headings()).toEqual([]);
  });
});

describe("the Bots panel's worker selection", () => {
  beforeEach(() => {
    withBulkSelection = true;
  });

  it("offers Select workers in the ⋯ menu only where a selection stands above the panel, never in the filter", async () => {
    setView(true, false);
    withBulkSelection = false;
    mount(SEED);
    await openMoreMenu();

    await screen.findByRole("menuitem", { name: "Collapse all" });
    expect(screen.queryByTestId("task-panel-bots-select-workers")).toBeNull();
  });

  it("keeps Select workers out of the filter menu", async () => {
    setView(true, false);
    mount(SEED);
    await userEvent.setup().click(screen.getByTestId("task-panel-bots-filter"));

    await screen.findByRole("menuitemcheckbox", { name: "Show workers" });
    expect(screen.queryByTestId("task-panel-bots-select-workers")).toBeNull();
  });

  it("disables Select workers while no worker is drawn: Show workers off and none failed", async () => {
    mount(SEED);
    await openMoreMenu();

    const item = await screen.findByTestId("task-panel-bots-select-workers");
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByTestId("selection-readout").textContent).toBe("off");
  });

  it("enters selection mode from Select workers once workers are drawn", async () => {
    setView(true, false);
    mount(SEED);

    await startSelecting();

    expect(screen.getByTestId("selection-readout").textContent).toBe("");
    expect(checkboxIds()).not.toEqual([]);
  });

  it("gives a checkbox to the local threads and workers alone, in drawn order, none to bots or headings", async () => {
    setView(true, false);
    mount(SEED);
    await startSelecting();

    const workers = listedIds().filter((id) => !id.startsWith("bot"));
    expect(checkboxIds()).toEqual(workers);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Select every worker" }));
    expect(screen.getByTestId("selection-readout").textContent).toBe(
      workers.join(","),
    );
    expect(headings()).toEqual(["Without a bot"]);
  });

  it("gives no checkbox to a teammate's cloud rows", async () => {
    setView(true, false);
    setCloudChats([
      cloudRow({ chatId: "tb", kind: "bot", parentId: null, updatedAt: 500 }),
      cloudRow({ chatId: "tw", kind: "agent", parentId: "tb", updatedAt: 490 }),
    ]);
    teammates = [
      teammateBot(
        cloudRow({ chatId: "tb", kind: "bot", parentId: null, updatedAt: 500 }),
      ),
    ];
    mount([bot("botA", 900), worker("w1", "botA", 800)]);
    await startSelecting();

    expect(listedIdsWithTeammateBots()).toEqual(["botA", "w1", "tb", "tw"]);
    expect(checkboxIds()).toEqual(["w1"]);
  });

  it("leaves out the workers under a folded worker", async () => {
    setView(true, false);
    mount(SEED);
    act(() => {
      useEpicSidebarExpansionStore.getState().collapse(tabId, "chats", "w2");
    });
    await startSelecting();

    expect(isListed("w2x")).toBe(false);
    expect(checkboxIds()).toEqual([
      "w1",
      "th1",
      "w3",
      "w2",
      "b1",
      "r1",
      "th-gone",
      "g1",
    ]);
  });

  it("selects only the failed workers, and the rows above them, with Show workers off", async () => {
    unreadFailures = new Set(["w2x"]);
    mount(SEED);
    await startSelecting();

    expect(listedIds()).toEqual(["botA", "w2", "w2x", "botB"]);
    expect(checkboxIds()).toEqual(["w2", "w2x"]);
  });
});
