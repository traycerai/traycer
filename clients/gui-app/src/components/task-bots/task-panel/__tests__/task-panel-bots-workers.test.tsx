import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import { act, cleanup, render, screen, within } from "@testing-library/react";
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
import { ChatTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-chat-tree";
import { CHAT_TREE_MESSAGE_HITS_NONE } from "@/components/epic-canvas/sidebar/epic-sidebar-message-hits-state";
import { TaskPanelScrollerContext } from "../task-rail-context";
import { TaskPanelThreadsTab } from "../task-panel-threads-tab";
import { TeammateTaskBotsContext } from "../use-teammate-task-bots";
import { teammateTaskBots, type TeammateTaskBot } from "../teammate-task-chats";
import { revealChatInTaskPanel } from "../task-panel-reveal";
import {
  requestPanelChatReveal,
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useOpenTaskBots } from "../use-task-bots";
import { drawnByTestId } from "./bot-marks-queries";
import type { TaskBotSummary } from "../task-bots-model";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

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
let panelTab: "bots" | "threads" | "workers" | "both" = "bots";
let teammates: ReadonlyArray<TeammateTaskBot> = [];
let dndKeyboard = false;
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

/** The host reports these chats as working with no turn: a command, monitor or timer. */
function setBackground(ids: readonly string[]): void {
  const working = new Set(ids);
  act(() => {
    useAgentActivityStore.setState((state) => {
      const next = new Map(state.byHost);
      next.set(HOST, {
        servedBy: null,
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [EPIC_ID, { working, turn: new Set<string>(), doing: new Map() }],
        ]),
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
  if (panelTab === "both") {
    return (
      <>
        <div data-testid="bots-side">
          <BotsTab bots={bots} />
        </div>
        <div data-testid="workers-side">
          <ChatTreePanelBody
            epicId={EPIC_ID}
            tabId={tabId}
            messageHits={CHAT_TREE_MESSAGE_HITS_NONE}
          />
        </div>
      </>
    );
  }
  if (panelTab === "workers") {
    return (
      <ChatTreePanelBody
        epicId={EPIC_ID}
        tabId={tabId}
        messageHits={CHAT_TREE_MESSAGE_HITS_NONE}
      />
    );
  }
  if (panelTab === "threads") {
    return <TaskPanelThreadsTab epicId={EPIC_ID} tabId={tabId} bots={bots} />;
  }
  return <BotsTab bots={bots} />;
}

function BotsTab(props: {
  readonly bots: ReadonlyArray<TaskBotSummary>;
}): ReactNode {
  return (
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
}

function mount(chats: ChatProjection[]): void {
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
  return (
    screen
      .queryAllByTestId("side-tab-failed-chip")
      .filter((chip) => chip.closest("[inert]") === null)
      // A worker's tag; a bot's row carries its own chip, read apart.
      .filter(
        (chip) => chip.closest('[data-testid="task-panel-bot-row"]') === null,
      )
      .map(
        (chip) =>
          chip
            .closest("[data-sidebar-node-id]")
            ?.getAttribute("data-sidebar-node-id") ?? "",
      )
  );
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
  tileNavigation.openTile.mockReset();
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
  setShowArchived(false);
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

  it("shows loading rows in the tree while the task snapshot is pending", () => {
    mount([]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
    act(() => handle.store.setState({ snapshotLoaded: false }));
    expect(screen.getByText("Loading")).not.toBeNull();
    act(() => handle.store.setState({ snapshotLoaded: true }));
    expect(screen.queryByText("Loading")).toBeNull();
  });

  it("lists every worker one level under its bot, newest activity first, a thread drawing no row", () => {
    mount(SEED);

    expect(listedIds()).toEqual([
      "botA",
      "w1",
      "w3",
      "w2",
      "w2x",
      "botB",
      "b1",
      "r1",
      "g1",
    ]);
    expect(headings()).toEqual(["Without a bot"]);
    expect(isListed("th1")).toBe(false);
    expect(isListed("th-gone")).toBe(false);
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

  it("keeps the tree's stored fold for a worker's own workers below the top level", () => {
    mount(SEED);
    expect(listedIds().slice(0, 5)).toEqual(["botA", "w1", "w3", "w2", "w2x"]);

    act(() => {
      useEpicSidebarExpansionStore.getState().collapse(tabId, "chats", "w2");
    });

    expect(listedIds().slice(0, 5)).toEqual(["botA", "w1", "w3", "w2", "botB"]);
  });

  it("tags a failed worker where it stands, and its bot's row says Failed too", () => {
    unreadFailures = new Set(["w3"]);
    mount(SEED);

    expect(failedTagIds()).toEqual(["w3"]);
    expect(drawnByTestId(botRow("botA"), "side-tab-failed-chip")).toHaveLength(
      1,
    );
    expect(drawnByTestId(botRow("botB"), "side-tab-failed-chip")).toHaveLength(
      0,
    );
  });

  it("lists a worker whose bot is gone under Without a bot, lifted out of its thread", () => {
    mount(SEED);

    const ids = listedIds();
    expect(ids.slice(ids.indexOf("r1"))).toEqual(["r1", "g1"]);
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
  async function openMenu(): Promise<UserEvent> {
    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-bots-filter"));
    return user;
  }

  it("writes Show workers, Working only and Show archived to the stores", async () => {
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

    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "Show archived" }),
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

    expect(
      within(screen.getByTestId("task-panel-thread-row")).getByTestId(
        "thread-mark",
      ),
    ).toBeTruthy();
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

    expect(listedIds().slice(0, 5)).toEqual(["botA", "w1", "w3", "w2", "w2x"]);
    expect(failedTagIds()).toEqual(["w2x"]);
  });

  it("leaves the Workers panel's row with its status in front and no harness or worker mark", () => {
    panelTab = "workers";
    mount(MARKED);
    setWorking(["w-claude"]);

    const row = rowEl("w-claude");
    expect(row.querySelector('[data-status-glyph="running"]')).not.toBeNull();
    expect(within(row).queryByTestId("worker-mark")).toBeNull();
    expect(row.querySelector(".working-dots")).toBeNull();
    expect(within(rowEl("w-codex")).queryByTestId("worker-mark")).toBeNull();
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
  it("reads the Workers panel's Archived only as All, keeping the saved choice, so a live failed worker stays listed", () => {
    unreadFailures = new Set(["w2x"]);
    mount(SEED);
    act(() => {
      useLeftPanelStore
        .getState()
        .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.Archived);
    });

    setView(false, false);
    expect(listedIds()).toEqual(["botA", "w2", "w2x", "botB"]);
    expect(failedTagIds()).toEqual(["w2x"]);

    setView(true, false);
    expect(listedIds()).toEqual([
      "botA",
      "w1",
      "w3",
      "w2",
      "w2x",
      "botB",
      "b1",
      "r1",
      "g1",
    ]);

    setView(true, true);
    expect(listedIds()).toEqual(["botA", "w2", "w2x", "botB"]);
    expect(failedTagIds()).toEqual(["w2x"]);
    expect(
      useLeftPanelStore.getState().chatArchiveVisibilityByEpicId[EPIC_ID],
    ).toBe(CHAT_ARCHIVE_VISIBILITY.Archived);
  });

  it("lifts the workers of an archived bot with no title to where it stood, a failed archived one listed with Show archived off", () => {
    unreadFailures = new Set(["ef"]);
    mount([
      ...SEED,
      { ...archived(bot("botE", 50)), title: "" },
      archived(worker("ef", "botE", 40)),
    ]);

    expect(listedIds()).toEqual(["botA", "botB", "ef"]);
    expect(failedTagIds()).toEqual(["ef"]);
    expect(headings()).toEqual(["Without a bot"]);
  });

  it("lists the workers of an archived bot with no title with workers and archived shown", () => {
    mount([
      bot("botA", 900),
      worker("w1", "botA", 800),
      { ...archived(bot("botE", 50)), title: "" },
      archived(worker("ew", "botE", 40)),
    ]);
    setView(true, false);
    setShowArchived(true);

    expect(listedIds()).toEqual(["botA", "w1", "ew"]);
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

  it("draws no row for a cloud bot with no block of its own, its rows taking its place", () => {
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

    expect(listedIds()).toEqual(["botA", "w1", "cw", "acw"]);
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
      "w3",
      "w2",
      "botB",
      "b1",
      "r1",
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
  it("keeps a queued Bots reveal for its panel when Workers becomes active", () => {
    panelTab = "both";
    setView(true, false);
    mount(SEED);
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "bots");
      requestPanelChatReveal(tabId, "w-new", "bots");
      useLeftPanelStore.getState().setActivePanelId(tabId, "chats");
    });
    const handle = openedHandle();
    act(() => {
      const state = handle.store.getState();
      const chat = worker("w-new", "botA", 950);
      const chats = {
        ...state.chats,
        allIds: [...state.chats.allIds, chat.id],
        byId: { ...state.chats.byId, [chat.id]: chat },
      };
      handle.store.setState({
        chats,
        tree: projectTreeSlice(state.artifacts, chats),
      });
    });
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
    ).toMatchObject({
      nodeId: "w-new",
      localChat: true,
      destination: "bots",
    });
    expect(
      within(screen.getByTestId("workers-side"))
        .getByTestId("epic-sidebar-item-w-new")
        .getAttribute("data-sidebar-reveal-highlighted"),
    ).toBeNull();
    act(() => useLeftPanelStore.getState().setActivePanelId(tabId, "bots"));
    expect(
      within(screen.getByTestId("bots-side"))
        .getByTestId("epic-sidebar-item-w-new")
        .getAttribute("data-sidebar-reveal-highlighted"),
    ).toBe("true");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
    ).toBeUndefined();
  });

  it("is served by the panel in front: a reveal for Workers stays out of the Bots tree that draws the row too", () => {
    panelTab = "both";
    setView(true, false);
    mount(SEED);
    act(() => {
      useLeftPanelStore.getState().setActivePanelId(tabId, "chats");
      requestSidebarNodeReveal(tabId, "w1");
    });

    const workers = within(screen.getByTestId("workers-side"));
    const bots = within(screen.getByTestId("bots-side"));
    expect(
      workers
        .getByTestId("epic-sidebar-item-w1")
        .getAttribute("data-sidebar-reveal-highlighted"),
    ).toBe("true");
    expect(
      bots
        .getByTestId("epic-sidebar-item-w1")
        .getAttribute("data-sidebar-reveal-highlighted"),
    ).toBeNull();
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[tabId],
    ).toBeUndefined();
  });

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

  it("opens the worker on Enter and on Space instead of starting a drag", async () => {
    mount(SEED);
    const user = userEvent.setup();
    const row = screen.getByTestId("epic-sidebar-item-w1");

    row.focus();
    await user.keyboard("{Enter}");
    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    await user.keyboard(" ");
    expect(tileNavigation.openTile).toHaveBeenCalledTimes(2);
    expect(pickedUp()).toBe(false);
  });

  it("still lifts a Workers panel row by keyboard", async () => {
    panelTab = "workers";
    mount(SEED);

    screen.getByTestId("epic-sidebar-item-w1").focus();
    await userEvent.setup().keyboard(" ");

    expect(pickedUp()).toBe(true);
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

describe("a bot's row reads what happens under it, in every list mode", () => {
  const MODES = [
    ["the plain list", false, false],
    ["the tree", true, false],
    ["the tree with Working only", true, true],
  ] as const;

  describe.each(MODES)("in %s", (_name, showWorkers, workingOnly) => {
    beforeEach(() => {
      setView(showWorkers, workingOnly);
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
      expect(drawnByTestId(row, "side-tab-failed-chip")).toHaveLength(1);
    });
  });

  it.each([
    ["directly under the bot", "w1"],
    ["under a thread of the bot", "w3"],
    ["under another worker", "w2x"],
  ])(
    "says Failed on a bot's row for a failed worker %s, whatever the workers' view",
    (_where, workerId) => {
      unreadFailures = new Set([workerId]);
      mount(SEED);

      expect(
        drawnByTestId(botRow("botA"), "side-tab-failed-chip"),
      ).toHaveLength(1);
      expect(
        drawnByTestId(botRow("botB"), "side-tab-failed-chip"),
      ).toHaveLength(0);
    },
  );

  it("says no Failed on a bot's row once the worker's failure is read", () => {
    unreadFailures = new Set(["w1"]);
    mount(SEED);
    expect(drawnByTestId(botRow("botA"), "side-tab-failed-chip")).toHaveLength(
      1,
    );
    cleanup();

    unreadFailures = new Set();
    mount(SEED);
    expect(drawnByTestId(botRow("botA"), "side-tab-failed-chip")).toHaveLength(
      0,
    );
  });

  it("says no Failed on a bot's row for an archived worker's failure, which its own row still lists", () => {
    unreadFailures = new Set(["aw"]);
    mount([...SEED, archived(worker("aw", "botA", 100))]);

    expect(failedTagIds()).toEqual(["aw"]);
    expect(drawnByTestId(botRow("botA"), "side-tab-failed-chip")).toHaveLength(
      0,
    );
  });

  it("gives an archived bot's row its threads and no worker count", () => {
    setView(true, false);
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
