/* oxlint-disable react/only-export-components -- This shared test harness exports fixtures alongside its panel JSX. */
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
  within,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, onTestFinished, vi } from "vitest";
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
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useOpenTaskBots } from "../use-task-bots";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { drawnByTestId } from "./bot-marks-queries";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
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

export const testMocks = {
  capturedPins,
  viewport,
  archiveSupport,
  archiveChats,
};
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Dana",
}));

export const EPIC_ID = "task-bots-list";
export const HOST = mockLocalHostEntry.hostId;
export const OWNER = "owner-user";
const PERSIST_KEY = "traycer-gui-app:left-panel";

/**
 * Two bots and the workers under them, newest activity first as listed:
 *
 *   botA -- w1 (800), w2 (700) -- w2x (650); thread th1 -- w3 (750)
 *   botB -- b1 (400)
 *   r1 (300), a root worker; th-gone, a thread of no bot -- g1 (200)
 */
export const SEED = [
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

export function bot(id: string, updatedAt: number) {
  return chatProjection(id, {
    title: `Bot ${id}`,
    userId: OWNER,
    hostId: HOST,
    chatKind: "bot",
    updatedAt,
    createdAt: 1,
  });
}

export function thread(id: string, parentId: string | null, updatedAt: number) {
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

export function worker(id: string, parentId: string | null, updatedAt: number) {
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

export function archived<T extends { readonly id: string }>(chat: T): T {
  return { ...chat, archivedAt: 5 };
}

export let tabId = "";
export const testState = {
  inDrawer: false,
  unreadFailures: new Set<string>() as ReadonlySet<string>,
  closeDrawer: vi.fn<() => void>(),
  panelTab: "bots" as "bots" | "threads",
  teammates: [] as ReadonlyArray<TeammateTaskBot>,
  /** What the task's records say about who started a chat, by chat id. */
  starters: {} as Readonly<Record<string, string>>,
};

function indicators() {
  const chats = Object.fromEntries(
    [...testState.unreadFailures].map((id) => [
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
  if (testState.panelTab === "threads") {
    return <TaskPanelThreadsTab epicId={EPIC_ID} tabId={tabId} bots={bots} />;
  }
  return (
    <TeammateTaskBotsContext value={testState.teammates}>
      <TaskPanelDrawerContext
        value={testState.inDrawer ? testState.closeDrawer : null}
      >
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

export function PaneActivity(props: {
  readonly children: ReactNode;
}): ReactNode {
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

export function settingsBots(): ChatProjection[] {
  return Array.from({ length: 120 }, (_, index) =>
    bot(`settings-${String(index).padStart(3, "0")}`, 120 - index),
  );
}

export function mount(chats: ChatProjection[]): MountedPanel {
  warmEpic(EPIC_ID, chats);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  handleHostIds.set(handle, HOST);
  const { chats: chatsSlice, artifacts } = handle.store.getState();
  handle.store.setState({
    snapshotLoaded: true,
    permissionRole: "editor",
    chatRecordStarters: Object.fromEntries(
      Object.entries(testState.starters).map(([chatId, starter]) => [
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
export function botRowIds(): string[] {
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

export function threadTitles(): string[] {
  return screen
    .queryAllByTestId("task-panel-thread-row")
    .map((row) => /Thread th-?[a-z0-9]+/.exec(row.textContent)?.[0] ?? "");
}

/** The uppercase group headings the panel draws. */
export function headings(): string[] {
  return ["Without a bot", "Archived", "Workers"].filter((label) =>
    screen
      .queryAllByText(label, { exact: true })
      .some((element) =>
        element.parentElement?.classList.contains("uppercase"),
      ),
  );
}

export function noWorkerIsDrawn(): void {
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
export function setWorking(ids: readonly string[]): void {
  reportActivity(new Set(ids), new Set(ids));
}

/** The host reports these chats as working with no turn: a command, monitor or timer. */
export function setBackground(ids: readonly string[]): void {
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

export function botRow(id: string): HTMLElement {
  const row = screen
    .getAllByTestId("task-panel-bot-row")
    .find((candidate) => candidate.getAttribute("data-chat-id") === id);
  if (row === undefined) throw new Error(`no row for ${id}`);
  return row;
}

/** Dispatches the gear press while focus stays on the filter, as on WebKit. */
export function pressGearUnfocused(row: HTMLElement): HTMLElement {
  const gear = within(row).getByRole("button", { name: "Bot settings" });
  const elsewhere = screen.getByTestId("task-panel-bots-filter");
  act(() => elsewhere.focus());
  expect(document.activeElement).toBe(elsewhere);
  expect(document.activeElement).not.toBe(gear);
  fireEvent.click(gear);
  return gear;
}

export function listenForFocus(element: HTMLElement) {
  let resolveFocused!: () => void;
  const whenFocused = new Promise<void>((resolve) => {
    resolveFocused = resolve;
  });
  const onFocus = () => {
    resolveFocused();
  };
  element.addEventListener("focus", onFocus, { once: true });
  const dispose = () => element.removeEventListener("focus", onFocus);
  onTestFinished(dispose);
  return {
    whenFocused,
    dispose,
  };
}

export function failedChipsOn(row: HTMLElement): number {
  return drawnByTestId(row, "side-tab-failed-chip").length;
}

export function setShowArchived(on: boolean): void {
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
export async function loadStoredBlob(stored: {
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
  testState.starters = { th1: OWNER };
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: vi.fn(),
    configurable: true,
    writable: true,
  });
  setCloudChats([]);
  testState.inDrawer = false;
  testState.unreadFailures = new Set();
  testState.closeDrawer = vi.fn<() => void>();
  testState.panelTab = "bots";
  testState.teammates = [];
  tileNavigation.openTile.mockReset();
  archiveChats.mutateAsync.mockReset();
  archiveChats.mutateAsync.mockResolvedValue([{ status: "fulfilled" }]);
});

afterEach(() => {
  closeBotSettings();
  cleanup();
  useAgentActivityStore.getState().resetHost(HOST);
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
export const STORED_STATES = [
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

/** A teammate's cloud row of the fixture task. */
export function cloudRow(input: {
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

export function teammateBot(chat: CloudChatSummaryV13): TeammateTaskBot {
  return {
    key: cloudChatRowKey(chat.identity),
    chat,
    unlabelled: false,
    threads: [],
  };
}
